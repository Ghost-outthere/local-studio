// A finished goal, kept with the way it was reached: its plan, the calls that worked and with what, the scripts it wrote. The next time
// the app sets this plan itself, and the model gets the calls of each step instead of looking for its own way. The words of the request
// can be others than last time; then they are what counts, and the calls are the example.
// Only the user makes one, out of a goal that is done. A recipe (recipes.js) is advice for similar jobs, a routine is the job itself.
//   { id, name, text, steps: [text], calls: [{ step, tool, args, out }], files: [{ name, step, text }], points, answers, allow, minutes, model, folder, took, ts, used, last }
'use strict';
const path = require('path');
const store = require('./store'), recipes = require('./recipes');

const MOST = 60, CALLS = 60, SCRIPT = 9000; // routines, calls of one, characters of a script that is kept
const FILE = () => store.p('routines.json');
const list = () => { const l = store.readJSON(FILE(), []); return Array.isArray(l) ? l.filter((r) => r?.id && r.text) : []; };
const put = (l) => { store.writeJSON(FILE(), l); return l; };
const one = (s, n = 200) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s; };
const J = JSON.stringify, CODE = /\.(?:py|m?js|cjs|ts|ps1|sh|bat|cmd|sql|rb|r|vbs|ahk)$/i;
const SECRET = recipes.SECRET;

