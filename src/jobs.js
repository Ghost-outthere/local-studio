// Background GPU jobs: a long PowerShell job (a batch of pictures or clips) that runs on its own while you keep
// using A. I. Studio. It waits for the chat reply that started it to finish (and for the job before it, and for the
// time you set), takes the graphics card from Colibri, runs, gives the card back, and tells you (and the chat) when it is done.
// One job runs at a time; the rest wait their turn in the order shown, which can be changed.
const fs = require('fs');
const path = require('path');
const store = require('./store');
const gpu = require('./gpu');
const preflight = require('./preflight');
const hist = require('./jobhistory');
const explainer = require('./explain');

const FILE = () => store.p('jobs.json');
const KEEP = 40;
let jobs = [];              // in queue order, newest last
const ctl = new Map();      // id -> AbortController
let activeId = '';          // the job that has the card (or is getting it)
let wasRunning = [];        // ids of jobs a closed app left half done
let hooks = { chatRunning: () => false, onChange: () => {}, onFinish: () => {}, onStall: () => {} };
const stallMin = () => { const v = store.getSettings().jobStallMin; return Number.isFinite(+v) ? Math.max(0, +v) : 20; };

const logPath = (id) => store.p('job-logs', String(id).replace(/[^\w-]/g, '') + '.log');
const LOG_MAX = 5 * 1024 * 1024;
const save = () => { try { fs.writeFileSync(FILE(), JSON.stringify(jobs.slice(-KEEP))); } catch {} };
const changed = () => { save(); try { hooks.onChange(); } catch {} };
const live = (j) => ['waiting', 'queued', 'running'].includes(j.status);

function init(h) {
  hooks = { ...hooks, ...h };
  try { fs.mkdirSync(path.dirname(logPath('x')), { recursive: true }); } catch {}
  try { jobs = JSON.parse(fs.readFileSync(FILE(), 'utf8')); } catch { jobs = []; }
  activeId = ''; wasRunning = [];
  for (const j of jobs) {
    j.active = false;
    // a job waiting for its time or for another job can wait on; one that had started did not finish
    if (j.status === 'waiting' && (j.runAt || j.after)) continue;
    if (live(j)) { if (j.status !== 'waiting') wasRunning.push(j.id); j.status = 'interrupted'; j.ended = Date.now(); j.note = 'A. I. Studio closed before this finished.'; }
  }
  save();
}

// "37%" or "shot 5/12" in the job's own output: the last one wins
function parseProgress(text) {
  const t = String(text || '').slice(-600); let best = null, at = -1, m;
  const pct = /(\d{1,3}(?:\.\d+)?)\s*%/g, frac = /(?:^|[^\d./])(\d{1,5})\s*\/\s*(\d{1,5})(?![\d./])/g;
  while ((m = pct.exec(t))) if (+m[1] <= 100 && m.index >= at) { best = +m[1]; at = m.index; }
  while ((m = frac.exec(t))) if (+m[2] >= 2 && +m[1] <= +m[2] && m.index >= at) { best = (+m[1] / +m[2]) * 100; at = m.index; }
  return best === null ? null : Math.round(best);
}
const movable = (j) => j.status === 'waiting' || (j.status === 'queued' && !j.active);
const view = (j) => ({
  progress: j.progress ?? null,
  eta: j.status === 'running' && j.progress > 2 && j.progress < 100 ? Math.round(((Date.now() - j.begun) * (100 - j.progress)) / j.progress / 1000) : 0,
  warnings: j.warn || [], stalled: j.status === 'running' && !j.paused && stallMin() > 0 && Date.now() - (j.lastOutput || j.begun || Date.now()) > stallMin() * 60000, quiet: j.status === 'running' ? Math.round((Date.now() - (j.lastOutput || j.begun || Date.now())) / 60000) : 0,
  paused: !!j.paused, pausedWhy: j.paused ? j.pausedWhy || '' : '', pausedMs: j.pausedMs || 0, minutes: j.minutes || 60, why: j.why || null, memo: j.memo || null, bytes: j.bytes || 0, outDir: j.outDir || '',
  retriesLeft: j.retries || 0, retryAt: j.retryAt || 0, hasLog: fs.existsSync(logPath(j.id)) || !!j.tail,
  after: j.after || '', runAt: j.runAt || 0, attempt: j.attempt || 1, resumeOf: j.resumeOf || '', movable: movable(j),
  id: j.id, title: j.title, status: j.status, note: j.note || '', chatId: j.chatId || '', chat: j.chatTitle || '', started: j.started, begun: j.begun || 0, ended: j.ended || 0, exit: j.exit, tail: j.tail || '', command: j.command,
});
const list = () => jobs.map(view).reverse();
const get = (id) => { const j = jobs.find((x) => x.id === id); return j ? view(j) : null; };
const active = () => jobs.filter(live).length;
const lastActiveId = () => { const a = jobs.filter(live); return a.length ? a[a.length - 1].id : ''; };

