// One job for a whole list: every row of a table, or every file in a folder, becomes a goal of its own in a chat of its own, one after
// another. What fails does not hold up the rest. In the end there is one table with what came of each. The file the list came from is
// never written to.
//   list = { id, name, ts, text with {Column}, source: { kind: 'sheet' | 'folder', path, sheet?, exts? }, cols, fill, rows, folder, table, minutes, allow, model,
//            answers, routine?, way?, first (stop after the first), state: 'work' | 'paused' | 'look' | 'done' | 'stopped', why?, ended? }
//   row = { n, label, vals, file?, state: 'waits' | 'work' | 'held' | 'asks' | 'done' | 'failed' | 'skipped', chatId, out, why, said, took, lacks }
'use strict';
const fs = require('fs'), path = require('path');
const store = require('./store'), goals = require('./goals'), sheets = require('./sheets'), docs = require('./docs'), wants = require('./wants'), routines = require('./routines');

const MOST = 300, KEPT = 40, BAD = 4, CELL = 2000; // items of one list, lists, failures in a row after which it stops, characters of a cell
const FILE = () => store.p('goal-lists.json');
const one = (s, n = 200) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s; };
const low = (s) => one(s, 400).toLowerCase();
// d: { add(job): into the line of goals (autogoals.js), forget(id): out of it, waits(id): it is in there, pause(chatId), resume(chatId), stop(chatId), drop(chatId): deletes the chat, changed(), tell(list, words, more, failed), log }
let d = { add: async () => ({}), forget() {}, waits: () => false, pause() {}, resume() {}, stop() {}, drop() {}, changed() {}, tell() {}, log() {} }, all = null, from = '';
const init = (o) => { d = { ...d, ...o }; };
const load = () => { if (!all || from !== FILE()) { from = FILE(); const l = store.readJSON(from, []); all = Array.isArray(l) ? l.filter((x) => x?.id && Array.isArray(x.rows)) : []; } return all; };
const save = () => { store.writeJSON(FILE(), load()); d.changed(); };
const get = (id) => { const l = load().find((x) => x.id === id); if (!l) throw new Error('That list is not there any more.'); return l; };

