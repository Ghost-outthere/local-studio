// Goals that start by themselves: at the time of a schedule, or when a new file lands in a watched folder. The user settled once, on the
// PC, what such a goal may do (chat.goal.allow, see goals.js). Posting, sending, deleting and buying still ask each time.
// They work one after another: what comes due meanwhile waits in auto-goals.json, also while tasks are paused, in safe mode and
// while the app is closed. A goal that needs the user does not hold up the others.
//   job = { id, from: 'schedule' | 'watch', of: id of the schedule or rule, name, text, folder, minutes, allow, model, file?, manual?, without?, ts, tries }
'use strict';
const fs = require('fs'), path = require('path');
const store = require('./store'), goals = require('./goals');

const MOST = 40;   // jobs that wait
const SPARE = 2e9; // bytes that stay free on the drive when a file is copied
const FILE = () => store.p('auto-goals.json');
const load = () => { const l = store.readJSON(FILE(), []); return Array.isArray(l) ? l.filter((j) => j?.id && j.text) : []; };
const save = (l) => store.writeJSON(FILE(), l);
// d: { start(goal:start's parameters), ready(): false while nothing may start, asks(chatId): it waits for an OK, over(job, { chatId, state, error }), log }
let d = { ready: () => true, asks: () => false, over() {}, log() {} }, starting = null;
const init = (o) => { d = { ...d, ...o }; };

// What was settled for a schedule or a watched folder. watched: the folder new files land in. Throws words for the user
function settle(g = {}, watched = '') {
  let dir = String(g.folder || '').trim(); if (!dir && watched) dir = path.join(watched, 'Results');
  if (dir) {
    dir = path.resolve(dir); if (path.dirname(dir) === dir) throw new Error('Choose a folder, not a whole drive.');
    if (watched && goals.within(dir, watched)) throw new Error('What it makes has to go into another folder than the one that is watched, for example a folder inside it.');
    let st = null; try { st = fs.statSync(dir); } catch {} if (st ? !st.isDirectory() : !watched) throw new Error('That folder does not exist.');
  }
  const allow = goals.allowance(g.allow); return { folder: dir, minutes: Math.max(5, Math.min(1440, Math.round(Number(g.minutes)) || 60)), allow: dir ? allow : { ...allow, files: false, shell: false } };
}

// Each new file gets a folder of its own with a copy in it. The goal works there, so the file itself stays as it is
async function desk(job) {
  let st = null; try { st = fs.lstatSync(job.file); } catch {} if (!st?.isFile()) throw new Error('The file is not there any more.');
  fs.mkdirSync(job.folder, { recursive: true });
  const s = fs.statfsSync(job.folder); if (Number(s.bavail) * Number(s.bsize) < st.size + SPARE) throw new Error('There is not enough free space for a copy of the file.');
  const name = path.basename(job.file), stem = path.parse(name).name.replace(/[. ]+$/, '') || 'file'; let dir = '';
  for (let i = 1; ; i++) { dir = path.join(job.folder, i > 1 ? `${stem} (${i})` : stem); try { fs.mkdirSync(dir); break; } catch (e) { if (e.code !== 'EEXIST' || i > 500) throw e; } }
  await fs.promises.copyFile(job.file, path.join(dir, name)); return dir;
}
function wording(job) {
  if (!job.file) return job.text; const name = path.basename(job.file);
  return `${/\{file\}/i.test(job.text) ? job.text.replace(/\{file\}/gi, () => `“${name}”`) : `${job.text}\n\nIt is about the file “${name}”.`}\n\n“${name}” is in the folder of this chat, as a copy. What you make goes into this folder too.`;
}
const when = () => new Date().toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

const busy = () => store.listChats().some((c) => c.goal?.auto && (c.goal.state === 'working' || c.goal.state === 'waiting' && c.goal.why === 'job') && !d.asks(c.id));
const mine = (from, of) => starting && starting.from === from && starting.of === of || load().some((j) => j.from === from && j.of === of) || store.listChats().some((c) => c.goal?.auto === of && ['working', 'waiting'].includes(c.goal.state) && c.goal.why !== 'ask');

// Returns { chatId } when it started at once, { waiting: true } or { error }
async function add(job) {
  if (job.from === 'schedule' && mine('schedule', job.of)) return { error: 'Not started: the last one is still at work or waits for its turn.' };
  const l = load(); if (l.length >= MOST) return { error: `Not started: ${MOST} goals wait already.` };
  const it = { ...job, id: store.uid(), ts: Date.now(), tries: 0 }; save([...l, it]);
  const got = await next(); return got?.id === it.id ? (got.error ? { error: got.error } : { chatId: got.chatId }) : load().some((j) => j.id === it.id) ? { waiting: true } : {};
}
// Starts the one whose turn it is. Returns { id, chatId } or { id, error }, null when none could start
async function next() {
  if (starting) return null;
  const ok = d.ready(), job = load().find((j) => ok || j.manual); if (!job || busy()) return null;
  starting = job; let out;
  try {
    if (job.tries >= 2) throw new Error('The app was closed twice while this was starting.');
    save(load().map((j) => (j.id === job.id ? { ...j, tries: (j.tries || 0) + 1 } : j)));
    const folder = job.file ? await desk(job) : job.folder;
    const r = await d.start({ text: wording(job), folder, minutes: job.minutes, allow: job.allow, model: job.model, without: job.without, title: `${job.name} · ${job.file ? path.basename(job.file).slice(0, 80) : when()}`, scheduleId: job.from === 'schedule' ? job.of : undefined, auto: { from: job.from, of: job.of, name: job.name, ...(job.file ? { file: path.basename(job.file) } : {}) } });
    out = { id: job.id, chatId: r.chatId }; d.log('INFO', `goal started by itself: ${job.name}`);
  } catch (e) { out = { id: job.id, error: String(e.message || e) }; d.log('WARN', `goal "${job.name}" could not start: ${out.error}`); }
  save(load().filter((j) => j.id !== job.id)); starting = null;
  d.over(job, out.error ? { error: out.error } : { chatId: out.chatId, state: 'working' });
  if (out.error) setImmediate(() => next().catch(() => {}));
  return out;
}
// a goal has ended for now (see goalrun.js)
function over(chat) {
  const g = chat.goal, a = g?.auto; if (!a) return;
  d.over(a, { chatId: chat.id, state: g.state, why: g.why, error: g.state === 'paused' && g.why === 'error' ? g.error : '' }); next().catch(() => {});
}
const waiting = () => load().map((j) => ({ id: j.id, from: j.from, of: j.of, name: j.name, file: j.file ? path.basename(j.file) : '' }));
const forget = (of) => save(load().filter((j) => j.of !== of)); // its schedule or rule was deleted or switched off

module.exports = { init, settle, add, next, over, waiting, forget, busy, _wording: wording };
