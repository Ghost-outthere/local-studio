// Goals that start by themselves: at the time of a schedule, when a new file lands in a watched folder, or when a certain email arrives (mail.js). The user settled once, on the
// PC, what such a goal may do (chat.goal.allow, see goals.js). Posting, sending, deleting and buying still ask each time.
// They work one after another: what comes due meanwhile waits in auto-goals.json, also while tasks are paused, in safe mode and
// while the app is closed. A goal that needs the user does not hold up the others.
// The user can line goals up too: such a one begins when no goal at all is at work, whoever started it, and also while tasks are paused.
// Once the user pauses a goal the line is on hold, or the next would begin the moment the PC was to have some rest.
// Those of a list (goallist.js) follow the same rules as the user's own.
//   job = { id, from: 'schedule' | 'watch' | 'mail' | 'line' | 'list', of: id of the schedule or rule, name, text, folder, minutes, allow, model, file?, manual?, without?, ts, tries }
'use strict';
const fs = require('fs'), path = require('path');
const store = require('./store'), goals = require('./goals');

const MOST = 40;   // jobs that wait
const SPARE = 2e9; // bytes that stay free on the drive when a file is copied
const FILE = () => store.p('auto-goals.json');
const load = () => { const l = store.readJSON(FILE(), []); return Array.isArray(l) ? l.filter((j) => j?.id && j.text) : []; };
const save = (l) => store.writeJSON(FILE(), l);
// d: { start(goal:start's parameters), ready(): false while nothing may start, free(): the same for the user's own line, changed(): the line is another now, asks(chatId): it waits for an OK, over(job, { chatId, state, error }), log }
let d = { ready: () => true, free: () => true, changed() {}, asks: () => false, over() {}, log() {} }, starting = null;
const init = (o) => { d = { ...d, ...o }; };

