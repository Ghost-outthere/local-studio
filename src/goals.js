// A goal: the user says what is to be there in the end, the model writes a plan, and the app holds on to both. It is kept with the
// chat (chat.goal), so nothing depends on what the model still remembers. The app looks after each step itself whether it is really
// done, lets the model go on past the limits of a single reply, and also after a restart, and stops it when the time is up or when
// it gets nowhere. What the model may do without asking is settled once, for this goal only.
//   chat.goal = { id, msg, text, state, why, ask, steps: [{ text, state: 'open' | 'done', proof, checked, tries, again }], allow, points, … }
// points: what has to be there in the end, and answers: what the user said before the start, see wants.js. again: a step that the last look added
// state: working | waiting (for the user's answer or a GPU job) | paused | done | stopped
// What changes during the work stands at the end of what the model reads, never at the top: a changed word up there, and Colibri
// would read the whole chat again before every step (see setClock in agent.js).
'use strict';
const fs = require('fs'), path = require('path');
const store = require('./store'), shellpolicy = require('./shellpolicy'), audit = require('./audit'), wants = require('./wants');

const MAX_PLAN = 20;          // steps a plan can have
const FAR = 8;                // after so many tool results without the plan it is told again
const SLOW = [30, 60];        // tool results without a finished step: say so, stop
const TRIES = [3, 6];         // failed checks of one step: say so, stop
const QUIET = 3;              // times in a row that the model just stops although steps are open
const RETRIES = [20e3, 90e3]; // after an error (the engine went down, no connection) it is tried again after so long
const LONG = [6000, 40e3, 100e3]; // characters of thoughts in one step: from here on circles are looked for, and here it is enough. The last one is for a chat without a goal, where long thinking may be what was asked for
const MINUTES = [15, 30, 60, 120, 240, 480];
const DAY = 24 * 3600e3;

const active = (chat) => (chat?.goal?.state === 'working' ? chat.goal : null);
const one = (s, n = 300) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s; };
const left = (g) => g.steps.filter((s) => s.state !== 'done'), next = (g) => g.steps.findIndex((s) => s.state !== 'done');

