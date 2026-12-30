// Extra model providers that speak the OpenAI chat protocol. Today: Colibri (https://github.com/JustVugg/colibri),
// a local engine for very large open models. Its models appear next to the Ollama ones, named "colibri::<id>".
// chat() takes Ollama-shaped requests and yields Ollama-shaped parts, so the agent loop needs no changes.
const fs = require('fs');
const longFetch = require('./longfetch');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');
const store = require('./store');
const share = require('./share');
const turns = require('./turns');

const PREFIX = 'colibri::';
const owns = (name) => typeof name === 'string' && name.startsWith(PREFIX);
const bare = (name) => (owns(name) ? name.slice(PREFIX.length) : name);

const cfg = () => {
  const s = store.getSettings();
  return { enabled: s.colibriEnabled !== false, url: String(s.colibriUrl || 'http://127.0.0.1:8000').replace(/\/+$/, '').replace(/\/v1$/, ''), key: s.colibriKey || '' };
};
const headers = (extra) => ({ 'content-type': 'application/json', ...(cfg().key ? { authorization: 'Bearer ' + cfg().key } : {}), ...extra });

// Colibri takes at most 8 connections from one PC and drops every further one, a question too. So one that only asks how it is
// doing is closed after the answer, instead of being kept for the next time
const brief = (ms) => ({ headers: headers({ connection: 'close' }), signal: AbortSignal.timeout(ms) });
async function getJson(p, ms = 2500) {
  const r = await fetch(cfg().url + p, brief(ms));
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

// ---------------- model list ----------------
let cache = [];
const noPictures = new Set(); // models whose server turned out to be unable to read pictures (missing add-ons)
const NO_TOOLS = /inkling|olmoe/i;           // engines whose API refuses tool declarations (Colibri docs)
const THINKS = /qwen3[68]|qwen4|glm|kimi|mimo|deepseek/i;

async function listModels() {
  const c = cfg();
  if (!c.enabled) return (cache = []);
  try {
    const [m, h] = await Promise.all([getJson('/v1/models'), getJson('/health').catch(() => ({}))]);
    // while it starts or is busy it may give its models but not yet its kind. Then what was known before counts: a model that is
    // not told to leave thinking out thinks for minutes, and nobody sees why
    const before = new Map((store.getSettings().colibriLast || []).map((x) => [x.id, x]));
    cache = (m.data || []).map((x) => {
      const was = h.arch ? null : before.get(x.id), arch = String(h.arch || was?.family || '');
      const mods = x.input_modalities || h.input_modalities || (was?.vision ? ['text', 'image'] : ['text']);
      const ctx = x.context_length || x.max_model_len || h.context_tokens || was?.ctx || 0;
      const vision = mods.includes('image') && !noPictures.has(PREFIX + x.id);
      const tools = !NO_TOOLS.test(arch + ' ' + x.id);
      const thinking = THINKS.test(arch + ' ' + x.id);
      const caps = ['completion', ...(vision ? ['vision'] : []), ...(tools ? ['tools'] : []), ...(thinking ? ['thinking'] : [])];
      return {
        name: PREFIX + x.id, display: x.id, provider: 'colibri', providerLabel: 'Colibri', sizeLabel: 'Colibri',
        size: 0, sizeGB: 0, digest: 'colibri:' + x.id, family: arch, params: '', quant: '', ctx,
        caps, vision, tools, thinking, embedding: false, chat: true, cloud: false, modified: '', fit: '',
        description: (m.models || []).find((y) => y.name === x.id)?.description || '',
      };
    });
    store.setSettings({ colibriLast: cache.map((m) => ({ id: m.display, ctx: m.ctx, vision: m.vision, tools: m.tools, thinking: m.thinking, family: m.family })) });
  } catch {
    // Not answering: if Colibri is installed, keep its last-seen models in the list so they can be picked; they start it on use.
    cache = [];
    if (installInfo().installed) {
      cache = (store.getSettings().colibriLast || []).map((x) => ({
        name: PREFIX + x.id, display: x.id, provider: 'colibri', providerLabel: 'Colibri', sizeLabel: 'stopped',
        size: 0, sizeGB: 0, digest: 'colibri:' + x.id, family: x.family || '', params: '', quant: '', ctx: x.ctx || 0,
        caps: ['completion'], vision: !!x.vision, tools: x.tools !== false, thinking: !!x.thinking, embedding: false, chat: true, cloud: false, modified: '', fit: '',
        offline: true, description: 'Colibri is stopped — it starts automatically when you use this model.',
      }));
    }
  }
  return cache;
}
// Start Colibri if it is installed but not answering (used before a chat with one of its models).
// wait for work that goes on by itself; Stop ends the waiting, not the work
const orStopped = (work, signal) => (!signal ? work : new Promise((resolve, reject) => {
  const off = () => reject(Object.assign(new Error('Stopped'), { name: 'AbortError' }));
  work.then(resolve, reject).finally(() => signal.removeEventListener('abort', off));
  if (signal.aborted) off(); else signal.addEventListener('abort', off, { once: true });
}));
// a Colibri that is still loading cannot be unloaded yet: whoever needs the card waits for it
async function settled({ signal, notice } = {}) {
  if (!loading) return;
  notice?.('Colibri is still loading its model. This starts when it has finished, so the two do not need the graphics card at once…');
  await orStopped(loading.promise.catch(() => {}), signal);
}
const isLoading = () => !!loading;
// ---------------- questions that were stopped ----------------
// The engine lets go of a stopped question within half a second, or within about six when it got little of the graphics card.
// But it has also been seen to read on for more than half an hour. Until it lets go it is busy with something nobody waits
// for, so the app counts the questions it has open, and those it gave up
let open = 0, left = 0, leftAt = 0;
const works = (s) => (s?.active || 0) + (s?.queued || 0);
const abandoned = (s) => left > 0 && !open && works(s) > 0 && works(s) <= left; // s: { active, queued } from /health
// It gets as long to let go as loading it again would take (seconds; a very large model can need minutes for that)
let loadSecs = 30; const patience = () => Math.min(300, Math.max(10, loadSecs));
async function past(notice, signal) {
  for (let said = false; ; said = true) {
    const h = await getJson('/health', 3000).catch(() => null), l = h?.live?.[0], since = (Date.now() - leftAt) / 1000;
    if (l && l.elapsed_s < since - 3) left = 0; // begun after the stop, so it is somebody else's
    if (!abandoned(h?.scheduler)) return ensureRunning(notice, signal); // it has let go by now
    if (since > patience() && (!got || got.id === chosenId())) break;
    if (!said) notice?.('Colibri is still reading the question you stopped. As soon as it lets go of it, yours comes next…');
    await orStopped(new Promise((r) => setTimeout(r, 1000)), signal);
  }
  await again(notice, signal, 'Colibri doesn’t let go of the question you stopped. So it loads again first, which takes a minute or two…', false);
}
async function ensureRunning(notice, signal) {
  if (!cfg().enabled) throw new Error('Colibri models are switched off. Switch on “Use Colibri models” in Settings, or choose another model for this chat.');
  const st = loading ? {} : await status({ quick: true });
  if (st.running) {
    if (abandoned(st.health)) return past(notice, signal);
    await beforeAsk().catch(() => {}); // an Ollama model that is still loaded gives the card and the memory back
    if (!got) weighRunning(); // it was loaded before this app was opened: looked up meanwhile
    else if (tight() && !st.health?.active && !st.health?.queued && await roomy()) await again(notice, signal, 'Colibri was loaded while another program had the graphics card, so it was slow. Now there is room: it loads again first, which takes a minute or two…');
    return;
  }
  if (!installInfo().installed) throw new Error('Colibri isn’t installed.');
  notice?.('Colibri is stopped — starting it now. Loading the model takes a minute or two…'); vain = 0;
  await orStopped(start({ quiet: true }), signal); // after Stop it keeps loading, so the next message is quicker
  if (tight()) notice?.(share.why(got));
}
const info = (name) => cache.find((m) => m.name === name) || null;
const markNoTools = (name) => { const m = info(name); if (m) m.tools = false; };
const markNoThinking = (name) => { const m = info(name); if (m) m.thinking = false; };

// ---------------- its share of the graphics card (share.js) ----------------
let got = null, stuck = '', weighing = null, turn = 0, vain = 0; // got: { id, mb, other, ram, name, hope, held, moved } of the engine that is running now; stuck: a model that could not be stopped
let room = async () => null; // { usedMB, totalMB } of the card, or null while a job of this app has it
const setRoom = (fn) => { room = fn; };
const best = (id) => Number(store.getSettings().colibriBest?.[id]) || 0;
const sizeMB = (id) => { try { return folderSize(path.join(path.dirname(setup().model_dir || ''), id)) / 2 ** 20; } catch { return 0; } };
const setBest = (id, mb) => store.setSettings({ colibriBest: { ...store.getSettings().colibriBest, [id]: mb } });
const chosenId = () => { const def = setup().model_dir || '', id = store.getSettings().colibriModel; return id && def && fs.existsSync(path.join(path.dirname(def), id, 'config.json')) ? id : folderId(def); }; // what launch() loads
const plan = (id) => new Promise((resolve) => { // it only calculates and loads nothing; null if it cannot tell
  execFile('cmd.exe', ['/c', 'call', installInfo().cmd, 'plan', '--model', path.join(path.dirname(setup().model_dir || ''), id), '--gpu', 'auto', '--json'], { windowsHide: true, timeout: 20000, maxBuffer: 4e6 }, (e, out) => { try { resolve(JSON.parse(String(out).slice(String(out).indexOf('{')))); } catch { resolve(null); } });
});
async function weigh(id, fresh) {
  const mine = ++turn; got = near = null; if (fresh) stuck = ''; // started from here, so it can be stopped from here
  if (!id || setup().backend !== 'cuda') return;
  const r = await share.look(path.dirname(installInfo().cmd || '')).catch(() => null); if (!r?.mb) return;
  const hope = best(id) ? 0 : share.hope(await plan(id)), held = share.pushed(r, best(id) || hope), moved = share.moved(r, sizeMB(id)); if (mine !== turn) return; // stopped or started again meanwhile
  if (fresh && r.mb > best(id) && !held && !share.little(r.mb, hope / 2)) setBest(id, r.mb); // compared is always the moment after loading: at work it may take more
  got = { id, ...r, hope, held, moved }; near = { ...r, at: Date.now() };
}
function weighRunning() { weighing ||= runningDir().then((d) => (loading ? null : weigh(folderId(d)))).catch(() => {}).finally(() => { weighing = null; }); return weighing; }
// what it got is compared with the most it ever got. Not known yet: with what it planned to take, if another program has the rest
// of that, and otherwise with half of it, because some engines take a part only when they work
const goal = () => best(got.id) || (got.held ? got.hope : got.hope / 2);
const tight = () => !!got && got.id !== stuck && !got.moved && share.little(got.mb, goal()) && got.id === chosenId();
// Another program at work on the card makes every answer slow, for as long as it is there. Loading again would not help, but the line says
// why it takes so long. So when a question takes longer than 15 seconds, the app looks who is there, and now and then again
let near = null, looks = false; // the last look: { mb, other, ram, name, at }
function glance() {
  if (looks) return; looks = true; const mine = turn;
  share.look(path.dirname(installInfo().cmd || '')).catch(() => null).then((r) => { looks = false; if (mine === turn) near = { ...r, at: Date.now() }; });
}
// it had enough, and the last look says that Windows has given most of it to somebody else meanwhile
const want = () => best(got.id) || got.mb;
const lost = () => !!got && got.id !== stuck && got.id === chosenId() && !tight() && share.lost(near, want());
function beside(secs) {
  if (!got || tight()) return '';
  const age = near ? Date.now() - near.at : Infinity, there = age < 45000 && near.other > 1000 && share.pushed(near, best(got.id) || got.hope);
  if (age > (there ? 15000 : 30000) && (there || secs >= 15)) glance();
  return there ? ` · slower than usual, because ${share.who(near.name)} is using the graphics card too` : secs >= 15 && age < 45000 && lost() ? ' · very slow, because it was pushed off the graphics card. It loads again by itself if that stays so' : '';
}
async function roomy(mb = got?.mb, most = got && (best(got.id) || got.hope)) { const c = await room().catch(() => null); return !!c && !!got && share.enough(c.totalMB - c.usedMB, mb, most); }
async function again(notice, signal, text, more = true) { // more: because it can get more of the card now
  const id = got?.id || chosenId(), mb = got?.mb || 0; notice?.(text);
  const r = await orStopped(track(id, async () => { await halt(); return launch({ quiet: true }); }), signal);
  if (r?.already) { stuck = id; return; } // started from an administrator window, for example: it cannot be stopped from here
  if (!more || got?.id !== id || got.mb >= mb * 1.3) vain = 0;
  else if (!got.held) return setBest(id, got.mb); // it takes no more than before, and nobody else has the card: so this is what it gets
  else if (++vain > 1) { stuck = id; return; } // another program was quicker twice: left as it is until the next start
  if (tight()) notice?.(share.why(got));
}
// A question that is still being read when there is room on the card again: starting over takes minutes instead of an hour.
// There are two kinds. An engine that got too little when it loaded keeps to that. And one that had enough can lose it in the middle
// of a question, to a program that needs a lot of memory: it goes on without the card then, also when that program has gone, and
// took over an hour and a half for a step of a minute and a half. That one starts over as well when it has begun to write and gets no
// further, if whoever asked can take back what is shown already (fresh).
const TRIES = 2; // for one question. After that it goes on as it is
async function* steady(body, signal, fresh) {
  for (let n = 0; ; n++) {
    const own = new AbortController(), asked = Date.now(); let begun = false, over = false, done = false, seen = 0, looking = false, poor = false, last = 0;
    const alone = async () => {
      const s = await getJson('/health', 3000).catch(() => null), l = s?.live?.[0]; if (s?.scheduler?.active !== 1 || s.scheduler.queued || !l) return false;
      return (l.state === 'reading' && !l.tokens) || (!poor && l.state === 'writing' && l.tok_s_now < 1 && l.elapsed_s - l.read_s > 10 && (!begun || fresh));
    };
    const t = n < TRIES && setInterval(async () => {
      if (looking || over || done || loading || !got) return;
      looking = true;
      try {
        poor = tight();
        if (poor ? begun : !missing()) return;
        seen = (await roomy(poor ? got.mb : near.mb || 0, poor ? undefined : want())) && (await alone()) ? seen + 1 : 0;
      } finally { looking = false; }
      if (seen > 1 && !over && !done && !(poor && begun)) { over = true; own.abort(); } // twice in a row: not just a gap between two jobs of the other program
    }, LOOK);
    // the same, but Windows needs seconds to tell what the engine has. So it is asked now and then, and every answer counts once
    const missing = () => {
      const at = near?.at > asked ? near.at : 0, now = Date.now();
      if (now - asked > LATE && now - at > (at && lost() ? LATE : 2 * LATE)) glance();
      if (!at || !lost()) { seen = 0; return false; }
      if (at === last) return false;
      last = at; if (near.other > 1000) beforeAsk().catch(() => {}); return true;
    };
    if (t) t.unref?.();
    try {
      for await (const part of ask(body, AbortSignal.any([signal, own.signal].filter(Boolean)))) { if (over) break; if (part.message) begun = true; if (part.done) done = true; yield part; }
      if (!over) return;
    } catch (e) { if (!over || signal?.aborted) throw e; } finally { clearInterval(t); }
    if (begun) yield { fresh: true };
    yield { notice: poor ? 'There is room on the graphics card again. Colibri loads again, so it answers at full speed. Your message is sent again by itself…'
      : 'Another program had pushed Colibri off the graphics card, and it didn’t come back by itself. Now there is room, so Colibri loads again, which takes a minute or two. Then it does this step once more…' };
    await again(null, signal, undefined, poor);
  }
}
// seat: its turn beside Ollama models, see turns.js. Whoever asks several times has taken it already
async function* chat(body, signal, { seat = turns.seat('colibri'), fresh = false } = {}) {
  const was = halts;
  try {
    yield* seat.turn(signal);
    if (halts !== was) { yield { notice: 'Colibri made room for another model. It loads again now, which takes a minute or two…' }; await ensureRunning(null, signal); }
    yield* steady(body, signal, fresh);
  } finally { seat.rest(); }
}
let LOOK = 5000, LATE = 15000; const setLook = (ms, late = LATE) => { LOOK = ms; LATE = late; };

// ---------------- idle tracking (so Colibri can be unloaded after a quiet spell) ----------------
let lastUsed = Date.now();
const touch = () => { lastUsed = Date.now(); };
const idleFor = () => Date.now() - lastUsed;

// ---------------- chat ----------------
// Colibri refuses a request over 4 MB and closes the connection while it is still being sent, which looks like it is
// not running. One phone photo or screenshot can pass that, so large pictures are made smaller before they are sent.
const MAX_BODY = 4 * 1024 * 1024;
const BIG_IMAGE = 500 * 1024; // base64 characters; anything longer is redrawn as a smaller JPEG
function shrink(b64) {
  if (b64.length <= BIG_IMAGE) return b64;
  try {
    const { nativeImage } = require('electron');
    let img = nativeImage.createFromBuffer(Buffer.from(b64, 'base64'));
    if (img.isEmpty()) return b64;
    const { width, height } = img.getSize();
    const scale = 1280 / Math.max(width, height);
    if (scale < 1) img = img.resize({ width: Math.round(width * scale), height: Math.round(height * scale), quality: 'best' });
    const out = img.toJPEG(85).toString('base64');
    return out.length < b64.length ? out : b64;
  } catch { return b64; }
}
// Colibri takes one picture per request. Several that arrived together (the stills of a video) become one grid.
function grid(images) {
  if (images.length < 2) return images[0];
  const { nativeImage } = require('electron');
  const pics = images.map((b) => nativeImage.createFromBuffer(Buffer.from(b, 'base64'))).filter((p) => !p.isEmpty()).map((p) => p.resize({ width: Math.min(512, p.getSize().width), quality: 'best' }));
  if (pics.length < 2) return images[0];
  const cols = Math.ceil(Math.sqrt(pics.length)), rows = Math.ceil(pics.length / cols), gap = 8;
  const cw = Math.max(...pics.map((p) => p.getSize().width)), ch = Math.max(...pics.map((p) => p.getSize().height));
  const width = cols * cw + (cols - 1) * gap, height = rows * ch + (rows - 1) * gap;
  const sheet = Buffer.alloc(width * height * 4, 255); // white between the pictures
  pics.forEach((p, n) => {
    const { width: w, height: h } = p.getSize(), px = p.toBitmap();
    const left = (n % cols) * (cw + gap), top = Math.floor(n / cols) * (ch + gap);
    for (let y = 0; y < h; y++) px.copy(sheet, ((top + y) * width + left) * 4, y * w * 4, (y + 1) * w * 4);
  });
  return nativeImage.createFromBitmap(sheet, { width, height }).toJPEG(85).toString('base64');
}
// Pictures ready for this model: none for a text-only one, otherwise just the newest, made small enough to send.
function fitImages(messages, vision) {
  const note = (m, images, text) => ({ ...m, images, content: `${m.content || ''}\n(Note from A. I. Studio: ${text})`.trim() });
  const last = messages.map((m) => !!m.images?.length).lastIndexOf(true);
  return messages.map((m, i) => {
    if (!m.images?.length) return m;
    if (!vision) return note(m, undefined, 'a picture was attached here, but you cannot see pictures in this chat.');
    if (i !== last) return note(m, undefined, 'an earlier picture was here. Only the newest one can be shown to you.');
    const one = shrink(grid(m.images));
    return m.images.length > 1 ? note(m, [one], `the ${m.images.length} pictures are combined into one grid, in order from left to right, then top to bottom.`) : { ...m, images: [one] };
  });
}
const mime = (b64) => (b64.startsWith('/9j/') ? 'image/jpeg' : 'image/png');

function toOpenAI(messages) {
  const out = [], pending = [];
  let n = 0;
  for (const m of messages) {
    if (m.role === 'user') {
      // the picture goes before the words: the other way round, Colibri's model often misses a picture sent later in a chat
      if (m.images?.length) out.push({ role: 'user', content: [...m.images.map((b) => ({ type: 'image_url', image_url: { url: `data:${mime(b)};base64,${b}` } })), { type: 'text', text: m.content || '' }] });
      else out.push({ role: 'user', content: m.content || '' });
    } else if (m.role === 'assistant') {
      const o = { role: 'assistant', content: m.content || '', ...(m.thinking ? { reasoning_content: m.thinking } : {}) };
      if (m.tool_calls?.length) {
        o.tool_calls = m.tool_calls.map((t) => {
          const id = 'call_' + ++n;
          pending.push({ id, name: t.function?.name });
          return { id, type: 'function', function: { name: t.function?.name, arguments: JSON.stringify(t.function?.arguments || {}) } };
        });
      }
      out.push(o);
    } else if (m.role === 'tool') {
      const i = pending.findIndex((p) => p.name === m.tool_name);
      const id = i >= 0 ? pending.splice(i, 1)[0].id : 'call_' + ++n;
      out.push({ role: 'tool', tool_call_id: id, content: m.content || '' });
    } else out.push({ role: m.role, content: m.content || '' });
  }
  return out;
}

async function readError(r) {
  let t = await r.text(), msg = t;
  try { const j = JSON.parse(t); msg = j.error?.message || j.error || j.message || t; } catch {}
  return String(msg || `HTTP ${r.status}`).slice(0, 600);
}

// Colibri's server stays up when its engine goes, and starts a new one. Until it has noticed, it drops a request or fails it
// at once, and right after a start it can do the same. Nothing of the reply has been written then, so the question is asked again.
const ASK_AGAIN = [1500, 3000, 6000];
let halts = 0, halted = 0; // how often, and when this app last stopped Colibri: a request that ended with it is not asked again
const serverThere = () => fetch(cfg().url + '/health', brief(3000)).then((r) => r.text()).then(() => true, () => false);

async function* ask(body, signal) {
  let over = false; open++;
  try { yield* talk(body, signal); over = true; } finally { open--; if (!over && signal?.aborted) { left++; leftAt = Date.now(); } }
}
async function* talk(body, signal) {
  touch();
  const c = cfg();
  if (!info(body.model)) await listModels();
  const req = { model: bare(body.model), messages: toOpenAI(fitImages(body.messages, info(body.model)?.vision !== false)), stream: true, stream_options: { include_usage: true } };
  if (body.options?.temperature != null) req.temperature = body.options.temperature;
  if (body.tools?.length) req.tools = body.tools;
  if (body.think !== undefined) { req.enable_thinking = !!body.think; req.reasoning_effort = body.think ? 'medium' : 'none'; }

  let r, msg = '';
  const payload = JSON.stringify(req), asked = Date.now();
  const tooBig = 'This chat is too large for Colibri, which accepts 4 MB per request. Start a new chat, or attach a smaller file.';
  if (Buffer.byteLength(payload) > MAX_BODY && !process.env.COLI_MAX_BODY) throw new Error(tooBig);
  for (let n = 0; ; n++) {
    let gone = null;
    try {
      r = await longFetch(c.url + '/v1/chat/completions', { method: 'POST', headers: headers(), body: payload, signal });
      msg = r.ok ? '' : await readError(r);
      if (r.status === 500 && /engine failed/i.test(msg)) gone = new Error('Colibri’s engine stopped before it could answer. It may have run out of memory. Try again: it starts by itself.');
    } catch (e) {
      if (signal?.aborted) throw e;
      const code = e.cause?.code || e.message;
      if (!/ECONNRESET|EPIPE/.test(code)) throw new Error(`Can't reach Colibri at ${c.url} — is it running? Start it from the Models screen. (${code})`);
      gone = new Error(`Colibri dropped the connection before answering (${code}). It may have been restarting or switching models. Try again.`);
    }
    if (!gone) break;
    if (n >= ASK_AGAIN.length || halted > asked || !(await serverThere())) throw gone;
    if (!n) yield { notice: 'Colibri wasn’t ready for this message yet. It is sent again by itself in a moment…' };
    await orStopped(new Promise((x) => setTimeout(x, ASK_AGAIN[n])), signal);
    if (halted > asked || !(await serverThere())) throw gone;
    await ensureRunning(null, signal);
  }
  if (!r.ok) {
    // Colibri lists a model as able to see, but its Python lacks what it needs to read pictures: go on without them
    if (/image support needs/i.test(msg) && !noPictures.has(body.model)) {
      noPictures.add(body.model);
      const m = info(body.model); if (m) m.vision = false;
      yield* talk(body, signal);
      return;
    }
    if (req.tools && /tool/i.test(msg) && r.status === 400) throw new Error('This model does not support tools: ' + msg);
    if (r.status === 401 || r.status === 403) throw new Error('Colibri rejected the API key — check it in Settings → Colibri. ' + msg);
    if (r.status === 429 || r.status === 503) throw new Error('Colibri is busy with another request. Try again in a moment. If that takes too long, stop Colibri in Models: your next message starts it again. ' + msg);
    throw new Error(msg);
  }

  const calls = new Map();
  let ended = false; // Colibri marks the end of a reply. Without that mark it was cut off: closing the connection looks the same as finishing
  let tFirst = 0, usage = null, why = '', lead = true; // the template emits blank lines between reasoning and answer
  const reader = r.body.getReader(), dec = new TextDecoder();
  let buf = '';
  const handle = function* (data) {
    if (data === '[DONE]') { ended = true; return; }
    let j; try { j = JSON.parse(data); } catch { return; }
    if (j.error) throw new Error(j.error.message || JSON.stringify(j.error));
    if (j.usage) usage = j.usage;
    if (j.choices?.[0]?.finish_reason) why = j.choices[0].finish_reason;
    if (j.usage || why) ended = true;
    const d = j.choices?.[0]?.delta;
    if (!d) return;
    const think = d.reasoning_content ?? d.reasoning;
    let text = d.content || '';
    if (lead && text) { text = text.replace(/^\s+/, ''); if (text) lead = false; }
    if (think || text) { if (!tFirst) tFirst = Date.now(); yield { message: { ...(text ? { content: text } : {}), ...(think ? { thinking: think } : {}) } }; }
    for (const t of d.tool_calls || []) {
      const k = t.index ?? calls.size;
      const cur = calls.get(k) || { name: '', args: '' };
      if (t.function?.name) cur.name += t.function.name;
      if (t.function?.arguments) cur.args += typeof t.function.arguments === 'string' ? t.function.arguments : JSON.stringify(t.function.arguments);
      calls.set(k, cur); // it comes in one piece when it is finished, so it says nothing about the speed
    }
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.search(/\r?\n\r?\n/)) >= 0) {
      const block = buf.slice(0, i); buf = buf.slice(i).replace(/^\r?\n\r?\n/, '');
      const data = block.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('');
      if (data) yield* handle(data);
    }
  }
  if (buf.trim()) { const data = buf.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join(''); if (data) yield* handle(data); }
  if (!ended && signal?.aborted) throw Object.assign(new Error('Stopped'), { name: 'AbortError' });
  if (!ended) throw new Error('Colibri stopped in the middle of this reply. It may have been closed or run out of memory. Try again: it starts by itself.');
  if (calls.size) {
    const tool_calls = [...calls.values()].filter((x) => x.name).map((x) => {
      let args = {}; try { args = x.args ? JSON.parse(x.args) : {}; } catch { args = { _raw: x.args }; }
      return { function: { name: x.name, arguments: args } };
    });
    if (tool_calls.length) yield { message: { tool_calls } };
  }
  touch();
  yield { done: true, done_reason: why, prompt_eval_count: usage?.prompt_tokens || 0, eval_count: usage?.completion_tokens || 0, eval_duration: tFirst ? (Date.now() - tFirst) * 1e6 : 0, load_duration: 0 };
}