// ---- times: "tonight", "2am", "14:30" or a date ----
function tonight(now = new Date()) {
  const h = Math.max(0, Math.min(23, Number.isFinite(+store.getSettings().jobsNightHour) ? +store.getSettings().jobsNightHour : 2));
  const d = new Date(now); d.setHours(h, 0, 0, 0);
  if (d <= now) d.setDate(d.getDate() + 1);
  return d.getTime();
}
function parseWhen(s, now = new Date()) {
  s = String(s || '').trim(); if (!s) return 0;
  if (/^tonight$|^overnight$/i.test(s)) return tonight(now);
  const m = s.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i);
  if (m) {
    let h = +m[1]; const min = +(m[2] || 0), ap = (m[3] || '').toLowerCase();
    if (ap === 'pm' && h < 12) h += 12; if (ap === 'am' && h === 12) h = 0;
    if (h > 23 || min > 59) throw new Error(`"${s}" is not a time of day.`);
    const d = new Date(now); d.setHours(h, min, 0, 0); if (d <= now) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  const t = Date.parse(s);
  if (!Number.isFinite(t) || t <= now.getTime()) throw new Error(`"${s}" is not a time in the future. Use something like "2am", "23:30" or "tonight".`);
  return t;
}
const when = (t) => new Date(t).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });

function start({ command, cwd, minutes, start_comfyui, chatId, title, after, runAt, attempt, resumeOf, resume, retries, retryWait, outDir }) {
  if (!String(command || '').trim()) throw new Error('Give the PowerShell command that does the job.');
  const chat = chatId ? store.getChat(chatId) : null;
  const j = {
    id: store.uid(), title: String(title || command).replace(/\s+/g, ' ').slice(0, 70), command: String(command), cwd: cwd || '', minutes: Math.max(1, Math.min(240, Math.round(+minutes || 60))),
    comfy: start_comfyui !== false && store.getSettings().comfyEnabled !== false, chatId: chatId || '', chatTitle: chat?.title || '', status: 'waiting', started: Date.now(), note: '',
    ...(outDir ? { outDir: String(outDir) } : {}),
    ...(retries > 0 ? { retries: Math.min(3, Math.round(retries)), retryWait: Math.max(1, Math.min(240, Math.round(+retryWait || 10))) } : {}),
    ...(attempt > 1 ? { attempt } : {}), ...(resumeOf ? { resumeOf } : {}), ...(resume ? { resume: true } : {}),
  };
  const pre = after && jobs.find((x) => x.id === after && live(x));
  const pf = preflight.quick({ command: j.command, cwd: j.cwd, comfy: j.comfy, hasAfter: !!pre, outDir: j.outDir, expectBytes: hist.typical(j.title)?.bytes || 0 });
  if (pf.blockers.length) throw new Error('Not started: ' + pf.blockers.join(' '));
  if (pf.warnings.length) j.warn = pf.warnings;
  if (pre) j.after = pre.id;
  if (runAt && +runAt > Date.now()) j.runAt = +runAt;
  jobs.push(j);
  const why = waitingFor(j);
  if (why) { j.note = why; changed(); } else enqueue(j);
  return view(j);
}
// why a job cannot be in line yet ('' when it can)
function waitingFor(j) {
  const other = notYet(j); if (other) return other;
  if (j.chatId && hooks.chatRunning(j.chatId)) return 'Starts when the chat reply finishes, so the chat model can finish its sentence first.';
  return '';
}
// does a job wait for nothing but the reply of this chat?
const waitsFor = (chatId) => jobs.some((j) => j.status === 'waiting' && j.chatId === chatId && !notYet(j));
function notYet(j) {
  if (j.after) { const p = jobs.find((x) => x.id === j.after); if (p && live(p)) return `Starts after “${p.title}” finishes.`; }
  if (j.runAt && j.runAt > Date.now()) return `Starts ${when(j.runAt)}.`;
  return '';
}
function enqueue(j) { j.status = 'queued'; j.note = activeId ? 'Waiting its turn for the graphics card…' : 'Getting the graphics card…'; changed(); pump(); }
// the next job in line gets the card, one at a time
function pump() {
  if (activeId) return;
  const j = jobs.find((x) => x.status === 'queued' && !x.active);
  if (!j) return;
  // the daily limit on card time: the job waits until enough of the last 24 hours has passed
  const b = budget();
  if (b.cap && b.left <= 0) { const n = `Daily GPU time used (${b.used} of ${b.cap} min). Starts about ${when(b.freeAt)}.`; if (j.note !== n) { j.note = n; changed(); } return; }
  j.active = true; activeId = j.id; go(j);
}
// a waiting job goes when what it waits for is over; if the job before it did not finish, it is cancelled
function release(j) {
  if (j.status !== 'waiting') return;
  if (j.after) {
    const p = jobs.find((x) => x.id === j.after);
    if (p && p.status !== 'done' && !live(p)) { j.status = 'stopped'; j.ended = Date.now(); j.note = `Cancelled because “${p.title}” did not finish.`; changed(); settle(j); return; }
    if (!p) j.after = '';
  }
  const why = waitingFor(j);
  if (why) { if (why !== j.note) { j.note = why; changed(); } return; }
  enqueue(j);
}
const settle = (j) => { for (const x of jobs) if (x.status === 'waiting' && x.after === j.id) release(x); };
// the reply that asked for these jobs is over: let them go
function turnEnded(chatId) { for (const j of jobs.slice()) if (j.status === 'waiting' && j.chatId === chatId) release(j); }
// called every half minute, and once at start: jobs whose time has come, or whose predecessor is gone
function tick() {
  pump();
  for (const j of jobs.slice()) {
    if (j.status === 'waiting') release(j);
    // a running job that has printed nothing for too long may be stuck: say so once
    else if (j.status === 'running' && !j.stallAlerted && view(j).stalled) { j.stallAlerted = true; changed(); try { hooks.onStall(view(j)); } catch {} }
  }
}