// ---------- what is in the list ----------
// The row with the names of the columns: the first one that is about as full as the fullest and holds words. Above it may stand a title
function head(rows) {
  const full = (r) => r.cells.filter((c) => c !== '').length, most = rows.reduce((a, r) => Math.max(a, full(r)), 0); if (!most) return { cols: [], rows: [] };
  const at = rows.findIndex((r) => full(r) >= Math.max(1, Math.ceil(most * 0.6))), h = rows[at], words = h.cells.filter((c) => c !== '' && !/^[-+(]?\s*[$€£]?\s*[\d.,]+\s*[%$€£)]?$|^\d{4}-\d\d-\d\d/.test(c)).length, named = rows.length > at + 1 && words === full(h) && new Set(h.cells.filter(Boolean).map(low)).size === full(h), body = rows.slice(named ? at + 1 : at);
  const wide = rows.slice(at).reduce((a, r) => Math.max(a, r.cells.length), 0), used = Array.from({ length: Math.min(wide, 60) }, (_, i) => i).filter((i) => (named && h.cells[i]) || body.some((r) => r.cells[i])), seen = new Set();
  const cols = used.map((i) => { const base = (named && one(h.cells[i], 60).replace(/[{}]/g, '')) || (used.length === 1 ? 'Item' : `Column ${String.fromCharCode(65 + (i % 26))}`); let n = base; for (let k = 2; seen.has(low(n)); k++) n = `${base} ${k}`; seen.add(low(n)); return n; });
  return { cols, rows: body.map((r) => ({ n: r.n, vals: used.map((i) => String(r.cells[i] ?? '').slice(0, CELL)) })).filter((r) => r.vals.some(Boolean)) };
}
async function tables(file) {
  const name = path.basename(file), ext = path.extname(name).toLowerCase(); let st = null; try { st = fs.statSync(file); } catch {} if (!st?.isFile()) throw new Error('That file is not there any more.'); if (st.size > 50 * 1048576) throw new Error('That file is too big to be used as a list.');
  if (docs.outdated(name)) throw new Error(`“${name}” is in an older format that cannot be read here. Open it and save it as .xlsx first.`);
  if (/^\.xls[xm]$/.test(ext)) { let l; try { l = await sheets.rows(fs.readFileSync(file)); } catch (e) { throw new Error(/damaged|password|not an Excel/i.test(e.message) ? e.message : 'This file is damaged, or protected by a password.'); } return l.filter((s) => !s.hidden && s.rows.length).map((s) => ({ name: s.name, ...head(s.rows) })).filter((s) => s.rows.length); }
  if (!/^\.(?:csv|tsv|txt|tab)$/.test(ext)) throw new Error('A list has to be an Excel file (.xlsx), a CSV or a text file with one item on each line.');
  const buf = fs.readFileSync(file), text = (buf[0] === 0xff && buf[1] === 0xfe ? buf.toString('utf16le') : buf.toString('utf8').includes('\ufffd') ? buf.toString('latin1') : buf.toString('utf8')).replace(/^\ufeff/, '');
  const got = ext === '.txt' ? text.split(/\r?\n/).map((l, i) => ({ n: i + 1, cells: [l.trim()] })).filter((r) => r.cells[0]) : csv(text), t = ext === '.txt' ? { cols: ['Item'], rows: got.map((r) => ({ n: r.n, vals: [r.cells[0].slice(0, CELL)] })) } : head(got); return t.rows.length ? [{ name: path.parse(name).name, ...t }] : [];
}
// cells between quotes may hold the separator and line breaks
function csv(text) {
  const line = text.slice(0, 4000).split(/\r?\n/).find((l) => l.trim()) || '', by = [';', '\t', ',', '|'].map((c) => [c, line.split(c).length]).sort((a, b) => b[1] - a[1])[0][0], out = []; let cells = [], cell = '', q = false, n = 1, at = 1;
  const end = () => { cells.push(cell.trim()); cell = ''; if (cells.some(Boolean)) out.push({ n: at, cells }); cells = []; at = n; };
  for (let i = 0; i < text.length; i++) { const c = text[i]; if (c === '\n') n++; if (c === '"' && (q || !cell.trim())) { if (q && text[i + 1] === '"') { cell += '"'; i++; } else q = !q; } else if (c === by && !q) { cells.push(cell.trim()); cell = ''; } else if (c === '\n' && !q) end(); else if (c !== '\r') cell += c; }
  end(); return out;
}
const kindOf = (f) => path.extname(f).slice(1).toLowerCase() || 'other';
function filesIn(dir, exts) {
  let l; try { l = fs.readdirSync(dir, { withFileTypes: true }); } catch { throw new Error('That folder does not exist.'); }
  return l.filter((x) => x.isFile() && !/^[.~]|^(?:thumbs\.db|desktop\.ini)$/i.test(x.name) && (!exts?.length || exts.includes(kindOf(x.name)))).map((x) => x.name).sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
}
// For the window: what there is to choose from, and the first few
async function read({ file, dir }) {
  if (dir) { dir = path.resolve(String(dir)); const l = filesIn(dir), kinds = {}; for (const f of l) kinds[kindOf(f)] = (kinds[kindOf(f)] || 0) + 1; if (!l.length) throw new Error('There are no files in that folder.'); return { kind: 'folder', path: dir, name: path.basename(dir), files: l.slice(0, MOST), count: l.length, most: MOST, kinds, results: spot(path.join(dir, 'Results')) }; }
  file = path.resolve(String(file || '')); const t = await tables(file); if (!t.length) throw new Error('There are no rows in that file.');
  return { kind: 'sheet', path: file, name: path.basename(file), most: MOST, sheets: t.map((s) => ({ name: s.name, cols: s.cols, count: s.rows.length, first: s.rows.slice(0, 3).map((r) => r.vals) })), results: spot(path.join(path.dirname(file), `${path.parse(file).name} results`)) };
}
const spot = (dir) => { for (let i = 1; ; i++) { const p = i > 1 ? `${dir} (${i})` : dir; let l = null; try { l = fs.readdirSync(p); } catch {} if (!l?.length || i > 500) return p; } };

