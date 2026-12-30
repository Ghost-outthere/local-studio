// Text files as Windows programs save them: UTF-8, UTF-16 (what PowerShell writes) or the old Western code page, with either kind of line end.
// Read as plain UTF-8, every special character in the last two would be lost for good as soon as a model changed one word.
const fs = require('fs');
const path = require('path');

const HIGH = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ'; // what the old code page has in the places 128 to 159
const west = (b) => b.toString('latin1').replace(/[\x80-\x9f]/g, (c) => HIGH[c.charCodeAt(0) - 128]);
const MOST = 25 * 1024 * 1024;

// buf: a file, or a part of one that begins at byte “at” and is followed by “more”. head: the first bytes of the file. null: this is no text
function decode(buf, { at = 0, head = buf, more = false } = {}) {
  if (head[0] === 0xff && head[1] === 0xfe) { const text = buf.toString('utf16le'); return at ? { enc: 'utf16le', bom: true, text } : { enc: 'utf16le', bom: true, text: text.slice(1) }; }
  if (buf.includes(0)) return null;
  let skip = 0; while (at && skip < 3 && (buf[skip] & 0xc0) === 0x80) skip++; // the part may begin in the middle of a character
  try { const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf.subarray(skip), { stream: more }), bom = !at && text[0] === '\ufeff'; return { enc: 'utf8', bom, text: bom ? text.slice(1) : text }; } catch { return { enc: 'west', bom: false, text: west(buf) }; }
}
function encode(text, { enc, bom } = {}) {
  if (enc === 'utf16le') return Buffer.from((bom ? '\ufeff' : '') + text, 'utf16le');
  if (enc === 'west') { const t = text.replace(/[^\x00-\xff]/g, (c) => { const i = HIGH.indexOf(c); return i < 0 ? c : String.fromCharCode(128 + i); }); if (!/[^\x00-\xff]/.test(t)) return Buffer.from(t, 'latin1'); } // a character the code page does not have: all of it is saved as UTF-8
  return Buffer.from((bom && enc === 'utf8' ? '\ufeff' : '') + text, 'utf8');
}

// a whole file, to be changed: { text, enc, bom, nl }
function open(abs) {
  const name = path.basename(abs), { size } = fs.statSync(abs);
  if (size > MOST) throw new Error(`“${name}” is too big to be changed here (${Math.round(size / 1048576)} MB).`);
  const t = decode(fs.readFileSync(abs));
  if (!t) throw new Error(`“${name}” is not a plain text file: writing text into it would destroy it. Save the text in a new file instead, such as ${path.parse(name).name}.txt.`);
  return { ...t, nl: /\r\n/.test(t.text) ? '\r\n' : '\n' };
}
// a part of a file, to be read
function part(abs, start, most) {
  const fd = fs.openSync(abs, 'r');
  try {
    const { size } = fs.fstatSync(fd), head = Buffer.alloc(2), buf = Buffer.alloc(most); fs.readSync(fd, head, 0, 2, 0);
    let at = Math.max(0, Math.floor(Number(start)) || 0); if (head[0] === 0xff && head[1] === 0xfe) at -= at % 2;
    const n = fs.readSync(fd, buf, 0, most, at);
    return decode(buf.subarray(0, n), { at, head, more: at + n < size });
  } finally { fs.closeSync(fd); }
}

const flat = (t) => String(t ?? '').replace(/\r\n/g, '\n'), ends = (t, nl) => flat(t).replace(/\n/g, () => nl);
// the file's text with something added at its end, or first of all, unless what is added brings along all that was there
function added(file, content, first) {
  const was = flat(file.text).replace(/^\n+|\s+$/g, ''); if (`\n${flat(content)}\n`.includes(`\n${was}\n`)) return ends(content, file.nl); // whole lines: “1” is not in “10 eggs”
  const more = ends(content, file.nl), joined = (a, b) => a + (/[^\n]$/.test(a) && b ? file.nl : '') + b;
  return first ? joined(more, file.text) : joined(file.text, more);
}
// Its text with one piece replaced, and how often that piece is there. Models write \n where a Windows file has \r\n
// there: what is to be written stands in that place already, so the same change was asked for twice, and would add the new part a second time
function changed(file, was, now) {
  if (!was) return { n: 0 };
  const t = flat(file.text), a = flat(was), b = flat(now), at = t.indexOf(a); let there = at < 0 && b.trim().length > 11 && t.includes(b);
  for (let i = b.indexOf(a); at >= 0 && i >= 0 && !there; i = b.indexOf(a, i + 1)) there = at >= i && t.startsWith(b, at - i);
  const re = new RegExp(flat(was).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\n/g, '\\r?\\n'), 'g'), n = (file.text.match(re) || []).length;
  return { n, there, text: n === 1 ? file.text.replace(re, () => ends(now, file.nl)) : '' };
}
// Would this content, saved in its place, throw away what is in the file? With half of the words still there it was changed, not thrown away
function loses(text, content) {
  const words = (t) => t.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [], was = words(text), left = new Map(); let kept = 0;
  if (!was.length) return !!text.trim() && !content.includes(text.trim());
  for (const w of words(content)) left.set(w, (left.get(w) || 0) + 1);
  for (const w of was) if (left.get(w)) { kept++; left.set(w, left.get(w) - 1); }
  return kept * 2 < was.length;
}

module.exports = { decode, encode, open, part, added, changed, ends, loses };
