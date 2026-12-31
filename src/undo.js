// Undo for files a model writes or edits in a project folder: a copy is kept before every change,
// so the change can be taken back from the chat. Changes made by shell commands cannot be undone here.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./store');

const DIR = () => { const d = store.p('undo'); fs.mkdirSync(d, { recursive: true }); return d; };
const JOURNAL = () => store.p('undo.json');
const MAX_FILE = 25 * 1024 * 1024, MAX_ENTRIES = 1500, MAX_BYTES = 400 * 1024 * 1024;

const load = () => { try { return JSON.parse(fs.readFileSync(JOURNAL(), 'utf8')); } catch { return []; } };
const save = (rows) => fs.writeFileSync(JOURNAL(), JSON.stringify(rows));
const sha = (buf) => crypto.createHash('sha1').update(buf).digest('hex');
const hashOf = (f) => { try { return sha(fs.readFileSync(f)); } catch { return ''; } };

// keep the journal and the copies within their limits, oldest first out
function prune(rows) {
  let bytes = 0;
  const size = (r) => { try { return r.backup ? fs.statSync(r.backup).size : 0; } catch { return 0; } };
  for (const r of rows) bytes += size(r);
  while (rows.length > MAX_ENTRIES || bytes > MAX_BYTES) {
    const r = rows.shift(); if (!r) break;
    bytes -= size(r);
    if (r.backup) try { fs.unlinkSync(r.backup); } catch {}
  }
  return rows;
}

// Call before a write. Returns an id to hand back to the chat, or '' when the file is too big to keep a copy of.
function snap(abs, { chat, turn } = {}) {
  let existed = false, backup = '';
  try {
    const st = fs.statSync(abs);
    if (st.isFile()) {
      if (st.size > MAX_FILE) return '';
      existed = true;
      backup = path.join(DIR(), `${Date.now()}-${crypto.randomBytes(4).toString('hex')}.bak`);
      fs.copyFileSync(abs, backup);
    }
  } catch { /* new file */ }
  const id = store.uid();
  const rows = load();
  rows.push({ id, t: Date.now(), chatId: chat?.id || '', turn: turn || '', ...(chat?.temp ? { group: chat.id } : {}), file: abs, existed, backup, after: '', undone: false });
  save(prune(rows));
  return id;
}
// Call after the write: remembers what the file now looks like, so a later restore can tell if you changed it since.
function done(id, abs) {
  const rows = load(), r = rows.find((x) => x.id === id);
  if (r) { r.after = hashOf(abs); save(rows); }
}
// the write failed: forget the entry
function drop(id) {
  const rows = load(), i = rows.findIndex((x) => x.id === id);
  if (i >= 0) { const [r] = rows.splice(i, 1); if (r.backup) try { fs.unlinkSync(r.backup); } catch {} save(rows); }
}