// ---------------- what it is doing ----------------
// A large model can read a long chat for many minutes before the first word, and sends nothing meanwhile. Its /health
// does say what it is working on, so that is asked every couple of seconds and turned into a line for the chat.
const took = (s) => (s < 60 ? `${Math.floor(s)}s` : s < 3600 ? `${Math.floor(s / 60)}m ${Math.floor(s % 60)}s` : `${Math.floor(s / 3600)}h ${Math.floor(s % 3600 / 60)}m`);
const count = (n) => Math.round(n || 0).toLocaleString('en-US');

function describe(h) {
  const live = h?.live?.[0];
  if (!live) return h?.scheduler?.queued ? 'Waiting for Colibri to finish another request…' : '';
  const waiting = beside(live.elapsed_s || 0) + (h.scheduler?.queued ? ` · ${h.scheduler.queued} more waiting its turn` : '');
  if (live.state === 'writing') {
    const speed = live.tok_s_now || live.tok_s;
    return `Colibri is writing · ${count(live.tokens)} tokens${speed ? ` at ${speed.toFixed(1)} a second` : ''}${waiting}`;
  }
  return `Colibri is reading your chat · ${count(live.prompt_tokens)} tokens · ${took(live.elapsed_s || 0)} so far${tight() ? ` · slower than usual, because ${share.had(got)} had the graphics card` : ''}${waiting}`;
}