// ---------- the words of one item ----------
const HOLE = /\{([^{}\n]{1,80})\}/g;
const value = (l, r, key) => { const k = low(key); if (r.file && /^(?:file|name|item)$/.test(k)) return path.basename(r.file); const i = l.cols.findIndex((c) => low(c) === k); return i >= 0 ? r.vals[i] : undefined; };
const fillIn = (l, r) => l.text.replace(HOLE, (all, k) => { const v = value(l, r, k); return v === undefined ? all : r.file ? `“${v}”` : v || '(empty)'; });
const holes = (l) => [...l.text.matchAll(HOLE)].map((m) => m[1]).filter((k) => value(l, l.rows[0], k) !== undefined);
function wording(l, r) {
  const at = l.rows.indexOf(r) + 1, name = path.basename(l.source.path), used = holes(l), out = [fillIn(l, r)];
  if (r.file) out.push(`${used.length ? '' : `It is about the file “${path.basename(r.file)}”. `}“${path.basename(r.file)}” is in the folder of this chat, as a copy. What you make goes into this folder too.`);
  else out.push(`This is item ${at} of ${l.rows.length} in the list “${name}”. Its row, as the list has it:\n${l.cols.map((c, i) => (r.vals[i] ? `- ${c}: ${r.vals[i]}` : '')).filter(Boolean).join('\n')}`);
  if (l.fill.length) out.push(`What you find goes into the table of the list with goal__fill_row, one short value for each of these: ${l.fill.join(', ')}. The app writes that table, you do not have to make one.`);
  out.push(`Only this one ${r.file ? 'file' : 'item'} is yours. The others are done one by one, each in its own chat.`); return out.join('\n\n');
}
const label = (l, r) => { if (r.file) return path.basename(r.file).slice(0, 80); const k = holes(l)[0], v = (k && value(l, r, k)) || r.vals.find(Boolean) || `Row ${r.n}`; return one(v, 60); };

