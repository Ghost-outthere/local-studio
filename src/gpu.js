// Sharing one graphics card between Colibri (the chat model) and ComfyUI (pictures and video).
// They cannot both be in memory, so a job that needs ComfyUI first unloads Colibri, runs, closes the ComfyUI it
// started, and leaves Colibri to start again on its own: the agent loop calls backends.ensureRunning before every step.
const { spawn, execFile } = require('child_process');
const store = require('./store');
const backends = require('./backends');
const comfy = require('./comfy');
const psh = require('./psh');
const turns = require('./turns');

const enabled = () => store.getSettings().gpuHandoff !== false;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const abortErr = () => Object.assign(new Error('Stopped'), { name: 'AbortError' });

// ---- one job at a time on the graphics card ----
let holder = null; const waiters = [];
const busy = () => !!holder || waiters.length > 0;
const holderLabel = () => holder?.label || waiters[0]?.label || '';
function acquire(label, { signal, notice } = {}) {
  return new Promise((resolve, reject) => {
    const me = { label, since: 0 };
    const release = () => { if (holder === me) { holder = null; const n = waiters.shift(); if (n) n.grant(); } };
    me.grant = () => { holder = me; me.since = Date.now(); resolve(release); };
    if (signal?.aborted) return reject(abortErr());
    if (!holder) return me.grant();
    notice?.(`Waiting for the graphics card: ${holder.label} is using it…`);
    waiters.push(me);
    signal?.addEventListener('abort', () => { const i = waiters.indexOf(me); if (i >= 0) { waiters.splice(i, 1); reject(abortErr()); } }, { once: true });
  });
}
// a chat that needs Colibri waits here while a job holds the card, so the two never load together
async function waitIdle({ signal, notice } = {}) {
  let said = false;
  while (busy()) {
    if (signal?.aborted) throw abortErr();
    if (!said) { said = true; notice?.(`Waiting for the graphics card: ${holderLabel()} is using it. Colibri comes back when it finishes. Press stop to give up waiting.`); }
    await sleep(1000);
  }
}

// before a question to Colibri: it waits for a job that has the card and for an Ollama reply, and Colibri is loaded. seat: see turns.js
async function ready(seat, { signal, notice, status } = {}) {
  for (;; seat.pause()) {
    await waitIdle({ signal, notice });
    await seat.wait({ signal, notice, status });
    if (!busy()) break; // the reply it waited for can leave a job behind that starts at once
  }
  await backends.ensureRunning(notice, signal);
}

