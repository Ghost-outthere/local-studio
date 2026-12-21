// Quiet hours: between two times of day, alerts stay silent. Approvals and failures can still ring,
// and what was held back is kept for the morning report.
const store = require('./store');

const hm = (v) => { const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(v || '')); return m ? +m[1] * 60 + +m[2] : -1; };
function inWindow(q, now = new Date()) {
  if (!q || !q.on) return false;
  const a = hm(q.from), b = hm(q.to), t = now.getHours() * 60 + now.getMinutes();
  if (a < 0 || b < 0 || a === b) return false;
  return a < b ? t >= a && t < b : t >= a || t < b;
}
// 'send' or 'hold' for one alert
function decide(q, kind, data = {}, now = new Date()) {
  if (!inWindow(q, now)) return 'send';
  if ((q.through || []).includes(kind)) return 'send';
  if (q.urgent !== false && (kind === 'approvals' || data.failed || data.urgent)) return 'send';
  return 'hold';
}

const F = () => store.p('quiet-held.json');
const load = () => { const v = store.readJSON(F(), []); return Array.isArray(v) ? v : []; };
// remember one held alert (the same alert twice within two minutes counts once: a job tells both the PC and the phone)
function hold(kind, title, body, now = Date.now()) {
  const all = load();
  if (all.some((x) => x.kind === kind && x.title === title && x.body === body && now - x.t < 120000)) return false;
  all.push({ t: now, kind, title: String(title || '').slice(0, 80), body: String(body || '').slice(0, 160) });
  store.writeJSON(F(), all.slice(-40));
  return true;
}
const held = (since = 0) => load().filter((x) => x.t >= since);
const clear = () => { store.writeJSON(F(), []); };
module.exports = { hm, inWindow, decide, hold, held, clear };
