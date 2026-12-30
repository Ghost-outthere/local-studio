// Runs saved prompts on a schedule. Each run opens its own, separate chat.
const store = require('./store');

const pad = (n) => String(n).padStart(2, '0');

// “Run now” before its time does not count, and a later date makes it due again
const ranOnce = (s) => s.kind === 'once' && !!s.lastRun && !(new Date(s.at) > new Date(s.lastRun));
// kinds: interval {everyMin} | daily {time} | weekly {time, days[0-6]} | once {at}
function computeNext(s, from = new Date()) {
  if (s.kind === 'interval') {
    const base = s.lastRun ? new Date(s.lastRun) : from;
    return new Date(base.getTime() + Math.max(1, s.everyMin || 60) * 60000);
  }
  if (s.kind === 'once') return s.at && !ranOnce(s) ? new Date(s.at) : null;
  const [hh, mm] = (s.time || '09:00').split(':').map(Number);
  const days = s.kind === 'weekly' && s.days?.length ? s.days : [0, 1, 2, 3, 4, 5, 6];
  for (let i = 0; i < 8; i++) {
    const d = new Date(from);
    d.setDate(d.getDate() + i);
    d.setHours(hh, mm, 0, 0);
    if (d > from && days.includes(d.getDay())) return d;
  }
  return null;
}

function describe(s) {
  if (s.kind === 'interval') {
    const m = s.everyMin || 60;
    return m % 1440 === 0 ? `Every ${m / 1440} day(s)` : m % 60 === 0 ? `Every ${m / 60} hour(s)` : `Every ${m} min`;
  }
  if (s.kind === 'daily') return `Daily at ${s.time}`;
  if (s.kind === 'weekly') return `${(s.days || []).map((d) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d]).join(', ')} at ${s.time}`;
  return s.at ? `Once, ${new Date(s.at).toLocaleString()}` : 'Once';
}

let timer = null;
let queue = Promise.resolve();
const running = new Set();
let runJob = async () => ({});
let onChange = () => {};
let isPaused = () => false;

function normalize(s) {
  const next = s.enabled ? computeNext(s) : null;
  return { ...s, nextRun: next ? next.toISOString() : null };
}

function list() {
  return store.schedules().map((s) => ({ ...s, describe: describe(s), running: running.has(s.id), finished: ranOnce(s) }));
}
function save(s) {
  const all = store.schedules();
  const i = all.findIndex((x) => x.id === s.id);
  const prev = i >= 0 ? all[i] : {};
  const rec = normalize({ history: [], ...prev, ...s, id: s.id || store.uid() });
  i >= 0 ? (all[i] = rec) : all.push(rec);
  store.saveSchedules(all);
  onChange();
  return rec;
}
function remove(id) {
  store.saveSchedules(store.schedules().filter((s) => s.id !== id));
  onChange();
}
function setEnabled(id, enabled) {
  const s = store.schedules().find((x) => x.id === id);
  if (s) save({ ...s, enabled });
}

// what became of a goal that a schedule started (autogoals.js): it goes on long after execute() is through
function note(id, { chatId, state, error }) {
  const all = store.schedules(), h = all.find((x) => x.id === id)?.history || [], r = (chatId && h.find((x) => x.chatId === chatId)) || h.find((x) => x.goal === 'queued'); if (!r) return;
  Object.assign(r, { chatId: chatId || r.chatId, goal: error && !chatId ? 'failed' : state, ok: !error, error: error || undefined }); store.saveSchedules(all); onChange();
}

function execute(id, manual = false, more = {}) {
  queue = queue.then(async () => {
    const s = store.schedules().find((x) => x.id === id);
    if (!s || running.has(id)) return;
    running.add(id);
    onChange();
    const t0 = Date.now();
    let rec = { ts: new Date().toISOString(), ok: true, manual };
    try {
      const r = await runJob(s, { manual, ...more });
      rec = { ...rec, chatId: r.chatId, ok: !r.error, error: r.error, ...(r.goal ? { goal: r.goal } : {}) };
    } catch (e) {
      rec = { ...rec, ok: false, error: String(e.message || e) };
    }
    rec.ms = Date.now() - t0;
    running.delete(id);
    const all = store.schedules();
    const cur = all.find((x) => x.id === id);
    if (cur) {
      cur.lastRun = rec.ts;
      cur.history = [rec, ...(cur.history || [])].slice(0, 20);
      if (cur.kind === 'once' && !manual) cur.enabled = false;
      const next = cur.enabled ? computeNext(cur, new Date()) : null;
      cur.nextRun = next ? next.toISOString() : null;
      store.saveSchedules(all);
    }
    onChange();
  }).catch(() => {});
  return queue;
}

function tick() {
  if (isPaused()) return; // held by hand; what came due meanwhile is caught up on resume, as after a closed app
  const now = Date.now();
  for (const s of store.schedules()) {
    if (!s.enabled || running.has(s.id) || !s.nextRun) continue;
    if (new Date(s.nextRun).getTime() <= now) {
      const lateMs = now - new Date(s.nextRun).getTime();
      if (lateMs > 5 * 60000 && s.catchUp === false) {
        // missed while the app was closed and the user doesn't want catch-up: skip to the next slot
        const all = store.schedules();
        const cur = all.find((x) => x.id === s.id);
        const next = computeNext({ ...cur, lastRun: new Date().toISOString() }, new Date());
        cur.nextRun = next ? next.toISOString() : null;
        if (!next) cur.enabled = false;
        store.saveSchedules(all);
        onChange();
        continue;
      }
      execute(s.id);
    }
  }
}

function start(opts) {
  runJob = opts.runJob;
  isPaused = opts.paused || (() => false);
  onChange = opts.onChange || (() => {});
  // make sure every enabled schedule has a nextRun
  const all = store.schedules();
  let dirty = false;
  for (const s of all) if (s.enabled && !s.nextRun) { const n = computeNext(s); s.nextRun = n ? n.toISOString() : null; dirty = true; }
  if (dirty) store.saveSchedules(all);
  clearInterval(timer);
  timer = setInterval(tick, 15000);
  setTimeout(tick, 4000);
}
const stop = () => clearInterval(timer);
const activeCount = () => store.schedules().filter((s) => s.enabled).length;

module.exports = { start, stop, list, save, remove, setEnabled, execute, note, computeNext, describe, activeCount };