// ---------- begin ----------
async function make(o) {
  const text = String(o.text || '').trim().slice(0, 20000); if (text.length < 3) throw new Error('Say what is to be done for each one.'); if (!o.model) throw new Error('Choose a model.'); const src = o.source || {}; let cols = [], rows, name;
  if (src.kind === 'folder') { const dir = path.resolve(String(src.path || '')), l = filesIn(dir, src.exts); cols = ['File']; rows = l.map((f, i) => ({ n: i + 1, vals: [f], file: path.join(dir, f) })); name = path.basename(dir); src.path = dir; }
  else { src.path = path.resolve(String(src.path || '')); const t = await tables(src.path), s = t.find((x) => x.name === src.sheet) || t[0]; cols = s?.cols || []; rows = s?.rows || []; name = path.parse(src.path).name; src.sheet = s?.name; }
  if (!rows.length) throw new Error('There is nothing in that list.'); const left = Math.max(0, rows.length - MOST); rows = rows.slice(0, MOST);
  const fill = (Array.isArray(o.fill) ? o.fill : String(o.fill || '').split(/[,;\n]/)).map((f) => one(f, 40).replace(/[{}|]/g, '')).filter((f, i, a) => f && a.findIndex((x) => low(x) === low(f)) === i).map((f) => cols.find((c) => low(c) === low(f)) || f).slice(0, 12);
  if (src.kind === 'folder' && fill.some((f) => low(f) === 'file')) throw new Error('The column “File” is there already. Give yours another name.');
  const settled = require('./autogoals').settle({ folder: '', minutes: o.minutes, allow: {} });
  return { id: store.uid(), name: one(o.name || goals.title(text.replace(HOLE, (all, k) => `each ${k}`)), 60), ts: Date.now(), text, source: { kind: src.kind === 'folder' ? 'folder' : 'sheet', path: src.path, ...(src.sheet ? { sheet: src.sheet } : {}) }, cols, fill, left, minutes: settled.minutes, allow: goals.allowance(o.allow), model: String(o.model), first: !!o.first && rows.length > 1, answers: wants.answers(o.answers), ...(o.routine ? { routine: String(o.routine).slice(0, 60) } : {}), rows: rows.map((r) => ({ n: r.n, vals: r.vals, ...(r.file ? { file: r.file } : {}), state: 'waits' })), state: 'work', stem: name };
}
async function start(o) {
  const l = await make(o); for (const r of l.rows) r.label = label(l, r);
  let dir = String(o.folder || '').trim(); dir = dir ? path.resolve(dir) : spot(l.source.kind === 'folder' ? path.join(l.source.path, 'Results') : path.join(path.dirname(l.source.path), `${l.stem} results`)); if (path.dirname(dir) === dir) throw new Error('Choose a folder, not a whole drive.');
  try { fs.mkdirSync(dir, { recursive: true }); } catch { throw new Error('The folder for the results cannot be made there. Choose another one.'); }
  l.folder = dir; l.table = free(path.join(dir, `${l.stem} results.xlsx`)); const had = load(); if (had.length >= KEPT) { const old = had.findLast((x) => ['done', 'stopped'].includes(x.state)); if (!old) throw new Error('Too many lists are at work already.'); remove(old.id); }
  load().unshift(l); await write(l); save(); d.log('INFO', `list started: ${l.rows.length} items`); go(l); return brief(l);
}
const free = (p) => { const { dir, name, ext } = path.parse(p); for (let i = 1; ; i++) { const f = i > 1 ? path.join(dir, `${name} (${i})${ext}`) : p; if (!fs.existsSync(f)) return f; } };
// the first item as the model will read it, for the window and for its questions before the start
async function sample(o) { const l = await make({ ...o, model: 'x' }); return { text: fillIn(l, l.rows[0]), whole: wording(l, l.rows[0]), count: l.rows.length, left: l.left, label: label(l, l.rows[0]), file: l.rows[0].file ? path.basename(l.rows[0].file) : '' }; }

