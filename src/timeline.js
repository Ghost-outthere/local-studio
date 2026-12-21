// Tonight's queue as a timeline: when each job should start and end, from how long it usually takes.
// Pure: gives it the job list and it gives back the plan.
function plan({ jobs = [], typical = () => null, now = Date.now(), morningHour = 7, cap = 0, used = 0 } = {}) {
  const live = jobs.filter((j) => ['waiting', 'queued', 'running'].includes(j.status));
  const running = live.find((j) => j.status === 'running');
  const mins = (j) => { const t = typical(j.title); return t ? { m: t.mins, known: true } : { m: Math.max(1, +j.minutes || 60), known: false }; };
  const out = [], end = new Map();
  let cursor = now;
  if (running) {
    const d = mins(running), left = running.eta ? Math.max(1, Math.round(running.eta / 60)) : Math.max(1, d.m - Math.round((now - (running.begun || now)) / 60000));
    const e = now + left * 60000; end.set(running.id, e); cursor = e;
    out.push({ id: running.id, title: running.title, status: 'running', start: running.begun || now, end: e, mins: d.m, known: d.known, movable: false });
  }
  // run order: queued jobs in line, then held ones as their time comes (the list is newest first)
  const rest = live.filter((j) => j !== running).reverse();
  const pending = rest.slice();
  let cum = 0;
  for (let guard = 0; pending.length && guard < 500; guard++) {
    const ready = (j) => Math.max(j.runAt || 0, j.after && end.has(j.after) ? end.get(j.after) : 0);
    // blocked: waits for a job that is not in this plan yet
    const open = pending.filter((j) => !(j.after && rest.includes(live.find((x) => x.id === j.after)) && !end.has(j.after)));
    const pool = open.length ? open : pending;
    const now1 = pool.filter((j) => ready(j) <= cursor);
    const pick = now1.length ? now1[0] : pool.slice().sort((a, b) => ready(a) - ready(b))[0];
    pending.splice(pending.indexOf(pick), 1);
    const d = mins(pick), start = Math.max(cursor, ready(pick)), e = start + d.m * 60000;
    cursor = e; end.set(pick.id, e); cum += d.m;
    const morning = new Date(start); morning.setHours(morningHour, 0, 0, 0); if (morning.getTime() <= start) morning.setDate(morning.getDate() + 1);
    out.push({ id: pick.id, title: pick.title, status: pick.status, start, end: e, mins: d.m, known: d.known, movable: !!pick.movable, late: e > morning.getTime(), overLimit: !!cap && used + cum > cap, held: !!(pick.runAt && pick.runAt > now) });
  }
  return { items: out, endsAt: out.length ? Math.max(...out.map((x) => x.end)) : 0, late: out.filter((x) => x.late).length, overLimit: out.filter((x) => x.overLimit).length, guess: out.filter((x) => !x.known).length };
}
module.exports = { plan };
