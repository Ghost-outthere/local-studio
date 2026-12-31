// What a goal, or one reply, did to the files: each as it was before it began and as it is now. The copies come from undo.js, so what can
// be seen here can also be taken back, file by file. The PC window and the phone page show it alike (renderer/changes.js).
const fs = require('fs'), path = require('path');
const undo = require('./undo'), docs = require('./docs'), textfile = require('./textfile');

const PICS = /\.(?:png|jpe?g|webp|gif|bmp)$/i, MOST = 3 * 1024 * 1024, LINES = 2500, WIDE = 600, AROUND = 3;
const low = (f) => path.resolve(f).toLowerCase(), read = (f) => { try { return fs.readFileSync(f); } catch { return null; } };

// one entry for each file: how it was before the first of these changes, whatever came after
function files(turns, root) {
  const by = new Map(); for (const r of undo.forTurns(turns)) if (!r.undone) { const k = low(r.file); if (!by.has(k)) by.set(k, []); by.get(k).push(r); }
  return [...by.values()].map((rows) => {
    rows.sort((a, b) => a.t - b.t); const first = rows[0], last = rows.at(-1), rel = root ? path.relative(root, first.file) : '', within = !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
    return { id: first.id, file: first.file, name: within ? rel.replace(/\\/g, '/') : path.basename(first.file), within, rows, was: first.existed ? first.backup : '', existed: first.existed, wrote: last.after, kept: rows.every((r) => r.kept) };
  });
}
// null: there was no file. lost: the copy is gone
function sides(f) {
  const before = f.existed ? read(f.was) : null, now = read(f.file); return { before, now, lost: f.existed && !before, since: !!f.wrote && (now ? undo.sha(now) !== f.wrote : f.rows.at(-1).after !== '') };
}
const kind = (f) => (docs.kind(f.file) ? 'document' : PICS.test(f.file) ? 'picture' : 'text');
async function textOf(f, buf, at) { // at: where it lies on the disk
  if (!buf) return ''; if (docs.kind(f.file)) { const d = await docs.read(at, f.file); return d.scan ? null : d.text; }
  if (buf.length > MOST) return null; return textfile.decode(buf)?.text ?? null;
}

// ---------- two texts side by side, line by line (Myers) ----------
function diff(a, b) {
  const A = a === '' ? [] : a.replace(/\r\n?/g, '\n').split('\n'), B = b === '' ? [] : b.replace(/\r\n?/g, '\n').split('\n'); if (A.length > 1 && !A.at(-1)) A.pop(); if (B.length > 1 && !B.at(-1)) B.pop(); // the end of a file is no line
  let s = 0, ea = A.length, eb = B.length; while (s < ea && s < eb && A[s] === B[s]) s++; while (ea > s && eb > s && A[ea - 1] === B[eb - 1]) { ea--; eb--; }
  const out = []; for (let i = 0; i < s; i++) out.push([' ', i, i]);
  for (const x of middle(A.slice(s, ea), B.slice(s, eb))) out.push([x[0], x[1] + s, x[2] + s]);
  for (let i = ea, j = eb; i < A.length; i++, j++) out.push([' ', i, j]);
  return { A, B, ops: out };
}
function middle(a, b) {
  const n = a.length, m = b.length, all = () => [...a.map((_, i) => ['-', i, 0]), ...b.map((_, j) => ['+', n, j])]; if (!n || !m) return all();
  const max = Math.min(n + m, 1200), v = new Map([[1, 0]]), trace = [];
  for (let d = 0; d <= max; d++) {
    trace.push(new Map(v));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && (v.get(k - 1) ?? -1) < (v.get(k + 1) ?? -1)) ? v.get(k + 1) ?? 0 : (v.get(k - 1) ?? 0) + 1, y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x++; y++; } v.set(k, x);
      if (x >= n && y >= m) { const ops = []; x = n; y = m; for (let e = d; e > 0; e--) { const w = trace[e], q = x - y, down = q === -e || (q !== e && (w.get(q - 1) ?? -1) < (w.get(q + 1) ?? -1)), p = down ? q + 1 : q - 1, px = w.get(p) ?? 0, py = px - p, sx = down ? px : px + 1, sy = down ? py + 1 : py; while (x > sx && y > sy) { x--; y--; ops.push([' ', x, y]); } ops.push(down ? ['+', px, py] : ['-', px, py]); x = px; y = py; } while (x > 0 && y > 0) { x--; y--; ops.push([' ', x, y]); } return ops.reverse(); }
    }
  }
  return all(); // too different: shown as taken out and put in
}
const count = (ops) => ({ plus: ops.filter((o) => o[0] === '+').length, minus: ops.filter((o) => o[0] === '-').length });
// what is alike is folded away, but for a few lines around each change
function rows({ A, B, ops }) {
  const near = new Uint8Array(ops.length); ops.forEach((o, i) => { if (o[0] !== ' ') for (let j = Math.max(0, i - AROUND); j <= Math.min(ops.length - 1, i + AROUND); j++) near[j] = 1; });
  const out = [], cut = (t) => (t.length > WIDE ? t.slice(0, WIDE) + '…' : t); let hidden = 0, more = 0;
  for (const [i, [t, x, y]] of ops.entries()) { if (!near[i]) { hidden++; continue; } if (hidden) { out.push({ t: 'gap', n: hidden }); hidden = 0; } if (out.length >= LINES) { more++; continue; } out.push({ t, ...(t !== '+' ? { a: x + 1 } : {}), ...(t !== '-' ? { b: y + 1 } : {}), text: cut(t === '+' ? B[y] : A[x]) }); }
  if (hidden) out.push({ t: 'gap', n: hidden }); return { rows: out, more };
}