// ---------- out of a goal that is done ----------
// Long words are the result itself (a report, a table) and are made anew. A script is the way there, so it is kept whole
const LONG = 500, short = (v) => (typeof v === 'string' ? (v.length > LONG ? `${v.slice(0, 200).trimEnd()}… (${v.length} characters)` : v) : Array.isArray(v) ? v.slice(0, 40).map(short) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).slice(0, 30).map(([k, x]) => [k, short(x)])) : v);
// absolute paths inside the folder of the goal are written as they are called in there: the next one may work somewhere else
const near = (v, dir) => { if (!dir) return v; const slashes = dir.replace(/\\/g, '/'); const f = (s) => [dir + '\\', slashes + '/', dir.replace(/\\/g, '\\\\') + '\\\\', dir, slashes].reduce((t, p, i) => t.split(p).join(i < 3 ? '' : '.'), s); return typeof v === 'string' ? f(v) : Array.isArray(v) ? v.map((x) => near(x, dir)) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, near(x, dir)])) : v; };
const target = (a) => { const p = a?.path ?? a?.file ?? a?.file_path; return typeof p === 'string' ? path.basename(p.replace(/\\/g, '/')).toLowerCase() : ''; };
function of(chat) {
  const g = chat?.goal; if (!g || g.state !== 'done') throw new Error('Only a goal that is done can be kept as a routine.');
  const from = chat.messages.findIndex((m) => m.id === g.msg), own = g.steps.filter((s) => !s.again); if (from < 0 || !own.length) throw new Error('The beginning of this goal is not in the chat any more.');
  const res = new Map(chat.messages.slice(from).filter((m) => m.role === 'tool').map((m) => [m.callId, m])), all = [];
  for (const m of chat.messages.slice(from)) for (const c of m.tool_calls || []) {
    const r = res.get(c.id), name = String(c.name || ''); if (!r || r.status !== 'done' || /^(?:goal__|ask_helper|load_skill)/.test(name)) continue; const args = near(c.args || {}, chat.project);
    if (SECRET.test(J(args))) continue; // a key or a password stays out of it
    // which step it was for: the first one that was ticked off after it
    let step = own.findIndex((s) => (s.ts || 0) >= (r.ts || m.ts || 0)); if (step < 0) step = own.length - 1; all.push({ step, tool: name, args, out: one(r.content, 160), key: name + J(args), does: /write|save|edit|make|create|append/i.test(name) ? target(args) : '' });
  }
  // the same thing twice is said once, and of several versions of a file only the last one counts
  const calls = all.filter((c, i) => !all.slice(0, i).some((x) => x.key === c.key) && !(c.does && all.slice(i + 1).some((x) => x.does === c.does && x.tool === c.tool && /write|save|make|create/i.test(x.tool)))), files = [];
  for (const c of calls) for (const k of ['content', 'text', 'code']) if (typeof c.args[k] === 'string' && CODE.test(c.does)) { if (c.args[k].length <= SCRIPT && files.length < 6) { files.push({ name: c.does, step: c.step, text: c.args[k] }); c.args = { ...c.args, [k]: '(the script below)' }; } }
  const kept = calls.length > CALLS ? [...calls.slice(0, CALLS - 10), ...calls.slice(-10)] : calls;
  return { name: one(require('./goals').title(g.text).replace(/…$/, ''), 60), text: g.text, steps: own.map((s) => one(s.text, 300)), calls: kept.map(({ step, tool, args, out }) => ({ step, tool, args: short(args), out })), files,
    points: (g.points || []).map((p) => p.text), answers: g.answers || [], allow: g.allow, minutes: g.perMin, model: chat.auto ? 'auto' : chat.model, folder: chat.project || '', took: Math.max(1, Math.round(g.spentMs / 60000)) };
}
// change: what the user wrote in the window. id: that one is replaced by this better run
function keep(chat, change = {}, id) {
  const l = list(), was = id && l.find((r) => r.id === id), it = { ...of(chat), ...(was ? { name: was.name } : {}) };
  const got = tidy({ ...it, ...pick(change), id: was ? was.id : store.uid(), ts: Date.now(), used: was?.used || 0, last: was?.last || 0 });
  if (!was && l.length >= MOST) throw new Error(`${MOST} are kept already. Delete some that are not needed any more.`);
  put(was ? l.map((r) => (r.id === was.id ? got : r)) : [got, ...l]); chat.goal.kept = { id: got.id, name: got.name }; return got;
}
const pick = (c) => Object.fromEntries(['name', 'text', 'steps'].filter((k) => c[k] !== undefined).map((k) => [k, c[k]]));
function tidy(r) {
  const steps = (Array.isArray(r.steps) ? r.steps : String(r.steps || '').split(/\r?\n/)).map((s) => one(String(s).replace(/^\s*(?:[-*•]|\d+[.)])\s+/, ''), 300)).filter(Boolean).slice(0, 20), out = { ...r, name: one(r.name, 60), text: String(r.text || '').trim().slice(0, 20000), steps };
  if (!out.name) throw new Error('Give it a name.'); if (out.text.length < 3) throw new Error('Say what is to be reached.'); if (!steps.length) throw new Error('It needs at least one step.');
  return out;
}
function change({ id, ...c }) {
  const l = list(), was = l.find((r) => r.id === id); if (!was) throw new Error('That routine is not there any more.'); const got = tidy({ ...was, ...pick(c) });
  if (J(got.steps) !== J(was.steps)) { const at = (s) => got.steps.findIndex((x) => x.toLowerCase() === s.toLowerCase()), to = was.steps.map((s, i) => (at(s) >= 0 ? at(s) : got.steps.length === was.steps.length ? i : -1)); got.calls = was.calls.map((x) => ({ ...x, step: to[x.step] ?? -1 })).filter((x) => x.step >= 0); got.files = was.files.map((x) => ({ ...x, step: to[x.step] ?? -1 })).filter((x) => x.step >= 0); }
  if (got.text !== was.text) { got.points = []; got.answers = []; } // they belonged to the other words
  put(l.map((r) => (r.id === id ? got : r))); return got;
}
const remove = (id) => { put(list().filter((r) => r.id !== id)); return true; };
const get = (id) => list().find((r) => r.id === id);
// the one that fits the words, or nothing
function match(text) { const got = list().map((r) => ({ r, s: flat(r.text) === flat(text) ? 9 : recipes._like(text, { name: r.name, use: '', goal: r.text }) })).filter((x) => x.s >= 0.5).sort((a, b) => b.s - a.s)[0]; return got ? { ...brief(got.r), same: got.s === 9 } : null; }
const flat = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
const brief = (r) => ({ id: r.id, name: r.name, text: r.text, steps: r.steps, calls: r.calls.length, minutes: r.minutes, took: r.took, model: r.model, folder: r.folder, allow: r.allow, used: r.used || 0, last: r.last || 0 });