// ---- keeping ComfyUI warm between pictures ----
// Starting ComfyUI and loading a model takes far longer than drawing. After a picture it stays ready for a few minutes,
// then hands the card back. A chat model that needs the card ends it at once.
let session = null, changed = () => {}; // session: { mine: we started this ComfyUI, warm: its model is still loaded, until, timer }
const onChange = (fn) => { changed = fn; };
const keepMin = () => { const n = Number(store.getSettings().comfyKeepMin); return Number.isFinite(n) ? Math.max(0, Math.min(60, n)) : 5; };
const frees = () => store.getSettings().comfyFree !== false;
function takeSession() { const s = session; if (s) clearTimeout(s.timer); session = null; return s; }
async function closeSession(s) {
  if (s.mine) { await comfy.stop().catch(() => {}); await sleep(1500); }
  else if (s.warm && frees()) await comfy.freeModels().catch(() => {});
}
async function endSession() { const s = takeSession(); if (!s) return false; await closeSession(s); vramAt = 0; changed(); return true; }
function startSession(mine) {
  const ms = keepMin() * 60000;
  session = { mine, warm: true, until: Date.now() + ms };
  session.timer = setTimeout(() => { endSession().catch(() => {}); }, ms); session.timer.unref?.();
  changed();
}
// an Ollama model is about to answer: ComfyUI may stay open, but its model gives the memory back
async function yieldToChat() { if (!session?.warm || busy()) return; session.warm = false; if (frees()) await comfy.freeModels().catch(() => {}); }
// Ollama keeps its model on the card for minutes after a reply. Colibri works with the memory that is free when it loads,
// so a model left there makes it several times slower. One that is still answering goes when it has finished.
async function clearOllama() {
  if (!frees()) return 0;
  const ollama = require('./ollama'), loaded = (await ollama.ps()).models || [];
  for (const m of loaded) await ollama.unload(m.name).catch(() => {});
  for (let i = 0; i < 16 && loaded.length && ((await ollama.ps()).models || []).length; i++) await sleep(250);
  if (loaded.length) { vramAt = 0; await sleep(500); }
  return loaded.length;
}
// Before a question to a Colibri that is loaded already: a model that this app used in Ollama is still there, for hours if that is
// how Settings has it, and Windows gives the card and the memory to both. Small ones, such as the one that searches documents, may stay
async function clearOurs() {
  const ollama = require('./ollama'); if (!enabled() || !frees() || !ollama.used()) return;
  const ours = async () => ((await ollama.ps()).models || []).filter((m) => ollama.used(m.name) && !(m.size < 1e9));
  let loaded = await ours(); if (loaded.length) vramAt = 0;
  for (const m of loaded) await ollama.unload(m.name).catch(() => {});
  for (let i = 0; i < 16 && loaded.length; i++) { await sleep(250); loaded = await ours(); }
  if (!loaded.length) ollama.forget(); // nothing to look for before the next step
}
// Colibri is at work for somebody. A question that was stopped does not count, although the engine may still be reading it
const atWork = (st) => !!(st.health?.active || st.health?.queued) && !backends.abandoned(st.health);
// The other way round, for a comparison: a Colibri nobody is using gives the card to an Ollama model. It reloads by itself when it is needed.
async function clearColibri({ signal, notice, usedByChat = () => false } = {}) {
  if (!enabled()) return false;
  await backends.settled({ signal, notice });
  const st = await backends.status({ quick: true }).catch(() => ({ running: false }));
  if (!st.running || atWork(st) || usedByChat()) return false;
  notice?.('Unloading Colibri, so this model has the graphics card to itself…');
  try { await backends.stop(); } catch { return false; }
  vramAt = 0; await sleep(1500);
  return true;
}
// An Ollama reply has its turn while a Colibri reply is under way: Colibri goes, and comes back before its next step (turns.js)
let going = null;
const makeRoomForOllama = (signal) => (going ||= (async () => {
  for (let i = 0; i < 12; i++) { const st = await backends.status({ quick: true }).catch(() => null); if (!st?.running || !atWork(st)) break; await sleep(500); } // the step has just ended: it takes a moment until Colibri says so
  await clearColibri({ signal });
})().catch(() => {}).finally(() => { going = null; }));
turns.setup({ on: enabled, makeRoom: makeRoomForOllama });
backends.setBeforeAsk(() => Promise.race([clearOurs().catch(() => {}), sleep(8000)]));
backends.setBeforeStart(async () => { if (!busy()) await endSession(); await Promise.race([clearOllama().catch(() => {}), sleep(8000)]); });
backends.setRoom(async () => (busy() || !enabled() ? null : vram()));
require('./ollama').setBeforeChat(yieldToChat);
// closing the app: do not leave the ComfyUI we opened behind
const quit = () => { const s = takeSession(); if (s?.mine) comfy.stop().catch(() => {}); };

// Make room for ComfyUI. Returns what was unloaded, for the message that goes back to the model.
async function makeRoom({ chat, notice, signal } = {}) {
  const did = { colibri: false, ollama: 0, note: '' };
  if (!enabled()) return did;
  // Ollama keeps its model in memory for minutes after a reply; give that memory back too (it reloads on next use)
  if (frees()) try {
    const ollama = require('./ollama'); const loaded = (await ollama.ps()).models || [];
    if (loaded.length) { notice?.('Unloading the chat model so ComfyUI can use the graphics card…'); for (const m of loaded) await ollama.unload(m.name).catch(() => {}); did.ollama = loaded.length; await sleep(1000); }
  } catch {}
  await backends.settled({ signal, notice });
  const st = await backends.status({ quick: true }).catch(() => ({ running: false }));
  if (!st.running) return did;
  // a Colibri this chat is not using, and that is busy with someone else's request, is left alone
  const mine = backends.owns(chat?.model);
  if (!mine && atWork(st)) { did.note = 'Colibri is busy with another request, so it was left running'; return did; }
  notice?.('Unloading Colibri so ComfyUI can use the graphics card…');
  try { await backends.stop(); } catch (e) { did.note = `Colibri could not be unloaded (${String(e.message || e).slice(0, 120)}), so the card may be too full`; return did; }
  // it can return before the server has gone, or Colibri may have been started from a window this app cannot stop
  if ((await backends.status({ quick: true }).catch(() => ({ running: false }))).running) { did.note = 'Colibri did not unload (it may have been started outside A. I. Studio), so the card may be too full for ComfyUI'; return did; }
  did.colibri = true;
  await sleep(1500); // let the card hand its memory back
  return did;
}