async function go(j) {
  const ac = new AbortController(); ctl.set(j.id, ac);
  j.status = 'queued'; j.note = 'Getting the graphics card…'; changed();
  const note = (t) => { j.note = t; changed(); };
  try {
    let res, outBefore = 0;
    // check again now, before the chat model is unloaded for nothing
    const pf = await preflight.check({ command: j.command, cwd: j.cwd, comfy: j.comfy, hasAfter: false, outDir: j.outDir, expectBytes: hist.typical(j.title)?.bytes || 0 });
    if (pf.warnings.length) j.warn = pf.warnings;
    if (!pf.ok) throw new Error('Pre-flight check failed: ' + pf.blockers.join(' '));
    await gpu.withGpu({ chat: j.chatId ? store.getChat(j.chatId) : null, notice: note, needComfy: j.comfy, label: `the job “${j.title}”`, signal: ac.signal }, async (did) => {
      j.status = 'running'; j.begun = Date.now(); j.lastOutput = j.begun; j.stallAlerted = false; j.note = 'Running…'; j.did = gpu.summary(did); changed();
      let lastAt = 0;
      // scripts can look at these to skip work that is already done
      const env = { LS_JOB_ID: j.id, LS_JOB_ATTEMPT: String(j.attempt || 1), ...(j.resume ? { LS_JOB_RESUME: '1' } : {}) };
      outBefore = j.outDir ? preflight.dirSize(j.outDir) : 0; let logged = 0; const lp = logPath(j.id); try { fs.writeFileSync(lp, `# ${j.title}\n# started ${new Date().toLocaleString()}\n`); } catch {}
      res = await gpu.runCommand({ command: j.command, cwd: j.cwd, minutes: j.minutes, signal: ac.signal, env, onSpawn: (c) => { procs.set(j.id, c); if (!c) procs.delete(j.id); }, onChunk: (c) => { if (logged < LOG_MAX) { logged += c.length; try { fs.appendFileSync(lp, c); } catch {} } }, onOutput: (out) => { j.lastOutput = Date.now(); j.stallAlerted = false; const p = parseProgress(out); if (p !== null && p !== j.progress && Date.now() - lastAt > 1500) { j.progress = p; lastAt = Date.now(); changed(); } } });
    });
    j.tail = String(res.out || '').slice(-2500); j.exit = res.code;
    if (j.outDir) j.bytes = Math.max(0, preflight.dirSize(j.outDir) - outBefore);
    j.status = ac.signal.aborted ? 'stopped' : res.timedOut ? 'failed' : res.code === 0 ? 'done' : 'failed';
    j.note = ac.signal.aborted ? 'Stopped.' : res.timedOut ? `Stopped: it ran longer than ${res.mins} minutes.` : res.code === 0 ? 'Finished.' : `Ended with exit code ${res.code}.`;
  } catch (e) {
    j.status = ac.signal.aborted || e.name === 'AbortError' ? 'stopped' : 'failed';
    j.note = j.status === 'stopped' ? 'Stopped.' : 'Could not run: ' + String(e.message || e).slice(0, 300);
  } finally {
    ctl.delete(j.id); j.ended = Date.now(); j.active = false; j.paused = false; j.pausedWhy = ''; if (activeId === j.id) activeId = '';
    if (j.status === 'done') j.progress = 100;
    if (j.status === 'failed') { try { j.why = explainer.explain((j.tail || '') + '\n' + String(j.exit ?? ''), j.note); } catch {} }
    // a failed job with tries left starts again after a pause, carrying on where it stopped
    if (j.status === 'failed' && j.retries > 0 && !/Pre-flight check failed/.test(j.note || '')) {
      try {
        const at = Date.now() + j.retryWait * 60000;
        const next = retry(j.id, { resume: true, runAt: at, retries: j.retries - 1, retryWait: j.retryWait });
        j.retryAt = at; j.willRetry = next.id; j.note += ` Trying again at ${new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} (${j.retries} ${j.retries === 1 ? 'try' : 'tries'} left).`;
      } catch (e) { j.note += ' Could not try again: ' + String(e.message || e).slice(0, 120); }
    }
    changed();
    try { hooks.onFinish(view(j), j.did || ''); } catch {}
    settle(j); pump();
  }
}

