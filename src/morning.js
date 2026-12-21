// The morning report: what happened overnight, in a few lines.
const jobsMod = require('./jobs');
const audit = require('./audit');

const dur = (m) => (m >= 60 ? `${Math.floor(m / 60)} h ${m % 60 ? (m % 60) + ' min' : ''}`.trim() : `${m} min`);
function build({ since, pendingAsks = 0, now = Date.now(), held = [] } = {}) {
  since = since || now - 24 * 3600000;
  const all = jobsMod.list(), ran = all.filter((j) => (j.ended || 0) >= since && ['done', 'failed', 'stopped', 'interrupted'].includes(j.status));
  const mins = (j) => (j.begun && j.ended ? Math.max(1, Math.round((j.ended - j.begun) / 60000)) : 0);
  const done = ran.filter((j) => j.status === 'done'), failed = ran.filter((j) => j.status === 'failed'), stopped = ran.filter((j) => ['stopped', 'interrupted'].includes(j.status));
  const retried = all.filter((j) => (j.attempt || 1) > 1 && (j.started || 0) >= since);
  const stalled = all.filter((j) => j.status === 'running' && j.stalled);
  const still = all.filter((j) => ['running', 'queued', 'waiting'].includes(j.status));
  let denied = 0, flagged = 0;
  try { const rows = audit.list({ limit: 500 }).filter((a) => (a.t || 0) >= since); denied = rows.filter((a) => a.decision === 'deny').length; flagged = rows.filter((a) => a.flag).length; } catch {}
  const lines = [];
  if (!ran.length && !still.length) lines.push('No GPU jobs ran.');
  else {
    if (ran.length) lines.push(`${done.length} of ${ran.length} job${ran.length === 1 ? '' : 's'} finished${failed.length ? `, ${failed.length} failed` : ''}${stopped.length ? `, ${stopped.length} stopped` : ''}. Time on the card: ${dur(ran.reduce((n, j) => n + mins(j), 0))}.`);
    for (const j of ran.slice(0, 8)) lines.push(`${j.status === 'done' ? '✓' : '✗'} ${j.title} — ${j.status === 'done' ? 'finished' : j.status}${mins(j) ? `, ${dur(mins(j))}` : ''}${j.status === 'failed' ? `: ${(j.why && j.why.reason) || (j.note || '').slice(0, 90)}` : ''}${j.memo && j.memo.text ? ` (“${j.memo.text.slice(0, 50)}”)` : ''}`);
  }
  if (retried.length) lines.push(`${retried.length} job${retried.length === 1 ? ' was' : 's were'} tried again.`);
  if (stalled.length) lines.push(`May be stuck: ${stalled.map((j) => j.title).join(', ')}.`);
  if (still.length) lines.push(`Still waiting or running: ${still.map((j) => j.title).slice(0, 4).join(', ')}.`);
  if (pendingAsks) lines.push(`${pendingAsks} approval${pendingAsks === 1 ? ' is' : 's are'} waiting for you.`);
  if (held.length) lines.push(`Held back during quiet hours (${held.length}): ${held.slice(-6).map((x) => x.title).join('; ')}.`);
  if (denied || flagged) lines.push(`Actions: ${denied} denied, ${flagged} flagged in the audit log.`);
  const headline = failed.length ? `${failed.length} job${failed.length === 1 ? '' : 's'} failed overnight` : done.length ? `${done.length} job${done.length === 1 ? '' : 's'} finished overnight` : 'Overnight: nothing to report';
  return { headline, lines, text: lines.join('\n'), counts: { done: done.length, failed: failed.length, stopped: stopped.length, retried: retried.length, stalled: stalled.length, waiting: still.length, held: held.length, denied, flagged }, since, made: now };
}
module.exports = { build, dur };