// Run fn with the graphics card to ComfyUI. needComfy starts the configured ComfyUI if it is not already up,
// and closes it again afterwards only if this app started it. With keep, it stays warm for the next picture instead.
async function withGpu({ chat, notice, needComfy = true, label = 'a ComfyUI job', signal, keep = false }, fn) {
  const release = await acquire(label, { signal, notice });
  let did;
  const had = takeSession();
  try { if (had && !needComfy) await closeSession(had); did = await makeRoom({ chat, notice, signal }); } catch (e) { if (had && needComfy) await closeSession(had); release(); throw e; }
  did.startedComfy = !!had?.mine && needComfy; did.kept = keep && needComfy && keepMin() > 0;
  let up = false, gone = false;
  try {
    if (needComfy && !(await comfy.status()).running) { await comfy.start(notice, signal); did.startedComfy = true; }
    up = needComfy;
    return await fn(did);
  } catch (e) { gone = !!e?.comfyGone; throw e; } finally {
    if (gone) await comfy.stop().catch(() => {}); // it closed by itself: there is nothing to keep warm, only what is left of our own start
    else if (did.kept && up) startSession(did.startedComfy);
    else if (did.startedComfy) { notice?.('Closing ComfyUI so the chat model can come back…'); await comfy.stop().catch(() => {}); await sleep(1500); }
    release();
  }
}

// Words for the model: what just happened, so it does not think memory is still short.
function summary(did) {
  const bits = [];
  if (did.ollama) bits.push('The Ollama model was unloaded for this job and reloads by itself on your next message');
  if (did.colibri) bits.push('Colibri was unloaded for this job and reloads by itself before your next step');
  if (did.kept) bits.push('ComfyUI stays ready for a few minutes in case more pictures are wanted');
  else if (did.startedComfy) bits.push('ComfyUI was started for it and has been closed again');
  if (did.note) bits.push(did.note);
  return bits.length ? `[${bits.join('; ')}.]` : '';
}

function killTree(pid) { try { execFile('taskkill', ['/PID', String(pid), '/T', '/F'], () => {}); } catch {} }

// Run a PowerShell command that may take a long time (a whole batch of pictures or clips).
function runCommand({ command, cwd, minutes = 60, signal, onOutput, onChunk, onSpawn, env }) {
  return new Promise((resolve) => {
    const mins = Math.max(1, Math.min(240, Math.round(+minutes || 60)));
    if (signal?.aborted) return resolve({ out: 'Stopped before the job started.', code: -1, timedOut: false, mins });
    const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psh.ready(command)], { cwd: cwd || process.env.USERPROFILE, windowsHide: true, env: psh.env(env) });
    let out = '', over = false;
    const add = (t) => { try { onChunk?.(t); } catch {} out += t; if (out.length > 60000) out = out.slice(-60000); try { onOutput?.(out); } catch {} };
    for (const s of [ps.stdout, ps.stderr]) { const read = psh.reader(); s.on('data', (d) => add(read(d))); }
    const kill = () => killTree(ps.pid);
    let endAt = Date.now() + mins * 60000, t = setTimeout(() => { over = true; kill(); }, mins * 60000);
    // time spent frozen by the GPU guard does not count against the job's time limit
    const extend = (ms) => { endAt += ms; clearTimeout(t); t = setTimeout(() => { over = true; kill(); }, Math.max(1000, endAt - Date.now())); };
    try { onSpawn?.({ pid: ps.pid, extend }); } catch {}
    signal?.addEventListener('abort', kill, { once: true });
    ps.on('close', (code) => { clearTimeout(t); try { onSpawn?.(null); } catch {} resolve({ out, code, timedOut: over, mins }); });
    ps.on('error', (e) => { clearTimeout(t); resolve({ out: 'Error: ' + e.message, code: -1, timedOut: false, mins }); });
  });
}