// ---------- a goal that follows one ----------
// Sets the plan, and what the goal gets to read of it. Returns what goes with the message of the request
// own: the way itself, when it is none of those the user kept (goallist.js)
function begin(chat, id, own) {
  const r = own || get(id), g = chat.goal; if (!r) throw new Error('That routine is not there any more.');
  g.routine = { id: r.id || '', name: r.name }; g.steps = r.steps.map((text) => ({ text, state: 'open' })); g.tell = false; const same = flat(r.text) === flat(g.text);
  if (same && !g.points && r.points?.length) g.points = r.points.map((text) => ({ text, is: '', why: '' })); if (same && !g.answers && r.answers?.length) g.answers = r.answers;
  if (!own) put(list().map((x) => (x.id === id ? { ...x, used: (x.used || 0) + 1, last: Date.now() } : x)));
  return { id: r.id || '', name: r.name, steps: r.steps, was: same ? '' : one(r.text, 1500), calls: r.calls, files: r.files };
}
// the same way for another item of a list: what stood in the row of the first one is replaced. pairs: [[from, to]]
function swap(r, pairs) {
  const l = pairs.filter(([a]) => a).sort((a, b) => b[0].length - a[0].length), re = l.length && new RegExp(l.map(([a]) => a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'gi'), to = new Map(l.map(([a, b]) => [a.toLowerCase(), b])); if (!re) return r;
  const f = (v) => (typeof v === 'string' ? v.replace(re, (m) => { const b = to.get(m.toLowerCase()); return m === m.toLowerCase() && m !== m.toUpperCase() && l.every(([a]) => a !== m) ? b.toLowerCase() : b; }) : Array.isArray(v) ? v.map(f) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, f(x)])) : v);
  return { ...r, steps: r.steps.map(f), calls: r.calls.map((c) => ({ ...c, args: f(c.args) })), files: r.files.map((x) => ({ ...x, name: f(x.name), text: f(x.text) })) };
}
const say = (c, n) => `- ${c.tool} ${cut(J(c.args), n)}${c.out ? ` → ${c.out}` : ''}`, cut = (s, n) => (s.length > n ? s.slice(0, n) + '…' : s);
// below the request, from the first word on
function told(r) {
  if (!r?.steps?.length) return '';
  return `\n\n(Note from A. I. Studio: this is the routine “${r.name}”. It worked before, so the plan is set already and goal__set_plan is not needed:\n${r.steps.map((s, i) => `${i + 1}. ${s}\n${r.calls.filter((c) => c.step === i).slice(0, 14).map((c) => '   ' + say(c, 420)).join('\n')}`.trimEnd()).join('\n')}${r.was ? `\nThose calls are from last time, when it was asked for: “${r.was}”. Where the request above names something else, use that instead.` : ''}\nBegin with step 1 and make these calls in this order. What came of a call is new each time, so work with what you get now. Files of the same names may lie in the folder from last time: unless the request says otherwise they are made anew, write_file with mode “replace”. Only where something does not work any more, find another way for that step. When a step is finished, call goal__step_done.${r.files?.length ? `\nThe scripts from last time, use them again as they are if they still fit:\n${r.files.map((f) => `--- ${f.name}\n${f.text}`).join('\n')}\n---` : ''})`;
}
// what goes with the answer that a step is done: how the next one was done last time
function next(chat) {
  const g = chat?.goal, r = g?.routine && chat.messages.find((m) => m.id === g.msg)?.routine; if (!r) return ''; const at = g.steps.findIndex((s) => s.state !== 'done'), n = at < 0 ? -1 : r.steps.findIndex((s) => s === g.steps[at].text); if (n < 0) return '';
  const l = r.calls.filter((c) => c.step === n).slice(0, 14); return l.length ? `\nLast time this step was done with:\n${l.map((c) => say(c, 700)).join('\n')}` : '';
}

// for the backup. What comes back out of one is only taken when it looks like a routine, and never over one that is there
const pack = () => list();
function unpack(l) { const had = list(), names = new Set(had.map((r) => r.name.toLowerCase())), add = (Array.isArray(l) ? l : []).filter((r) => r?.name && !names.has(String(r.name).toLowerCase())).map((r) => { try { return tidy({ ...r, id: store.uid(), calls: (Array.isArray(r.calls) ? r.calls : []).filter((c) => c?.tool).slice(0, CALLS), files: (Array.isArray(r.files) ? r.files : []).slice(0, 6), points: r.points || [], answers: r.answers || [], allow: require('./goals').allowance(r.allow) }); } catch { return null; } }).filter(Boolean); if (add.length) put([...had, ...add].slice(0, MOST)); }

module.exports = { pack, unpack, list: () => list().map(brief), get, of, keep, change, remove, match, begin, swap, told, next, brief, _near: near };