// Calls report(line) until the returned function is called. '' means there is nothing to add.
function watch(report, { every = 2000, quiet = 30000, timeout = 5000 } = {}) {
  let timer = null, done = false, last = Date.now();
  const tick = async () => {
    let line = null;
    try { line = describe(await getJson('/health', timeout)); last = Date.now(); }
    catch { if (loading) { line = 'Colibri is loading its model…'; last = Date.now(); } else if (Date.now() - last >= quiet) line = `Colibri hasn’t answered for ${took((Date.now() - last) / 1000)}. It may have stopped. Press stop to give up.`; }
    if (done) return;
    if (line !== null) report(line);
    timer = setTimeout(tick, every);
  };
  timer = setTimeout(tick, every);
  return () => { done = true; clearTimeout(timer); };
}

// ---------------- install / lifecycle ----------------
// ---------------- models on this PC ----------------
// Colibri loads one model at a time. Every folder next to the one `coli setup` chose is another it can load.
function setup() {
  try { return JSON.parse(fs.readFileSync(setupFile(), 'utf8')); } catch { return {}; }
}
function folderSize(dir) {
  let n = 0;
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) n += folderSize(f);
      else { try { n += fs.statSync(f).size; } catch {} }
    }
  } catch {}
  return n;
}
function modelsOnDisk() {
  const def = setup().model_dir;
  if (!def) return [];
  const root = path.dirname(def);
  let names = [];
  try { names = fs.readdirSync(root).filter((n) => fs.existsSync(path.join(root, n, 'config.json'))); } catch {}
  return names.map((id) => ({ id, dir: path.join(root, id), sizeGB: folderSize(path.join(root, id)) / 2 ** 30, isDefault: path.join(root, id) === path.resolve(def) }));
}
// which folder the running server was started with (it may have been started outside this app)
function runningDir() {
  if (process.platform !== 'win32') return Promise.resolve('');
  const ps = "Get-CimInstance Win32_Process -Filter \"Name like 'python%'\" | ForEach-Object { $_.CommandLine } | Where-Object { $_ -match 'coli\"? (web|serve) ' }";
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 15000 }, (err, out) => {
      const m = /--model\s+(?:"([^"]+)"|(\S+))/.exec(err ? '' : String(out));
      resolve(m ? m[1] || m[2] : '');
    });
  });
}