async function runJob({ command, cwd, start_comfyui, minutes }, { signal, chat, notice, clip }) {
  if (!String(command || '').trim()) throw new Error('Give the PowerShell command that does the job.');
  const comfyOn = start_comfyui !== false && comfy_enabled();
  let res, did;
  await withGpu({ chat, notice, needComfy: comfyOn, signal, label: 'a GPU job from the chat' }, async (d) => {
    did = d;
    notice?.('Running the job… this can take a long time. You can keep using A. I. Studio meanwhile.');
    res = await runCommand({ command, cwd, minutes, signal });
  });
  const tail = res.timedOut ? `\n[stopped: it ran longer than ${res.mins} minutes]` : '';
  return `${clip(res.out)}${tail}\n[exit ${res.code}]\n${summary(did)}`.trim();
}
const comfy_enabled = () => store.getSettings().comfyEnabled !== false;

// ---- what the graphics card is doing, for the GPU panel ----
let vramAt = 0, vramLast = null;
function vram() {
  if (Date.now() - vramAt < 2000) return Promise.resolve(vramLast);
  return new Promise((resolve) => {
    execFile('nvidia-smi', ['--query-gpu=name,memory.used,memory.total', '--format=csv,noheader,nounits'], { timeout: 4000, windowsHide: true }, (err, out) => {
      vramAt = Date.now();
      const m = !err && String(out).trim().split(/\r?\n/)[0].split(',').map((s) => s.trim());
      vramLast = m && m.length >= 3 && +m[2] ? { name: m[0], usedMB: +m[1], totalMB: +m[2] } : null;
      resolve(vramLast);
    });
  });
}
async function status() {
  const [col, cmf, mem] = await Promise.all([backends.status({ quick: true }).catch(() => ({ running: false })), comfy.status().catch(() => ({ running: false })), vram()]);
  return {
    making: comfy.current(), waiting: comfy.waiting(), session: session ? { until: session.until, warm: session.warm } : null,
    vram: mem, handoff: enabled(), holder: holderLabel(), busy: busy(),
    colibri: { running: !!col.running, active: col.health?.active || 0, left: !!col.running && backends.abandoned(col.health), queued: col.health?.queued || 0, model: (col.models || [])[0] || '' },
    comfy: { running: !!cmf.running },
    idleMin: Math.max(0, +store.getSettings().colibriIdleMin || 0),
  };
}
// Give Colibri's memory back after it has sat idle for the minutes set in Settings (0 = never).
// usedByChat() says whether a chat that uses Colibri is mid-reply. Resolves true when Colibri was unloaded.
async function idleCheck(usedByChat = () => false) {
  const min = Math.max(0, +store.getSettings().colibriIdleMin || 0);
  if (!min || busy()) return false;
  const st = await backends.status({ quick: true }).catch(() => ({ running: false }));
  if (!st.running) return false;
  if (atWork(st) || usedByChat()) { backends.touch(); return false; }
  if (backends.idleFor() < min * 60000) return false;
  await backends.stop();
  return true;
}
// "Free the GPU now": unload everything that is not in the middle of work
async function freeNow({ force = false } = {}) {
  const did = [];
  if (!busy() && await endSession()) did.push('ComfyUI session closed');
  if (busy() && !force) return { ok: false, error: `${holderLabel()} is using the graphics card. Stop it first, or wait until it finishes.`, did };
  const col = await backends.status({ quick: true }).catch(() => ({ running: false }));
  if (col.running) {
    if (atWork(col) && !force) return { ok: false, error: backends.waitedFor() ? 'Colibri is answering a request right now. Wait until it finishes, or stop that reply first.' : 'Colibri is answering a request right now, but not one of this app’s. Wait until it finishes, or stop Colibri in Models.', did };
    await backends.stop(); did.push('Colibri unloaded');
  }
  const cmf = await comfy.status().catch(() => ({ running: false }));
  if (cmf.running) { await comfy.freeModels().catch(() => {}); did.push('ComfyUI models unloaded'); }
  try { const ollama = require('./ollama'); const loaded = (await ollama.ps()).models || []; for (const m of loaded) await ollama.unload(m.name).catch(() => {}); if (loaded.length) did.push(`${loaded.length} Ollama model(s) unloaded`); } catch {}
  vramAt = 0;
  return { ok: true, did };
}

