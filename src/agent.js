// One "turn" of a chat: stream the model, run tool calls (with approval), loop until a final answer.
const path = require('path'), crypto = require('crypto');
const store = require('./store');
const ollama = require('./ollama');
const tools = require('./tools');
const rag = require('./rag');
const backends = require('./backends');
const audit = require('./audit');
const gpu = require('./gpu');
const shellpolicy = require('./shellpolicy');
const notes = require('./notes');
const automodel = require('./automodel');
const { namesConnector, wantsConnector, asksPlace } = require('./named');
const { claims: toolClaims } = require('./claims');
const album = require('./album');
const goals = require('./goals'), changes = require('./changes'), helpers = require('./helpers'), recipes = require('./recipes'), wants = require('./wants');

// How many times a model may use tools in one reply. A task that runs by itself gets fewer, as nobody watches it. A reply that only
// repeats itself, or that a background GPU job waits for, also ends after the first few. Each time the chat says why (see pausedText in util.js).
// A reply that works on a goal goes on as long as the user has set (see goals.js), the number is only a last brake.
const MAX_STEPS = 50, FEW_STEPS = 10, GOAL_STEPS = 3000;
const estTokens = (s) => Math.ceil((s || '').length / 3.4);

// A model keeps what it has read of a chat, and the next step costs it only what is new. But it goes on from there only up to
// the first difference: one changed word at the top, and the whole chat is read again. In a long Colibri chat that took over
// a minute before every single step (measured: 14 s instead of 0.3 s for 9,000 tokens), because the time of day up there had
// moved on. So the top stays as it is: the clock is set again after an hour or on a new day. A question that needs the time
// gets it too. In a long Colibri chat the time stands beside the question instead, so that not even this one reads everything
// again. Other models read quickly, and with two times in the chat gemma4 took the wrong one a quarter of the time.
const ASKS_TIME = /\b(time is it|what(?:’|')?s? (?:is )?the (?:exact |current )?time|current time|time (?:right )?now|time ?stamp|remind me|how (?:long|many (?:hours?|minutes?|mins?|seconds?))\b.{0,60}?\b(?:until|till|til|before|left|since|ago)|(?:in|within) (?:an?|one|two|three|a few|half an?|\d+) ?(?:hours?|hrs?|h|minutes?|mins?)|(?:hours?|minutes?|mins?) from now|(?:until|till|by) \d{1,2} ?(?:am|pm|:\d\d)|too (?:late|early)|still open|wie sp(?:ä|ae)t|uhrzeit|qu(?:é|e) hora|quelle heure|che ora|que horas)\b|^(?:and |what about )*now\W*$/i;
const quietMs = () => Number(process.env.LS_TEST && process.env.LS_QUIET) || 40e3; // this long without a word before the user is told that it is still at work
const LONG_CHAT = 5000, isLong = (chat) => (chat.messages.findLast((m) => m.stats)?.stats.promptTokens || 0) > LONG_CHAT; // tokens
function setClock(chat, now = Date.now()) {
  const was = chat.clock || 0, asked = [...chat.messages].reverse().find((m) => m.role === 'user') || {};
  delete asked.at; // asked again, or edited
  if (now >= was && now - was < 3600e3 && new Date(now).toDateString() === new Date(was).toDateString()) {
    if (now - was < 60e3 || !ASKS_TIME.test(asked.content || '')) return false;
    if (backends.owns(chat.model) && isLong(chat)) { asked.at = now; return false; }
  }
  chat.clock = now; return true;
}
const hour = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(/\s/g, ' ');
// “5:31 PM” and not “17:31:05”: with that gemma4 knew how long it is until 6 PM five times of five, before not once
function clockText(t) {
  const d = new Date(t), [, offset, zone] = d.toString().match(/(GMT[+-]\d+)(?: \((.*)\))?/) || [];
  return `${d.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}, ${hour(t)} (${[zone, offset].filter(Boolean).join(', ')})`;
}

// proj: what the model is told about the project folder; it stays the same too (see tools.projectContext)
function systemPrompt(chat, settings, reg, canTools, sources, proj) {
  const parts = [];
  if (settings.systemPrompt) parts.push(settings.systemPrompt);
  if (chat.system) parts.push(chat.system);
  const mem = notes.memory.prompt();
  if (mem) parts.push(mem);
  if (proj) parts.push(proj);
  parts.push(`Current date and time: ${clockText(chat.clock || Date.now())}.`);
  const last = [...chat.messages].reverse().find((m) => m.role === 'user');
  const forced = new Set(last?.skills || []);
  const all = reg.skills || [];
  const inline = all.filter((s) => forced.has(s.name));
  if (canTools) {
    const rest = all.filter((s) => !forced.has(s.name));
    if (rest.length) {
      parts.push('You have skills — specialised instructions you can load with the load_skill tool when a task matches one:\n' +
        rest.slice(0, 60).map((s) => `- ${s.name}: ${s.description}`.slice(0, 240)).join('\n'));
    }
  }
  if (sources?.length) {
    parts.push('The user attached documents. Excerpts most relevant to their latest message are below. Answer from them directly and cite them like [1]; do not use web or other tools for what the excerpts already answer. If the answer is not in the excerpts, say so instead of guessing.' + '\n\n' +
      sources.map((s, i) => `[${i + 1}] ${s.name}\n${s.text}`).join('\n\n---\n\n'));
  }
  if (canTools && chat.goal) parts.push(goals.RULES + (chat.goal.auto ? goals.ALONE : chat.goal.answers ? goals.AWAY : ''));
  if (canTools && settings.gpuHandoff !== false && (reg.defs || []).some((d) => /run_gpu_job|start_gpu_job|generate_(image|video)/.test(d.function?.name || d.name || ''))) {
    parts.push(backends.owns(chat.model)
      ? 'The graphics card is shared between you (Colibri) and ComfyUI, and they cannot both fit in its memory. A. I. Studio switches them for you: when you call run_gpu_job, generate_image or generate_video it unloads you, runs the job on ComfyUI, closes ComfyUI, and reloads you before your next step (a minute or two). So never refuse a ComfyUI job because of memory, and never try to stop or start Colibri or ComfyUI yourself. Each switch costs time, so do the whole batch (every picture or clip of an episode) in one run_gpu_job command. For a batch that will take many minutes, use start_gpu_job instead: it returns at once, the job starts when your reply is over, and the user is told when it finishes.'
      : 'ComfyUI and the language models share this PC\'s graphics card. A. I. Studio frees the memory for you when you call run_gpu_job, generate_image or generate_video, so never refuse a ComfyUI job because of memory. Do the whole batch in one run_gpu_job command.');
  }
  if (canTools && (reg.defs || []).some((d) => /generate_(image|video)/.test(d.function?.name || d.name || ''))) { const c = require('./characters').hint(); if (c) parts.push(c); } else {
    parts.push('You cannot make pictures or videos in this chat. Never say or imply that you made one. If the user wants one, tell them to type /image or /video followed by a description, or to pick a video model from the model menu. Wan 2.2 and LTX are video models picked from that menu; /image and /video take only a description, never a model name.');
  }
  for (const s of inline) parts.push(`# Skill: ${s.name}\n${tools.clip(s.body, 12000)}`);
  return parts.join('\n\n');
}

// Commands are kept from what comes from the phone, unless the user has allowed them there. Not told so, qwen4 “verified” with its Coder that there is no shell on this
// PC and asked for one to be installed, in a chat that had run commands the night before. It stays with the message, so that what was read before stays the same
const NO_SHELL = '\n\n(Note from A. I. Studio: this came from the user’s phone, and commands are switched off for the phone. So neither you nor your helpers have the Shell connector for this message, and there is no need to try. It is there on the PC, and nothing has to be installed. If commands are needed, do what goes without them and tell the user their two ways: write the same in this chat on the PC, or switch on “Let the phone run Shell commands” there, under Settings → Phone access.)';
// Attached files are shown to the model as fenced blocks after the user's own words.
// tools: some are offered. Then many models would look on the disk for a file that is right there, or have a picture they can see described by another model, so they are told
function userText(m, tools = false) {
  const ok = (m.files || []).filter((f) => f.text);
  const had = (m.brief ? wants.told(m.brief) : '') + (m.routine ? require('./routines').told(m.routine) : '') + (m.recipe ? require('./recipes').told(m.recipe) : ''); // what was settled before the start (wants.js), the way it was done before (routines.js), and what helped with similar goals (recipes.js)
  const barred = m.noShell ? NO_SHELL : '';
  if (!ok.length) return (m.content || '') + had + barred;
  const blocks = ok.map((f) => `--- File: ${f.name}${f.truncated ? ' (truncated)' : ''} ---\n${f.text}\n--- End of ${f.name} ---${f.sums || ''}`).join('\n\n');
  return (m.content ? m.content + '\n\n' : 'The user attached these files:\n\n') + (tools ? '(Note from A. I. Studio: the text of the attached files follows. No tool is needed to read them.)\n\n' : '') + blocks + had + barred;
}

// Older versions described past pictures to models as this line, and some models copied it instead of making anything.
const FAKE_IMAGE = /^\s*\[Generated an (image|video) from the prompt:/i;

// A reply that only looks like it did something: a tool call or an "image made" line written as plain text.
function fakeAction(text) {
  const plain = String(text || '').replace(/```[\s\S]*?(```|$)/g, '').replace(/`[^`\n]*`/g, '');
  if (FAKE_IMAGE.test(plain)) return 'No picture or video was made: the model only wrote that it had. Type /image or /video followed by a description, or pick a video model from the model menu.';
  if (/<tool_call>\s*(<function=|\{)|<function=[\w.-]+>/.test(plain)) return 'Nothing was run: the model wrote a tool request as plain text. Check the tool is switched on under Connectors, then ask again.';
  return '';
}

// The file that a call would have emptied (see tools.js) and that is still as it was: gemma4 often says “I have written it” all the same.
// instead: another file was saved after that, so the model may have chosen that one on purpose
function unsaved(chat) {
  const since = chat.messages.slice(chat.messages.findLastIndex((m) => m.role === 'user') + 1), base = (p) => String(p || '').split(/[\\/]/).pop().toLowerCase(); let name = '', instead = false;
  for (const m of since) {
    if (m.role !== 'tool' || !/(?:write|edit)_file$/.test(m.name)) continue;
    const kept = tools.KEPT.exec(m.content)?.[1]; if (kept) { name = kept; instead = false; continue; }
    if (!name || m.status === 'error') continue;
    if (m.status === 'done' && base(since.flatMap((x) => x.tool_calls || []).find((c) => c.id === m.callId)?.args?.path) !== name.toLowerCase()) instead = true; else name = '';
  }
  return name ? { name, instead } : null;
}
// Ends with a question about the task; “Is there anything else?” is none
// “You have one new email from Ann. I'll read it for you.” and then nothing: gemma4 said what it would do next and ended there. Only
// what it would do right now with a tool counts, in the last sentence, and no offer (“if you like”, “once you have…”)
const SOON = /^(?:[*_>\s]*)(?:(?:ok(?:ay)?|sure|great|alright|all right|so|now|next|first|then)\b[,.!:]?\s+)?(?:now\s+)?(?:i['’]ll|i will|i['’]m going to|i am going to|let me|let['’]s)\s+(?:(?:now|first|just|quickly|also|then|go ahead and|go and)\s+)*(?:(read|open|check|look|search|fetch|find|get|list|load|pull|retrieve|scan|review|run|take a (?:closer )?look)|call|use|write|save|create|add|edit|send|draft|put|update|try)\b/i, NOT_YET = /\b(?:if|once|when|whenever|after|as soon as|until|unless|next time|later|tomorrow|from now on|let me know|tell me|would you|do you want|for example|e\.g\.)\b/i;
function announces(text, used) {
  const all = String(text || '').trim(), last = all.split(/\n+/).at(-1).split(/(?<=[.!?:…])\s+/).at(-1).trim(); // in a story or a long text somebody else may be speaking
  const m = last.length < 220 && !/[?"”]$/.test(last) && !NOT_YET.test(last) && SOON.exec(last); return !!m && (used > 0 || (!!m[1] && all.length < 300)); // “I'll use metric units” promises nothing
}
const asksBack = (text) => /\?\s*$/.test(String(text || '').trimEnd().replace(/[^.!?\n]*\b(?:(?:any|some)thing else|any (?:other|further|more)|further)\b[^.!?\n]*\?$/i, ''));

// About one time in 25 Colibri told what is in a file of the user's without opening it, whatever its instructions said. So the app says it,
// unless the model could know: from a tool or a file earlier in the chat, a project (its files are listed for the model) or a library
function unopened(chat, reg, text) {
  const q = chat.messages.findLast((m) => m.role === 'user'); if (!q || q.images?.length || chat.project || chat.library?.length || /\?\s*$/.test(text) || chat.messages.some((m) => m.role === 'tool' || m.files?.length)) return '';
  return Object.values(reg.byName || {}).some((t) => t.connectorId === 'files') && asksPlace(q.content) ? 'Nothing was opened for this answer: the model did not look into your files, so it may be made up. Ask again.' : '';
}

// Only PNG and JPEG can be read. A picture saved earlier in another format would fail every later message in that chat.
const readable = (b64) => /^(iVBORw0KGgo|\/9j\/)/.test(b64);

// gemma4 now and then writes one of its own marks, such as <|tool_response>, and nothing else: that is no answer. While the text so
// far can still become only that, it is not shown
const MARKS = '(?:(?:<\\|[a-z_]+\\|?>|<[a-z_]+\\|>)\\s*)', ONLY_MARKS = new RegExp(`^\\s*${MARKS}+$`, 'i'), MAYBE_MARK = new RegExp(`^\\s*${MARKS}*(?:<\\|?[a-z_]*\\|?)?$`, 'i');

const RECENT_TOOLS = 6, OLD_KEEP = 2500, THOUGHTS = 3000;
const toolCap = () => Math.max(2000, Math.min(100000, Number(store.getSettings().toolResultCap) || 12000));
// blind: known not to see pictures. Sending it one, even from long ago, makes Ollama refuse the whole question.
// made: the picture made in this chat that the newest message is about, as { data, kind, own }, for a model that can see it (own: see automodel.js)
async function madePicture(chat) {
  const s = automodel.shown(chat); if (!s) return null;
  try {
    const { nativeImage } = require('electron'), gallery = require('./gallery'), n = gallery.plain(s.file);
    if (s.kind === 'video') { const b = await require('./clips').poster(n, 480); return b ? { kind: 'video', data: [b.toString('base64')], own: s.own } : null; }
    // four versions made together are all shown, smaller, so “the second one” means something
    const data = [], most = s.files.length > 1 ? 640 : 1024;
    for (const f of s.files.slice(0, 4)) {
      let img = nativeImage.createFromPath(path.join(gallery.dir(), gallery.plain(f))); if (img.isEmpty()) continue;
      const { width: w, height: h } = img.getSize(); if (Math.max(w, h) > most) img = img.resize({ ...(w >= h ? { width: most } : { height: most }), quality: 'good' });
      data.push(img.toJPEG(88).toString('base64'));
    }
    return data.length ? { kind: 'image', data, own: s.own, files: s.files } : null;
  } catch { return null; }
}
const WHICH = (own) => (own ? 'this chat is working on' : 'that was made above');
// away: the messages whose pictures are put away (see album.js). The one that was made goes along with the question only for the first steps
// about: what this model says about its tools, set right (see claims.js)
function toWire(chat, canSee = true, blind = false, made = null, tools = false, away = null, draws = false, about = null, hands = true) { // hands: this model gets its earlier thoughts back when they are sent with its message (see takesThoughts)
  const out = [];
  let note = '', amiss = '';
  // App notes travel with the user's side of the conversation, so a model never sees them as something it wrote.
  const flush = () => {
    if (!note) return;
    const prev = out[out.length - 1];
    if (prev?.role === 'user') prev.content += '\n\n' + note;
    else out.push({ role: 'user', content: note });
    note = '';
  };
  let frames = [], picNote = false, atTool = false; // atTool: the model has taken the one that was made out again
  // Old tool results are shortened once room is needed, up to the one named in chat.short; not bit by bit, see setClock. Old pictures are dropped.
  const toolMsgs = chat.messages.filter((x) => x.role === 'tool'), upTo = chat.short ? toolMsgs.findIndex((x) => x.id === chat.short) + 1 : 0;
  // Work on a goal, and a helper's: what the model thought before a step goes back to it, or it would think all of it through again at
  // each step. The engines expect that; for Colibri it is also what it has read already. It goes with the tool results that are shortened
  const pos = (id) => (id ? chat.messages.findIndex((x) => x.id === id) : -1), thoughts = chat.goal || chat.from ? Math.max(pos(chat.goal?.msg), pos(chat.short)) : Infinity; let before = '';
  const old = new Set(toolMsgs.slice(0, upTo)), faded = new Set(toolMsgs.slice(0, Math.max(0, toolMsgs.length - RECENT_TOOLS)));
  const from = (o, m) => Object.defineProperty(o, 'of', { value: m.id, configurable: true }); // which message it came from; not sent
  const showFrames = () => {
    if (frames.length) out.push({ role: 'user', content: picNote === 'shot' ? '(Note from A. I. Studio: these are the pictures of the page the tool just opened: first as on a wide screen, then as on a phone. A long page is cut off at the bottom.)' : picNote ? (frames.length > 1 ? '(Note from A. I. Studio: these are the pictures the tool just opened, in order.)' : '(Note from A. I. Studio: this is the picture the tool just opened.)') : '(Note from A. I. Studio: these are the still frames from the video the tool just fetched, in order.)', images: frames });
    frames = []; picNote = false;
  };
  for (const [i, m] of chat.messages.entries()) {
    if (m.role !== 'tool') showFrames();
    if (m.role === 'user') {
      const hid = blind ? null : away?.get(m.id), all = hid ? [] : away ? album.shownBy(chat, m) : m.images || [], images = blind ? [] : all.filter(readable);
      const many = images.length > 1, it = many ? 'them' : 'it', look = tools && canSee && images.length ? `\n\n(Note from A. I. Studio: you can see the ${many ? 'pictures that are' : 'picture that is'} attached here. No tool is needed to look at ${it} or to describe ${it}.)` : ''; // measured with gemma4: no needless tool call in 96 questions, 44 without these notes
      const content = userText(m, tools) + (m.at > (chat.clock || 0) ? `\n\n(Time of this message: ${hour(m.at)})` : '') + (hid ? album.notes.away(hid) : away && m.look ? album.notes.back(chat, m) : '') + look + (m.away && away ? album.notes.remind(m.away) : '') + (blind && all.length ? '\n\n(Note from A. I. Studio: a picture was attached here, but this model cannot see pictures.)' : images.length < all.length ? '\n\n(Note from A. I. Studio: a picture attached here was in a format that cannot be read. To use it, attach it again.)' : '') + (m.undid ? '\n\n' + changes.undidNote(m.undid) : '') + (amiss && '\n\n' + amiss); amiss = '';
      const prev = out[out.length - 1];
      if (prev?.role === 'user' && prev.appNote) {
        prev.content += '\n\n' + content;
        if (images.length) prev.images = [...(prev.images || []), ...images];
        delete prev.appNote; from(prev, m);
      } else out.push(from({ role: 'user', content, ...(images.length ? { images } : {}) }, m));
    } else if (m.role === 'assistant') {
      if (m.gen?.length && !m.content && !m.tool_calls?.length) {
        const kind = m.gen[0].kind === 'video' ? 'video' : 'picture';
        note = `(Note from A. I. Studio: its ${kind} generator, not you, made ${m.gen.length > 1 ? m.gen.length + ' versions of a ' + kind : 'a ' + kind} for the request above and showed ${m.gen.length > 1 ? 'them' : 'it'} to the user.${draws && kind === 'picture' ? ' If the user wants it changed or turned into a video, call generate_image or generate_video with from_picture: true.' : ''})`;
        flush();
        if (out.length) out[out.length - 1].appNote = true;
        continue;
      }
      let content = m.content || '';
      if (FAKE_IMAGE.test(content)) content = 'I did not actually make a picture or video there.';
      const o = { role: 'assistant', content };
      if (m.tool_calls?.length) o.tool_calls = m.tool_calls.map((t) => ({ function: { name: t.name, arguments: t.args || {} } }));
      before = ''; if (m.thinking && i > thoughts) { if (hands) o.thinking = m.thinking; else if (o.tool_calls) before = m.thinking.trim(); }
      if (o.content || o.tool_calls) out.push(from(o, m));
      if (about && !o.tool_calls) amiss = about.before(content);
    } else if (m.role === 'tool') {
      let tc = String(m.content || '').replace(/\u0000/g, '');
      if (old.has(m)) tc = tc.slice(0, OLD_KEEP) + (tc.length > OLD_KEEP ? `\n…[older tool result shortened to save room: ${tc.length - OLD_KEEP} more characters not shown]` : '');
      if (m.told && about) { const t = about.told(m.told); if (t) tc += '\n\n' + t; }
      const again = m.look?.includes(album.MADE), here = again && !!made && !!away?.near.has(m.id); if (here) atTool = true;
      const seen = album.shownBy(chat, m, here ? made.data : []), hid = canSee ? away?.get(m.id) : null;
      if (hid) tc += album.notes.away(hid); else if (again && !here) tc += album.notes.again(!!away);
      if (seen.length && !canSee) tc += '\n(This model cannot see pictures, so the picture was not shown to it. Tell the user to pick a model marked vision.)';
      if (before) { tc += `\n\n(Note from A. I. Studio: this is what you thought before this call, so you need not think it through again: “${before.length > THOUGHTS ? '…' + before.slice(-THOUGHTS) : before}”)`; before = ''; } // the end: what it had come to. Put before the answer, the same call is made again less often, but then everything is thought through anew, and that takes far longer
      out.push(from({ role: 'tool', tool_name: m.name, content: tc }, m));
      if (seen.length && canSee && !hid && !faded.has(m)) { frames.push(...seen); if (m.pic) picNote ||= 'pic'; if (m.shot) picNote = 'shot'; }
    }
  }
  showFrames();
  for (const o of out) { delete o.appNote; if (typeof o.content === 'string') o.content = o.content.replace(/\u0000/g, ''); } // the model refuses NUL bytes, e.g. from a binary file read earlier
  const q = made && canSee && away ? chat.messages.findLast((m) => m.role === 'user') : null;
  if (q && !away.near.has(q.id)) {
    const ask = out.find((m) => m.role === 'user' && m.of === q.id), n = made.data.length;
    if (ask) ask.content += album.notes.made(made.kind === 'video' ? `one still from the video ${WHICH(made.own)}` : n > 1 ? `the ${n} pictures that were made above` : `the picture ${WHICH(made.own)}`, n);
  } else if (made && canSee && !atTool) {
    const ask = out.filter((m) => m.role === 'user').at(-1);
    if (ask) { ask.images = [...(ask.images || []), ...made.data]; ask.content += made.kind === 'video' ? `\n\n(Note from A. I. Studio: one still from the video ${WHICH(made.own)} is attached, so you can see what it shows, but not how it moves.)` : made.data.length > 1 ? `\n\n(Note from A. I. Studio: the ${made.data.length} pictures that were made above are attached in the order they are shown, first to last, so you can see them.)` : `\n\n(Note from A. I. Studio: the picture ${WHICH(made.own)} is attached, so you can see it.)`; }
  }
  const asksMade = blind && automodel.shown(chat);
  if (asksMade || (blind && chat.messages.some((m) => m.role === 'user' && m.images?.length))) {
    const ask = out.filter((m) => m.role === 'user').at(-1), it = asksMade?.kind === 'video' ? 'video' : 'picture';
    // tried on qwen2.5:7b: told only that it cannot see, it makes up what the picture shows from the words of the request
    if (ask && asksMade) ask.content += `\n\n(Note from A. I. Studio: you were not given the ${it} ${WHICH(asksMade.own)} and you cannot see pictures. If this question is about that ${it}, do not describe it, do not guess what it shows from the request, and use no tool: say only that this model cannot see pictures, and that choosing Auto or a model marked vision at the top will answer the question. If it is about something else, just answer it, without mentioning the ${it}.)`;
    else if (ask) ask.content += '\n\n(Note from A. I. Studio: you cannot see the picture in this chat. If this message asks about the picture, use no tool and do not ask for it again: say that this model cannot see pictures, and that choosing Auto or a model marked vision at the top will answer it. Otherwise just answer, without mentioning the picture.)';
  }
  return out;
}

// Tool descriptions are sent with every request and can be large (a connector like Metricool is about 16,000 tokens).
// When they would not fit the window, grow it: enough for the tools, the instructions and some conversation.
const MAX_GROWN_CTX = 32768;
function roomForTools(numCtx, toolTokens, sysTokens, modelMax) {
  if (!toolTokens || toolTokens + sysTokens + 2000 <= numCtx * 0.85) return numCtx;
  const need = Math.ceil((toolTokens + sysTokens + 3000) / 0.85 / 4096) * 4096;
  return Math.max(numCtx, Math.min(need, MAX_GROWN_CTX, modelMax || MAX_GROWN_CTX));
}

// When even the largest window we will use cannot hold every tool, send whole connectors: the ones your messages name
// first, then as many others as fit, smallest first. Returns the definitions to send and the connectors left out.
function pickTools(reg, budget, userText, meant = () => false) {
  const size = (d) => estTokens(JSON.stringify(d));
  if (reg.defs.reduce((n, d) => n + size(d), 0) <= budget) return { defs: reg.defs, dropped: [] };
  const groups = new Map();
  for (const d of reg.defs) {
    const name = reg.byName[d.function.name]?.connectorName || 'Other';
    const g = groups.get(name) || groups.set(name, { name, defs: [], size: 0 }).get(name);
    g.defs.push(d); g.size += size(d);
  }
  const said = String(userText || '').toLowerCase();
  const named = (g) => { const n = g.name.toLowerCase(); const first = n.split(/[^a-z0-9]+/)[0]; return said.includes(n) || (first.length >= 5 && said.includes(first)) || meant(g); };
  const order = [...groups.values()].sort((a, b) => named(b) - named(a) || a.size - b.size);
  let used = 0; const keep = new Set(), dropped = [];
  for (const g of order) {
    if (used + g.size <= budget) { used += g.size; g.defs.forEach((d) => keep.add(d)); }
    else dropped.push(g.name);
  }
  return { defs: reg.defs.filter((d) => keep.has(d)), dropped };
}

// The app only estimates how many tokens a text has. The engine counts them, and in one chat there were 18 % more: the window was
// nearly full when the app still saw room. So what it counted last sets how much of the window is used, with some left for the answer.
function measure(chat, counted, thought) { const x = counted / thought; if (thought > 2000 && x > 0.5 && x < 4) chat.dense = { model: chat.model, x: Math.round(Math.max(1, x) * 100) / 100 }; }
const share = (chat) => Math.min(0.85, 0.9 / (chat.dense?.model === chat.model ? chat.dense.x : 1));
const weigh = (m) => estTokens(m.content) + estTokens(m.thinking || '') + (m.images?.length || 0) * 600 + (m.tool_calls ? estTokens(JSON.stringify(m.tool_calls)) : 0);
const weight = (wire) => wire.reduce((n, m) => n + weigh(m), 0);
const question = (wire) => wire.findLastIndex((m) => m.role === 'user' && 'of' in m); // the one being answered: notes of the app came from no message
// Takes messages off the front until enough() says so. Never the question being answered, and never leaves a tool result without its request.
// With keep it goes on behind the question: in a long job the first steps can go too, but not the newest few.
function drop(wire, enough, keep = 0) {
  const asked = wire[question(wire)], out = [], steps = () => wire.filter((m) => m.role === 'assistant').length;
  while (wire.length > 1 && wire[0] !== asked && !enough(out)) do out.push(wire.shift()); while (wire.length > 1 && wire[0].role === 'tool');
  if (keep && asked && wire[0] === asked) while (steps() > keep && !enough(out)) do out.push(...wire.splice(1, 1)); while (wire[1].role !== 'assistant');
  return out;
}
// Fits a chat into the room there is. What was left out before stays left out, so the top stays the same (see setClock). When more
// has to go, much goes at once: down to 60 %, unless the room is small anyway. make() builds the messages, room is in tokens.
// Returns the messages to send, those left out before and those left out now; next: the first one that stays, but for the question;
// tell: what a summary has to cover now; job: that includes steps of the request being worked on.
const leaveOut = (make, n) => { const wire = make(); if (n) drop(wire, (out) => out.length >= n, 1); return wire; };
function fit(chat, make, room) {
  const cut = chat.summary, low = Math.min(room, Math.max(8000, room * 0.6)), results = chat.messages.filter((m) => m.role === 'tool');
  const shorten = (keep) => { // the tool results but the newest few; those that are short stay short
    const at = results.length - keep - 1; if (at < 0 || at <= results.findIndex((m) => m.id === chat.short)) return false;
    chat.short = results[at].id; return true;
  };
  const before = () => {
    const wire = make(); if (!cut || weight(wire) <= room * 0.8) return { wire, was: [] };
    const i = cut.next ? wire.findIndex((m) => m.of === cut.next) : cut.n, q = question(wire), at = cut.next && q >= 0 && q < i ? i - 1 : i; // kept by an older version: only how many
    return { wire, was: at > 0 && at < wire.length ? drop(wire, (out) => out.length >= at, 1) : [] };
  };
  const all = make(), q = question(all); // where the question stands when nothing is left out
  let { wire, was } = before(), now = [];
  const steps = (keep) => { let total = weight(wire), gone = 0; now.push(...drop(wire, (out) => { while (gone < out.length) total -= weigh(out[gone++]); return total <= low; }, keep)); };
  if (weight(wire) > room) {
    if (shorten(RECENT_TOOLS)) ({ wire, was } = before());
    let total = weight(wire), gone = 0;
    if (total > Math.min(room, Math.max(8000, room * 0.8))) now = drop(wire, (out) => { while (gone < out.length) total -= weigh(out[gone++]); return total <= low; });
    // a job of many steps: its first ones go, and the newest stay whole
    if (weight(wire) > room && wire.filter((m) => m.role === 'assistant').length > FEW_STEPS) steps(RECENT_TOOLS);
    // one question with many long results: more of them have to be short, but never the newest
    for (let keep = RECENT_TOOLS - 1; keep > 0 && weight(wire) > room; keep--) if (shorten(keep)) wire = leaveOut(make, was.length + now.length);
    if (weight(wire) > room) steps(2); // nothing else is left to make shorter
  }
  const n = was.length + now.length, job = q >= 0 && n > q, tell = [...now]; if (job && now.length && was.length <= q) tell.splice(q - was.length, 0, all[q]); // the question itself stays, but it says what the steps are about
  return { wire, was, now, next: (job ? wire[1] : wire[0])?.of, tell, job };
}

// Summarise the messages that no longer fit, so the model keeps the gist instead of losing it. known: the summary of those
// left out before. A lot can go at once, so it is folded in in parts that fit the window. Kept on the chat with where it ends.
// job: they are the first steps of the request being worked on, so what was done counts as well.
async function summarize(chat, fresh, known, numCtx, signal, job, seat) {
  const most = Math.max(14000, Math.min(60000, Math.floor(numCtx * 1.2))), words = numCtx >= 32768 ? 400 : 200, parts = [];
  for (const m of fresh) {
    const t = `${m.role.toUpperCase()}: ${(m.content || JSON.stringify(m.tool_calls || '')).slice(0, 2500)}`;
    if (!parts.length || parts.at(-1).length + t.length > most) parts.push(t); else parts[parts.length - 1] += '\n\n' + t;
  }
  let text = known || '';
  for (const transcript of parts.slice(-4)) {
    const body = {
      model: chat.model, stream: false,
      messages: [{ role: 'user', content: `${text ? 'Existing summary of the earlier conversation:\n' + text + '\n\nNew messages to fold in:\n' : 'Conversation to summarise:\n'}${transcript}\n\nWrite one compact summary (at most ${words} words) as a plain list of facts. FIRST list every personal detail the user stated about themselves (name, preferences, situation) exactly as given, then their goals, decisions, names and file contents that matter, ${job ? 'then the work already done on the last request, so that nothing has to be done twice: files read, written or changed with their full paths, commands and what came of them, numbers, and what failed. Do not invent anything.' : 'then open questions. Do not mention the assistant, do not describe what the assistant did, and do not invent anything.'} Keep every id, number, date and file name. Leave out only what is said about which tools or connectors there are, are missing or can only read: that is told anew each time. Output only the summary.` }],
      options: { temperature: 0.2, num_ctx: numCtx }, keep_alive: store.getSettings().keepAlive || '10m', // another window size would make Ollama load the model again, and once more for the chat
    };
    if (!backends.owns(chat.model) || backends.info(chat.model)?.thinking) body.think = false;
    let out = '';
    for await (const part of ollama.chat(body, signal, { seat })) { if (part.message?.content) out += part.message.content; }
    if (!out.trim()) throw new Error('empty summary');
    text = out.trim();
  }
  return text;
}

// helper, permit, turn: for a helper's own chat (helpers.js). What it may do is decided for the chat that sent it, and its changes are undone with that chat's
async function run({ chat, signal, emit, approve, unattended = false, allowActions = false, useTools = true, without, started = false, jobWaits, helper, permit = (t, args) => goals.permits(chat, t, args), turn = store.uid() }) {
  // turn: everything this reply changes in files can be undone together
  const settings = store.getSettings();
  const info = await ollama.modelInfo(chat.model);
  const noop = () => {};
  let canTools = useTools && (info ? info.tools : true);
  let useThink = info?.thinking ? (chat.think ?? settings.think) : undefined, thinks = chat.messages.some((m) => m.thinking && m.model === chat.model), stops = true;
  let reg = { defs: [], byName: {}, skills: [] };
  const hands = chat.goal || helper ? await ollama.takesThoughts(chat.model) : true;
  const goal = !unattended && !helper ? goals.active(chat) : null; if (goal) goal.turns = [...goal.turns, turn].slice(-200);
  if (!started) emit({ type: 'start', model: chat.model });
  // what the user took back stays with their message, so that the beginning of the chat does not change with it. Without a new message it is said beside
  const undid = helper || unattended ? [] : changes.undid(chat), asks = chat.messages.at(-1), taken = undid.length && asks?.role !== 'user' ? changes.undidNote(undid) : ''; if (undid.length && !taken) asks.undid = undid;

  // Colibri reads every tool description before its first word, 15 seconds for a full set of connectors, so its chats
  // only get the ones the user needs (see named.js). Looking at every message keeps them for the follow-ups.
  let away = null, made = null; // away: the pictures that are not in front of Colibri any more, see album.js. made: see madePicture
  const shelve = () => { // before every step: a long job moves on from its pictures as well, and a chat can get long during it
    if (!(backends.owns(chat.model) && info?.vision && canTools && (away || isLong(chat)))) return;
    const first = !away; away = album.putAway(chat); if (first) { album.bringBack(chat, away); away = album.putAway(chat); }
    const t = album.tool(chat, made), q = chat.messages.findLast((m) => m.role === 'user');
    if (!reg.byName[t.def.name] && (away.size || (made && !away.near.has(q?.id)))) { reg.defs.push({ type: 'function', function: t.def }); reg.byName[t.def.name] = t.entry; }
  };
  const buildReg = async () => {
    const said = chat.messages.filter((m) => m.role === 'user');
    const only = helper ? helpers.only(helper) : backends.owns(chat.model) ? (c) => goals.needs(chat, c) || wantsConnector(c, said, tools.toolNames(c)) : undefined;
    reg = await tools.build({ chat, warn: (text) => emit({ type: 'notice', text }), only, without });
    { const q = said.at(-1), sh = without?.includes('shell') && !(chat.toolsOff || []).includes('shell') && tools.allConnectors().find((c) => c.id === 'shell'), would = !!sh && (helper ? helper.tools.includes('shell') : goals.needs(chat, sh) || (sh.enabled && wantsConnector(sh, said, []))); if (q && would !== !!q.noShell) { if (would) q.noShell = true; else delete q.noShell; } }
    if (helper) reg = helpers.trim(reg, helper);
    const more = helper || unattended ? [] : [...(chat.goal ? goals.tools(chat) : []), ...((chat.goal && !chat.trial) || said.some((m) => helpers.named(m.content)) ? [{ def: helpers.tool(), entry: helpers.entry() }] : [])];
    for (const t of more) { reg.defs.push({ type: 'function', function: t.def }); reg.byName[t.def.name] = t.entry; }
  };
  let partial = null, lesson = false; // lesson: the goal is reached, and the model writes down what it learned (recipes.js)
  let sources = [];
  // Colibri and an Ollama model take turns (turns.js). A Colibri reply gives its seat back after every step, an Ollama reply keeps it
  const seat = ollama.seat(chat.model, { label: chat.title, kept: true, linger: backends.owns(chat.model) ? 0 : 30000 });
  let clocked, clock; // for the time a goal has
  const ready = () => gpu.ready(seat, { signal, notice: (text) => emit({ type: 'notice', text }), status: (text) => emit({ type: 'status', text }) });

  try {
    if (String(chat.model).startsWith('comfy::')) throw new Error('This chat uses a video model, which makes videos instead of text replies. Describe the video you want and send it, or pick a language model from the model menu to chat.');
    if (backends.owns(chat.model)) await ready();
    await buildReg();
    if (goal && !canTools) throw Object.assign(new Error(`${info?.display || chat.model} cannot use tools, so it cannot work on a goal. Choose another model.`), { final: true });
    if (canTools && !goal && !helper && reg.left.length) emit({ type: 'notice', text: 'Connectors are left out of Colibri chats until you ask for what they do (for example “search the web” or “look in my folder”), to keep them quick.' });
    if (chat.library?.length) {
      const lastUser = [...chat.messages].reverse().find((m) => m.role === 'user');
      try { sources = await rag.search(chat.library, lastUser?.content || ''); }
      catch (e) { emit({ type: 'notice', text: 'Document search failed: ' + (e.message || e) }); }
      if (sources.length) emit({ type: 'sources', sources: sources.map((s) => ({ name: s.name, score: s.score })) });
    }
    made = info?.vision ? await madePicture(chat) : null; let remind = '', held = null, about = null; // held: an answer that says a file was saved when it was not, or that a tool is missing that is there. It is shown only if nothing better comes
    const tried = new Set(); let heldFor = ''; // tried: the tools the model was told about in this reply
    let proj = tools.projectContext(chat, setClock(chat)); // both stay the same during a reply
    const most = goal ? GOAL_STEPS : helper?.steps || (unattended ? FEW_STEPS : MAX_STEPS), seen = new Set(); let stale = 0, nudge = '', paused, prodded = false; // stale: steps in a row that brought nothing new
    let mark = Date.now(), waited = 0, asking = 0; const ask = async (req) => { const from = asking = Date.now(); try { return await approve(req); } finally { waited += Date.now() - from; asking = 0; } }; // the time a goal has does not run while it waits for an OK
    // the time can also be up in the middle of a step
    clocked = () => Date.now() - mark - waited - (asking ? Date.now() - asking : 0);
    if (goal) { const limit = new AbortController(); signal = AbortSignal.any([signal, limit.signal]); clock = setInterval(() => { if (!asking && goal.spentMs + clocked() > goal.limitMin * 60000) limit.abort('time'); }, 2000); }
    let looked = 0, read = 0, round = false, long = 0, brisk = false, tight = false; // see goals.circles and goals.ring. brisk: the next step without thinking, where that can be switched off. tight: and with a brake on repeating itself, as Ollama has none of its own
    const told = () => { store.saveChat(chat); emit({ type: 'goal', goal: chat.goal }); };
    // May this call run? The user is asked where they have to be. One place for it, so that a check of a goal cannot do what a call may not
    const noes = new Map(); let judged = 0, insists = 0; // what the user said no to, and when. gemma4 pressed “Buy now” five times in a row although the answer was no each time. insists: how often it tried again all the same
    // It also comes back with the same wish in other words: six commands in a row after the first no. After three the tool is not asked for any more until the user writes again
    const nays = new Map(), MOST_NAYS = 3;
    // a script that was to fetch the website that is open here: there is another way, and it needs no command
    const instead = (t, args) => { const at = t.connectorId === 'shell' && reg.byName.browse__read_page && require('./browse').site(chat.id); return at && (JSON.stringify(args || {}).includes(at) || /https?:|\brequests\b|\bcurl\b|\bwget\b|Invoke-WebRequest|\biwr\b|\b(?:python3?|py|node)\b/i.test(JSON.stringify(args || {}))) ? ` But ${at} is open here, and no command is needed to read it: do that with browse__read_page (pages: several pages in one go).` : ''; };
    const decide = async (t, name, args, callId) => {
      judged++;
      let decision = 'allow', note = '', needsOk = t.approval === 'ask' || (t.approval === 'smart' && t.risk !== 'read');
      // this chat's own limits on shell commands
      const pol = shellpolicy.check(chat, t.connectorId, t.tool, args || {});
      const safe = require('./safemode').active(); // safe mode: everything that changes something asks, whatever the limits say
      if (safe && t.risk !== 'read') needsOk = true;
      const job = needsOk && !unattended && !safe && pol.action === 'ask' ? permit(t, args || {}) : null; // what was settled for the whole goal
      if (pol.action === 'deny') { decision = 'deny'; needsOk = false; note = pol.reason; }
      else if ((pol.action === 'auto' || job?.ok) && !unattended && !safe) { needsOk = false; decision = 'auto'; }
      const own = (args || {}).cwd, cwd = t.connectorId === 'shell' && chat.project && shellpolicy.SHELL_TOOLS.has(t.tool) ? path.resolve(chat.project, String(own || '')) : own ? '' : pol.cwd || job?.cwd; if (cwd && cwd !== own) args = { ...(args || {}), cwd }; // in a chat with a folder commands run there, like the file tools: a model that had just written a script there never found it again
      if (t.fill) args = t.fill(args, chat); // what the question says and the model left out
      let w = null; if (decision !== 'deny' && t.weigh) { try { w = await t.weigh(args || {}, chat); } catch (e) { w = { no: String(e.message || e) }; } } // some calls can only be judged by what they are about to touch, see browse.js
      const no = w ? w.no || '' : decision !== 'deny' && t.check ? await t.check(args || {}, chat) : ''; // a call that would do harm goes back to the model before anybody is asked
      const must = no || decision === 'deny' ? '' : w?.must || require('./mail').leaks(t, args || {}, chat); // the second: a chat that has read something from outside, see mail.js
      if (must) { needsOk = true; decision = 'allow'; } // whatever was allowed for the chat, the goal or the schedule
      if (needsOk && !no) {
        if (unattended) { decision = allowActions && !safe && !must ? 'allow' : 'deny'; if (must) return { decision, args, shown: w?.shown, status: 'denied', result: `Denied: ${must} The user has to say yes to that each time, and nobody is there. Leave it, and say what is still to be done.` }; }
        else {
          const same = `${name} ${JSON.stringify(w?.shown || args || {})}`; if (judged - (noes.get(same) ?? -99) < 12) { noes.set(same, judged); insists++; return { decision: 'deny', args, shown: w?.shown, status: 'denied', result: 'NOT CARRIED OUT. The user has already pressed “Deny” for exactly this, so it was not shown to them again. Nothing ran and nothing has changed. It is not a fault, and no other way will do. Make no more calls for it: tell the user what is done, that this was left out because they said no, and ask what they want instead.' }; }
          if ((nays.get(name) || 0) >= MOST_NAYS) { insists++; return { decision: 'deny', args, shown: w?.shown, status: 'denied', result: `NOT CARRIED OUT. The user has said no to ${MOST_NAYS} calls of this tool in a row, so this one was not shown to them. Nothing ran and nothing has changed. Take it as switched off until their next message.${instead(t, args) || ' Go on with your other tools, or tell the user what is done and what is left out, and ask what they want instead.'}` }; }
          insists = 0;
          let picture; try { picture = t.shows?.(args || {}, chat) || undefined; } catch {} decision = await ask({ callId, name, connector: t.connectorName, tool: t.tool, args: w?.shown || args, risk: t.risk, key: t.key || `${t.connectorId}:${t.tool}`, ...(must ? { each: true } : {}), why: safe && t.risk !== 'read' ? 'Safe mode is on, so every action asks first.' : must || job?.why || pol.reason || '', goal: !!job?.why || !!must, safe: safe && t.risk !== 'read', picture: w?.picture || picture }); if (decision === 'deny') { noes.set(same, judged); nays.set(name, (nays.get(name) || 0) + 1); } else nays.delete(name);
        }
      }
      if (decision === 'deny') return { decision, args, shown: w?.shown, status: 'denied', result: note ? 'Denied by this chat\'s shell limits: ' + note : unattended ? (safe ? 'Denied: safe mode is on, so scheduled runs cannot take actions.' : 'Denied: this scheduled run is not allowed to take actions.') : 'NOT CARRIED OUT. The app shows such a call to the user first, and this time they pressed “Deny”: they said no. So nothing ran and nothing has changed, and there is no output. This is their decision, not a fault of the tool or of a website. Do not try the same thing again, and not in another way either: go on without it, or tell them what is done and what was left out, and ask what they want instead.' + instead(t, args) };
      return no ? { decision, args, status: 'error', result: 'Error: ' + no } : { decision, args, shown: w?.shown, asked: !!w?.must };
    };
    const context = (callId, asked = false) => ({ callId, asked, alone: !!unattended, signal, chat, turn, cap: toolCap(), look: true, sees: !!info?.vision, web: Object.values(reg.byName).some((t) => t.connectorId === 'web'), numCtx: context.room, seat, without, permit, approve: ask, notice: (text) => emit({ type: 'notice', text }), status: (text) => emit({ type: 'status', text }), progress: (p) => emit({ type: 'progress', ...p }), shell: (command) => testRun(command, callId) });
    // a command that shows whether a step of the goal is done. It asks for an OK like any other, and stands in the record like any other
    const testRun = async (command, callId) => {
      const name = Object.keys(reg.byName).find((n) => reg.byName[n].connectorId === 'shell' && reg.byName[n].tool === 'run_command'), t = reg.byName[name];
      if (!t) return { no: 'Commands are switched off in this chat, so this cannot be checked with one. Name a file or a page.' };
      const d = await decide(t, name, { command }, callId); let text = d.result || '', status = d.status || 'done';
      if (!d.result) { const r = await t.run({ ...d.args, seconds: 300 }, context(callId)); text = String(r?.text ?? r); }
      audit.record({ chatId: chat.from || chat.id, chatTitle: chat.title, model: chat.model, unattended, connector: t.connectorName, tool: t.tool, risk: t.risk, decision: d.decision, status, args: d.args, result: text, project: chat.project });
      return d.result ? { no: d.result } : { text };
    };
    // Before the first word it is written down what has to be there in the end, when nobody did so in the goal window. It goes below the request and stays there
    const other = () => ({ signal, seat, ctx: context.room || (backends.owns(chat.model) ? info?.ctx || 8192 : roomForTools(Math.min(chat.numCtx || settings.numCtx || 8192, info?.ctx || 1e9), reg.defs.length ? estTokens(JSON.stringify(reg.defs)) : 0, estTokens(systemPrompt(chat, settings, reg, canTools, sources, proj)), info?.ctx)), notice: (text) => emit({ type: 'notice', text }) }); // the same window as the chat's own steps, or Ollama would load the model anew for it
    if (goal && !goal.points && !chat.trial && canTools && wants.on()) {
      emit({ type: 'status', text: 'Writing down what has to be there in the end…' }); const m = chat.messages.find((x) => x.id === goal.msg);
      try { goal.points = (await wants.list({ ...wants.around(chat), model: chat.model }, other())).map((text) => ({ text, is: '', why: '' })); } catch (e) { if (signal.aborted) throw e; goal.points = []; }
      if (m && goal.points.length && !chat.messages.some((x) => x.role === 'assistant' && x.ts > m.ts)) m.brief = { ...m.brief, points: goal.points.map((p) => p.text) }; emit({ type: 'status', text: '' }); told();
    }
    // The work is over: a fresh look compares it with what was asked for (wants.js). Returns what goes back to the model, '' when nothing does
    const lastLook = async (text) => {
      if (!goal || chat.trial || !wants.on() || !goal.points?.length || !(text.trim() || goal.asked) || !goals.finished(chat)) return '';
      emit({ type: 'status', text: 'Somebody else compares the result with what you asked for…' });
      try { await wants.judge(chat, text, other()); } catch (e) { if (signal.aborted && signal.reason !== 'time') throw e; goal.looked = { n: (goal.looked?.n || 0) + 1, ts: Date.now(), error: String(e.message || e).slice(0, 200) }; for (const p of goal.points) Object.assign(p, { is: 'unsure', why: 'The last look did not work, so nobody has compared this.' }); return ''; } finally { emit({ type: 'status', text: '' }); }
      const on = goals.sendBack(chat); if (on) { const n = wants.missing(goal).length; emit({ type: 'notice', text: `The last look found ${n === 1 ? 'one thing' : n + ' things'} missing, so the work goes on.` }); } return on;
    };
    const aside = goal || helper || unattended ? '' : goals.aside(chat); // a question in between: it does not set a goal going again that is over or paused
    if (goal) told();
    for (let step = 0; step < most; step++) {
      if (goal) { const why = goals.tick(chat, clocked()); mark = Date.now(); waited = 0; if (why) { goals.pause(chat, why); break; } if (step) told(); }
      // a tool (a picture or video job) may have unloaded Colibri to free the graphics card: bring it back for this step
      if (step > 0 && backends.owns(chat.model)) await ready();
      shelve();
      let sys = systemPrompt(chat, settings, reg, canTools, sources, proj);
      const make = () => { const w = toWire(chat, info ? !!info.vision : false, !!info && !info.vision, made, canTools && reg.defs.length > 0, canTools ? away : null, canTools && reg.defs.some((d) => /generate_image$/.test(d.function?.name)), about, hands); const add = [remind, nudge, taken, aside].filter(Boolean).join('\n'), end = w.at(-1); if (add && (goal || helper) && end.role === 'tool') end.content += '\n\n' + add; else if (add) w.push({ role: 'user', content: add }); return w; }; if (goal) remind ||= goals.note(chat);
      let numCtx = backends.owns(chat.model) ? (info?.ctx || 8192) : Math.min(chat.numCtx || settings.numCtx || 8192, info?.ctx || 1e9);
      // video frames take room: give the model a bigger window rather than dropping the question that asked for them
      if (!backends.owns(chat.model) && chat.messages.some((m) => m.role === 'tool' && m.images?.length)) numCtx = Math.max(numCtx, Math.min(16384, info?.ctx || 16384));
      let sendDefs = canTools ? reg.defs : [];
      if (!backends.owns(chat.model) && sendDefs.length) {
        const picked = pickTools(reg, Math.floor(Math.min(MAX_GROWN_CTX, info?.ctx || MAX_GROWN_CTX) * 0.65), chat.messages.filter((m) => m.role === 'user').map((m) => m.content).join('\n'),
          (g) => { const e = reg.byName[g.defs[0].function.name]; if (goal && (['goal', 'helpers'].includes(e?.connectorId) || goals.needs(chat, { id: e?.connectorId }))) return true; return !tools.BUILTIN[e?.connectorId] && wantsConnector({ id: e?.connectorId, name: g.name }, chat.messages.filter((m) => m.role === 'user'), g.defs.map((d) => reg.byName[d.function.name]?.tool || '')); });
        sendDefs = picked.defs;
        if (step === 0 && picked.dropped.length) emit({ type: 'notice', text: `Too many connector tools for this model, so these were left out of this reply: ${picked.dropped.join(', ')}. To use one, name it in your message, or switch others off under Connectors.` });
      }
      const toolTokens = sendDefs.length ? estTokens(JSON.stringify(sendDefs)) : 0;
      if (about?.n !== sendDefs.length) about = Object.assign(toolClaims(sendDefs, reg.byName, tools.BUILTIN), { n: sendDefs.length });
      if (!backends.owns(chat.model)) {
        const asked = numCtx;
        numCtx = roomForTools(numCtx, toolTokens, estTokens(sys), info?.ctx);
        if (step === 0 && numCtx > asked) emit({ type: 'notice', text: `The switched-on connectors need more room, so this reply uses a ${numCtx}-token context window instead of ${asked}. It may be slower; switching off connectors you don’t need avoids that.` });
      }
      if (step === 0 && toolTokens + estTokens(sys) > numCtx * 0.85) emit({ type: 'notice', text: `This model’s ${numCtx}-token window is too small for the switched-on connectors. Switch some off under Connectors, or pick a model with a larger context.` });
      let { wire, was, now, next, tell, job } = fit(chat, make, Math.floor(numCtx * share(chat)) - 400 - toolTokens - estTokens(sys)), gone = was.length + now.length;
      let sum = was.length ? about.clean(chat.summary.text) : '', fresh = '';
      if (now.length) {
        emit({ type: 'status', text: 'Making room: the older part of this chat is being summarised…' });
        try { fresh = await summarize(chat, tell, sum, numCtx, signal, job, seat); if (fresh && job) fresh += '\n(The first steps on the request that is being worked on are in here too. They are done: do not do them again.)'; } catch (e) { if (signal.aborted) throw e; } finally { emit({ type: 'status', text: '' }); }
        if (fresh) { sum = about.clean(fresh); chat.summary = { n: gone, next, text: fresh }; store.saveChat(chat); }
        emit({ type: 'notice', text: fresh ? `Long conversation: the ${gone} oldest message(s) were summarised to fit the ${numCtx}-token context window.` : `Conversation is longer than the ${numCtx}-token context window; ${gone} oldest message(s) were left out of this reply. Raise the context length in Settings if you need more.` });
        if (goal) { goal.tell = true; remind ||= goals.note(chat); } // the plan went with the older part
        chat.clock = Date.now(); proj = tools.projectContext(chat); sys = systemPrompt(chat, settings, reg, canTools, sources, proj); wire = leaveOut(make, gone); // it is all read again anyway
      }
      if (sum) sys += `\n\nEarlier in this conversation (summary of ${gone} older messages that no longer fit):\n${sum}`;
      const body = {
        model: chat.model,
        messages: [{ role: 'system', content: sys }, ...wire],
        options: { temperature: chat.temperature ?? settings.temperature, num_ctx: numCtx },
        keep_alive: settings.keepAlive || '10m',
      };
      if (sendDefs.length) body.tools = sendDefs;
      if (useThink !== undefined) body.think = useThink && !brisk;
      // Some models in Ollama think although their entry does not say that they can. Asking them to is an error, but they do stop when told not to
      else if (!backends.owns(chat.model) && (brisk || (chat.think ?? settings.think) === false) && thinks && stops) body.think = false;
      if (!backends.owns(chat.model)) {
        if (sendDefs.length) body.options.num_predict = useThink && !brisk && !goal && !helper ? 24576 : 16384; // see MOST in ollama.js. gemma4 wrote on one call for 14 minutes; with tools Ollama does not show what is being written
        if (tight) Object.assign(body.options, { repeat_penalty: 1.1, repeat_last_n: 256 });
      }
      brisk = tight = false; looked = read = 0; round = false; const own = new AbortController();

      if (lesson) body.options.num_predict = body.think !== false && thinks ? 3000 : 700; const show = lesson ? () => {} : emit; // what it learned is not part of the chat
      partial = { content: '', thinking: '', calls: [], final: null, t0: Date.now(), tFirst: 0 };
      const unwatch = backends.owns(chat.model) ? backends.watch((text) => emit({ type: 'status', text })) : null;
      let lastAt = Date.now(), theirs = '', hinted = false; const heard = () => { lastAt = Date.now(); if (hinted) { hinted = false; emit({ type: 'status', text: '' }); } };
      const hush = unwatch || lesson ? null : setInterval(() => { if (hinted || theirs || Date.now() - lastAt < quietMs()) return; hinted = true; emit({ type: 'status', text: 'Still at work: it is reading, or writing something longer such as a file. That shows once it is finished.' }); }, 2000);
      try {
        for await (const part of ollama.chat(body, AbortSignal.any([signal, own.signal]), { seat, fresh: true })) {
          const m = part.message || {};
          if (part.notice) emit({ type: 'notice', text: part.notice });
          if (part.status !== undefined) { theirs = part.status; lastAt = Date.now(); emit({ type: 'status', text: part.status }); }
          if (m.content || m.thinking || m.tool_calls || part.done) heard();
          if (part.waited) partial.t0 = Date.now(); // waiting for its turn is not the time the answer took
          if (part.fresh) { partial = { content: '', thinking: '', calls: [], final: null, t0: partial.t0, tFirst: 0 }; show({ type: 'delta', fresh: true }); } // it starts over
          if (!partial.tFirst && (m.content || m.thinking || m.tool_calls)) partial.tFirst = Date.now();
          if (m.thinking && !partial.tThink0) partial.tThink0 = Date.now();
          if (m.content && partial.tThink0 && !partial.tThink1) partial.tThink1 = Date.now();
          if (m.thinking) { thinks = true; partial.thinking += m.thinking; show({ type: 'delta', thinking: m.thinking }); }
          if (m.content) { partial.content += m.content; if (partial.shown || !MAYBE_MARK.test(partial.content)) { show({ type: 'delta', content: partial.shown ? m.content : partial.content }); partial.shown = true; } }
          if (m.tool_calls?.length) partial.calls.push(...m.tool_calls);
          if (part.done) partial.final = part;
          if (!partial.content && !partial.calls.length && partial.thinking.length > looked + 1500) { looked = partial.thinking.length; if (goals.circles(partial.thinking, !goal && !helper)) { own.abort(); break; } }
          if (partial.content.length > read + 2000) { read = partial.content.length; if (goals.ring(partial.content)) { round = true; own.abort(); break; } }
        }
      } catch (err) {
        if (signal.aborted) throw err;
        const msg = own.signal.aborted ? '' : String(err.message || err);
        if (body.tools && /does not support tools|tools? .*not supported/i.test(msg)) {
          canTools = false; ollama.markNoTools(chat.model); if (goal) throw Object.assign(new Error(`${chat.model} cannot use tools, so it cannot work on a goal. Choose another model.`), { final: true }); emit({ type: 'notice', text: `${chat.model} doesn't support tools — continuing without connectors.` });
          step--; continue;
        }
        if (body.think !== undefined && /does not support thinking|think.*not supported/i.test(msg)) {
          useThink = undefined; stops = false; ollama.markNoThinking(chat.model); step--; continue;
        }
        if (msg) throw err;
      } finally {
        unwatch?.(); clearInterval(hush); heard();
      }
      if (lesson) { const got = own.signal.aborted ? null : recipes.read(chat, partial.content); partial = null; emit({ type: 'status', text: '' }); if (got) chat.goal.learned = { ...got, state: 'new' }; store.saveChat(chat); break; }
      const over = own.signal.aborted && !round, cap = backends.owns(chat.model) ? 0 : body.options.num_predict || 0; // cut: it ran into the limit set above, and nothing came of it but thoughts. A chat that is full ends the same way, but earlier
      const cut = !over && !round && cap > 0 && partial.final?.done_reason === 'length' && partial.final.eval_count >= cap - 16 && !partial.calls.length && !partial.content.trim();
      if (over || cut) {
        const all = partial.thinking, unseen = cut && all.length < 20e3; const on = goal ? goals.overthought(chat, all, unseen) : ++long > 2 ? '' : unseen ? goals.shorter() : goals.act(all, helper); partial = null; emit({ type: 'delta', fresh: true });
        if (on) { emit({ type: 'notice', text: unseen ? 'What the model was writing had no end, so it was told to do it again and shorter.' : 'The model kept thinking without doing anything, so it was told to act.' }); remind = on; brisk = tight = true; continue; } if (goal) break; throw new Error(`${info?.display || chat.model} ${unseen ? 'kept writing without coming to an end. Ask for less at once' : 'kept thinking without coming to an answer. Ask in another way, switch thinking off for this chat'}, or choose another model.`);
      }

      const f = partial.final || {}; if (ONLY_MARKS.test(partial.content)) partial.content = '';
      // Some models end without a word, above all after a tool has answered: gemma4 did so every time it had listed a folder. Asked again just so it stayed silent, with this reminder it always answered
      const empty = !partial.content.trim() && !partial.calls.length;
      if (empty && !held && goal) { const on = await lastLook('') || goals.ending(chat, ''); partial = null; if (!on) break; remind = on; continue; }
      if (empty && !held) {
        const full = f.done_reason === 'length';
        if (!remind && !full && step < most - 1) { remind = `(Note from A. I. Studio: ${chat.messages.at(-1)?.role === 'tool' ? 'the tool has answered. Now answer my question with it.' : 'your answer was empty. Answer the message above.'})`; partial = null; continue; }
        if (chat.messages.at(-1)?.gen?.length) { partial = null; break; } // a picture or video was made and shown: it needs no words
        const name = info?.display || chat.model;
        throw new Error(full && partial.thinking ? `${name} was still thinking when it reached its length limit, so there is no answer. Switch thinking off for this chat, or start a new chat.` : `${name} ended without an answer. Try again, or choose another model.`);
      }
      remind = '';
      measure(chat, f.prompt_eval_count, toolTokens + estTokens(sys) + weight(wire));
      const genMs = (f.eval_duration || 0) / 1e6;
      const asst = empty ? held : {
        id: store.uid(), role: 'assistant', content: partial.content, thinking: partial.thinking || undefined,
        model: chat.model, ...(chat.auto && chat.autoWhy ? { auto: chat.autoWhy } : {}), ts: Date.now(),
        stats: {
          tokens: f.eval_count || 0, promptTokens: f.prompt_eval_count || 0,
          tps: genMs > 0 && f.eval_count > 1 ? +(f.eval_count / (genMs / 1000)).toFixed(1) : 0,
          totalMs: Date.now() - partial.t0, loadMs: Math.round((f.load_duration || 0) / 1e6), thinkMs: partial.tThink0 ? (partial.tThink1 || Date.now()) - partial.tThink0 : undefined,
        },
      };
      if (sources.length && asst.content) asst.sources = sources.map((s) => ({ name: s.name, file: s.file, score: s.score, text: s.text.slice(0, 600) }));
      if (partial.calls.length) asst.tool_calls = partial.calls.map((c) => ({ id: store.uid(), name: c.function?.name || '', args: c.function?.arguments || {} }));
      const kept = asst.tool_calls || asksBack(asst.content) ? null : unsaved(chat), claims = kept && (!kept.instead || asst.content.toLowerCase().includes(kept.name.toLowerCase()));
      if (claims && !kept.instead && !held && step < most - 1) {
        held = asst; partial = null; emit({ type: 'delta', fresh: true });
        remind = `(Note from A. I. Studio: “${kept.name}” is still as it was, your call was not carried out. Call write_file again now, with a mode as described above.)`; continue;
      }
      const since = chat.messages.slice(chat.messages.findLastIndex((m) => m.role === 'user') + 1), used = [...since, asst].flatMap((m) => (m.tool_calls || []).map((c) => c.name));
      const amiss = asst === held ? [] : about[asst.tool_calls ? 'step' : 'ending'](asst, used), untold = amiss.filter((t) => !tried.has(t.full)); untold.forEach((t) => tried.add(t.full));
      if (untold.length) emit({ type: 'notice', text: `The model took ${untold.length > 1 ? 'tools' : 'a tool'} for missing that it has, and was told so: ${about.list(untold.map((t) => t.own))}.` });
      if (untold.length && !asst.tool_calls && step < most - 1) { held = asst; heldFor = 'tools'; partial = null; emit({ type: 'delta', fresh: true }); remind = about.again(untold); continue; }
      if (asst.tool_calls && (goal || heldFor === 'tools')) { held = null; heldFor = ''; }
      if (!asst.tool_calls && !goal && !round && canTools && reg.defs.length && !prodded && !held && step < most - 1 && announces(asst.content, used.length)) {
        prodded = true; held = asst; heldFor = 'tools'; partial = null; emit({ type: 'delta', fresh: true });
        remind = '(Note from A. I. Studio: you said what you would do next, and then ended without doing it. Do it now with the tool for it, and then answer me. If you cannot, say what is in the way.)'; continue;
      }
      const lost = asst.tool_calls ? [] : about.wrong(asst.content, used).filter((t) => t.exact).map((t) => `“${t.own}”`);
      if (round && !asst.tool_calls) asst.content = goals.unring(asst.content);
      if (!asst.tool_calls) asst.warning = (round && 'The model wrote the same again and again without coming to an end, so its answer was ended here.') || (lost.length && `${lost.slice(0, 4).join(', ')} ${lost.length > 1 ? 'are' : 'is'} there: the model took ${lost.length > 1 ? 'them' : 'it'} for missing. Ask again, and name the tool.`) || (claims && `“${kept.name}” is as it was, nothing was saved in it: its text would have been lost. Say whether to add to it or to replace all of it.`) || fakeAction(asst.content) || (canTools && unopened(chat, reg, asst.content)) || (f.done_reason === 'length' ? 'This answer is cut off: the model reached its length limit. Write “go on” to get the rest.' : undefined);
      chat.messages.push(asst);
      store.saveChat(chat);
      emit({ type: 'assistant', message: asst });
      partial = null;
      if (!asst.tool_calls) { const back = await lastLook(asst.content); if (back) { asst.early = true; store.saveChat(chat); emit({ type: 'early', id: asst.id }); told(); } const on = back || (goal ? goals.ending(chat, asst.content, { asks: asksBack(asst.content) }) : ''); if (!on && goal && canTools && step < most - 1 && !signal.aborted && recipes.wants(chat)) { lesson = brisk = true; remind = recipes.ask(chat); told(); emit({ type: 'status', text: 'The goal is reached. Writing down what helped, for the next one like it…' }); continue; } if (!on) break; remind = on; brisk = goals.claims(chat, asst.content); continue; } // a goal goes on until its steps are done

      let news = false, asked = null; context.room = numCtx;
      for (const tc of asst.tool_calls) {
        const t = reg.byName[tc.name];
        let result, status = 'done', gen, undo, ugroup, ucount; let frames, look, picFrames = false, shot = false;
        let decision = 'allow', helped, says, shown;
        if (!t) { result = `Error: no tool named "${tc.name}" is available.`; status = 'error'; }
        else if (/<tool_call\|>[^]*<\|tool_call>/.test(JSON.stringify(tc.args || {}))) { result = 'Error: this call arrived broken: a part of another call stands inside it. Nothing was done. Make the calls again one after the other, with short values.'; status = 'error'; } // gemma4 through Ollama, with many quotation marks: “step 2” had become “step 3”
        else {
          const d = await decide(t, tc.name, tc.args, tc.id); decision = d.decision; tc.args = d.args; shown = d.shown;
          if (d.result) { result = d.result; status = d.status; }
          else {
            emit({ type: 'toolRunning', callId: tc.id });
            try { const rr = await t.run(tc.args || {}, context(tc.id, d.asked)); if (rr && typeof rr === 'object' && 'text' in rr) { gen = rr.gen; undo = rr.undo; ugroup = rr.undoGroup; ucount = rr.undoCount; frames = rr.images?.length ? rr.images : undefined; look = rr.look; helped = rr.helper; says = rr.says; result = tools.capResult(String(rr.text), toolCap()); picFrames = !!rr.pic; shot = !!rr.shot; } else result = tools.capResult(String(rr), toolCap()); }
            catch (e) { if (signal.aborted) throw e; result = 'Error: ' + (e.message || e); status = 'error'; if (e.images?.length) { frames = e.images; shot = true; } }
          }
        }
        audit.record({ chatId: chat.from || chat.id, chatTitle: chat.title, model: chat.model, unattended, connector: t?.connectorName || '', tool: t?.tool || tc.name, risk: t?.risk || '', decision, status, args: shown || tc.args, result, undo, project: chat.project });
        const tm = { id: store.uid(), role: 'tool', callId: tc.id, name: tc.name, content: result, status, ts: Date.now(), ...(shown ? { did: Object.values(shown).map((x) => String(x).replace(/\s+/g, ' ')).join(' · ').slice(0, 200) } : {}), ...(gen ? { gen } : {}), ...(frames ? { images: frames } : {}), ...(look ? { look } : {}), ...(picFrames ? { pic: true } : {}), ...(shot ? { shot: true } : {}), ...(undo ? { undo, turn } : {}), ...(ugroup ? { undoGroup: ugroup, undoCount: ucount, turn } : {}), ...(helped ? { helper: helped } : {}) };
        chat.messages.push(tm);
        store.saveChat(chat);
        emit({ type: 'tool', message: tm });
        if (goal) { goals.worked(chat, tc.name); if (/^goal__/.test(tc.name)) told(); if (says) { const q = { id: store.uid(), role: 'assistant', content: says, model: chat.model, ts: Date.now() }; asked = q; } }
        const waits = /program_output$/.test(tc.name) && (Number(tc.args?.wait) > 0 || tc.args?.wait_for) && / is still running/.test(result); // a quiet build is waited for, that is no circle
        const what = crypto.createHash('sha1').update(JSON.stringify([tc.name, tc.args, status, /start_program$/.test(tc.name) ? String(result).replace(/^Program \d+/, '') : result, frames, look])).digest('hex'); if (gen?.length || waits || !seen.has(what)) news = true; seen.add(what);
      }
      if (untold.length) { chat.messages.at(-1).told = untold.map((t) => t.full); store.saveChat(chat); }
      if (asked) { chat.messages.push(asked); store.saveChat(chat); emit({ type: 'assistant', message: asked }); }
      if (goal && !goals.active(chat)) break; // it asked the user, or a check failed too often
      stale = news ? 0 : stale + 1;
      nudge = stale >= 2 ? '(Note from A. I. Studio: your last steps repeated calls you had already made, and the results were the same. Do not make them again. Try something else, or tell me what is done and what is in the way.)' : '';
      const n = step + 1, why = goal && jobWaits?.() ? 'job' : n >= most ? 'steps' : insists > 2 ? 'same' : n < FEW_STEPS ? '' : stale >= 4 ? 'same' : jobWaits?.() ? 'job' : '';
      if (why && goal) { why === 'job' ? goals.halt(chat, 'waiting', 'job') : goals.pause(chat, why); break; }
      if (why) { paused = chat.messages.at(-1).paused = { why, steps: n }; store.saveChat(chat); break; }
    }
    autoTitle(chat);
    if (goal) told();
    emit({ type: 'done', ...(paused ? { paused } : {}), ...(goal ? { goal: chat.goal } : {}) });
  } catch (err) {
    if (lesson) { if (partial) partial = null; emit({ type: 'status', text: '' }); emit({ type: 'goal', goal: chat.goal }); emit({ type: 'done', goal: chat.goal }); return; } // the goal itself was reached before that
    autoTitle(chat); // a chat stopped before its first answer still gets its name
    if (partial && (partial.content || partial.thinking)) {
      chat.messages.push({ id: store.uid(), role: 'assistant', content: partial.content, thinking: partial.thinking || undefined, model: chat.model, ts: Date.now(), stopped: true });
      store.saveChat(chat);
    }
    // the app is closing: the goal stays at work and goes on at the next start. Otherwise the user stopped it, or it is tried again in a moment
    let again = false; if (goal && goals.active(chat)) { goals.tick(chat, clocked?.()); if (signal.aborted) { if (signal.reason !== 'quit') goals.pause(chat, signal.reason === 'time' ? 'time' : 'user'); } else if (err.final) goals.pause(chat, 'error', { error: String(err.message) }); else again = goals.failed(chat, friendly(String(err.message || err), chat.model)) > 0; store.saveChat(chat); emit({ type: 'goal', goal: chat.goal }); }
    if (signal.aborted) emit({ type: 'stopped' });
    else {
      const msg = friendly(String(err.message || err), chat.model);
      chat.messages.push({ id: store.uid(), role: 'error', content: msg, ts: Date.now() });
      store.saveChat(chat);
      emit({ type: 'error', message: msg, ...(goal ? { goal: true, again } : {}) });
    }
    emit({ type: 'done', ...(goal ? { goal: chat.goal } : {}) });
  } finally { clearInterval(clock); seat.end(); }
}

function friendly(msg, model) {
  if (backends.owns(model)) return msg; // Colibri's messages already say what to do; the ones below are about Ollama
  if (/fetch failed|ECONNREFUSED/i.test(msg)) return `Can't reach Ollama at ${ollama.getHost()}. Is it running? (${msg})`;
  if (/not found/i.test(msg) && /model/i.test(msg)) return `Model "${model}" isn't installed. ${msg}`;
  if (/requires more system memory|out of memory|not enough memory/i.test(msg)) return `"${model}" is too large for this PC's free memory. Pick a smaller model. (${msg})`;
  return msg;
}

function autoTitle(chat) {
  if (chat.title && chat.title !== 'New chat') return;
  const first = chat.messages.find((m) => m.role === 'user');
  if (!first) return;
  const t = (first.content || (first.images?.length ? 'Image chat' : '')).replace(/\s+/g, ' ').trim();
  chat.title = t.length > 52 ? t.slice(0, 50).trimEnd() + '…' : t || 'New chat';
  store.saveChat(chat);
}

module.exports = { run, roomForTools, pickTools, namesConnector, toWire, fit, setClock, clockText, _asksTime: ASKS_TIME, _announces: announces };
