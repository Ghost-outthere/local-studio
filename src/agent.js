// One "turn" of a chat: stream the model, run tool calls (with approval), loop until a final answer.
const path = require('path');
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

const MAX_STEPS = 10;
const estTokens = (s) => Math.ceil((s || '').length / 3.4);

function systemPrompt(chat, settings, reg, canTools, sources) {
  const parts = [];
  if (settings.systemPrompt) parts.push(settings.systemPrompt);
  if (chat.system) parts.push(chat.system);
  const mem = notes.memory.prompt();
  if (mem) parts.push(mem);
  const proj = tools.projectContext(chat);
  if (proj) parts.push(proj);
  parts.push(`Current date and time: ${new Date().toString()}.`);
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

// Attached files are shown to the model as fenced blocks after the user's own words.
function userText(m) {
  const ok = (m.files || []).filter((f) => f.text);
  if (!ok.length) return m.content || '';
  const blocks = ok.map((f) => `--- File: ${f.name}${f.truncated ? ' (truncated)' : ''} ---\n${f.text}\n--- End of ${f.name} ---`).join('\n\n');
  return (m.content ? m.content + '\n\n' : 'The user attached these files:\n\n') + blocks;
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

// Only PNG and JPEG can be read. A picture saved earlier in another format would fail every later message in that chat.
const readable = (b64) => /^(iVBORw0KGgo|\/9j\/)/.test(b64);

const RECENT_TOOLS = 6, OLD_KEEP = 2500;
const toolCap = () => Math.max(2000, Math.min(100000, Number(store.getSettings().toolResultCap) || 12000));
// blind: known not to see pictures. Sending it one, even from long ago, makes Ollama refuse the whole question.
// made: the picture made in this chat that the newest message is about, as { data, kind }, for a model that can see it
async function madePicture(chat) {
  const s = automodel.shown(chat); if (!s) return null;
  try {
    const { nativeImage } = require('electron'), gallery = require('./gallery'), n = gallery.plain(s.file);
    if (s.kind === 'video') { const b = await require('./clips').poster(n, 480); return b ? { kind: 'video', data: [b.toString('base64')] } : null; }
    // four versions made together are all shown, smaller, so “the second one” means something
    const data = [], most = s.files.length > 1 ? 640 : 1024;
    for (const f of s.files.slice(0, 4)) {
      let img = nativeImage.createFromPath(path.join(gallery.dir(), gallery.plain(f))); if (img.isEmpty()) continue;
      const { width: w, height: h } = img.getSize(); if (Math.max(w, h) > most) img = img.resize({ ...(w >= h ? { width: most } : { height: most }), quality: 'good' });
      data.push(img.toJPEG(88).toString('base64'));
    }
    return data.length ? { kind: 'image', data } : null;
  } catch { return null; }
}
function toWire(chat, canSee = true, blind = false, made = null) {
  const out = [];
  let note = '';
  // App notes travel with the user's side of the conversation, so a model never sees them as something it wrote.
  const flush = () => {
    if (!note) return;
    const prev = out[out.length - 1];
    if (prev?.role === 'user') prev.content += '\n\n' + note;
    else out.push({ role: 'user', content: note });
    note = '';
  };
  let frames = [], picNote = false;
  // only the newest tool results go to the model in full; older ones are shortened and old pictures dropped
  const toolMsgs = chat.messages.filter((x) => x.role === 'tool');
  const old = new Set(toolMsgs.slice(0, Math.max(0, toolMsgs.length - RECENT_TOOLS)).filter((x) => String(x.content || '').length > OLD_KEEP || x.images?.length));
  const showFrames = () => {
    if (frames.length) out.push({ role: 'user', content: picNote ? '(Note from A. I. Studio: this is the picture the tool just opened.)' : '(Note from A. I. Studio: these are the still frames from the video the tool just fetched, in order.)', images: frames });
    frames = []; picNote = false;
  };
  for (const m of chat.messages) {
    if (m.role !== 'tool') showFrames();
    if (m.role === 'user') {
      const all = m.images || [], images = blind ? [] : all.filter(readable);
      const content = userText(m) + (blind && all.length ? '\n\n(Note from A. I. Studio: a picture was attached here, but this model cannot see pictures.)' : images.length < all.length ? '\n\n(Note from A. I. Studio: a picture attached here was in a format that cannot be read. To use it, attach it again.)' : '');
      const prev = out[out.length - 1];
      if (prev?.role === 'user' && prev.appNote) {
        prev.content += '\n\n' + content;
        if (images.length) prev.images = [...(prev.images || []), ...images];
        delete prev.appNote;
      } else out.push({ role: 'user', content, ...(images.length ? { images } : {}) });
    } else if (m.role === 'assistant') {
      if (m.gen?.length && !m.content && !m.tool_calls?.length) {
        const kind = m.gen[0].kind === 'video' ? 'video' : 'picture';
        note = `(Note from A. I. Studio: its ${kind} generator, not you, made ${m.gen.length > 1 ? m.gen.length + ' versions of a ' + kind : 'a ' + kind} for the request above and showed ${m.gen.length > 1 ? 'them' : 'it'} to the user.)`;
        flush();
        if (out.length) out[out.length - 1].appNote = true;
        continue;
      }
      let content = m.content || '';
      if (FAKE_IMAGE.test(content)) content = 'I did not actually make a picture or video there.';
      const o = { role: 'assistant', content };
      if (m.tool_calls?.length) o.tool_calls = m.tool_calls.map((t) => ({ function: { name: t.name, arguments: t.args || {} } }));
      if (o.content || o.tool_calls) out.push(o);
    } else if (m.role === 'tool') {
      let tc = String(m.content || '').replace(/\u0000/g, '');
      if (old.has(m)) tc = tc.slice(0, OLD_KEEP) + (tc.length > OLD_KEEP ? `\n…[older tool result shortened to save room: ${tc.length - OLD_KEEP} more characters not shown]` : '');
      if (m.images?.length && !canSee) tc += '\n(This model cannot see pictures, so the picture was not shown to it. Tell the user to pick a model marked vision.)';
      out.push({ role: 'tool', tool_name: m.name, content: tc });
      if (m.images?.length && canSee && !old.has(m)) { frames.push(...m.images); if (m.pic) picNote = true; }
    }
  }
  showFrames();
  for (const o of out) { delete o.appNote; if (typeof o.content === 'string') o.content = o.content.replace(/\u0000/g, ''); } // the model refuses NUL bytes, e.g. from a binary file read earlier
  if (made && canSee) {
    const ask = out.filter((m) => m.role === 'user').at(-1);
    if (ask) { ask.images = [...(ask.images || []), ...made.data]; ask.content += made.kind === 'video' ? '\n\n(Note from A. I. Studio: one still from the video that was made above is attached, so you can see what it shows, but not how it moves.)' : made.data.length > 1 ? `\n\n(Note from A. I. Studio: the ${made.data.length} pictures that were made above are attached in the order they are shown, first to last, so you can see them.)` : '\n\n(Note from A. I. Studio: the picture that was made above is attached, so you can see it.)'; }
  }
  const asksMade = blind && automodel.shown(chat);
  if (asksMade || (blind && chat.messages.some((m) => m.role === 'user' && m.images?.length))) {
    const ask = out.filter((m) => m.role === 'user').at(-1), it = asksMade?.kind === 'video' ? 'video' : 'picture';
    // tried on qwen2.5:7b: told only that it cannot see, it makes up what the picture shows from the words of the request
    if (ask && asksMade) ask.content += `\n\n(Note from A. I. Studio: you were not given the ${it} that was made above and you cannot see pictures. If this question is about that ${it}, do not describe it, do not guess what it shows from the request, and use no tool: say only that this model cannot see pictures, and that choosing Auto or a model marked vision at the top will answer the question. If it is about something else, just answer it, without mentioning the ${it}.)`;
    else if (ask) ask.content += '\n\n(Note from A. I. Studio: you cannot see the picture in this chat. If this message asks about the picture, use no tool and do not ask for it again: say that this model cannot see pictures, and that choosing Auto or a model marked vision at the top will answer it. Otherwise just answer, without mentioning the picture.)';
  }
  return out;
}

// Drop the oldest messages until the conversation fits the context window. Returns what was removed.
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
function pickTools(reg, budget, userText) {
  const size = (d) => estTokens(JSON.stringify(d));
  if (reg.defs.reduce((n, d) => n + size(d), 0) <= budget) return { defs: reg.defs, dropped: [] };
  const groups = new Map();
  for (const d of reg.defs) {
    const name = reg.byName[d.function.name]?.connectorName || 'Other';
    const g = groups.get(name) || groups.set(name, { name, defs: [], size: 0 }).get(name);
    g.defs.push(d); g.size += size(d);
  }
  const said = String(userText || '').toLowerCase();
  const named = (g) => { const n = g.name.toLowerCase(); const first = n.split(/[^a-z0-9]+/)[0]; return said.includes(n) || (first.length >= 5 && said.includes(first)); };
  const order = [...groups.values()].sort((a, b) => named(b) - named(a) || a.size - b.size);
  let used = 0; const keep = new Set(), dropped = [];
  for (const g of order) {
    if (used + g.size <= budget) { used += g.size; g.defs.forEach((d) => keep.add(d)); }
    else dropped.push(g.name);
  }
  return { defs: reg.defs.filter((d) => keep.has(d)), dropped };
}

// Whether the user's words name a connector: its whole name, the part in brackets, a long enough first word, or one of
// its tools exactly (“use current_datetime”). Only tool names with an underscore count; “search” is also just a word.
function namesConnector(name, text, toolNames = []) {
  const n = String(name).toLowerCase();
  const base = n.replace(/\(.*?\)/g, '').trim(), extra = (n.match(/\((.*?)\)/) || [])[1], first = base.split(/[^a-z0-9]+/)[0];
  const said = String(text || '').toLowerCase();
  return [base, extra, first.length >= 5 ? first : '', ...toolNames.filter((t) => /_/.test(t)).map((t) => t.toLowerCase())].filter(Boolean)
    .some((w) => new RegExp(`(?<![a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z0-9])`).test(said));
}

function fit(wire, sys, numCtx, reserve = 0) {
  const budget = Math.floor(numCtx * 0.85) - reserve;
  let total = estTokens(sys) + wire.reduce((n, m) => n + estTokens(m.content) + (m.images?.length || 0) * 600 + estTokens(JSON.stringify(m.tool_calls || '')), 0);
  const removed = [];
  const asked = [...wire].reverse().find((m) => m.role === 'user' && !String(m.content).startsWith('(Note from A. I. Studio'));
  while (total > budget && wire.length > 1 && wire[0] !== asked) { // never drop the question being answered
    const m = wire.shift();
    total -= estTokens(m.content) + (m.images?.length || 0) * 600;
    removed.push(m);
    // never start with an orphan tool result
    while (wire.length > 1 && wire[0].role === 'tool') { total -= estTokens(wire[0].content); removed.push(wire.shift()); }
  }
  return removed;
}

// Summarise the messages that no longer fit, so the model keeps the gist instead of losing it. Cached on the chat.
async function summarize(chat, removed, signal) {
  const prev = chat.summary && chat.summary.n <= removed.length ? chat.summary : null;
  if (prev && prev.n === removed.length) return prev.text;
  const fresh = removed.slice(prev ? prev.n : 0);
  const transcript = fresh.map((m) => `${m.role.toUpperCase()}: ${(m.content || JSON.stringify(m.tool_calls || '')).slice(0, 2500)}`).join('\n\n').slice(-14000);
  const body = {
    model: chat.model, stream: false,
    messages: [{ role: 'user', content: `${prev ? 'Existing summary of the earlier conversation:\n' + prev.text + '\n\nNew messages to fold in:\n' : 'Conversation to summarise:\n'}${transcript}\n\nWrite one compact summary (at most 200 words) as a plain list of facts. FIRST list every personal detail the user stated about themselves (name, preferences, situation) exactly as given, then their goals, decisions, names and file contents that matter, then open questions. Do not mention the assistant, do not describe what the assistant did, and do not invent anything. Output only the summary.` }],
    options: { temperature: 0.2 }, keep_alive: store.getSettings().keepAlive || '10m',
  };
  if (!backends.owns(chat.model) || backends.info(chat.model)?.thinking) body.think = false;
  let text = '';
  for await (const part of ollama.chat(body, signal)) { if (part.message?.content) text += part.message.content; }
  text = text.trim();
  if (!text) throw new Error('empty summary');
  chat.summary = { n: removed.length, text };
  store.saveChat(chat);
  return text;
}

async function run({ chat, signal, emit, approve, unattended = false, allowActions = false, useTools = true, without, started = false }) {
  const turn = store.uid(); // everything this reply changes in files can be undone together
  const settings = store.getSettings();
  const info = await ollama.modelInfo(chat.model);
  const noop = () => {};
  let canTools = useTools && (info ? info.tools : true);
  let useThink = info?.thinking ? (chat.think ?? settings.think) : undefined;
  let reg = { defs: [], byName: {}, skills: [] };
  if (!started) emit({ type: 'start', model: chat.model });

  // Colibri reads every tool description from disk before its first word, many minutes for a full set of connectors, so
  // its chats only get the ones the user has named. Looking at every message keeps a named one for the follow-ups.
  const buildReg = async () => {
    const said = chat.messages.filter((m) => m.role === 'user').map((m) => m.content).join('\n');
    const only = backends.owns(chat.model) ? (c) => namesConnector(c.name, said, tools.toolNames(c)) : undefined;
    reg = await tools.build({ chat, warn: (text) => emit({ type: 'notice', text }), only, without });
  };
  let partial = null;
  let sources = [];

  try {
    if (String(chat.model).startsWith('comfy::')) throw new Error('This chat uses a video model, which makes videos instead of text replies. Describe the video you want and send it, or pick a language model from the model menu to chat.');
    if (backends.owns(chat.model)) { await gpu.waitIdle({ signal, notice: (text) => emit({ type: 'notice', text }) }); await backends.ensureRunning((text) => emit({ type: 'notice', text }), signal); }
    await buildReg();
    if (canTools && reg.left.length) emit({ type: 'notice', text: 'Connectors are left out of Colibri chats to keep them quick. To use one, name it in your message (for example “search the web”).' });
    if (chat.library?.length) {
      const lastUser = [...chat.messages].reverse().find((m) => m.role === 'user');
      try { sources = await rag.search(chat.library, lastUser?.content || ''); }
      catch (e) { emit({ type: 'notice', text: 'Document search failed: ' + (e.message || e) }); }
      if (sources.length) emit({ type: 'sources', sources: sources.map((s) => ({ name: s.name, score: s.score })) });
    }
    const made = info?.vision ? await madePicture(chat) : null;
    for (let step = 0; step < MAX_STEPS; step++) {
      // a tool (a picture or video job) may have unloaded Colibri to free the graphics card: bring it back for this step
      if (step > 0 && backends.owns(chat.model)) { await gpu.waitIdle({ signal, notice: (text) => emit({ type: 'notice', text }) }); await backends.ensureRunning((text) => emit({ type: 'notice', text }), signal); }
      let sys = systemPrompt(chat, settings, reg, canTools, sources);
      const wire = toWire(chat, info ? !!info.vision : false, !!info && !info.vision, made);
      let numCtx = backends.owns(chat.model) ? (info?.ctx || 8192) : Math.min(chat.numCtx || settings.numCtx || 8192, info?.ctx || 1e9);
      // video frames take room: give the model a bigger window rather than dropping the question that asked for them
      if (!backends.owns(chat.model) && chat.messages.some((m) => m.role === 'tool' && m.images?.length)) numCtx = Math.max(numCtx, Math.min(16384, info?.ctx || 16384));
      let sendDefs = canTools ? reg.defs : [];
      if (!backends.owns(chat.model) && sendDefs.length) {
        const picked = pickTools(reg, Math.floor(Math.min(MAX_GROWN_CTX, info?.ctx || MAX_GROWN_CTX) * 0.65), chat.messages.filter((m) => m.role === 'user').map((m) => m.content).join('\n'));
        sendDefs = picked.defs;
        if (step === 0 && picked.dropped.length) emit({ type: 'notice', text: `Too many connector tools for this model, so these were left out of this reply: ${picked.dropped.join(', ')}. To use one, name it in your message, or switch others off under Connectors.` });
      }
      const toolTokens = sendDefs.length ? estTokens(JSON.stringify(sendDefs)) : 0;
      if (!backends.owns(chat.model)) {
        const asked = numCtx;
        numCtx = roomForTools(numCtx, toolTokens, estTokens(sys), info?.ctx);
        if (step === 0 && numCtx > asked) emit({ type: 'notice', text: `The switched-on connectors need more room, so this reply uses a ${numCtx}-token context window instead of ${asked}. It may be slower; switching off connectors you don’t need avoids that.` });
      }
      if (step === 0 && toolTokens + estTokens(sys) > numCtx * 0.85) emit({ type: 'notice', text: `This model’s ${numCtx}-token window is too small for the switched-on connectors. Switch some off under Connectors, or pick a model with a larger context.` });
      const removed = fit(wire, sys, numCtx, 400 + toolTokens);
      if (removed.length) {
        let sum = '';
        try { sum = await summarize(chat, toWire(chat).slice(0, removed.length), signal); } catch (e) { if (signal.aborted) throw e; }
        if (sum) {
          sys += `\n\nEarlier in this conversation (summary of ${removed.length} older messages that no longer fit):\n${sum}`;
          emit({ type: 'notice', text: `Long conversation: the ${removed.length} oldest message(s) were summarised to fit the ${numCtx}-token context window.` });
        } else emit({ type: 'notice', text: `Conversation is longer than the ${numCtx}-token context window; ${removed.length} oldest message(s) were left out of this reply. Raise the context length in Settings if you need more.` });
      }
      const body = {
        model: chat.model,
        messages: [{ role: 'system', content: sys }, ...wire],
        options: { temperature: chat.temperature ?? settings.temperature, num_ctx: numCtx },
        keep_alive: settings.keepAlive || '10m',
      };
      if (sendDefs.length) body.tools = sendDefs;
      if (useThink !== undefined) body.think = useThink;

      partial = { content: '', thinking: '', calls: [], final: null, t0: Date.now(), tFirst: 0 };
      const unwatch = backends.owns(chat.model) ? backends.watch((text) => emit({ type: 'status', text })) : null;
      try {
        for await (const part of ollama.chat(body, signal)) {
          const m = part.message || {};
          if (part.notice) emit({ type: 'notice', text: part.notice });
          if (!partial.tFirst && (m.content || m.thinking || m.tool_calls)) partial.tFirst = Date.now();
          if (m.thinking && !partial.tThink0) partial.tThink0 = Date.now();
          if (m.content && partial.tThink0 && !partial.tThink1) partial.tThink1 = Date.now();
          if (m.thinking) { partial.thinking += m.thinking; emit({ type: 'delta', thinking: m.thinking }); }
          if (m.content) { partial.content += m.content; emit({ type: 'delta', content: m.content }); }
          if (m.tool_calls?.length) partial.calls.push(...m.tool_calls);
          if (part.done) partial.final = part;
        }
      } catch (err) {
        if (signal.aborted) throw err;
        const msg = String(err.message || err);
        if (body.tools && /does not support tools|tools? .*not supported/i.test(msg)) {
          canTools = false; ollama.markNoTools(chat.model); emit({ type: 'notice', text: `${chat.model} doesn't support tools — continuing without connectors.` });
          step--; continue;
        }
        if (body.think !== undefined && /does not support thinking|think.*not supported/i.test(msg)) {
          useThink = undefined; ollama.markNoThinking(chat.model); step--; continue;
        }
        throw err;
      } finally {
        unwatch?.();
      }

      const f = partial.final || {};
      const genMs = (f.eval_duration || 0) / 1e6;
      const asst = {
        id: store.uid(), role: 'assistant', content: partial.content, thinking: partial.thinking || undefined,
        model: chat.model, ...(chat.auto && chat.autoWhy ? { auto: chat.autoWhy } : {}), ts: Date.now(),
        stats: {
          tokens: f.eval_count || 0, promptTokens: f.prompt_eval_count || 0,
          tps: genMs > 0 ? +((f.eval_count || 0) / (genMs / 1000)).toFixed(1) : 0,
          totalMs: Date.now() - partial.t0, loadMs: Math.round((f.load_duration || 0) / 1e6), thinkMs: partial.tThink0 ? (partial.tThink1 || Date.now()) - partial.tThink0 : undefined,
        },
      };
      if (sources.length && asst.content) asst.sources = sources.map((s) => ({ name: s.name, file: s.file, score: s.score, text: s.text.slice(0, 600) }));
      if (partial.calls.length) asst.tool_calls = partial.calls.map((c) => ({ id: store.uid(), name: c.function?.name || '', args: c.function?.arguments || {} }));
      if (!asst.tool_calls) asst.warning = fakeAction(asst.content) || undefined;
      chat.messages.push(asst);
      store.saveChat(chat);
      emit({ type: 'assistant', message: asst });
      partial = null;
      if (!asst.tool_calls) break;

      for (const tc of asst.tool_calls) {
        const t = reg.byName[tc.name];
        let result, status = 'done', gen, undo, ugroup, ucount; let frames; let picFrames = false;
        let decision = 'allow', policyNote = '';
        if (!t) { result = `Error: no tool named "${tc.name}" is available.`; status = 'error'; }
        else {
          let needsOk = t.approval === 'ask' || (t.approval === 'smart' && t.risk !== 'read');
          // this chat's own limits on shell commands
          const pol = shellpolicy.check(chat, t.connectorId, t.tool, tc.args || {});
          const safe = require('./safemode').active(); // safe mode: everything that changes something asks, whatever the limits say
          if (safe && t.risk !== 'read') needsOk = true;
          if (pol.action === 'deny') { decision = 'deny'; needsOk = false; policyNote = pol.reason; }
          else if (pol.action === 'auto' && !unattended && !safe) { needsOk = false; decision = 'auto'; }
          if (pol.cwd && !(tc.args || {}).cwd) tc.args = { ...(tc.args || {}), cwd: pol.cwd };
          if (needsOk) {
            if (unattended) decision = allowActions && !safe ? 'allow' : 'deny';
            else decision = await approve({ callId: tc.id, name: tc.name, connector: t.connectorName, tool: t.tool, args: tc.args, risk: t.risk, key: `${t.connectorId}:${t.tool}`, why: safe && t.risk !== 'read' ? 'Safe mode is on, so every action asks first.' : pol.reason || '', safe: safe && t.risk !== 'read' });
          }
          if (decision === 'deny') { result = policyNote ? 'Denied by this chat\'s shell limits: ' + policyNote : unattended ? (safe ? 'Denied: safe mode is on, so scheduled runs cannot take actions.' : 'Denied: this scheduled run is not allowed to take actions.') : 'The user denied this tool call.'; status = 'denied'; }
          else {
            emit({ type: 'toolRunning', callId: tc.id });
            try { const rr = await t.run(tc.args || {}, { signal, chat, turn, notice: (text) => emit({ type: 'notice', text }), progress: (p) => emit({ type: 'progress', ...p }) }); if (rr && typeof rr === 'object' && 'text' in rr) { gen = rr.gen; undo = rr.undo; ugroup = rr.undoGroup; ucount = rr.undoCount; frames = rr.images?.length ? rr.images : undefined; result = tools.capResult(String(rr.text), toolCap()); picFrames = !!rr.pic; } else result = tools.capResult(String(rr), toolCap()); }
            catch (e) { if (signal.aborted) throw e; result = 'Error: ' + (e.message || e); status = 'error'; }
          }
        }
        audit.record({ chatId: chat.id, chatTitle: chat.title, model: chat.model, unattended, connector: t?.connectorName || '', tool: t?.tool || tc.name, risk: t?.risk || '', decision, status, args: tc.args, result, undo, project: chat.project });
        const tm = { id: store.uid(), role: 'tool', callId: tc.id, name: tc.name, content: result, status, ts: Date.now(), ...(gen ? { gen } : {}), ...(frames ? { images: frames } : {}), ...(picFrames ? { pic: true } : {}), ...(undo ? { undo, turn } : {}), ...(ugroup ? { undoGroup: ugroup, undoCount: ucount, turn } : {}) };
        chat.messages.push(tm);
        store.saveChat(chat);
        emit({ type: 'tool', message: tm });
      }
      if (step === MAX_STEPS - 1) emit({ type: 'notice', text: 'Stopped after the maximum number of tool steps.' });
    }
    autoTitle(chat);
    emit({ type: 'done' });
  } catch (err) {
    autoTitle(chat); // a chat stopped before its first answer still gets its name
    if (partial && (partial.content || partial.thinking)) {
      chat.messages.push({ id: store.uid(), role: 'assistant', content: partial.content, thinking: partial.thinking || undefined, model: chat.model, ts: Date.now(), stopped: true });
      store.saveChat(chat);
    }
    if (signal.aborted) emit({ type: 'stopped' });
    else {
      const msg = friendly(String(err.message || err), chat.model);
      chat.messages.push({ id: store.uid(), role: 'error', content: msg, ts: Date.now() });
      store.saveChat(chat);
      emit({ type: 'error', message: msg });
    }
    emit({ type: 'done' });
  }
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

module.exports = { run, roomForTools, pickTools, namesConnector, toWire };