const setupFile = () => path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'colibri', 'setup.json');
function installInfo() {
  try {
    const s = JSON.parse(fs.readFileSync(setupFile(), 'utf8'));
    const dir = s.launcher ? path.dirname(s.launcher) : '';
    const cmd = dir && fs.existsSync(path.join(dir, 'coli.cmd')) ? path.join(dir, 'coli.cmd') : '';
    return { installed: !!cmd, cmd, model: s.model?.name || '', backend: s.backend || '', gpu: s.gpu || '', port: s.port || 8000, browser: s.urls?.browser || '' };
  } catch { return { installed: false }; }
}
// Only one load at a time: a second one started on top of it would fight for the same port and memory.
let loading = null; // { id, promise }
const folderId = (dir) => (dir ? path.basename(dir) : '');
let onLoad = null; // (id, error, seconds) when a load ends; lets the app tell you "it's ready"
const setOnLoad = (fn) => { onLoad = fn; };
let onState = () => {}; // it started or stopped: lists that say "stopped" are out of date
const setOnState = (fn) => { onState = fn; };
function track(id, work) {
  const began = Date.now();
  const told = (e) => { try { onLoad && onLoad(id, e, Math.round((Date.now() - began) / 1000)); } catch {} };
  const promise = work().then(async (r) => { if (r?.started) loadSecs = (Date.now() - began) / 1000; if (r?.started) await Promise.race([weigh(id, true), new Promise((go) => setTimeout(go, 4000))]); /* Windows can take long to tell when so much was just loaded: nobody waits for that */ told(null); return r; }, (e) => { told(e || new Error('failed')); throw e; }).finally(() => { loading = null; onState(); });
  loading = { id, promise };
  return promise;
}
async function status({ quick = false } = {}) {
  const c = cfg(), inst = installInfo();
  const out = { enabled: c.enabled, url: c.url, installed: inst.installed, install: inst, running: false };
  if (!c.enabled) return out;
  try {
    const h = await getJson('/health', 3000);
    out.running = true; out.health = { arch: h.arch, ctx: h.context_tokens, active: h.scheduler?.active, queued: h.scheduler?.queued, gpu: h.system?.gpus?.[0], line: describe(h) };
    if (Date.now() - leftAt > 3000) left = Math.min(left, works(out.health)); // right after a stop it may not even have arrived there
    out.models = (await listModels()).map((m) => m.display);
  } catch (e) { out.error = String(e.message || e); }
  if (quick) return out;
  if (inst.installed) {
    out.disk = modelsOnDisk();
    const dir = await runningDir();
    // a server process that isn't answering yet is still loading, whoever started it
    out.loading = loading ? loading.id : !out.running ? folderId(dir) : '';
    out.loaded = dir ? out.disk.find((m) => path.resolve(m.dir).toLowerCase() === path.resolve(dir).toLowerCase())?.id || '' : '';
    out.chosen = out.disk.find((m) => m.id === store.getSettings().colibriModel)?.id || out.disk.find((m) => m.isDefault)?.id || '';
  }
  return out;
}
const run = (cmd, args) => new Promise((resolve) => {
  const p = spawn('cmd.exe', ['/c', 'call', cmd, ...args], /* call: without it, two folders with a space in their names are one too many for cmd */ { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (out += d));
  p.on('close', (code) => resolve({ code, out: out.trim() })); p.on('error', (e) => resolve({ code: -1, out: String(e) }));
});
let beforeStart = async () => {}, beforeAsk = async () => {}; // the picture side, and the models in Ollama, give the card back first
const setBeforeStart = (fn) => { beforeStart = fn; }, setBeforeAsk = (fn) => { beforeAsk = fn; };
function start(opts) {
  if (loading) return loading.promise; // e.g. a chat asking while the Models screen is loading one
  const chosen = modelsOnDisk().find((m) => m.id === store.getSettings().colibriModel) || modelsOnDisk().find((m) => m.isDefault);
  return track(chosen?.id || 'its model', () => launch(opts));
}
async function launch({ quiet = false } = {}) {
  const inst = installInfo();
  if (!inst.installed) throw new Error('Colibri isn’t installed. Run START-HERE.bat in the Colibri folder first.');
  if ((await status({ quick: true })).running) return { already: true };
  await beforeStart().catch(() => {});
  // already on its way up (started by hand, or before this app was restarted): wait for that one
  if (await runningDir()) {
    for (let i = 0; i < 450 && await runningDir(); i++) {
      await new Promise((r) => setTimeout(r, 2000));
      if ((await status({ quick: true })).running) return { started: true };
    }
    if ((await status({ quick: true })).running) return { started: true };
  }
  const picked = modelsOnDisk().find((m) => m.id === store.getSettings().colibriModel && !m.isDefault);
  let args = quiet ? ['start', '--no-browser'] : ['start'];
  if (picked) {
    // the same command `coli start` runs, with another model folder. Colibri's own setup is left as it is.
    const s = setup();
    args = ['web', '--model', picked.dir, '--host', s.host || '127.0.0.1', '--port', String(s.port || 8000), ...(s.backend === 'cuda' ? ['--gpu', 'auto', '--auto-tier'] : []), '--no-browser'];
  }
  const logFile = path.join(os.tmpdir(), 'ls-colibri-start.log');
  const log = fs.openSync(logFile, 'w');
  // detached: it keeps running after A. I. Studio closes, like starting it by hand
  const p = spawn('cmd.exe', ['/c', 'call', inst.cmd, ...args], { windowsHide: true, detached: true, stdio: ['ignore', log, log], env: { ...(setup().env || {}), ...process.env, PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8' } });
  fs.closeSync(log);
  let ended = null;
  p.on('exit', (code) => { ended = code; });
  p.unref();
  const why = () => {
    try {
      const lines = fs.readFileSync(logFile, 'utf8').replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      return (lines.filter((l) => /error|fail|not enough|out of memory|cannot|unsupported|stopped/i.test(l)).pop() || lines.pop() || '').slice(0, 300);
    } catch { return ''; }
  };
  for (let i = 0; i < 450; i++) { // a very large model can take many minutes
    await new Promise((r) => setTimeout(r, 2000));
    if ((await status({ quick: true })).running) return { started: true };
    if (ended !== null) throw new Error(`Colibri could not load ${picked?.id || 'its model'}. ${why() || 'It stopped with code ' + ended + '.'}`);
  }
  throw new Error('Colibri was started but did not answer within 15 minutes. ' + why());
}
// load a different model: stop what is running, then start with the chosen folder
function use(id) {
  if (loading) {
    if (loading.id === id) return loading.promise;
    return Promise.reject(new Error(`Colibri is still loading ${loading.id}. Wait for it to finish, then switch.`));
  }
  if (!modelsOnDisk().some((m) => m.id === id)) return Promise.reject(new Error('That model folder isn’t there any more.'));
  return track(id, async () => {
    const before = await status();
    const other = before.running ? '' : folderId(await runningDir()); // one started outside this run of the app
    if (other && other !== id) throw new Error(`Colibri is still loading ${other}. Wait for it to finish, then switch.`);
    if (before.running && before.loaded === id) return { already: true };
    if (before.running) {
      await halt();
      if ((await status({ quick: true })).running) throw new Error('Colibri did not stop, so the model was not changed. If it was started from an administrator window, stop it there.');
    }
    store.setSettings({ colibriModel: id });
    return launch({ quiet: true });
  });
}
function stop() {
  if (loading) return Promise.reject(new Error(`Colibri is still loading ${loading.id}. Wait for it to finish, then stop it.`));
  return halt();
}
async function halt() {
  const inst = installInfo();
  if (!inst.installed) throw new Error('Colibri isn’t installed.');
  halts++; halted = Date.now(); got = null; turn++; left = 0;
  const r = await run(inst.cmd, ['stop']);
  // `coli stop` can return before the server has gone: wait until it stops answering
  for (let i = 0; i < 30; i++) { if (!(await status({ quick: true })).running) break; await new Promise((x) => setTimeout(x, 1000)); }
  cache = [];
  onState();
  return { code: r.code, output: r.out.slice(-300) };
}

module.exports = { setBeforeStart, setBeforeAsk, setRoom, abandoned, waitedFor: () => open > 0, _setLook: setLook, _share: () => got, _plan: plan, touch, idleFor, ensureRunning, isLoading, settled, PREFIX, owns, bare, listModels, info, markNoTools, markNoThinking, chat, status, start, stop, use, setOnLoad, setOnState, _track: track, modelsOnDisk, installInfo, toOpenAI, watch, describe };