// ---- "Test the handoff": run the whole cycle once, with timings, so a problem shows up before a real job hits it ----
let testing = false;
async function selfTest({ chatRunning = () => false, notice } = {}) {
  if (testing) return { ok: false, error: 'A test is already running.', steps: [] };
  if (busy()) return { ok: false, error: `${holderLabel()} is using the graphics card. Try again when it finishes.`, steps: [] };
  if (chatRunning()) return { ok: false, error: 'A chat is answering right now. Try again when it finishes.', steps: [] };
  await endSession();
  const before = await backends.status({ quick: true }).catch(() => ({ running: false }));
  if (atWork(before)) return { ok: false, error: 'Colibri is answering a request right now. Try again when it finishes.', steps: [] };
  testing = true;
  const steps = [];
  const step = async (name, fn) => {
    const t0 = Date.now(); let r;
    try { r = await fn(); } catch (e) { r = { ok: false, detail: String(e.message || e).slice(0, 200) }; }
    steps.push({ name, ok: r.skip ? null : r.ok !== false, ms: Date.now() - t0, detail: r.detail || '' });
    return r;
  };
  const release = await acquire('the handoff test');
  let startedComfy = false;
  try {
    const comfyWas = (await comfy.status().catch(() => ({ running: false }))).running;
    await step('Settings', async () => !enabled() ? { ok: false, detail: 'The handoff switch is off, so Colibri would not be unloaded for a job.' } : { ok: true, detail: `Colibri is ${before.running ? 'loaded' : 'not loaded'}, ComfyUI is ${comfyWas ? 'running' : 'not running'}.` });
    await step('Unload Colibri', async () => {
      if (!before.running) return { skip: true, detail: 'It was not loaded.' };
      const d = await makeRoom({ notice });
      return d.colibri ? { ok: true, detail: 'Colibri gave the card back.' } : { ok: false, detail: d.note || 'Colibri did not unload.' };
    });
    const vr = await vram();
    if (vr) steps.push({ name: 'Memory after unloading', ok: vr.usedMB < vr.totalMB * 0.6, ms: 0, detail: `${(vr.usedMB / 1024).toFixed(1)} of ${(vr.totalMB / 1024).toFixed(0)} GB in use${vr.usedMB < vr.totalMB * 0.6 ? '.' : ': something else is holding the card.'}` });
    const cs = await step('Start ComfyUI', async () => {
      if (store.getSettings().comfyEnabled === false) return { skip: true, detail: 'ComfyUI is switched off in Settings.' };
      if (comfyWas) return { skip: true, detail: 'It was already running.' };
      await comfy.start(notice); startedComfy = true; return { ok: true, detail: 'ComfyUI started.' };
    });
    if (cs.ok !== false && !cs.skip || comfyWas) await step('ComfyUI answers', async () => (await comfy.status()).running ? { ok: true, detail: 'It responds.' } : { ok: false, detail: 'It did not respond.' });
    if (startedComfy) { await step('Close ComfyUI', async () => { await comfy.stop(); await sleep(1500); return (await comfy.status().catch(() => ({ running: false }))).running ? { ok: false, detail: 'It is still running.' } : { ok: true, detail: 'Closed.' }; }); startedComfy = false; }
  } finally {
    if (startedComfy) await comfy.stop().catch(() => {});
    release();
    testing = false;
  }
  if (before.running) await step('Colibri comes back', async () => { await backends.ensureRunning(notice); return (await backends.status({ quick: true }).catch(() => ({ running: false }))).running ? { ok: true, detail: 'Colibri is loaded again.' } : { ok: false, detail: 'Colibri did not start again. Use Models → Start Colibri.' }; });
  vramAt = 0;
  return { ok: steps.every((s) => s.ok !== false), steps };
}

module.exports = { clearColibri, onChange, endSession, keepMin, quit, selfTest, idleCheck, enabled, makeRoom, withGpu, summary, runCommand, runJob, acquire, waitIdle, ready, busy, holderLabel, status, freeNow };
