// Undo for files a model writes or edits in a project folder: a copy is kept before every change,
// so the change can be taken back from the chat. Changes made by shell commands cannot be undone here.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./store');

const DIR = () => { const d = store.p('undo'); fs.mkdirSync(d, { recursive: true }); return d; };
const JOURNAL = () => store.p('undo.json');
const MAX_FILE = 25 * 1024 * 1024, MAX_ENTRIES = 400, MAX_BYTES = 400 * 1024 * 1024;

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
  rows.push({ id, t: Date.now(), chatId: chat?.id || '', turn: turn || '', file: abs, existed, backup, after: '', undone: false });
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

function info(id) { return load().find((r) => r.id === id) || null; }
function forChat(chatId) { return load().filter((r) => r.chatId === chatId).map((r) => ({ id: r.id, t: r.t, turn: r.turn, file: r.file, existed: r.existed, undone: r.undone })); }

function restoreOne(rows, r, force) {
  if (r.undone) return { ok: false, error: 'Already undone.' };
  const later = rows.find((x) => x.file === r.file && x.t > r.t && !x.undone && x.id !== r.id);
  if (later) return { ok: false, blocked: true, error: 'A later change to this file has to be undone first.' };
  const now = fs.existsSync(r.file) ? hashOf(r.file) : '';
  if (r.after && now !== r.after && !force) return { ok: false, changed: true, error: 'The file was changed after the model wrote it (by you or another program). Undoing would overwrite that.' };
  try {
    if (r.existed) {
      if (!r.backup || !fs.existsSync(r.backup)) return { ok: false, error: 'The saved copy is gone, so this cannot be undone.' };
      fs.mkdirSync(path.dirname(r.file), { recursive: true });
      fs.copyFileSync(r.backup, r.file);
    } else if (fs.existsSync(r.file)) fs.unlinkSync(r.file);
  } catch (e) { return { ok: false, error: 'Could not restore: ' + (e.message || e) }; }
  r.undone = true;
  return { ok: true, file: r.file, removed: !r.existed };
}
function restore(id, { force = false } = {}) {
  const rows = load(), r = rows.find((x) => x.id === id);
  if (!r) return { ok: false, error: 'That change is no longer on record.' };
  const res = restoreOne(rows, r, force);
  if (res.ok) save(rows);
  return res;
}
// everything one reply changed, newest first so each file steps back through its own history
function restoreTurn(turn, { force = false } = {}) {
  const rows = load(), mine = rows.filter((r) => r.turn === turn && !r.undone).sort((a, b) => b.t - a.t);
  const out = { restored: 0, skipped: [] };
  for (const r of mine) { const res = restoreOne(rows, r, force); if (res.ok) out.restored++; else out.skipped.push({ file: r.file, error: res.error, changed: !!res.changed }); }
  save(rows);
  return out;
}

module.exports = { snap, done, drop, info, forChat, restore, restoreTurn };