// ---------- one after another ----------
const holder = (l, r) => { const n = String(l.rows.indexOf(r) + 1).padStart(String(l.rows.length).length, '0'), s = (r.file ? path.parse(r.file).name : r.label).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 50).replace(/[. ]+$/, ''); return path.join(l.folder, 'Items', `${n} ${s}`.trim()); };
async function desk(l, r) {
  if (!l.folder) return ''; const dir = holder(l, r); fs.mkdirSync(dir, { recursive: true });
  if (r.file) { let st = null; try { st = fs.lstatSync(r.file); } catch {} if (!st?.isFile()) throw new Error('The file is not there any more.'); const s = fs.statfsSync(dir); if (Number(s.bavail) * Number(s.bsize) < st.size + 2e9) throw new Error('There is not enough free space for a copy of the file.'); await fs.promises.copyFile(r.file, path.join(dir, path.basename(r.file))); }
  return dir;
}
// How the first one that worked was done, with the names of this one in it. Nothing when this row lacks a value that the way is about
function wayOf(l, r) {
  const a = l.way && l.rows[l.way.row]; if (!a || l.routine || a === r) return undefined; const pairs = [], whole = JSON.stringify([l.way.steps, l.way.calls]), add = (x, y) => { if (String(x || '').length >= 3 && x !== y) pairs.push([String(x), String(y || '')]); };
  if (a.file) { add(path.basename(a.file), path.basename(r.file)); add(path.parse(a.file).name, path.parse(r.file).name); } else l.cols.forEach((c, i) => add(a.vals[i], r.vals[i]));
  if (pairs.some(([x, y]) => !y && whole.includes(JSON.stringify(x).slice(1, -1)))) return undefined;
  return routines.swap(l.way, pairs);
}
function go(l) {
  if (l.state !== 'work' || l.rows.some((r) => r.state === 'work')) return; const held = l.rows.find((r) => r.state === 'held'); if (held) return again(l, held);
  const r = l.rows.find((x) => x.state === 'waits'); if (!r) return void finish(l);
  Object.assign(r, { state: 'work', out: undefined, why: undefined, said: undefined, took: undefined, lacks: 0, chatId: undefined }); save();
  (async () => {
    const folder = await desk(l, r), got = await d.add({ from: 'list', of: l.id, row: r.n, fill: l.fill, name: l.name, title: `${l.name} · ${r.label}`, text: wording(l, r), asked: `${fillIn(l, r)}${holes(l).length ? '' : ` It is about ${r.file ? `the file “${path.basename(r.file)}”` : `“${label(l, r)}”`}.`}`, folder, minutes: l.minutes, allow: l.allow, model: l.model, answers: l.answers, without: l.without, routine: l.routine, way: wayOf(l, r) });
    if (got?.error && r.state === 'work' && !r.chatId) over({ of: l.id, row: r.n }, { error: got.error });
  })().catch((e) => over({ of: l.id, row: r.n }, { error: String(e.message || e) }));
}
function again(l, r) { const c = r.chatId && store.getChat(r.chatId); if (!c?.goal || ['done', 'stopped'].includes(c.goal.state)) { r.state = 'waits'; return go(l); } r.state = 'work'; save(); if (c.goal.state === 'paused') try { d.resume(r.chatId, l.without); } catch (e) { over({ of: l.id, row: r.n }, { chatId: r.chatId, state: 'paused', why: 'error', error: String(e.message || e) }); } }