function stop(id) {
  const j = jobs.find((x) => x.id === id); if (!j) return false;
  if (j.status === 'waiting' || (j.status === 'queued' && !j.active)) { j.status = 'stopped'; j.ended = Date.now(); j.note = 'Cancelled before it started.'; changed(); settle(j); return true; }
  const ac = ctl.get(id); if (ac) { ac.abort(); return true; }
  return false;
}
// move a job up (-1) or down (+1) among the ones that have not started
function move(id, dir) {
  const i = jobs.findIndex((x) => x.id === id);
  if (i < 0 || !movable(jobs[i])) return false;
  let k = i + (dir < 0 ? -1 : 1);
  while (k >= 0 && k < jobs.length && !movable(jobs[k])) k += dir < 0 ? -1 : 1;
  if (k < 0 || k >= jobs.length) return false;
  [jobs[i], jobs[k]] = [jobs[k], jobs[i]];
  changed();
  return true;
}
// hold a job until a time (ts), or let it go now (ts = 0)
function schedule(id, ts) {
  const j = jobs.find((x) => x.id === id);
  if (!j || !movable(j)) return false;
  if (ts && +ts > Date.now()) { j.runAt = +ts; j.status = 'waiting'; j.note = `Starts ${when(j.runAt)}.`; changed(); return true; }
  j.runAt = 0; j.status = 'waiting'; changed(); release(j);
  return true;
}
// run a finished job again; resume = true tells the script (LS_JOB_RESUME=1) to carry on from where it stopped
function retry(id, { resume = false, runAt = 0, retries, retryWait } = {}) {
  const j = jobs.find((x) => x.id === id);
  if (!j) throw new Error('That job is no longer on the list.');
  if (live(j)) throw new Error('That job is still going.');
  return start({ command: j.command, cwd: j.cwd, minutes: j.minutes, start_comfyui: j.comfy, chatId: j.chatId, title: j.title.replace(/ \((?:retry|resumed) \d+\)$/, '') + ` (${resume ? 'resumed' : 'retry'} ${(j.attempt || 1) + 1})`, attempt: (j.attempt || 1) + 1, resumeOf: j.id, resume, runAt, retries, retryWait, outDir: j.outDir });
}
// at startup: jobs a closed app left half done come back, if the setting is on
function resumeInterrupted() {
  if (!store.getSettings().jobsAutoResume) return [];
  const out = [];
  for (const id of wasRunning) { const j = jobs.find((x) => x.id === id); if (j && j.status === 'interrupted' && !jobs.some((x) => x.resumeOf === id)) { try { out.push(retry(id, { resume: true })); } catch {} } }
  wasRunning = [];
  return out;
}
function clearFinished() { jobs = jobs.filter(live); changed(); }