// What was settled for a schedule or a watched folder. watched: the folder new files land in. Throws words for the user
function settle(g = {}, watched = '') {
  let dir = String(g.folder || '').trim(); if (!dir && watched) dir = path.join(watched, 'Results');
  if (dir) {
    dir = path.resolve(dir); if (path.dirname(dir) === dir) throw new Error('Choose a folder, not a whole drive.');
    if (watched && goals.within(dir, watched)) throw new Error('What it makes has to go into another folder than the one that is watched, for example a folder inside it.');
    let st = null; try { st = fs.statSync(dir); } catch {} if (st ? !st.isDirectory() : !watched) throw new Error('That folder does not exist.');
  }
  const allow = goals.allowance(g.allow); return { folder: dir, minutes: Math.max(5, Math.min(1440, Math.round(Number(g.minutes)) || 60)), allow: dir ? allow : { ...allow, files: false, shell: false }, ...(g.routine ? { routine: String(g.routine).slice(0, 60) } : {}) };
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
const asked = (job) => job.asked || (job.file ? (/\{file\}/i.test(job.text) ? job.text.replace(/\{file\}/gi, () => `“${path.basename(job.file)}”`) : `${job.text} It is about the file “${path.basename(job.file)}”.`) : ''); // the user's own words, without what the app adds
function wording(job) {
  if (!job.file) return job.text; const name = path.basename(job.file);
  return `${/\{file\}/i.test(job.text) ? job.text.replace(/\{file\}/gi, () => `“${name}”`) : `${job.text}\n\nIt is about the file “${name}”.`}\n\n“${name}” is in the folder of this chat, as a copy. What you make goes into this folder too.`;
}
const when = () => new Date().toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

const busy = () => store.listChats().some((c) => c.goal?.auto && (c.goal.state === 'working' || c.goal.state === 'waiting' && c.goal.why === 'job') && !d.asks(c.id));
const atWork = () => store.listChats().some((c) => (c.goal?.state === 'working' || c.goal?.state === 'waiting' && c.aim?.why === 'job') && !d.asks(c.id));
const held = () => !!store.getSettings().goalLineHeld, hold = (on) => { if (held() !== !!on) { store.setSettings({ goalLineHeld: !!on }); d.changed(); } return !!on; };
const may = (j) => (['line', 'list'].includes(j.from) ? !j.problem && !held() && d.free() && !atWork() : (d.ready() || j.manual) && !busy());
const mine = (from, of) => starting && starting.from === from && starting.of === of || load().some((j) => j.from === from && j.of === of) || store.listChats().some((c) => c.goal?.auto === of && ['working', 'waiting'].includes(c.goal.state) && c.goal.why !== 'ask');

// Returns { chatId } when it started at once, { waiting: true } or { error }
async function add(job) {
  if (job.from === 'schedule' && mine('schedule', job.of)) return { error: 'Not started: the last one is still at work or waits for its turn.' };
  const l = load(); if (l.length >= MOST) return { error: `Not started: ${MOST} goals wait already.` };
  const it = { ...job, id: store.uid(), ts: Date.now(), tries: 0 }; save([...l, it]); d.changed();
  const got = await next(); return got?.id === it.id ? (got.error ? { error: got.error } : { chatId: got.chatId }) : load().some((j) => j.id === it.id) ? { waiting: true } : {};
}
// Starts the one whose turn it is. Returns { id, chatId } or { id, error }, null when none could start
async function next(id) { // id: this one, whatever is at work
  if (starting) return null;
  const job = load().find((j) => (id ? j.id === id : may(j))); if (!job) return null;
  starting = job; let out;
  try {
    if (job.tries >= 2) throw new Error('The app was closed twice while this was starting.');
    save(load().map((j) => (j.id === job.id ? { ...j, tries: (j.tries || 0) + 1 } : j)));
    const folder = job.file ? await desk(job) : job.folder, line = job.from === 'line';
    const r = await d.start({ text: wording(job), folder, minutes: job.minutes, allow: job.allow, model: job.model, without: job.without, way: job.way, title: job.title || line ? job.title || job.name : `${job.name} · ${job.file ? path.basename(job.file).slice(0, 80) : when()}`, recipes: job.recipes, points: job.points, answers: job.answers, routine: require('./routines').get(job.routine) ? job.routine : undefined, scheduleId: job.from === 'schedule' ? job.of : undefined, auto: { from: job.from, of: job.of, name: job.name, ...(job.row !== undefined ? { row: job.row, fill: job.fill } : {}), ...(job.file ? { file: path.basename(job.file) } : {}), ...(asked(job) ? { asked: asked(job) } : {}) } });
    out = { id: job.id, chatId: r.chatId }; d.log('INFO', `goal started by itself: ${job.name}`);
  } catch (e) { out = { id: job.id, error: String(e.message || e) }; d.log('WARN', `goal "${job.name}" could not start: ${out.error}`); }
  // one the user lined up stays there with the reason, or its words would be lost
  if (out.error && job.from === 'line') save(load().map((j) => (j.id === job.id ? { ...j, problem: out.error, tries: 0 } : j))); else save(load().filter((j) => j.id !== job.id)); starting = null; d.changed();
  d.over(job, out.error ? { error: out.error } : { chatId: out.chatId, state: 'working' });
  if (out.error) setImmediate(() => next().catch(() => {}));
  return out;
}
// a goal has ended for now (see goalrun.js)
function over(chat) {
  const g = chat.goal, a = g?.auto; if (g?.state === 'paused' && g.why === 'user') rest(); if (!a) return void next().catch(() => {});
  d.over(a, { chatId: chat.id, state: g.state, why: g.why, error: g.state === 'paused' && g.why === 'error' ? g.error : '' }); next().catch(() => {});
}
const rest = () => { if (load().some((j) => ['line', 'list'].includes(j.from))) hold(true); }; // the user paused a goal
// ---- the user's own line ----
async function lineUp({ text, folder, minutes, allow, model, recipes, without, points, answers, routine }) {
  const want = String(text || '').trim().slice(0, 20000); if (want.length < 3) throw new Error('Say what is to be reached.'); if (!model) throw new Error('Pick a model first.');
  const r = await add({ from: 'line', of: 'line', name: goals.title(want), text: want, model, ...settle({ folder, minutes, allow }), ...(Array.isArray(recipes) ? { recipes: recipes.slice(0, 4).map(String) } : {}), ...(Array.isArray(points) ? { points: points.slice(0, 20) } : {}), ...(Array.isArray(answers) ? { answers: answers.slice(0, 5) } : {}), ...(routine ? { routine: String(routine) } : {}), ...(without?.length ? { without } : {}) });
  if (r.error) throw new Error(r.error); return r;
}
const inLine = (id) => { const j = load().find((x) => x.id === id && x.from === 'line'); if (!j) throw new Error('That goal is not in the line any more.'); if (starting?.id === id) throw new Error('It is just starting.'); return j; };
const drop = (id) => { inLine(id); save(load().filter((j) => j.id !== id)); d.changed(); return true; };
// by: -1 earlier, 1 later. Those of schedules and watched folders keep their places
function move(id, by) { inLine(id); const l = load(), own = l.map((j, i) => (j.from === 'line' ? i : -1)).filter((i) => i >= 0), at = own.findIndex((i) => l[i].id === id), to = own[at + (by < 0 ? -1 : 1)]; if (to === undefined) return false; [l[own[at]], l[to]] = [l[to], l[own[at]]]; save(l); d.changed(); return true; }
async function now(id, without) { const j = load().find((x) => x.id === id); if (!j) throw new Error('That goal is not in the line any more.'); if (starting) throw new Error('Another goal is just starting. Try again in a moment.'); save(load().map((x) => (x.id === id ? { ...x, problem: undefined, ...(without?.length ? { without: [...new Set([...(x.without || []), ...without])] } : {}) } : x))); const r = await next(id); if (r?.error) throw new Error(r.error); return r; }

// ---------- all goals on one screen ----------
const KEPT = 30; // finished ones that are shown
function board() {
  const out = { needs: [], work: [], paused: [], done: [] }, ready = d.ready(), touched = require('./undo').chats();
  for (const c of store.listChats()) {
    if (!c.aim) continue; const g = c.aim, ok = d.asks(c.id); if (c.list && !ok && !(g.state === 'waiting' && g.why === 'ask')) continue; const key = ok || g.state === 'waiting' && g.why === 'ask' ? 'needs' : ['working', 'waiting'].includes(g.state) ? 'work' : g.state === 'paused' ? (g.why === 'user' ? 'paused' : 'needs') : 'done';
    if (key === 'done' && out.done.length >= KEPT) continue; out[key].push({ ...g, changed: g.changed && touched.has(c.id), id: c.id, title: c.title, model: c.model, updated: c.updated, ok });
  }
  const line = load().filter((j) => j.from !== 'list').map((j) => ({ id: j.id, from: j.from, name: j.name, text: goals.sum({ steps: [], text: j.text }).text, file: j.file ? path.basename(j.file) : '', folder: j.folder ? path.basename(j.folder) : '', model: j.model, minutes: j.minutes, problem: j.problem || '', starting: starting?.id === j.id, paused: j.from !== 'line' && !ready && !j.manual }));
  const ways = require('./routines').list().map((r) => ({ id: r.id, name: r.name, steps: r.steps.length, took: r.took, minutes: r.minutes, model: r.model, folder: r.folder ? path.basename(r.folder) : '', used: r.used, last: r.last }));
  return { ...out, line, lists: require('./goallist').list().map((l) => ({ ...l, held: held() && l.state === 'work' && waiting().some((j) => j.of === l.id) })), routines: ways, held: held(), free: d.free(), working: atWork() };
}
const waiting = () => load().map((j) => ({ id: j.id, from: j.from, of: j.of, name: j.name, file: j.file ? path.basename(j.file) : '' }));
const forget = (of) => save(load().filter((j) => j.of !== of)); // its schedule or rule was deleted or switched off

module.exports = { board, lineUp, drop, move, now, hold, rest, atWork, init, settle, add, next, over, waiting, forget, busy, _wording: wording };