const WHY = { slow: 'It made many calls without finishing a step.', long: 'The model kept writing without coming to an end.', same: 'It only repeated itself.', quiet: 'The model stopped although steps were open.', check: 'The check of a step failed too often.', time: 'The time was used up.', crash: 'The app was closed several times while it was at this.', old: 'It lay still for too long.', steps: 'It used a very large number of steps.', plan: 'The model did not write a plan.' };
// A goal of the list started, or it has ended for now. a: the job or what the goal knows of it: { of, row }
function over(a, { chatId, state, why, error }) {
  const l = load().find((x) => x.id === a?.of), r = l?.rows.find((x) => x.n === a.row); if (!r || (chatId && r.chatId && r.chatId !== chatId)) return; const chat = chatId && store.getChat(chatId), g = chat?.goal, mine = r.state === 'work';
  if (chatId) r.chatId = chatId; if (state === 'working') { save(); return; } if (state === 'waiting' && why !== 'ask') return;
  if (!chatId) Object.assign(r, { state: 'failed', why: one(error, 300) || 'It could not start.' });
  else if (state === 'done') Object.assign(r, { state: 'done', why: '', out: g?.row, lacks: wants.missing(g).length, said: one((chat.messages.findLast((m) => m.role === 'assistant' && String(m.content || '').trim() && !m.tool_calls?.length)?.content || '').replace(/[*#`]+/g, ''), 400), took: Math.max(1, Math.round((g?.spentMs || 0) / 60000)) });
  else if (state === 'waiting') Object.assign(r, { state: 'asks', why: one(g?.ask, 300) });
  else if (state === 'stopped') Object.assign(r, { state: 'skipped', why: 'You stopped it.', out: g?.row });
  else if (why === 'user') { r.state = 'held'; if (l.state === 'work') Object.assign(l, { state: 'paused', why: 'You paused it.' }); }
  else Object.assign(r, { state: 'failed', why: one(error || g?.error, 300) || WHY[why] || 'It did not get to the end.', out: g?.row });
  if (r.state === 'done' && !r.lacks && !l.way && !l.routine && g && g.steps.length) try { l.way = { ...routines.of(chat), name: r.label, row: l.rows.indexOf(r) }; } catch {}
  save(); if (!mine) { write(l).then(save); return; } // one of the earlier ones, that the user went on with
  const last = l.rows.filter((x) => ['done', 'failed'].includes(x.state)).sort((x, y) => (x.at || 0) - (y.at || 0)); r.at = Date.now(); if (!last.includes(r) && ['done', 'failed'].includes(r.state)) last.push(r); const tail = [...last.filter((x) => x !== r), ...(last.includes(r) ? [r] : [])].slice(-BAD);
  if (l.state === 'work' && r.state === 'failed' && tail.length >= BAD && tail.every((x) => x.state === 'failed') && l.rows.some((x) => x.state === 'waits')) { Object.assign(l, { state: 'paused', why: `${BAD} in a row did not work, so the rest waits for you. The last time: ${r.why}` }); d.tell(l, 'A list needs you', `${BAD} in a row did not work.`, true); }
  else if (l.state === 'work' && l.first && r.state !== 'held' && l.rows.some((x) => x.state === 'waits')) { l.first = false; Object.assign(l, { state: 'look', why: '' }); d.tell(l, r.state === 'done' ? 'The first one is done' : 'The first one did not work', 'Have a look at it, then let the rest go on.', true); }
  write(l).then(() => { save(); setImmediate(() => go(l)); });
}
async function finish(l) {
  Object.assign(l, { state: 'done', why: '', ended: Date.now() }); save(); await write(l, true); tidy(l); save(); const c = count(l);
  d.tell(l, 'A list is finished', `${c.done} of ${c.of} done${c.failed ? `, ${c.failed} did not work` : ''}${c.asks ? `, ${c.asks} ask${c.asks === 1 ? 's' : ''} you something` : ''}.`, !!(c.failed || c.asks));
}
// folders of items in which nothing was made
function tidy(l) { const top = path.join(l.folder, 'Items'); for (const r of l.rows) try { fs.rmdirSync(holder(l, r)); } catch {} try { fs.rmdirSync(top); } catch {} }

// ---------- the table ----------
const STATE = { waits: 'not yet', work: 'at work', held: 'paused', asks: 'asks you', done: 'done', failed: 'did not work', skipped: 'left out' };
// what came from outside stays text: a cell that begins with = would be worked out by Excel
const cell = (v) => { const s = String(v ?? '').replace(/\s*\r?\n\s*/g, ' / ').replace(/\|/g, '\\|').trim(); return /^[=']/.test(s) ? `'${s}` : /^\*\*.+\*\*$/.test(s) ? s.slice(2, -2) : s; };
function lines(l) {
  const extra = l.fill.filter((f) => !l.cols.includes(f)), cols = [...l.cols, ...extra, 'State', 'What came of it'], out = [cols];
  for (const r of l.rows) out.push([...l.cols.map((c, i) => (r.out?.[c] ? r.out[c] : r.vals[i])), ...extra.map((c) => r.out?.[c] || ''), r.state === 'done' && r.lacks ? `done, ${r.lacks} missing` : STATE[r.state], ['failed', 'asks', 'skipped'].includes(r.state) ? r.why : r.said]);
  return out;
}
// two at once would get into each other's way
let turn = Promise.resolve(); const write = (l, last) => (turn = turn.then(() => put(l, last)));
async function put(l, last) {
  if (!l.table) return; const tmp = `${l.table}.${process.pid}.tmp`;
  try {
    const { buf } = await sheets.make(`## Results\n${lines(l).map((r) => `| ${r.map(cell).join(' | ')} |`).join('\n')}`); fs.writeFileSync(tmp, buf);
    try { fs.renameSync(tmp, l.table); l.locked = false; } catch (e) { if (!last) { l.locked = true; } else { l.table = free(l.table); fs.renameSync(tmp, l.table); l.locked = false; } } // open in Excel: tried again after the next one, and in the end it gets another name
  } catch (e) { d.log('WARN', 'the table of a list: ' + (e.message || e)); l.locked = true; } finally { try { fs.unlinkSync(tmp); } catch {} }
}

// ---------- a value for the table, from the model ----------
const missing = (chat) => { const g = chat?.goal, f = g?.auto?.fill || []; return f.filter((c) => !String(g.row?.[c] ?? '').trim()); };
function fill(chat, args = {}) {
  const g = chat.goal, cols = g?.auto?.fill || []; if (!cols.length) throw new Error('This goal has no row to fill in.'); let v = args.values ?? args; if (typeof v === 'string') try { v = JSON.parse(v); } catch {} if (Array.isArray(v)) v = Object.fromEntries(cols.map((c, i) => [c, v[i]])); if (typeof v !== 'object' || !v) v = cols.length === 1 ? { [cols[0]]: String(v) } : {};
  const no = []; let n = 0; for (const [k, x] of Object.entries(v)) { const c = cols.find((y) => low(y) === low(k)); if (!c) { no.push(k); continue; } if (x === null || x === undefined || String(typeof x === 'object' ? '' : x).trim() === '') continue; g.row = { ...g.row, [c]: String(x).replace(/\s+/g, ' ').trim().slice(0, 1000) }; n++; }
  if (n) g.filled = one(Object.keys(v).map((k) => cols.find((c) => low(c) === low(k))).filter((c) => c && g.row?.[c]).map((c) => `${c}: ${g.row[c]}`).join(', '), 200);
  if (!n) throw new Error(`Give “values” with one short value for each of: ${cols.join(', ')}.`); const open = missing(chat);
  return `In the table now: ${cols.filter((c) => g.row[c]).map((c) => `${c} = ${g.row[c]}`).join('; ')}.${no.length ? ` There is no column ${no.map((x) => `“${one(x, 40)}”`).join(', ')}.` : ''}${open.length ? ` Still empty: ${open.join(', ')}. If a value cannot be found, write “not found”.` : ''}`;
}
const tool = (chat) => { const cols = chat?.goal?.auto?.fill || []; return cols.length ? { name: 'fill_row', run: (a, ctx) => fill(ctx.chat, a), description: 'Put what you found into the table of the list, one short value for each column.', parameters: { type: 'object', properties: { values: { type: 'object', properties: Object.fromEntries(cols.map((c) => [c, { type: 'string' }])), required: cols } }, required: ['values'] } } : null; };
// the steps are done, but the row is still empty: said twice at most
function unfilled(chat) { const g = chat?.goal, l = missing(chat); if (!l.length || (g.unfilled || 0) >= 2) return ''; g.unfilled = (g.unfilled || 0) + 1; return `the row in the table of the list is not filled in yet: ${l.join(', ')}. Call goal__fill_row now with one short value for each. If a value cannot be found, write “not found”. Then write your report again.`; }

// ---------- what the user can do ----------
const count = (l) => { const n = (s) => l.rows.filter((r) => r.state === s).length; return { of: l.rows.length, done: n('done'), failed: n('failed'), asks: n('asks'), skipped: n('skipped'), waits: n('waits') + n('held'), lacks: l.rows.filter((r) => r.state === 'done' && r.lacks).length }; };
// without: connectors that stay off because the phone set it going, see remote.js
function act({ id, what, without }) {
  const l = get(id), at = l.rows.find((r) => r.state === 'work'); if (['go', 'again'].includes(what) && l.state !== 'work') l.without = without?.length ? without : undefined;
  if (what === 'pause') { if (l.state !== 'work') return brief(l); Object.assign(l, { state: 'paused', why: 'You paused it.' }); if (at?.chatId) d.pause(at.chatId); else if (at) { d.forget(l.id); at.state = 'waits'; } save(); }
  else if (what === 'go') { if (l.state === 'work') return brief(l); if (!l.rows.some((r) => ['waits', 'held'].includes(r.state))) throw new Error('There is nothing left to do in this list.'); Object.assign(l, { state: 'work', why: '', ended: undefined, first: false }); save(); go(l); }
  else if (what === 'stop') { Object.assign(l, { state: 'stopped', why: 'You stopped it.', ended: Date.now() }); d.forget(l.id); for (const r of l.rows) if (['work', 'held'].includes(r.state)) { if (r.chatId) { r.state = 'skipped'; r.why = 'You stopped it.'; d.stop(r.chatId); } else r.state = 'waits'; } save(); write(l, true).then(() => { tidy(l); save(); }); }
  else if (what === 'again') { const l2 = l.rows.filter((r) => ['failed', 'skipped'].includes(r.state) || r.state === 'done' && r.lacks); if (!l2.length) throw new Error('There is none that did not work.'); if (at) throw new Error('Wait until the one that is at work is done.'); for (const r of l2) { r.state = 'waits'; r.at = 0; } Object.assign(l, { state: 'work', why: '', ended: undefined, first: false }); save(); go(l); }
  else throw new Error('That is not something a list can do.');
  return brief(l);
}
// The chats of its items go with it, into the deleted ones; what they made stays in the folder
function remove(id) { const l = get(id); if (l.state === 'work') throw new Error('Stop the list first.'); d.forget(id); for (const c of store.listChats()) if (c.list === id) d.drop(c.id); all = load().filter((x) => x.id !== id); save(); return true; }
// after a start: goals that were at work go on by themselves (goalrun.js); one that did not get that far begins again
function wake() { for (const l of load()) { if (l.state !== 'work') continue; const r = l.rows.find((x) => x.state === 'work'); if (r) { const g = r.chatId && store.getChat(r.chatId)?.goal; if (!r.chatId || !g) { if (!d.waits(l.id)) r.state = 'waits'; } else if (!['working', 'waiting'].includes(g.state) || g.why === 'ask') { over({ of: l.id, row: r.n }, { chatId: r.chatId, state: g.state, why: g.why, error: g.why === 'error' ? g.error : '' }); continue; } } go(l); } }

const brief = (l) => { const c = count(l), at = l.rows.find((r) => r.state === 'work' || r.state === 'held'), took = l.rows.filter((r) => r.took).map((r) => r.took), each = took.length ? took.reduce((a, b) => a + b, 0) / took.length : 0; return { id: l.id, name: l.name, ts: l.ts, state: l.state, why: l.why || '', ...c, now: at?.label || '', chatId: at?.chatId || '', model: l.model, source: path.basename(l.source.path), folder: path.basename(l.folder), table: path.basename(l.table || ''), locked: !!l.locked, rest: Math.round(each * (c.waits + (at?.state === 'work' ? 1 : 0))), left: l.left || 0, ended: l.ended || 0 }; };
const whole = (id) => { const l = get(id); return { ...brief(l), text: l.text, fill: l.fill, rows: l.rows.map((r) => ({ n: r.n, label: r.label, state: r.state, why: r.why || '', said: r.said || '', out: l.fill.map((f) => [f, r.out?.[f] || '']).filter((x) => x[1]), lacks: r.lacks || 0, took: r.took || 0, chatId: r.chatId || '' })) }; };
const where = (id, what) => { const l = get(id); return what === 'table' ? l.table : l.folder; };

module.exports = { init, tables, read, sample, start, act, remove, wake, over, whole, where, tool, fill, unfilled, missing, list: () => load().map(brief), MOST, _head: head, _csv: csv, _lines: lines, _wording: wording, _way: wayOf, _get: get, _forget: () => { all = null; } };