// ---------- for the windows ----------
const plain = (f, s, more) => ({ id: f.id, name: f.name, within: f.within, state: !s.now ? 'removed' : !f.existed ? 'new' : 'changed', kind: kind(f), kept: f.kept, since: s.since, lost: s.lost, ...more });
const same = (s) => !s.lost && (s.before && s.now ? s.before.equals(s.now) : !s.before && !s.now); // made and removed again, or back to what it was
async function list(turns, root) {
  const out = [];
  for (const f of files(turns, root)) {
    const s = sides(f); if (same(s)) continue; let n = {};
    try { if (kind(f) !== 'picture' && !s.lost && (s.now?.length || 0) + (s.before?.length || 0) < MOST) { const a = await textOf(f, s.before, f.was), b = await textOf(f, s.now, f.file); if (a !== null && b !== null) n = count(diff(a, b).ops); } } catch { /* it cannot be read as text: only its name then */ }
    out.push(plain(f, s, n));
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
const one = (turns, id, root) => { const f = files(turns, root).find((x) => x.id === id); if (!f) throw new Error('This change is not on record any more.'); return f; };
function picture(buf) {
  if (!buf) return ''; const { nativeImage } = require('electron'), i = nativeImage.createFromBuffer(buf); if (i.isEmpty()) return ''; const { width, height } = i.getSize(), k = Math.min(1, 1000 / Math.max(width, height));
  return 'data:image/jpeg;base64,' + (k < 1 ? i.resize({ width: Math.max(1, Math.round(width * k)), quality: 'good' }) : i).toJPEG(80).toString('base64');
}
const size = (b) => (!b ? '' : b.length < 1024 ? `${b.length} bytes` : b.length < 1048576 ? `${Math.round(b.length / 1024)} KB` : `${(b.length / 1048576).toFixed(1)} MB`);
async function show(turns, id, root) {
  const f = one(turns, id, root), s = sides(f), base = plain(f, s, { sizes: [size(s.before), size(s.now)] });
  if (s.lost) return { ...base, note: 'The copy from before is gone, so this file can neither be compared nor taken back.' };
  if (base.kind === 'picture') { const p = [picture(s.before), picture(s.now)]; return p.some(Boolean) ? { ...base, pictures: p } : { ...base, note: 'This picture cannot be shown here.' }; }
  let a, b; try { a = await textOf(f, s.before, f.was); b = await textOf(f, s.now, f.file); } catch (e) { return { ...base, note: `It cannot be compared: ${e.message}` }; }
  if (a === null || b === null) return { ...base, note: docs.kind(f.file) ? 'There is no text in it that could be compared.' : (s.now || s.before).length > MOST ? 'This file is too big to be compared here.' : 'This is not a text file, so only its size can be compared.' };
  const d = diff(a, b), n = count(d.ops), r = rows(d); return { ...base, ...n, ...r, ...(!n.plus && !n.minus ? { note: docs.kind(f.file) ? 'The words are the same. Something else changed, such as how it looks.' : 'The words are the same. Only signs that cannot be seen changed, such as the ends of the lines.' } : base.kind === 'document' ? { note: 'Its words are compared, not how it looks.' } : {}) };
}
const keep = (turns, id, on, root) => { undo.mark(one(turns, id, root).rows.map((r) => r.id), { kept: !!on }); return true; };
// back to how it was, whatever of these changes came after. force: also when somebody changed it since
const back = (turns, id, force, root) => undo.restoreRows(one(turns, id, root).rows.map((r) => r.id), { force: !!force });

// What the user took back since the model last answered in this chat. Without a word about it the model finds the file as it was, takes its
// own work for failed and does it all again, or talks in circles about it. Returns [{ name, gone }]
function undid(chat) {
  const turns = [...new Set([...chat.messages.map((m) => m.turn), ...(chat.goal?.turns || [])].filter(Boolean))], since = Math.max(0, ...chat.messages.filter((m) => m.role === 'assistant' || m.undid).map((m) => m.ts || 0)), by = new Map();
  for (const r of undo.forTurns(turns).filter((x) => x.undone && x.back > since).sort((a, b) => a.t - b.t)) if (!by.has(low(r.file))) by.set(low(r.file), { name: chat.project && !path.relative(chat.project, r.file).startsWith('..') ? path.relative(chat.project, r.file).replace(/\\/g, '/') : r.file, gone: !r.existed });
  return [...by.values()].slice(0, 40);
}
const undidNote = (list) => {
  if (!list?.length) return ''; const names = (l) => l.slice(0, 12).map((x) => x.name).join(', ') + (l.length > 12 ? ` and ${l.length - 12} more` : ''), back = list.filter((x) => !x.gone), gone = list.filter((x) => x.gone);
  return `(Note from A. I. Studio: since your last answer the user took back changes you had made.${back.length ? ` As before your change again: ${names(back)}.` : ''}${gone.length ? ` Not there any more, as you had made ${gone.length > 1 ? 'them' : 'it'}: ${names(gone)}.` : ''} That was their choice, your tools worked. Do not make these changes again unless they ask for it.)`;
};
module.exports = { undid, undidNote, list, show, keep, back, _diff: diff, _count: count, _rows: rows };
