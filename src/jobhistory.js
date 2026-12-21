// What each GPU job took, so the next one can say how long it usually runs.
const store = require('./store');
const F = () => store.p('job-history.json');
const keyOf = (title) => String(title || '').replace(/ \((?:retry|resumed) \d+\)$/, '').trim().toLowerCase();
const load = () => { const v = store.readJSON(F(), []); return Array.isArray(v) ? v : []; };

function record(j) {
  if (!j || !j.begun || !j.ended || !['done', 'failed', 'stopped'].includes(j.status)) return;
  const all = load();
  all.push({ key: keyOf(j.title), title: String(j.title || '').replace(/ \((?:retry|resumed) \d+\)$/, ''), status: j.status, begun: j.begun, ended: j.ended, mins: Math.max(1, Math.round((j.ended - j.begun) / 60000)) });
  store.writeJSON(F(), all.slice(-300));
}
// typical time from finished runs only: the middle value of the last 8
function typical(title) {
  const k = keyOf(title);
  const m = load().filter((x) => x.key === k && x.status === 'done').slice(-8).map((x) => x.mins).sort((a, b) => a - b);
  if (!m.length) return null;
  return { mins: m[Math.floor(m.length / 2)], runs: m.length, min: m[0], max: m[m.length - 1] };
}
const list = (n = 20) => load().slice(-n).reverse();
module.exports = { record, typical, list, keyOf };
