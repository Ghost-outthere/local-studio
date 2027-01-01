// Every picture and video the models made, in one place: search by prompt, favourites, delete (to the Recycle Bin).
// Only files in the app's own images folder are ever listed or touched, and only by plain file name.
const fs = require('fs');
const path = require('path');
const store = require('./store');

const KIND = (n) => (/\.(png|jpe?g|webp|gif)$/i.test(n) ? 'image' : /\.(mp4|webm)$/i.test(n) ? 'video' : '');
const dir = () => store.p('images');
const F = () => store.p('gallery.json');
const favs = () => { const v = store.readJSON(F(), {}); return new Set(Array.isArray(v.fav) ? v.fav.filter((x) => typeof x === 'string') : []); };
const saveFavs = (s) => store.writeJSON(F(), { ...store.readJSON(F(), {}), fav: [...s].slice(0, 5000) });
// what the clip editor made has no chat to read its name from, so it is written down here
const made = () => { const m = store.readJSON(F(), {}).made; return m && typeof m === 'object' ? m : {}; };
const note = (file, info) => { store.writeJSON(F(), { ...store.readJSON(F(), {}), made: { ...made(), [plain(file)]: info } }); metaAt = 0; };
const plain = (f) => path.basename(String(f || ''));
// how a picture or video was asked for, in the shape the rest of this file uses
const asked = (g) => ({ prompt: String(g.prompt || ''), w: g.width, h: g.height, secs: g.secs, label: String(g.label || g.checkpoint || '').replace(/\.(safetensors|ckpt)$/i, ''), preset: g.preset, negative: g.negative, op: g.op, source: g.source, full: g.full, keepOut: g.keepOut, paint: g.paint, cast: g.cast });
// a chat is about to be deleted: its pictures stay in the Gallery, so what they were made from is written down here
function keep(chat) {
  const add = {};
  for (const msg of chat?.messages || []) for (const g of msg.gen || []) if (g?.file && fs.existsSync(path.join(dir(), plain(g.file)))) add[plain(g.file)] = asked(g);
  metaAt = 0; // the chat they belonged to is no longer there to open
  if (Object.keys(add).length) store.writeJSON(F(), { ...store.readJSON(F(), {}), made: { ...made(), ...add } });
}

// what each file was made from: read from the chats that show it
let metaAt = 0, metaMap = new Map();
function meta(force) {
  if (!force && Date.now() - metaAt < 30000) return metaMap;
  const m = new Map();
  for (const c of [...store.listChats()].sort((a, b) => a.created - b.created)) { // one that is in a branch as well belongs to the chat it was made in
    let chat; try { chat = store.getChat(c.id); } catch { continue; }
    for (const msg of chat?.messages || []) for (const g of msg.gen || []) {
      if (g && g.file && !m.has(plain(g.file))) m.set(plain(g.file), { ...asked(g), chatId: chat.id, chat: chat.title || '' });
    }
  }
  for (const [n, i] of Object.entries(made())) if (!m.has(n)) m.set(n, { ...i, prompt: String(i.prompt || ''), label: i.label || '', chatId: '', chat: '' });
  metaMap = m; metaAt = Date.now();
  return m;
}

// Does it go back to a photo or a video of the user's own? Then it can show somebody real. The app gives its own files long random names
function isReal(file, n = 0) {
  file = plain(file); const i = fresh([file]).get(file);
  return /^photo-/.test(file) || (i ? i.op === 'clip' || !!i.real || (!!i.source && n < 30 && isReal(i.source, n + 1)) : !/^[0-9a-f]{8}-[0-9a-f-]{27}\./i.test(file));
}
// something made a moment ago is not in the remembered map yet, so look again rather than say its request is unknown
function fresh(names) {
  const m = meta(), now = Date.now();
  const late = names.some((n) => KIND(n) && !m.has(n) && !/^photo-/.test(n) && (() => { try { return now - fs.statSync(path.join(dir(), n)).mtimeMs < 60000; } catch { return false; } })());
  return late ? meta(true) : m;
}
function list({ q = '', kind = '', fav = false, offset = 0, limit = 40 } = {}) {
  let names = []; try { names = fs.readdirSync(dir()); } catch {}
  const m = fresh(names), f = favs(), needle = String(q || '').trim().toLowerCase();
  const all = [];
  for (const n of names) {
    const k = KIND(n); if (!k) continue;
    if (kind && k !== kind) continue;
    if (fav && !f.has(n)) continue;
    const info = m.get(n) || {};
    if (needle && !(String(info.prompt || '').toLowerCase().includes(needle) || n.toLowerCase().includes(needle))) continue;
    let st; try { st = fs.statSync(path.join(dir(), n)); } catch { continue; }
    all.push({ file: n, kind: k, prompt: info.op === 'upscale' ? info.prompt || 'Made larger' : info.prompt || (info.paint ? 'Something removed' : '') || (/^photo-/.test(n) ? 'Your photo' : ''), op: info.op || '', full: info.full || '', keepOut: info.keepOut, again: !['clip', 'archive', 'thumb', 'dub'].includes(info.op) && !!(info.prompt || info.op), credit: info.credit || '', w: info.w, h: info.h, secs: info.secs, chatId: info.chatId || '', chat: info.chat || '', label: info.label || '', preset: info.preset, negative: info.negative, fav: f.has(n), size: st.size, when: st.mtimeMs });
  }
  all.sort((a, b) => b.when - a.when);
  const o = Math.max(0, Number(offset) || 0), l = Math.max(1, Math.min(100, Number(limit) || 40));
  return { items: all.slice(o, o + l), total: all.length, favourites: f.size };
}

