// Weekly numbers from the job history: card time per day, how often jobs work, and which templates are slow or fail.
const { keyOf } = require('./jobhistory');
const DAY = 86400000;
const dayKey = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const round1 = (n) => Math.round(n * 10) / 10;

// history: records { key, title, status, begun, ended, mins }
function build({ history = [], now = Date.now(), days = 7 } = {}) {
  days = Math.max(1, Math.min(60, Math.round(days)));
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  const from = start.getTime() - (days - 1) * DAY, prevFrom = from - days * DAY;
  const mine = history.filter((x) => x && x.ended >= from && x.ended <= now + DAY);
  const prev = history.filter((x) => x && x.ended >= prevFrom && x.ended < from);
  const perDay = [];
  for (let i = 0; i < days; i++) {
    const t = from + i * DAY, k = dayKey(t), rows = mine.filter((x) => dayKey(x.ended) === k);
    perDay.push({ date: k, day: new Date(t).toLocaleDateString([], { weekday: 'short' }), mins: rows.reduce((n, x) => n + (x.mins || 0), 0), runs: rows.length, failed: rows.filter((x) => x.status === 'failed').length });
  }
  const totalMins = perDay.reduce((n, d) => n + d.mins, 0), prevMins = prev.reduce((n, x) => n + (x.mins || 0), 0);
  const finished = (rows) => rows.filter((x) => x.status === 'done' || x.status === 'failed');
  const rate = (rows) => { const f = finished(rows); return f.length ? Math.round((f.filter((x) => x.status === 'done').length / f.length) * 100) : null; };
  const byKey = new Map();
  for (const x of mine) {
    const k = x.key || keyOf(x.title), t = byKey.get(k) || { key: k, title: x.title, runs: 0, done: 0, failed: 0, stopped: 0, mins: 0, longest: 0 };
    t.runs++; t[x.status === 'done' ? 'done' : x.status === 'failed' ? 'failed' : 'stopped']++; t.mins += x.mins || 0; t.longest = Math.max(t.longest, x.mins || 0); byKey.set(k, t);
  }
  const templates = [...byKey.values()].map((t) => ({ ...t, avg: t.runs ? Math.round(t.mins / t.runs) : 0, rate: t.done + t.failed ? Math.round((t.done / (t.done + t.failed)) * 100) : null })).sort((a, b) => b.mins - a.mins);
  const slowest = [...mine].sort((a, b) => (b.mins || 0) - (a.mins || 0)).slice(0, 5).map((x) => ({ title: x.title, mins: x.mins || 0, status: x.status, ended: x.ended }));
  const failing = templates.filter((t) => t.failed > 0).sort((a, b) => b.failed - a.failed || (a.rate ?? 100) - (b.rate ?? 100)).slice(0, 5);
  const busiest = perDay.reduce((m, d) => (d.mins > m.mins ? d : m), perDay[0]);
  return {
    days, perDay, runs: mine.length, done: mine.filter((x) => x.status === 'done').length, failed: mine.filter((x) => x.status === 'failed').length, stopped: mine.filter((x) => x.status === 'stopped').length,
    totalMins, hours: round1(totalMins / 60), prevMins, prevHours: round1(prevMins / 60), change: prevMins ? Math.round(((totalMins - prevMins) / prevMins) * 100) : null,
    rate: rate(mine), prevRate: rate(prev), templates: templates.slice(0, 12), slowest, failing, busiest: busiest && busiest.mins ? { date: busiest.date, day: busiest.day, mins: busiest.mins } : null,
  };
}
module.exports = { build };
