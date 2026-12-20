// The morning summary: what A. I. Studio did over the last day, in a few short lines.
// Pure: it is given the data and returns text, so it can be tested without the app.
const DAY = 24 * 3600 * 1000;
const n = (k, one, many = one + 's') => `${k} ${k === 1 ? one : many}`;

function build({ now = Date.now(), queue = [], activity = [], backup = {}, paused = {}, disk = null, tailscale = null, ai = null } = {}) {
  const since = now - DAY, rows = []; // rows: { tone: ok | warn | bad, text, short }
  const add = (tone, text, short) => rows.push({ tone, text, short: short || text });

  // posts, from the queue itself
  let out = 0, confirmed = 0, trouble = 0, waiting = 0;
  for (const it of queue) for (const t of it.targets || []) {
    const at = t.at || it.when || 0;
    if (t.status === 'posted' && at >= since) { out++; const c = t.check?.state; if (c === 'ok') confirmed++; else if (['missing', 'problem', 'slow'].includes(c)) trouble++; }
    else if (['failed', 'unknown', 'missed'].includes(t.status) && at >= since) trouble++;
    else if (t.status === 'waiting') waiting++;
  }
  if (out) add('ok', `${n(out, 'post')} went out${confirmed ? `, ${confirmed} confirmed on the account` : ''}.`, `${out} posted`);
  if (trouble) add('bad', `${n(trouble, 'post')} need${trouble === 1 ? 's' : ''} a look. Open the Posts tab.`, `${trouble} ${trouble === 1 ? 'needs' : 'need'} a look`);
  if (waiting) add('ok', `${waiting} waiting to post.`, `${waiting} waiting`);

  // tasks and Colibri, from the diary
  let ran = 0, failed = 0, colibriDown = 0;
  for (const a of activity) {
    if (a.t < since) continue;
    if (a.kind === 'task') { if (/failed/.test(a.text)) failed++; else ran++; }
    else if (a.kind === 'colibri' && /did not start/.test(a.text)) colibriDown++;
  }
  if (ran) add('ok', `${n(ran, 'scheduled task')} ran.`, `${n(ran, 'task')} ran`);
  if (failed) add('bad', `${n(failed, 'scheduled task')} failed.`, `${failed} failed`);
  if (colibriDown) add('bad', `Colibri did not start ${n(colibriDown, 'time')}.`, 'Colibri problem');

  // what the models did with tools, and background GPU jobs
  if (ai?.total) add(ai.flagged ? 'warn' : 'ok', `Models made ${n(ai.total, 'tool call')}${ai.flagged ? `, ${ai.flagged} flagged. Look at them in Audit on the PC, or Tools → Activity on the phone` : ''}.`, `${n(ai.total, 'tool call')}${ai.flagged ? `, ${ai.flagged} flagged` : ''}`);
  if (ai?.jobsDone) add('ok', `${n(ai.jobsDone, 'GPU job')} finished.`, `${n(ai.jobsDone, 'GPU job')} done`);
  if (ai?.jobsFailed) add('bad', `${n(ai.jobsFailed, 'GPU job')} did not finish. See the GPU panel.`, `${ai.jobsFailed} GPU ${ai.jobsFailed === 1 ? 'job' : 'jobs'} failed`);

  // backup
  if (backup.error) add('bad', 'The last backup failed. See Settings → Backup.', 'backup failed');
  else if (backup.auto !== false) {
    if (backup.last && now - backup.last < 36 * 3600 * 1000) add('ok', 'Backup is up to date.', 'backup OK');
    else add('warn', 'No backup in over a day.', 'no recent backup');
  }

  // disk space: a full disk makes everything above fail
  if (tailscale) add('bad', tailscale.out ? 'Tailscale is signed out: your phone cannot reach this PC.' : `Tailscale sign-in ends in ${tailscale.days} day${tailscale.days === 1 ? '' : 's'}.`, 'Tailscale sign-in ending');
  for (const d of disk?.drives || []) if (d.low) add('bad', `Low disk space: ${d.drive} has ${d.freeGb} GB free.`, `${d.drive} low on space`);

  // things left switched off are easy to forget
  if (paused.queue) add('warn', 'Posting is paused, so nothing goes out until you resume.', 'posting paused');
  if (paused.tasks) add('warn', 'Scheduled tasks are paused.', 'tasks paused');

  const issues = rows.some((r) => r.tone !== 'ok');
  const quiet = !out && !trouble && !ran && !failed && !ai?.total && !ai?.jobsDone && !ai?.jobsFailed;
  const body = quiet && !issues ? 'A quiet day: nothing posted, nothing failed.' : rows.map((r) => r.short).join(' · ');
  return { title: issues ? 'Daily summary: needs a look' : 'Daily summary', body, lines: rows.length ? rows.map(({ tone, text }) => ({ tone, text })) : [{ tone: 'ok', text: 'A quiet day: nothing posted, nothing failed.' }], issues, at: now };
}

module.exports = { build };