const about = (file) => { const n = plain(file); return fresh([n]).get(n) || null; };
function setFav(file, on) {
  const n = plain(file), s = favs();
  if (!KIND(n) || !fs.existsSync(path.join(dir(), n))) throw new Error('That file is no longer there.');
  on ? s.add(n) : s.delete(n);
  saveFavs(s);
  return !!on;
}

// a small JPEG of a picture (not of a video), cached on disk so the screen opens fast
function thumb(file, width = 240) {
  const n = plain(file), src = path.join(dir(), n);
  if (KIND(n) !== 'image' || !fs.existsSync(src)) return null;
  const cache = store.p('thumbs'); const out = path.join(cache, `${width}-${n}.jpg`);
  try {
    const a = fs.statSync(src), b = fs.existsSync(out) ? fs.statSync(out) : null;
    if (b && b.mtimeMs >= a.mtimeMs) return fs.readFileSync(out);
  } catch {}
  try {
    const { nativeImage } = require('electron');
    let img = nativeImage.createFromPath(src); if (img.isEmpty()) return null;
    const s = img.getSize(); if (s.width > width) img = img.resize({ width, quality: 'good' });
    const buf = img.toJPEG(78);
    fs.mkdirSync(cache, { recursive: true }); fs.writeFileSync(out, buf);
    return buf;
  } catch { return null; }
}

// a copy small enough for a model to look at; at: the whole path
function glance(at, most = 768) {
  try { let img = require('electron').nativeImage.createFromPath(at); if (img.isEmpty()) return null; const s = img.getSize(); if (Math.max(s.width, s.height) > most) img = img.resize(s.width >= s.height ? { width: most, quality: 'good' } : { height: most, quality: 'good' }); return img.toJPEG(85); } catch { return null; }
}

async function remove(file, trash) {
  const n = plain(file), p = path.join(dir(), n);
  if (!KIND(n) || !fs.existsSync(p)) throw new Error('That file is no longer there.');
  await trash(p);
  const s = favs(); if (s.delete(n)) saveFavs(s);
  const m = made(); if (m[n]) { delete m[n]; store.writeJSON(F(), { ...store.readJSON(F(), {}), made: m }); }
  try { for (const w of [240, 480]) fs.rmSync(path.join(store.p('thumbs'), `${w}-${n}.jpg`), { force: true }); } catch {}
  metaAt = 0;
  return true;
}

// a picture of the user's own, copied into the images folder so that ComfyUI can work on it
function own(data, name) {
  const buf = Buffer.from(String(data || '').replace(/^data:[^,]*,/, ''), 'base64');
  if (buf.length > 40 * 1024 * 1024) throw new Error('That picture is too large (40 MB at most).');
  const file = name ? `photo-${name}.jpg` : require('./album').copyName(buf); // the same picture is copied once
  if (!name && fs.existsSync(path.join(dir(), file))) return { file };
  let img = require('electron').nativeImage.createFromBuffer(buf);
  if (img.isEmpty()) throw new Error('That file is not a picture A. I. Studio can read. Use a PNG or JPEG.');
  const s = img.getSize(), big = Math.max(s.width, s.height);
  if (big > 2048) img = img.resize(s.width >= s.height ? { width: 2048 } : { height: 2048 });
  fs.mkdirSync(dir(), { recursive: true }); fs.writeFileSync(path.join(dir(), file), img.toJPEG(93));
  return { file };
}
// the picture a chat is about now, or the one a request counts (“the first picture”); waiting: see album.js. fromChat: as a file in the images folder
const there = (f) => KIND(plain(f)) === 'image' && fs.existsSync(path.join(dir(), plain(f)));
const madeFrom = (clip) => { for (let i = about(clip), n = 0; i?.source && i.op !== 'clip' && n < 30; i = about(i.source), n++) if (there(i.source)) return plain(i.source); return ''; }; // a clip that was continued goes back to an earlier one
const meant = (chat, text, waiting) => require('./album').current(chat, there, text, waiting, madeFrom);
function fromChat(chat, text, waiting) { const p = meant(chat, text, waiting); return p && { file: p.file ? plain(p.file) : own(p.b64).file }; }
// the same picture for the card that asks for the user's OK: which one it is, and a small copy to look at. Nothing is written into the images folder
function card(chat, text) {
  const p = meant(chat, text); if (!p) return null; const words = require('./album').called(chat, p);
  try {
    let buf = p.file ? thumb(p.file) : null; if (!p.file) { let img = require('electron').nativeImage.createFromBuffer(Buffer.from(p.b64, 'base64')); if (!img.isEmpty()) { if (img.getSize().width > 240) img = img.resize({ width: 240, quality: 'good' }); buf = img.toJPEG(78); } }
    return { words, ...(buf ? { thumb: 'data:image/jpeg;base64,' + buf.toString('base64') } : {}) };
  } catch { return { words }; }
}
module.exports = { own, meant, card, fromChat, isReal, about, note, keep, list, setFav, thumb, glance, remove, KIND, plain, meta, dir };