// ---------- its life ----------
function allowance(a = {}) {
  const ids = Array.isArray(a.tools) ? a.tools : [];
  return { files: !!a.files, shell: !!a.shell, tools: [...new Set(ids.map(String))].filter((id) => id && !['files', 'shell', 'social'].includes(id)).slice(0, 40) };
}
const minutes = (v) => Math.max(5, Math.min(24 * 60, Math.round(Number(v)) || 60));
function start(chat, { text, msg, minutes: m, allow, points, answers }) {
  const now = Date.now();
  chat.goal = { id: store.uid(), msg, text: String(text).trim(), state: 'working', why: '', steps: [], allow: allowance(allow), limitMin: minutes(m), perMin: minutes(m), spentMs: 0, started: now, mark: now, calls: 0, quiet: 0, errors: 0, resumes: 0, turns: [] };
  if (points) chat.goal.points = points.map((t) => ({ text: t.text || t, is: '', why: '' })); if (answers) chat.goal.answers = answers;
  return chat.goal;
}
// What a goal is called: its first sentence if that is short enough, otherwise as many whole words as fit
const title = (text) => { const t = String(text).replace(/\s+/g, ' ').trim(), first = /^.{11,59}?[.!?](?=\s+[A-ZÀ-Þ0-9])/.exec(t)?.[0]; if (t.length <= 60) return t; return first || t.slice(0, 60).replace(/\s+\S*$/, '').replace(/[\s,;:.(–-]+$/, '') + '…'; };
function halt(chat, state, why, more = {}) { const g = chat.goal; if (!g) return null; Object.assign(g, { state, why, ask: '', retryAt: 0, ended: Date.now() }, more); return g; }
// Only what the last look found missing is open: the work itself was finished before
const extra = (g) => !!g?.looked && !!left(g).length && left(g).every((s) => s.again);
function pause(chat, why, more) {
  const g = chat.goal; if (extra(g) && !['user', 'error'].includes(why)) { g.steps = g.steps.filter((s) => s.state === 'done'); return halt(chat, 'done', ''); } // it got nowhere with that. The points say what is missing
  return halt(chat, 'paused', why, more);
}
// by: 'user' (Continue was pressed, or the question was answered) | 'app' (after a restart, an error or a GPU job)
function resume(chat, by = 'user') {
  const g = chat.goal; if (!g || g.state === 'done') return null;
  if (g.why === 'time') g.limitMin = Math.ceil(g.spentMs / 60000) + g.perMin; // pressed when the time was used up: the same time again
  if (by === 'user') { g.errors = 0; g.resumes = 0; g.calls = 0; for (const s of g.steps) if (s.state !== 'done') s.tries = 0; } else if (by === 'start') g.resumes = (g.resumes || 0) + 1;
  Object.assign(g, { state: 'working', why: '', ask: '', retryAt: 0, ended: 0, quiet: 0, long: 0, tell: true });
  return g;
}
// It is over, and the user wants what the last look found missing to be worked on again
const PUT = (p) => ({ text: one(`Put right: ${p.text}`, 300), state: 'open', again: true, ...(p.why ? { proof: one(p.why) } : {}) });
function more(chat) {
  const g = chat.goal, l = wants.missing(g); if (g?.state !== 'done' || !l.length) return null;
  g.steps.push(...l.slice(0, 6).map(PUT)); g.looked.n = 1; g.limitMin = Math.ceil(g.spentMs / 60000) + g.perMin; return halt(chat, 'paused', 'user');
}
// The question it came from was asked anew, or is not in the chat any more
function reset(chat) {
  const g = chat.goal; if (!g) return;
  if (!chat.messages.some((m) => m.id === g.msg)) { delete chat.goal; return; }
  if (chat.messages.findLast((m) => m.role === 'user')?.id === g.msg) { const was = { turns: g.turns, id: g.id, ...(g.auto ? { auto: g.auto } : {}), ...(g.routine ? { routine: g.routine, steps: g.steps.filter((s) => !s.again).map((s) => ({ text: s.text, state: 'open' })) } : {}) }; start(chat, { text: g.text, msg: g.msg, minutes: g.perMin, allow: g.allow, points: g.points, answers: g.answers }); Object.assign(chat.goal, was); }
}
// after the app was closed or crashed: '' when it can go on, otherwise why it waits for the user
const stale = (g, now = Date.now()) => ((g.resumes || 0) >= 3 ? 'crash' : now - (g.seen || g.started) > DAY ? 'old' : '');
// an error: tried again by itself a few times. Returns how long to wait, 0 when the user has to look
function failed(chat, message) {
  const g = active(chat); if (!g) return 0;
  const ms = RETRIES[g.errors || 0]; g.errors = (g.errors || 0) + 1; g.error = one(message, 400);
  if (!ms) { pause(chat, 'error'); return 0; }
  g.retryAt = Date.now() + ms; return ms;
}

// ---------- what it may do without asking ----------
// A folder and some tools, settled once. What leaves the PC, deletes or costs money still asks each time, whatever was ticked:
// it goes by the name of the tool and by what it is given, as services seldom say which of their tools do that.
const OUTWARD = new Set('post posts publish repost unpublish send delete remove erase drop destroy purge wipe clear trash archive share schedule scheduled tweet comment reply message email mail invite pay buy order purchase checkout transfer withdraw deposit trade book submit cancel revoke subscribe unsubscribe follow unfollow like dm upload merge deploy release push sign approve decline reset uninstall install overwrite charge refund donate create_schedule'.split(' '));
const words = (name) => String(name || '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/).filter(Boolean);
const outward = (tool, args) => words(tool).some((w) => OUTWARD.has(w)) || Object.entries(args || {}).some(([k, v]) => typeof v === 'string' && ((/method|action|operation|verb/i.test(k) && (/^\s*(post|put|patch|delete)\s*$/i.test(v) || words(v).some((w) => OUTWARD.has(w)))) || (/sql|query|statement|mutation/i.test(k) && /^\s*(delete|drop|truncate|update|insert|alter|create|grant|mutation)\b/i.test(v))));
// The same for a browser that is driven through a connector, such as Playwright: there it depends on what is pressed, and the tool only says what the model calls it
function drives(tool, args = {}) {
  const t = words(tool).join('_'); if (!/^(?:browser_|page_|puppeteer_|playwright_|chrome_)/.test(t)) return false; if (/evaluate|run_code|script|upload|dialog|install|download/.test(t)) return true;
  if (/press_key|keyboard|key_press/.test(t)) return /enter|return|space/i.test(String(args.key ?? args.text ?? args.keys ?? '')); if (args.submit === true || args.submit === 'true') return true;
  const names = [args.element, args.text && /click|press|tap/.test(t) ? args.text : '', args.selector, args.name, args.label, ...(Array.isArray(args.fields) ? args.fields.map((f) => f?.name || f?.element) : [])].filter((x) => typeof x === 'string' && x.trim()).join(' · ');
  if (/click|press|tap|drag/.test(t)) { const b = require('./browse'); return !names || !!b.why(names) || /\b(?:sign|log)[ -]?(?:in|up|on)\b|\b(?:continue|checkout|submit|proceed|finish|complete)\b/i.test(names); } return /type|fill|select/.test(t) && /password|passcode|card|cvv|cvc|\bcode\b|iban|ssn/i.test(names);
}
const real = (p) => { for (let up = path.resolve(p), rest = ''; ; rest = path.join(path.basename(up), rest), up = path.dirname(up)) { try { return path.join(fs.realpathSync(up), rest); } catch { if (path.dirname(up) === up) return path.resolve(p); } } }; // where it really is, also behind a link
const within = (root, p) => { const r = path.relative(real(root), real(p)); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
// Returns null when this goal says nothing about it, { ok: true, cwd? } or { why } when it has to be asked although its kind was ticked
function permits(chat, t, args) {
  const g = active(chat); if (!g || !t) return null;
  const a = g.allow, id = t.connectorId;
  if (id === 'files') {
    if (!a.files || !chat.project) return null;
    try { return within(chat.project, require('./tools').safePath(args?.path, chat)) ? { ok: true } : { why: 'It is outside the folder of this goal.' }; } catch { return { why: 'It is outside the folder of this goal.' }; }
  }
  if (id === 'shell') {
    if (!a.shell || !chat.project || !shellpolicy.SHELL_TOOLS.has(t.tool)) return null;
    const p = shellpolicy.check({ ...chat, shell: { mode: 'project' } }, id, t.tool, args);
    return p.action === 'auto' ? { ok: true, cwd: p.cwd } : { why: p.reason || 'This goal may not do that by itself.' };
  }
  if (id === 'social' || !a.tools.includes(id)) return null;
  if (id === 'agents' && t.tool !== 'delegate_task') return null;
  return t.danger || outward(t.tool, args) || t.connectorId !== 'browse' && drives(t.tool, args) ? { why: 'Posting, sending, deleting and buying always ask, also during a goal.' } : { ok: true };
}
// connectors this goal needs, for a model that otherwise only gets the ones its user talks about (see named.js)
const needs = (chat, c) => { const a = chat?.goal?.allow; return !!a && (a.tools.includes(c.id) || (c.id === 'shell' && a.shell) || (c.id === 'files' && a.files)); };

// ---------- what the model is told ----------
const RULES = `This chat works on a goal. The user is not watching, so keep going by yourself until it is reached:
1. First call goal__set_plan with the steps in order. Make each one small enough that it can be checked, and say what will be there when it is finished.
2. Do one step after the other with your tools.
3. When a step is finished, call goal__step_done and name what shows it: a file you made, a command that only works if the step worked (such as a test), or a page that has to answer. A. I. Studio looks for itself. If it says the check did not pass, put it right and call it again.
4. Never say that something is done which was not checked, and never leave a step out silently. If the plan turns out wrong, call goal__set_plan again with the steps that are left.
5. Ask with goal__ask_user only if you cannot go on without the user: it stops the work until they answer.
6. When all steps are done, answer with a short report: what is there now, where it is, and what could not be checked.`;
const ALONE = '\n7. This goal was started by a schedule or by a new file, and the user may be away for hours. Decide small things yourself and name them in your report instead of asking.';
const AWAY = '\n7. The user was asked before the start and is away now, maybe for hours. Decide small things yourself and name them in your report instead of asking.';
const line = (s, i, now) => `${i + 1}. [${s.state === 'done' ? 'done' : i === now ? 'now' : 'open'}] ${s.text}${s.state === 'done' && s.proof ? ` (${one(s.proof, 120)})` : ''}`;
const planText = (g) => { const now = next(g); return `Plan, ${g.steps.length - left(g).length} of ${g.steps.length} steps done:\n${g.steps.map((s, i) => line(s, i, now)).join('\n')}`; };
const minutesLeft = (g) => Math.max(0, Math.round((g.limitMin * 60000 - g.spentMs) / 60000));
const say = (text) => `(Note from A. I. Studio: ${text})`;

// What goes at the end of what the model reads, for this one step. '' most of the time: the plan stands in the last answer of a goal tool
function note(chat) {
  const g = active(chat); if (!g) return '';
  const res = chat.messages.filter((m) => m.role === 'tool'), at = res.findLastIndex((m) => /^goal__/.test(m.name || '')), since = res.length - 1 - at, tell = g.tell; g.tell = false;
  const cut = chat.summary?.next ? chat.messages.findIndex((m) => m.id === chat.summary.next) : -1, gone = cut >= 0 && at >= 0 && chat.messages.indexOf(res[at]) < cut; // left out with the older part of the chat
  if (!g.steps.length) return tell && res.length ? say(`go on with the goal: “${one(wants.whole(g), 1800)}”. There is no plan yet, so call goal__set_plan first.`) : g.calls >= 3 ? say('you are working without a plan. Call goal__set_plan now, with the steps that are left.') : '';
  if (!tell && !gone && since < FAR) return '';
  const slow = g.calls >= SLOW[0] ? ` You have been on this step for ${g.calls} calls. If it is finished, call goal__step_done. If something is in the way, try another way, change the plan, or ask the user.` : '';
  const now = next(g), shut = tell ? require('./programs').lost(g.id) : [];
  return say(`${tell ? 'the work goes on. ' : ''}${shut.length ? `What you had started was closed with the app: ${shut.join(', ')}. Start it again with start_program if you need it. ` : ''}The goal is: “${one(wants.whole(g), 1800)}”.\n${planText(g)}\n${now < 0 ? 'All steps are done. Write the report.' : `Go on with step ${now + 1}. About ${minutesLeft(g)} minutes are left.${slow}`}`);
}

// The model ended its answer without calling a tool. Returns what to tell it so that it goes on, '' when it is over for now
// asks: the answer ends with a question to the user. silent: it said nothing at all
function ending(chat, text, { asks = false } = {}) {
  const g = active(chat); if (!g) return '';
  if (g.steps.length && !left(g).length) { const row = require('./goallist').unfilled(chat); if (row) return say(row); if (!String(text || '').trim() && !g.asked) { g.asked = true; return say('all steps are done. Now answer me with a short report: what is there now, where it is, and what could not be checked.'); } halt(chat, 'done', ''); return ''; }
  if (asks) { halt(chat, 'waiting', 'ask', { ask: one(lastQuestion(text), 400) }); return ''; }
  g.quiet = (g.quiet || 0) + 1;
  if (g.quiet > QUIET || (!g.steps.length && g.quiet > 2)) { pause(chat, g.steps.length ? 'quiet' : 'plan'); return ''; }
  if (!g.steps.length) return say('there is no plan yet. Call goal__set_plan now with the steps that lead to the goal, then begin with the first one. Do not answer with words alone.');
  const i = next(g), open = left(g), far = g.steps.length;
  return say(`the goal is not reached yet, ${open.length} step${open.length > 1 ? 's are' : ' is'} open. Go on with step ${i + 1} now: “${one(g.steps[i].text)}”. Call a tool for it. If it is finished already, call goal__step_done and name what shows it.${open.length > 1 ? ` If one check shows that all of them are finished, call it once with step ${i + 1} and to ${far}.` : ''} If you cannot go on without the user, call goal__ask_user.`);
}
// Everything is ticked off, so somebody else looks now whether it is what was asked for. Who says twice that the points of the last look are done too is believed: it is looked at once more anyway
function finished(chat) {
  const g = active(chat); if (!g || !g.steps.length) return false; if (extra(g) && g.quiet >= 1) { for (const s of left(g)) Object.assign(s, { state: 'done', proof: 'According to the model', checked: false }); g.quiet = 0; }
  return !left(g).length && !require('./goallist').missing(chat).slice(0, (g.unfilled || 0) < 2 ? 99 : 0).length;
}
// After that look: what is missing becomes new steps. '' when nothing is, or when it went back often enough
function sendBack(chat) {
  const g = active(chat), l = wants.missing(g); if (!g || !l.length || g.looked.n > wants.ROUNDS || minutesLeft(g) < 2) return '';
  g.steps.push(...l.slice(0, 6).map(PUT)); Object.assign(g, { calls: 0, quiet: 0, asked: false, mark: Date.now() });
  return say(`somebody who did not do the work has compared the result with what I asked for. This is not there yet:\n${l.map((p) => `- ${p.text} ${p.why}`).join('\n')}\nThese are new steps:\n${planText(g)}\nDo them now and call goal__step_done for each. If one of them is there after all, call goal__step_done and name what shows it. Then write the whole report again, because I only read the last one.`);
}
// It says that it is finished, and only the steps are not ticked off: for that it need not think everything through once more
const claims = (chat, text) => !!chat.goal?.calls && /\b(done|finished|completed?|fixed|pass(?:es|ed)?|ready|success\w*|works|working)\b/i.test(String(text || ''));
// a message in a chat whose goal is over or rests: it is only answered
const aside = (chat) => { const g = chat?.goal; return !g || g.state === 'working' ? '' : say(g.state === 'done' || g.state === 'stopped' ? 'the goal of this chat is over. Just answer my last message.' : 'the goal of this chat is paused, and I will go on with it later. Just answer my last message.'); };
const lastQuestion = (t) => String(t || '').trim().split(/(?<=[.!?])\s+|\n+/).filter((s) => s.trim().endsWith('?')).slice(-2).join(' ') || String(t || '');

// Before each step. ms: how long the last one took, without the time it waited for the user. Returns why it has to stop, '' to go on
function tick(chat, ms = 0) {
  const g = active(chat); if (!g) return '';
  g.spentMs += Math.max(0, ms); g.seen = Date.now();
  return g.spentMs >= g.limitMin * 60000 ? 'time' : g.calls >= SLOW[1] ? 'slow' : '';
}
// Thinks without end, or the same again and again: nobody is there to press Stop
const circles = (t, chat) => t.length > LONG[chat ? 2 : 1] || (t.length > LONG[0] && t.slice(-20e3).split(t.slice(-160)).length > 4) || ring(t, 2400, 300); // the last: one short sentence over and over
// an answer that only says the same again and again: its last 12,000 characters are one piece repeated exactly
function ring(t, n = 12e3, most = 3000) { if (t.length < n) return false; const end = t.slice(-n), at = end.lastIndexOf(end.slice(-60), end.length - 61), by = end.length - 60 - at; if (at < 0 || by > most) return false; for (let i = by; i < end.length; i++) if (end[i] !== end[i - by]) return false; return true; }
// the same answer with that piece in it only once
function unring(t) {
  const n = 12e3, end = t.slice(-n), at = end.lastIndexOf(end.slice(-60), end.length - 61), by = end.length - 60 - at; if (!ring(t)) return t;
  let i = t.length - 1; while (i - by >= 0 && t[i] === t[i - by]) i--; return t.slice(0, i + 1).trimEnd() + ' …';
}
const act = (thoughts, g) => say(`you have been thinking for a long time without doing anything. Do not think it all through again. Your last thoughts were: “…${String(thoughts || '').slice(-1200).trim()}”. Act on them now: call a tool${g ? '' : ', or answer'}.`);
// A call that never came to an end. Ollama shows a call only once it is whole, so of this one there is nothing to see
const shorter = () => say('your last step was so long that it was cut off, and nothing of it was done. Do it again and keep it short. A long file goes in parts: write the first part, then add the next ones.');
// It was stopped for that. Returns what to tell it, '' when that did not help a few times
function overthought(chat, thoughts, cut) { const g = active(chat); if (!g) return ''; g.long = (g.long || 0) + 1; if (g.long > 2) { pause(chat, 'long'); return ''; } return cut ? shorter() : act(thoughts, g); }
// a tool has answered
function worked(chat, name) { const g = active(chat); if (!g) return; g.quiet = 0; g.errors = 0; g.long = 0; if (!/^goal__/.test(name)) g.calls = (g.calls || 0) + 1; }

// ---------- the checks ----------
const size = (n) => (n < 1024 ? `${n} bytes` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const flat = (s) => String(s).replace(/\s+/g, ' ').toLowerCase().trim();
const NOTHING = /^\s*(?:(?:echo|write-(?:host|output)|print|rem|exit\s+0|cd|pwd|get-location|get-date|whoami|start-sleep|\$?true)\b[^;&|\n]*|(?:dir|ls|gci|get-childitem|tree|cls|clear|ps|get-process|tasklist|netstat|history)(?:\s+[-/]\w+)*\s*|#.*)?$/i; // commands that work whatever was done

async function checkFile(chat, file, contains) {
  const g = chat.goal; let abs; try { abs = require('./tools').safePath(file, chat); } catch (e) { return { ok: false, says: e.message }; }
  const name = path.basename(abs); let st; try { st = fs.statSync(abs); } catch { return { ok: false, says: `There is no file “${file}”.` }; }
  if (st.isDirectory()) { const n = fs.readdirSync(abs).length; return contains ? { ok: false, says: `“${file}” is a folder. Name the file that has to contain the text.` } : n ? { ok: true, says: `the folder ${name} is there, with ${n} item${n > 1 ? 's' : ''}` } : { ok: false, says: `The folder “${file}” is empty.` }; }
  if (!st.size) return { ok: false, says: `“${file}” is there, but it is empty.` };
  if (contains && require('./docs').kind(abs)) {
    let d; try { d = await require('./docs').read(abs); } catch (e) { return { ok: false, says: e.message }; }
    const bare = (t) => flat(t.replace(/\*\*|__|`|[|#]/g, ' ')); return bare(d.text).includes(bare(contains)) ? { ok: true, says: `${name} contains “${one(contains, 60)}”` } : { ok: false, says: `“${file}” is there, but the text “${one(contains, 120)}” is not in it.${d.kind === 'Excel' ? ' In an Excel file the cells of a row stand apart: name what is in one cell.' : ''}` };
  }
  if (contains) {
    const t = require('./textfile').decode(fs.readFileSync(abs)); if (!t) return { ok: true, says: `${name} is there (${size(st.size)})` }; // a picture or a program holds no words to look for
    return flat(t.text).includes(flat(contains)) ? { ok: true, says: `${name} contains “${one(contains, 60)}”` } : { ok: false, says: `“${file}” is there, but the text “${one(contains, 120)}” is not in it.` };
  }
  if (require('./docs').makes(abs)) try { await require('./docs').read(abs); } catch (e) { return { ok: false, says: e.message }; } // a file that only has the name of a document
  if (Math.max(st.mtimeMs, st.birthtimeMs || 0) < g.started - 2000) return { ok: false, says: `“${file}” was there before this goal began and has not been changed since, so it does not show that the step was done. Name in “contains” what is in it, or another check.` };
  return { ok: true, says: `${name} is there (${size(st.size)})` };
}
// ctx.web: the Web connector is on in this chat. Without it only pages on this PC are looked at
async function checkPage(url, contains, { signal, web }) {
  if (!/^https?:\/\//i.test(url)) return { ok: false, says: 'The address of a page has to start with http:// or https://. For a page in the folder, name its file in “file”.' };
  if (!web && !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(url)) return { ok: false, says: 'The Web connector is switched off in this chat, so only pages on this PC can be looked at. Name a file or a command.' };
  let r, text = ''; try { r = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(15000)].filter(Boolean)), headers: { 'user-agent': 'Mozilla/5.0 LocalStudio' } }); text = (await r.text()).slice(0, 2e6); } catch (e) { if (signal?.aborted) throw e; return { ok: false, says: `${url} does not answer.` }; }
  if (r.status >= 400) return { ok: false, says: `${url} answers with an error (${r.status}).` };
  if (contains && !flat(text.replace(/<[^>]+>/g, ' ')).includes(flat(contains)) && !flat(text).includes(flat(contains))) return { ok: false, says: `${url} answers, but “${one(contains, 120)}” is not on the page.` };
  return { ok: true, says: contains ? `${url} shows “${one(contains, 60)}”` : `${url} answers (${r.status})`, html: /html/i.test(r.headers.get('content-type') || '') };
}
// files that were written since the last finished step, by the model or a helper, through a tool or a command
function made(g, since = g.mark) {
  const rows = require('./undo').forTurns(g.turns).filter((r) => r.t >= since && !r.undone);
  return [...new Set(rows.map((r) => r.file))].filter((f) => { try { return fs.statSync(f).size > 0; } catch { return false; } });
}
// The program or test it ran last in this step, if that worked and nothing was written afterwards: the app saw that itself, also when the model does not name it
const RUNS = /^\s*(?:&\s*)?["']?(?:(?:\S*[\\/])?(?:node|python3?|py|npm|npx|pnpm|yarn|pytest|deno|bun|dotnet|cargo|go|php|ruby|java|javac|tsc|gradlew?|mvn|make|pwsh|powershell)(?:\.exe|\.cmd|\.bat)?\b|\.[\\/])/i;
function ran(chat, g) {
  const m = chat.messages.findLast((x) => x.role === 'tool' && /^shell__run_command/.test(x.name || '') && x.ts >= g.mark); if (!m || m.status !== 'done' || !/\[exit 0\]\s*$/.test(m.content || '')) return '';
  const command = String(chat.messages.findLast((x) => x.tool_calls?.some((c) => c.id === m.callId))?.tool_calls.find((c) => c.id === m.callId).args?.command || '');
  return RUNS.test(command) && !/[;|\n]/.test(command.trim()) && !/\s(--?v(?:ersion)?|--?h(?:elp)?)\s*$/i.test(command) && !require('./undo').forTurns(g.turns).some((r) => r.t > m.ts && !r.undone) ? command : '';
}
// The file a step is about, if it was written in this step: that shows more than anything else that happened meanwhile
const named = (g, s) => { const f = CHECKS.test(s.text) ? [] : made(g).map((x) => path.basename(x)).filter((x) => s.text.toLowerCase().includes(x.toLowerCase())); return f.length ? `${f.slice(0, 3).join(', ')} ${f.length > 1 ? 'were' : 'was'} written` : ''; };
// A program that still runs: that is what a step such as “Start the server” wants, but not “Run the tests”
const STARTS = /(?<!\bhow to )\b(?:start|run|launch|boot)(?:s|ed|ing)?\b(?:[^.;,]|\.(?=\w)){0,40}\b(?:server|app|application|service|site|website|program|backend|frontend)\b/i;
const kept = (chat, g, s) => { const r = STARTS.test(s.text) && require('./programs').list(chat.id).findLast((x) => x.state === 'running' && (x.goal || g.id) === g.id); return r ? `program ${r.n} (${r.name}) is running${r.url ? ` at ${r.url}` : ''}` : ''; };
// What it read in this step, as the app saw it: files and pages. A step that only finds something out has nothing else to show, so then it is
// not asked for a check first. It still counts as “not checked”, as nobody knows whether what it says about it is right
const READS = /^\s*(?:first,?\s+|then\s+|next,?\s+)?(?:(?:use|ask|have|let)\s+(?:the\s+|a\s+)?[\w-]+(?:\s+helper)?\s+(?:to\s+)?)?(?:read|open|visit|go (?:to|through)|navigate|browse|explore|look|find|search|locate|extract|gather|collect|crawl|scrape|see|study|review|inspect|analy[sz]e|understand|identify|determine|examine)\b/i;
const MAKES = /\b(?:write|create|save|make|build|fix|repair|change|edit|update|add|put|store|record|fill|send|submit|buy|order|book|download|convert|rename|move|copy|delete|verify|test)\b/i;
function found(chat, g, s) {
  if (!READS.test(s.text) || MAKES.test(s.text)) return ''; const calls = new Map(chat.messages.flatMap((m) => (m.tool_calls || []).map((c) => [c.id, c.args || {}]))), files = [], sites = [];
  for (const m of chat.messages) if (m.role === 'tool' && m.status === 'done' && m.ts >= g.mark) {
    const a = calls.get(m.callId) || {}, at = /^browse__/.test(m.name) || m.name === 'ask_helper' && /^.{1,60} was not asked: it cannot open websites/.test(m.content || '') ? /(?:” at |## Page 1: )(https?:\/\/\S+)/.exec(m.content || '')?.[1] : /^web__/.test(m.name) ? a.url : ''; if (/^files__read/.test(m.name)) files.push(path.basename(String(a.path || a.file || '')));
    if (m.name === 'ask_helper') for (const c of m.helper?.calls || []) if (c.status === 'done') { if (/^files__read/.test(c.name)) files.push(path.basename(c.what)); else if (/^(?:web__web_fetch|browse__open_site)$/.test(c.name)) try { sites.push(new URL(c.what).host.replace(/^www\./, '')); } catch {} }
    if (at) try { sites.push(new URL(at).host.replace(/^www\./, '')); } catch {}
  }
  const said = s.text.match(/[\w-]+\.(?:pdf|docx?|xlsx?|pptx?|csv|txt|md|json|html?|js|py|css)\b/gi) || []; if (said.some((f) => !files.some((x) => x.toLowerCase() === f.toLowerCase()))) return ''; // it names a file that was not read
  return [...new Set([...files.filter(Boolean), ...sites])].slice(0, 6).join(', ');
}
// The page it opened last in this step to see whether it works, if nothing was written since: for a step that only checks, that is the check. It is opened once more
function viewed(chat, g, s) {
  if (!CHECKS.test(s.text)) return ''; const m = chat.messages.findLast((x) => x.role === 'tool' && x.name === 'files__look_at_page' && x.ts >= g.mark); if (!m || m.status !== 'done' || require('./undo').forTurns(g.turns).some((r) => r.t > m.ts && !r.undone)) return '';
  return String(chat.messages.findLast((x) => x.tool_calls?.some((c) => c.id === m.callId))?.tool_calls.find((c) => c.id === m.callId).args?.page || '').trim();
}
// “page” is an address, but a page in the folder is often named there too, by its file: index.html
function address(given) {
  const p = String(given.page || '').trim(); if (!p || /^https?:\/\//i.test(p)) return given; if (/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]|$)/i.test(p)) return { ...given, page: 'http://' + p };
  let f = p; if (/^file:/i.test(p)) try { f = require('url').fileURLToPath(p.replace(/[?#].*$/, '')); } catch { return given; } else f = p.replace(/(\.x?html?)[?#].*$/i, '$1');
  if (!require('./pages').isPage(f)) return given; const files = [].concat(given.file || []); return { ...given, page: undefined, file: !files.length ? f : files.includes(f) || given.contains ? given.file : [...files, f] };
}
// A page that comes from a program this chat keeps running, such as a small web server: its address, when a page answers there
async function served(chat, signal) {
  for (const p of require('./programs').list(chat.id).filter((x) => x.state === 'running' && x.url).reverse()) try { const r = await fetch(p.url, { signal: AbortSignal.any([signal, AbortSignal.timeout(5000)].filter(Boolean)) }); await r.body?.cancel(); if (r.ok && /html/i.test(r.headers.get('content-type') || '')) return p.url; } catch { if (signal?.aborted) throw new Error('Stopped.'); }
  return '';
}
// A page is not finished because it is there: it is opened, measured and photographed (pages.js). What is broken in it does not pass.
// Before the last step is done the model sees the pictures too, or another one that can see is asked. ctx.look: this can be done here
// Returns null (nothing to look at), { ok, says, images } or { wait, text, images }: it has to look first
async function look(chat, s, all, given, got, ctx) {
  const g = chat.goal, pages = require('./pages'), undo = require('./undo'); if (!ctx.look) return null;
  const last = left(g).every((x) => all.includes(x)), rows = undo.forTurns(g.turns).filter((r) => !r.undone), wrote = Math.max(0, ...rows.map((r) => r.t));
  let url = got.html && pages.isLocal(given.page) ? given.page : '', file = url ? '' : [].concat(given.file || []).find(pages.isPage) || ''; if (!url && !file && last) url = await served(chat, ctx.signal);
  if (!url && !file && last) { const own = [...new Set(rows.map((r) => r.file))].filter((f) => pages.isPage(f) && fs.existsSync(f)); file = own.find((f) => /^index\.html?$/i.test(path.basename(f))) || own.at(-1) || ''; }
  if (!url && !file) return null;
  const abs = file && require('./tools').safePath(file, chat), key = url || abs, name = url || path.basename(abs), was = s.look?.key === key ? s.look : null, n = (was?.n || 0) + 1;
  if (was && was.at > wrote && (was.good || was.n >= 2)) return { ok: true, name, says: was.good ? 'looked at' : `but when it was opened: ${was.bad}`, bad: !was.good }; // nothing was changed since it was shown
  const keep = (o) => { s.look = { key, at: Date.now(), n, ...o }; }; let r, images = [];
  try { r = await pages.open({ url, file: abs, root: chat.project, web: ctx.web && g.allow.tools.includes('web') }, { signal: ctx.signal }); images = pages.pictures(r); } catch (e) { if (ctx.signal?.aborted) throw e; r = { bad: [e.message], odd: [], views: [] }; }
  if (r.bad.length) { keep({ bad: one(r.bad.join(' '), 200) }); return { ok: false, images, says: `${name} was opened as in a browser, and something is wrong with it.\n${pages.words(r)}${url ? '' : `\n\nIf this file is not meant to be opened by itself, name another check, such as the address of the page while its server runs.`}` }; }
  if ((!last && !r.odd.length) || n > 3) return { ok: true, name, says: 'opens without errors' };
  if (ctx.sees && images.length) { keep({ good: true }); return { wait: true, images, text: `${name} is there. Before this step counts as done, look at it yourself: the pictures show it as on a wide screen and as on a phone.\n${pages.words(r)}\n\nIs everything there that was wanted, can all of it be read, does nothing cover anything else? If so, call goal__step_done again in the same way. If not, put it right first.` }; }
  let found = null; if (images.length) { ctx.status?.('A model that can see looks at the page…'); try { found = await pages.judge(r, g.text, ctx); } catch (e) { if (ctx.signal?.aborted) throw e; } finally { ctx.status?.(''); } }
  if (found?.length && n < 3) { keep({ bad: one(found.join(' '), 200) }); return { ok: false, images, says: `Another model that can see looked at pictures of ${name} and says:\n${found.map((x) => '- ' + x).join('\n')}\n${pages.words(r)}\n\nPut right what is true of this.` }; }
  if (r.odd.length && !was) { keep({ good: true }); return { ok: false, images, says: `${name} was opened as in a browser.\n${pages.words(r)}\n\nPut it right. If it is meant to be so, call goal__step_done again in the same way.` }; }
  return { ok: true, name, says: found ? 'looked at by another model that can see' : 'opens without errors, but no model that can see has looked at it' };
}
// The last command of several. What stands in quotes is one piece: python -c "a = 1; print(a)" is one command
function lastPart(command) {
  let q = '', from = 0, last = ''; const t = String(command), cut = (i) => { const s = t.slice(from, i).trim(); if (s) last = s; from = i + 1; };
  for (let i = 0; i < t.length; i++) { const c = t[i]; if (c === '\\' || c === '`') { if (/["'`]/.test(t[i + 1] || '')) i++; } else if (q) { if (c === q) q = ''; } else if (c === '"' || c === "'") q = c; else if (c === ';' || c === '\n') cut(i); }
  cut(t.length); return last;
}
// ctx.shell(command): runs it the way any other command runs, with the user's OK where one is needed → { text } or { no: why it did not run }
async function check(chat, { file, contains, command, page }, ctx) {
  if (command) {
    const end = lastPart(command); // PowerShell only tells how the last part went
    if (NOTHING.test(command) || NOTHING.test(end)) return { ok: false, says: `“${one(end || command, 80)}” works whatever was done, so it shows nothing. ${end && end !== String(command).trim() ? 'Leave it out, so that the command before it decides.' : 'Name a command that fails if the step did not work.'}` };
    const r = await ctx.shell(command); if (r.no) return { ok: false, says: r.no };
    const code = /\[exit (-?\d+|null)\]\s*$/.exec(r.text)?.[1];
    if (code !== '0') return { ok: false, says: `\`${one(command, 120)}\` ended with an error${/timed out/.test(r.text) ? ': it took too long' : ''}:\n${r.text.slice(-1500).trim()}` };
    const text = r.text.replace(/\n?\[exit 0\]\s*$/, '');
    if (contains && !file && !page && !flat(text).includes(flat(contains))) return { ok: false, says: `\`${one(command, 120)}\` ran, but “${one(contains, 120)}” is not in what it printed:\n${text.slice(-1000).trim()}` };
    if (!file && !page) return { ok: true, says: `\`${one(command, 80)}\` ran without an error` };
  }
  if (file) { const all = Array.isArray(file) ? file : [file], got = await Promise.all(all.map((f) => checkFile(chat, f, contains))), bad = got.find((r) => !r.ok); return bad || { ok: true, says: got.map((r) => r.says).join(', ') }; }
  return await inWindow(chat, String(page), contains, ctx?.steps) || checkPage(String(page), contains, ctx);
}
// A form that was filled in is only filled in inside the window: fetched anew the page is empty. Not for a step that sends something, nor after the user said no: what stands in the form does not show that it was sent
const SENDS = /(?:^\W*(?:then,? |finally,? )?|\b(?:and|then) )(?:send|submit|order|buy|pay|book|check ?out|post|publish|place|confirm)\b/i;
const pressed = (chat, g) => { const l = chat.messages.filter((m) => m.role === 'tool' && m.ts >= g.mark && /^browse__(?:fill_in|click|choose)$/.test(m.name)); return l.length && !l.some((m) => m.status === 'denied') ? l.filter((m) => m.status === 'done') : []; };
const spot = (u) => { try { const x = new URL(u); return x.host.replace(/^www\./, '') + x.pathname.replace(/\/$/, ''); } catch { return ''; } };
async function inWindow(chat, page, contains, steps) {
  const g = chat.goal; if (!contains || !steps?.length || steps.some((s) => SENDS.test(s.text)) || !pressed(chat, g).length) return null;
  const at = await require('./browse').standing(chat.id); return at && spot(at.url) === spot(page) && flat(at.text).includes(flat(contains)) ? { ok: true, says: `“${one(contains, 80)}” stands on ${spot(page)}, as it is open now` } : null;
}

// ---------- the tools ----------
const list = (v) => { if (typeof v === 'string') { try { const j = JSON.parse(v); if (Array.isArray(j)) return j; } catch {} return v.split(/\r?\n|(?<=\.)\s+(?=\d+\.\s)/); } return Array.isArray(v) ? v : []; };
const stepText = (s) => one((typeof s === 'string' ? s : s?.step ?? s?.text ?? s?.title ?? s?.description ?? '').toString().replace(/^\s*(?:step\s*)?\d+\s*[.):-]\s*|^\s*[-*•]\s+|^\s*\[[ x]\]\s*/i, ''), 300);
const OVER = 'This goal is over. Just answer the user.';

// gemma4 was to collect something from a website, planned a Python script for it although only Websites was allowed, and spent the whole time on commands that the user had refused
const SCRIPT = /\b(?:scripts?|python|scraper|crawler|code|coder|program)\b/i, ON_SITE = /https?:\/\/(?!localhost|127\.)\S|\bweb ?sites?\b/i;
function setPlan(chat, args) {
  const g = active(chat); if (!g) return OVER;
  const done = g.steps.filter((s) => s.state === 'done'), was = new Set(done.map((s) => flat(s.text)));
  const given = list(args.steps ?? args.plan ?? args.tasks), fresh = given.map(stepText).filter(Boolean).filter((t, i, all) => !was.has(flat(t)) && all.findIndex((x) => flat(x) === flat(t)) === i);
  if (!fresh.length && left(g).length && (given.length || !Object.values(args || {}).flat().length)) return `The plan stays as it is.\n\n${planText(g)}\n\nGo on with step ${next(g) + 1}: “${one(g.steps[next(g)].text)}”. If it is finished already, call goal__step_done for it.`;
  if (!fresh.length) throw new Error(done.length && !left(g).length ? 'All steps are done already. Write the report.' : 'Give the steps in “steps”, as a list of short sentences.');
  if (done.length + fresh.length > MAX_PLAN) throw new Error(`That is too many steps: a plan can have ${MAX_PLAN}. Put some of them together.`);
  if (!g.sited && g.allow?.tools?.includes('browse') && !g.allow.shell && ON_SITE.test(g.text) && !SCRIPT.test(g.text) && fresh.some((t) => SCRIPT.test(t))) { g.sited = true;
    throw new Error('This plan was not taken. For this goal the user allowed Websites, but no commands, so a script could not run. Use the website yourself: browse__open_site opens it, browse__read_page reads it, with “pages” several pages in one go. Then write what you found into the file with the files tools. Give the steps that way.'); }
  const old = new Map(g.steps.map((s) => [flat(s.text), s]));
  g.steps = [...done, ...fresh.map((text) => old.get(flat(text)) || { text, state: 'open', ...(g.looked ? { again: true } : {}) })];
  return `${planText(g)}\n\nBegin with step ${next(g) + 1} now.`;
}
// a step that only finds something out: there a command may well end with an error, as when the tests are run to see what is wrong
const LOOKS = /\b(see|find|look|read|identify|understand|reproduce|inspect|analy[sz]e|review|investigate|determine|diagnose|current|which|what|why)\b/i;
// a step that only checks: that something was written meanwhile does not show that the check was made
// “Extract the name”, “report the result”: what was read before is thought about or told. There is nothing to look at, and being sent back for it took a small model half a minute each time
const THINKS = /^\W*(?:finally,?\s+|then\s+)?(?:extract|identify|determine|understand|note|pick|choose|decide|calculate|compute|count|sum up|report|tell|answer|summari[sz]e|explain)\b(?!.*(?:\binto\b|\.[a-z][a-z0-9]{1,4}\b))/i;
const looked = (chat, g) => chat.messages.slice(Math.max(0, chat.messages.findIndex((m) => m.id === g.msg))).some((m) => m.role === 'tool' && m.status === 'done' && !/^goal__/.test(m.name || ''));
const CHECKS = /^\s*(?:finally,?\s+|then\s+)?(?:double-?\s?check|re-?check|check|verify|validate|confirm|compare|proofread|make sure|ensure|test)\b/i;
// what it started is closed with the goal, so the report must not say that it still runs
const shut = (chat, g) => { const l = require('./programs').list(chat.id).filter((r) => r.state === 'running' && (r.goal || g.id) === g.id).map((r) => r.name); return l.length ? ` ${l.join(', ')} ${l.length > 1 ? 'are' : 'is'} closed as soon as this goal is over: do not write that ${l.length > 1 ? 'they are' : 'it is'} still running, but how the user can start ${l.length > 1 ? 'them' : 'it'}.` : ''; };
// A list that was collected from a website and written into a file: is something missing? gemma4 had all ten lines in front of it and wrote nine.
// Said once, and only when most of it is there, so that it really is this list. What is looked for stands around the line with the name, so one of these lines has to be in the file
const COUNTED = /“([^”\n]{2,80})” stands in (\d+) lines, on /, plain = (t) => flat(String(t).replace(/[’‘]/g, "'").replace(/["“”„«»*_`|#]/g, ' '));
async function dropped(chat, g) {
  if (g.lacked) return ''; const read = chat.messages.findLast((m) => m.role === 'tool' && m.status === 'done' && m.ts >= g.started && /^(?:browse__read_page|ask_helper)$/.test(m.name) && COUNTED.test(m.content || '') && /That was the last page\./.test(m.content)); if (!read) return '';
  const find = COUNTED.exec(read.content)[1], parts = find.toLowerCase().split(/\s+/), lines = read.content.slice(read.content.search(COUNTED)).split('\n').slice(1);
  const files = made(g, read.ts).filter((f) => /\.(?:xlsx|csv|tsv|docx|md|txt|html?|json)$/i.test(f)); let text = '', name = '';
  for (const f of files.reverse()) try { text = plain(require('./docs').kind(f) ? (await require('./docs').read(f)).text : require('./textfile').decode(fs.readFileSync(f))?.text || ''); name = path.basename(f); break; } catch {}
  if (!text) return ''; const hits = lines.map((l, i) => [l, i]).filter(([l]) => parts.every((x) => l.toLowerCase().includes(x)));
  const near = (i) => [i - 1, i, i + 1].map((k) => lines[k]).filter((l) => l && !/^## Page \d|^\(/.test(l)).map(plain).filter((l) => l.length > 11), away = hits.filter(([, i]) => near(i).length && !near(i).some((l) => text.includes(l.slice(0, 60))));
  if (!away.length || hits.length < 3 || away.length > hits.length / 2) return ''; g.lacked = true;
  return `On the website the app counted ${hits.length} lines with “${find}”, but ${away.length === 1 ? 'one of them is' : away.length + ' of them are'} not in ${name}:\n${away.slice(0, 8).map(([, i]) => { let k = i; while (k >= 0 && !/^## Page \d/.test(lines[k])) k--; return `- ${near(i).map((l) => one(l, 160)).join(' / ')}${k >= 0 ? ` (page ${/\d+/.exec(lines[k])[0]})` : ''}`; }).join('\n')}\nWrite ${name} again with everything in it. If it is meant to be like this, just call goal__step_done again.`;
}
async function stepDone(chat, args, ctx) {
  const g = active(chat); if (!g) return OVER;
  if (!g.steps.length) throw new Error('There is no plan yet. Call goal__set_plan first.');
  const n = Math.round(Number(String(args.step ?? '').match(/\d+/)?.[0])) || next(g) + 1, s = g.steps[n - 1];
  if (!s) throw new Error(`There is no step ${n}, the plan has ${g.steps.length}.`);
  if (s.state === 'done') return `Step ${n} was done already.\n\n${planText(g)}`;
  const to = Math.min(g.steps.length, Math.max(n, Math.round(Number(args.to)) || n)), all = g.steps.slice(n - 1, to).filter((x) => x.state !== 'done'); // one check for several in a row
  const said = one(args.result, 400), given = { file: args.file || undefined, contains: args.contains || undefined, command: args.command || undefined, page: args.page || args.url || undefined };
  if (typeof given.file === 'string' && /^\s*\[/.test(given.file)) given.file = list(given.file); if (!given.file && !given.command && !given.page && all.length === 1 && !s.broke) given.page = viewed(chat, g, s) || undefined; Object.assign(given, address(given));
  let got, own = '';
  if (given.file || given.command || given.page) got = await check(chat, given, { ...ctx, steps: all });
  else if (all.length === 1 && (own = ran(chat, g)) && (!s.broke || s.broke === one(own, 80))) got = { ok: true, says: `\`${one(own, 80)}\` ran without an error` };
  else if (s.broke) { // a command or a page said no before. That something was written since, or the model's word, does not undo it
    const last = left(g).every((x) => all.includes(x));
    if (last || (!LOOKS.test(s.text) && (s.tries || 0) < TRIES[0])) got = { ok: false, says: `“${s.broke}” did not pass before, so name a check that passes now.` };
    else if (!said) throw new Error('Say in “result” what came of this step.');
    else got = { ok: true, says: `${said} (“${s.broke}” did not pass)`, own: true };
  }
  else if (all.length === 1 && (own = named(g, s))) got = { ok: true, says: own };
  else if (all.length === 1 && (own = kept(chat, g, s))) got = { ok: true, says: own };
  else if (all.length === 1 && g.filled) got = { ok: true, says: `${g.filled} is in the table`, own: true }; // the row of a list (goallist.js) was filled in for it
  else if (all.length > 1 && (own = all.map((x) => named(g, x) || found(chat, g, x))).every(Boolean)) got = { ok: true, says: [...new Set(own.map((x, i) => (named(g, all[i]) ? x : `read: ${x}`)))].join('; '), own: true };
  else if (all.length > 1) throw new Error('Several steps at once need something that shows all of them: name a “command”, a “file” or a “page”. Otherwise call it for one step after the other.');
  else {
    const files = CHECKS.test(s.text) ? [] : made(g); // named nothing, but something was written: that can be looked at all the same
    if (files.length) { const names = files.slice(0, 3).map((f) => path.basename(f)).join(', '); got = { ok: true, says: `${names}${files.length > 3 ? ` and ${files.length - 3} more` : ''} ${files.length > 1 ? 'were' : 'was'} written` }; }
    else if (all.length === 1 && said.length > 9 && (own = found(chat, g, s))) got = { ok: true, says: `${said} (read: ${own})`, own: true };
    else if (all.length === 1 && said.length > 9 && !SENDS.test(s.text) && (own = pressed(chat, g).length && require('./browse').site(chat.id))) got = { ok: true, says: `${said} (on ${own})`, own: true };
    else if (all.length === 1 && said.length > 9 && THINKS.test(s.text) && !MAKES.test(s.text) && looked(chat, g)) got = { ok: true, says: said, own: true };
    else if (!s.asked) { s.asked = true; throw new Error('Name what shows that this step is done: “file” (one you made), “command” (one that only works if the step worked) or “page”. Only if there is really nothing to look at, such as when you found something out, call it again with what you found in “result”.'); }
    else if (!said) throw new Error('Say in “result” what came of this step.');
    else got = { ok: true, says: said, own: true }; // nobody but the model says so, and the user is shown that
  }
  if (got.ok) { const lack = await dropped(chat, g); if (lack) { s.proof = ''; throw new Error(`Step ${n} is still open. ${lack}`); } }
  let images; if (got.ok) {
    const saw = await look(chat, s, all, given, got, ctx); if (saw?.wait) { s.proof = ''; return { text: `Step ${n} is still open. ${saw.text}`, images: saw.images, shot: true }; }
    if (saw?.ok) got = { ...got, own: got.own && saw.bad, says: `${got.says.replace(/\.$/, '')}, ${got.says.includes(saw.name) ? '' : saw.name + ': '}${saw.says}` }; else if (saw) { got = saw; images = saw.images; }
  }
  if (got.ok) delete g.filled; else {
    s.tries = (s.tries || 0) + 1; s.proof = one(got.says, 300); if (given.command || given.page) s.broke = one(given.command || given.page, 80);
    const only = s.broke && LOOKS.test(s.text) && !left(g).every((x) => all.includes(x)) ? '\n\nIf this step was only to find out what is wrong, call goal__step_done again without a command, and say in “result” what you found.' : '';
    if (s.tries >= TRIES[1]) pause(chat, 'check');
    throw Object.assign(new Error(`The check did not pass, so step ${n} is still open. ${got.says}${s.tries >= TRIES[0] ? '\n\nThis is failed check number ' + s.tries + ' for this step. Try another way, change the plan, or ask the user with goal__ask_user.' : only || '\n\nPut it right, then call goal__step_done again.'}`), { images });
  }
  // Whoever reads two files, writes the third and ticks off only that: the app saw the reading too. gemma4 needed two minutes to go back for such steps. Only where the step names the file
  const also = g.steps.slice(0, n - 1).filter((x) => x.state !== 'done' && !x.broke && !x.again && /[\w-]+\.[a-z][a-z0-9]{1,4}\b/i.test(x.text)).map((x) => [x, found(chat, g, x)]).filter(([, f]) => f); for (const [x, f] of also) Object.assign(x, { state: 'done', proof: `Read: ${f}`, checked: false, ts: Date.now() });
  for (const x of all) { Object.assign(x, { state: 'done', proof: one(got.says, 300), checked: !got.own, ts: Date.now() }); delete x.asked; delete x.tries; delete x.broke; delete x.look; if (said && !got.own) x.said = said; }
  Object.assign(g, { mark: Date.now(), calls: 0, resumes: 0 });
  return `${all.length > 1 ? `Steps ${n} to ${to} are` : `Step ${n} is`} done${got.own ? ' (not checked by the app)' : `: ${got.says}`}.${also.length ? ` So ${also.length > 1 ? 'are' : 'is'} step ${also.map(([x]) => g.steps.indexOf(x) + 1).join(' and ')}: the app saw what was read.` : ''}\n\n${planText(g)}\n\n${next(g) < 0 ? 'All steps are done. Now answer the user with a short report: what is there now, where it is, and what could not be checked.' + shut(chat, g) : `Go on with step ${next(g) + 1} now.${require('./routines').next(chat)}`}`;
}
function askUser(chat, args) {
  const g = active(chat); if (!g) return OVER;
  const q = String(args.question || args.text || '').trim(); if (!q) throw new Error('Say in “question” what you need to know.'); const own = require('./browse').secret(chat.id, q); if (own) throw new Error(own);
  if (g.answers && !g.urged) { g.urged = true; return 'Not asked yet: the user answered your questions before the start and is away now. If you can decide it yourself, do that, and name it in your report. Only if nothing at all can be done without the answer, call goal__ask_user again.'; }
  halt(chat, 'waiting', 'ask', { ask: one(q, 400) });
  return { text: 'The user was asked. The work goes on when they answer.', says: q };
}
const TOOLS = [
  { name: 'set_plan', run: (a, { chat }) => setPlan(chat, a), description: 'Write the plan for the goal: the steps in order. Call it once before you begin, and again only if the plan has to change. Steps that are done stay in it, so then give only the ones that are left.',
    parameters: { type: 'object', properties: { steps: { type: 'array', items: { type: 'string' }, description: 'The steps in order, each one short sentence that says what will be there when it is finished' } }, required: ['steps'] } },
  { name: 'step_done', run: (a, ctx) => stepDone(ctx.chat, a, ctx), description: 'Say that a step of the plan is finished, and name what shows it. The app checks it and answers whether the step counts as done.',
    parameters: { type: 'object', properties: { step: { type: 'integer', description: 'Its number in the plan' }, to: { type: 'integer', description: 'Only if the same check shows several steps in a row: the number of the last one' }, result: { type: 'string', description: 'What came of it, in one sentence' }, file: { type: 'string', description: 'A file or folder that has to be there now' }, contains: { type: 'string', description: 'A few words that have to be in that file, on that page or in what the command prints' }, command: { type: 'string', description: 'A command that ends without an error only if the step worked, such as a test' }, page: { type: 'string', description: 'A page that has to open: its address, or its file in the folder' } }, required: ['step', 'result'] } },
  { name: 'ask_user', run: (a, { chat }) => askUser(chat, a), description: 'Ask the user something you cannot go on without. The work stops until they answer.',
    parameters: { type: 'object', properties: { question: { type: 'string' } }, required: ['question'] } },
];
// for the list of tools of this chat. They stay in it when the goal is over, because a changed list means reading the whole chat again
const tools = (chat) => [...TOOLS, require('./goallist').tool(chat)].filter(Boolean).map((t) => ({ def: { name: 'goal__' + t.name, description: t.description, parameters: t.parameters }, entry: { connectorId: 'goal', connectorName: 'Goal', tool: t.name, risk: 'read', approval: 'auto', run: t.run } }));

// for the lists of chats
const brief = (g) => (g ? { state: g.state, done: g.steps.length - left(g).length, of: g.steps.length, ...(g.auto ? { auto: g.auto.of, why: g.why } : {}) } : undefined);

// for the screen with all goals (autogoals.js, renderer/goalboard.js)
const sum = (g) => { const at = next(g), s = g.steps[at]; return { state: g.state, why: g.why || '', ask: one(g.ask), error: one(g.error), text: one(g.text), done: g.steps.length - left(g).length, of: g.steps.length, at, now: s ? one(s.text, 200) : '', proof: s?.tries ? one(s.proof, 200) : '', unchecked: g.steps.some((x) => x.state === 'done' && !x.checked), lacks: g.state === 'done' ? wants.missing(g).length : 0, perMin: g.perMin, limitMin: g.limitMin, spentMs: g.spentMs, retryAt: g.retryAt || 0, from: g.auto?.from || '', changed: !!g.turns?.length && !g.undone }; };

module.exports = { sum, title, unring, start, active, pause, halt, more, resume, reset, stale, failed, permits, needs, note, ending, finished, sendBack, claims, aside, tick, circles, ring, act, shorter, overthought, worked, tools, allowance, brief, planText, outward, drives, within, RULES, ALONE, AWAY, MINUTES, _check: check };