// ---- shell commands: copies of the files a command names, and a list of the files it creates ----
const SKIP_DIRS = new Set(['node_modules', '.git', '__pycache__', '.venv', 'venv', '.cache', '$recycle.bin', 'system volume information']);
const inside = (root, f) => { const r = path.relative(root, f); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
function walk(root, { maxFiles = 8000, maxDepth = 8 } = {}) {
  const out = new Map(); let over = false;
  (function rec(d, depth) {
    if (over || depth > maxDepth) return;
    let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (over) return;
      const f = path.join(d, e.name);
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name.toLowerCase())) rec(f, depth + 1); }
      else if (e.isFile()) { if (out.size >= maxFiles) { over = true; return; } out.set(f, 1); }
    }
  })(root, 0);
  return over ? null : out;
}
// the files and folders a command names (quoted or not) that exist inside the project
function named(command, cwd, root) {
  const found = new Set();
  for (let tok of String(command || '').split(/[\s,;|&()<>]+/)) {
    tok = tok.replace(/^[-/][A-Za-z-]+[:=]?/, '').replace(/^['"`]+|['"`]+$/g, '');
    if (!tok || /[*?]/.test(tok) || tok.length > 300) continue;
    let abs; try { abs = path.resolve(cwd || root, tok); } catch { continue; }
    if (inside(root, abs) && abs !== root) { try { fs.statSync(abs); found.add(abs); } catch {} }
  }
  return [...found];
}
// Call before a shell command runs in a project. The returned finish() records what the command changed.
function shellBefore({ chat, turn, command, cwd } = {}) {
  const root = chat?.project && path.resolve(chat.project), group = chat?.temp ? chat.id : store.uid(); // what a helper did is undone in one go
  if (!root || !fs.existsSync(root) || (cwd && !inside(root, path.resolve(cwd)))) return null;
  const rows = []; let files = 0, bytes = 0; // this command's own entries; the journal is re-read when it ends
  const copy = (f) => {
    let st; try { st = fs.statSync(f); } catch { return; }
    if (!st.isFile() || st.size > 5 * 1024 * 1024 || files >= 300 || bytes + st.size > 60 * 1024 * 1024) return;
    const backup = path.join(DIR(), `${Date.now()}-${crypto.randomBytes(4).toString('hex')}.bak`);
    try { fs.copyFileSync(f, backup); } catch { return; }
    files++; bytes += st.size;
    rows.push({ id: store.uid(), t: Date.now(), chatId: chat.id, turn: turn || '', group, file: f, existed: true, backup, after: '', undone: false });
  };
  for (const n of named(command, cwd, root)) {
    let st; try { st = fs.statSync(n); } catch { continue; }
    if (st.isFile()) copy(n); else for (const f of (walk(n, { maxFiles: 400, maxDepth: 5 }) || new Map()).keys()) copy(f);
  }
  const before = walk(root);
  return {
    finish() {
      const now = walk(root), made = [];
      if (before && now) for (const f of now.keys()) if (!before.has(f)) made.push(f);
      for (const f of made.slice(0, 200)) rows.push({ id: store.uid(), t: Date.now(), chatId: chat.id, turn: turn || '', group, file: f, existed: false, backup: '', after: hashOf(f), undone: false });
      // a file the command left alone needs no undo
      const same = (r) => { try { return hashOf(r.file) === sha(fs.readFileSync(r.backup)); } catch { return false; } };
      const keep = rows.filter((r) => !r.existed || !same(r));
      for (const r of rows) if (r.existed && !keep.includes(r)) { try { fs.unlinkSync(r.backup); } catch {} }
      for (const r of keep) if (r.existed) r.after = hashOf(r.file);
      if (keep.length) save(prune([...load(), ...keep]));
      return keep.length ? { group, count: keep.length, created: made.length } : null;
    },
  };
}
function restoreGroup(group, { force = false } = {}) {
  const rows = load(), mine = rows.filter((r) => r.group === group && !r.undone).sort((a, b) => b.t - a.t);
  const out = { restored: 0, skipped: [] };
  for (const r of mine) { const res = restoreOne(rows, r, force); if (res.ok) out.restored++; else out.skipped.push({ file: r.file, error: res.error, changed: !!res.changed }); }
  save(rows);
  return out;
}

// was it written by a model, and not changed since?
const made = (abs) => { const rows = load().filter((r) => r.file === abs && r.after && !r.undone); if (!rows.length) return false; const now = hashOf(abs); return rows.some((r) => r.after === now); };
function info(id) { return load().find((r) => r.id === id) || null; }
const chats = () => new Set(load().filter((r) => !r.undone && r.turn).map((r) => r.chatId)); // those in which files were changed
const forTurns = (turns) => { const t = new Set(turns); return load().filter((r) => r.turn && t.has(r.turn)); };
function forChat(chatId) { return load().filter((r) => r.chatId === chatId).map((r) => ({ id: r.id, t: r.t, turn: r.turn, file: r.file, existed: r.existed, undone: r.undone })); }

function restoreOne(rows, r, force) {
  if (r.undone) return { ok: false, error: 'Already undone.' };
  const later = rows.find((x) => x.file === r.file && x.t > r.t && !x.undone && x.id !== r.id);
  if (later) return { ok: false, blocked: true, error: 'A later change to this file has to be undone first.' };
  const now = fs.existsSync(r.file) ? hashOf(r.file) : '';
  if (!r.existed && !now) { r.undone = true; r.back = Date.now(); return { ok: true, file: r.file, removed: true }; } // it was made and is gone again already
  if (r.after && now !== r.after && !force) return { ok: false, changed: true, error: 'The file was changed after the model wrote it (by you or another program). Undoing would overwrite that.' };
  try {
    if (r.existed) {
      if (!r.backup || !fs.existsSync(r.backup)) return { ok: false, error: 'The saved copy is gone, so this cannot be undone.' };
      fs.mkdirSync(path.dirname(r.file), { recursive: true });
      fs.copyFileSync(r.backup, r.file);
    } else if (fs.existsSync(r.file)) fs.unlinkSync(r.file);
  } catch (e) { return { ok: false, error: 'Could not restore: ' + (e.message || e) }; }
  r.undone = true; r.back = Date.now();
  return { ok: true, file: r.file, removed: !r.existed };
}
function restore(id, { force = false } = {}) {
  const rows = load(), r = rows.find((x) => x.id === id);
  if (!r) return { ok: false, error: 'That change is no longer on record.' };
  const res = restoreOne(rows, r, force);
  if (res.ok) save(rows);
  return res;
}
// everything one reply changed, or all replies that worked on one goal (a list), newest first so each file steps back through its own history
function restoreTurn(turn, { force = false } = {}) {
  const rows = load(), turns = new Set([turn].flat()), mine = rows.filter((r) => turns.has(r.turn) && !r.undone && !r.kept).reverse() /* what the user chose to keep stays */.sort((a, b) => b.t - a.t);
  const out = { restored: 0, skipped: [] };
  for (const r of mine) { const res = restoreOne(rows, r, force); if (res.ok) out.restored++; else out.skipped.push({ file: r.file, error: res.error, changed: !!res.changed }); }
  save(rows);
  return out;
}

// the changes to one file, see changes.js: newest first
function restoreRows(ids, { force = false } = {}) {
  const rows = load(), set = new Set(ids), mine = rows.filter((r) => set.has(r.id) && !r.undone).reverse().sort((a, b) => b.t - a.t); let res = { ok: false, error: 'That change is no longer on record.' };
  const first = mine.at(-1); if (first?.existed && !(first.backup && fs.existsSync(first.backup))) return { ok: false, error: 'The saved copy is gone, so this cannot be undone.' };
  for (const [i, r] of mine.entries()) { res = restoreOne(rows, r, force || i > 0); if (!res.ok) break; delete r.kept; }
  save(rows); return res;
}
function mark(ids, what) { const rows = load(), set = new Set(ids); for (const r of rows) if (set.has(r.id)) Object.assign(r, what); save(rows); }

module.exports = { chats, restoreRows, mark, sha, snap, done, drop, info, made, forTurns, forChat, restore, restoreTurn, shellBefore, restoreGroup, walk, named };