// how much of the last 24 hours the card has been busy with jobs, against the daily limit in Settings
function budget(now = Date.now()) {
  const v = +store.getSettings().jobBudgetMin, cap = Number.isFinite(v) && v > 0 ? Math.round(v) : 0;
  const segs = jobs.filter((j) => j.begun).map((j) => [j.begun, j.ended || now]);
  const usedAt = (t) => Math.round(segs.reduce((n, [a, b]) => n + Math.max(0, Math.min(b, t) - Math.max(a, t - 86400000)), 0) / 60000);
  const used = usedAt(now);
  let freeAt = now;
  if (cap && used >= cap) { for (let k = 5; k <= 1440; k += 5) { freeAt = now + k * 60000; if (usedAt(freeAt) < cap) break; } }
  return { cap, used, left: cap ? Math.max(0, cap - used) : 0, freeAt };
}
// the whole output of a job (the last 200 KB), and which lines look like errors
function output(id) {
  const j = jobs.find((x) => x.id === id); if (!j) throw new Error('That job is no longer on the list.');
  let text = '';
  try { const b = fs.readFileSync(logPath(id)); text = (b.length > 200000 ? b.subarray(b.length - 200000) : b).toString('utf8'); } catch { text = j.tail || ''; }
  const lines = text.split(/\r?\n/), errors = [];
  lines.forEach((l, i) => { if (/\b(error|exception|traceback|failed|fatal|out of memory|oom|cuda)\b/i.test(l)) errors.push(i); });
  return { id, title: j.title, status: j.status, text, lines: lines.length, errors: errors.slice(-60), truncated: text.length >= 200000 };
}
// a note and tags on a job (also kept in the history)
function annotate(id, { text = '', tags = [] } = {}) {
  const j = jobs.find((x) => x.id === id);
  const memo = { text: String(text || '').trim().slice(0, 400), tags: [...new Set((Array.isArray(tags) ? tags : String(tags).split(',')).map((t) => String(t).trim().toLowerCase().replace(/^#/, '').slice(0, 24)).filter(Boolean))].slice(0, 8) };
  const val = memo.text || memo.tags.length ? memo : null;
  const inHist = hist.annotate(id, val);
  if (!j && !inHist) throw new Error('That job is no longer on the list.');
  if (j) { j.memo = val; changed(); }
  return val;
}
const raw = (id) => jobs.find((x) => x.id === id) || null;

// ---- GPU guard: freeze the running job while the card is too hot (or a chosen program runs), then thaw it ----
const procs = new Map();      // job id -> { pid, extend } while its PowerShell is alive
async function freeze(id, why, control) {
  const j = jobs.find((x) => x.id === id), p = procs.get(id);
  if (!j || j.status !== 'running' || j.paused || !p) return false;
  await control('suspend', p.pid);
  j.paused = true; j.pausedWhy = why; j.pausedAt = Date.now(); j.note = `Paused: ${why}.`; j.lastOutput = Date.now(); changed();
  return true;
}
async function thaw(id, control) {
  const j = jobs.find((x) => x.id === id), p = procs.get(id);
  if (!j || !j.paused) return false;
  if (p) { await control('resume', p.pid); try { p.extend(Date.now() - j.pausedAt); } catch {} }
  j.pausedMs = (j.pausedMs || 0) + (Date.now() - j.pausedAt); j.paused = false; j.pausedWhy = ''; j.lastOutput = Date.now(); j.stallAlerted = false; j.note = 'Running…'; changed();
  return true;
}
// one look: `sample` is { temp, apps }, `guard` the module (decide), `cfg` the settings. Returns what happened, or null.
async function guardTick({ cfg, sample, guard, control, onEvent = () => {} }) {
  const j = jobs.find((x) => x.id === activeId && x.status === 'running');
  if (!cfg.on || !j) return null;
  const d = guard.decide(cfg, { paused: !!j.paused, since: j.pausedAt || 0 }, sample);
  if (d.act === 'pause') { if (await freeze(j.id, d.reason, control)) { onEvent({ kind: 'paused', job: view(j), reason: d.reason }); return { ...d, id: j.id }; } }
  else if (d.act === 'resume') { if (await thaw(j.id, control)) { onEvent({ kind: 'resumed', job: view(j), reason: d.reason, forced: !!d.forced }); return { ...d, id: j.id }; } }
  return null;
}
const pausedList = () => jobs.filter((j) => j.paused).map((j) => ({ id: j.id, pid: procs.get(j.id)?.pid || 0 }));
module.exports = { freeze, thaw, guardTick, pausedList, annotate, budget, output, raw, parseProgress, parseWhen, tonight, lastActiveId, init, start, turnEnded, waitsFor, tick, stop, move, schedule, retry, resumeInterrupted, list, get, active, clearFinished };
