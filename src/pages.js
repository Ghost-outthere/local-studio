// Looking at a web page the way a visitor does: opened in a window nobody sees, measured, and photographed, wide and as on a phone.
// That a page answers says nothing about how it looks. The app finds missing pictures, errors and text that covers other text by
// measuring; whether it looks right is for a model that can see, which gets the pictures.
// Only pages of this PC: a server on it, or a file in the folder of the chat. The window knows no sign-ins, keeps nothing, and gets
// nothing from the internet unless the Web connector may be used, since an address can carry something out.
'use strict';
const fs = require('fs'), path = require('path'), { pathToFileURL, fileURLToPath } = require('url');

let eyes = null; const init = (o) => { eyes = o.ask; }; // eyes: askModel in main.js with a model that can see, null without one
const SIZES = [{ name: 'wide', width: 1280, height: 800, most: 2400 }, { name: 'phone', width: 390, height: 844, most: 2100 }];
const LOCAL = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i, HTML = /\.(html?|xhtml)$/i;
const one = (s, n = 90) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s; };
const isPage = (file) => typeof file === 'string' && HTML.test(file), isLocal = (url) => LOCAL.test(String(url || ''));

// Runs inside the page, in a world of its own: the page can neither see nor change what is measured
const MEASURE = `(() => {
  const W = innerWidth, vis = (e) => { const s = getComputedStyle(e), r = e.getBoundingClientRect(); return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05 && r.width > 2 && r.height > 2; };
  const all = [...document.querySelectorAll('body *')].slice(0, 6000), shown = all.filter(vis), text = (e) => e.textContent.replace(/\\s+/g, ' ').trim();
  const name = (e) => text(e).slice(0, 60) || e.getAttribute('alt') || e.id || e.tagName.toLowerCase();
  const pics = [...document.images].filter((i) => i.getAttribute('src') && i.complete && !i.naturalWidth).map((i) => i.getAttribute('src').slice(0, 120));
  // the lines of text as they are drawn, not the boxes around them: boxes overlap all the time and nobody sees it
  const lines = []; const walk = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
  for (let n; (n = walk.nextNode()) && lines.length < 1500;) { if (!n.data.trim()) continue; const p = n.parentElement; if (!p || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|OPTION|TITLE)$/.test(p.tagName) || !vis(p)) continue; const r = document.createRange(); r.selectNodeContents(n); for (const b of r.getClientRects()) if (b.width > 3 && b.height > 3) lines.push({ p, b, t: n.data.trim().slice(0, 50) }); }
  // is it covered by something in front of it, such as an open window? Then nobody sees the two at once
  const glass = (e) => { const c = getComputedStyle(e); return /, 0\\)$|transparent/.test(c.backgroundColor) && c.backgroundImage === 'none' && !/^(IMG|VIDEO|CANVAS|IFRAME)$/.test(e.tagName); };
  const clear = (l) => { const x = l.b.left + l.b.width / 2, y = l.b.top + l.b.height / 2; if (y < 0 || y > innerHeight || x < 0 || x > W) return true; for (const e of document.elementsFromPoint(x, y)) { if (l.p.contains(e) || e.contains(l.p)) return true; if (!glass(e)) return false; } return true; };
  const over = []; for (let i = 0; i < lines.length && over.length < 4; i++) for (let j = i + 1; j < lines.length && over.length < 4; j++) { const a = lines[i], b = lines[j]; if (a.p === b.p || a.p.contains(b.p) || b.p.contains(a.p)) continue; const w = Math.min(a.b.right, b.b.right) - Math.max(a.b.left, b.b.left), h = Math.min(a.b.bottom, b.b.bottom) - Math.max(a.b.top, b.b.top); if (w > 4 && h > 0.45 * Math.min(a.b.height, b.b.height) && w > 0.15 * Math.min(a.b.width, b.b.width) && clear(a) && clear(b)) over.push([a.t, b.t]); }
  const inside = (e) => { for (let p = e.parentElement; p; p = p.parentElement) if (/(auto|scroll|hidden|clip)/.test(getComputedStyle(p).overflowX) && p !== document.body && p !== document.documentElement) return true; return false; };
  const wide = document.documentElement.scrollWidth > W + 4 ? shown.filter((e) => e.getBoundingClientRect().right > W + 4 && !inside(e)).slice(-1).map(name) : [];
  const words = (document.body?.innerText || '').trim();
  return { title: document.title, words: words.length, start: words.slice(0, 200), things: shown.length + document.images.length, drawn: !!document.querySelector('canvas,svg,video,iframe'), pics: [...new Set(pics)].slice(0, 6), over, wide, side: Math.max(0, document.documentElement.scrollWidth - W), height: Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight || 0) };
})()`;

// where: { url } or { file } (a whole path). root: the folder it may read files from. web: it may load things from the internet
async function open({ url, file, root, web }, { signal, sizes = SIZES, wait = 700 } = {}) {
  const { BrowserWindow, session } = require('electron'), own = file ? pathToFileURL(file).href : url;
  if (!file && !isLocal(url)) throw new Error('Only pages on this PC are looked at.');
  const ses = session.fromPartition('look-' + require('crypto').randomUUID()), top = root ? fs.realpathSync(root) : file ? path.dirname(fs.realpathSync(file)) : ''; // not “persist:”, so it is gone afterwards
  const errors = [], missing = new Set(), away = new Set(), secrets = require('./secrets');
  const allowed = (u) => {
    if (/^(data|blob|about):/i.test(u)) return true; if (/^devtools:/i.test(u)) return false;
    if (/^file:/i.test(u)) { if (!file) return false; try { const f = fs.realpathSync(fileURLToPath(u.replace(/[?#].*$/, ''))), r = path.relative(top, f); return !r.startsWith('..') && !path.isAbsolute(r) && !secrets.is(f); } catch { return true; } } // not there: let it fail, that is what is looked for
    if (/^wss?:/i.test(u)) return isLocal(u.replace(/^ws/i, 'http')); if (isLocal(u)) return !file; // a file has no business with the servers of this PC
    return !!web && /^https:/i.test(u);
  };
  ses.webRequest.onBeforeRequest((d, cb) => { const ok = allowed(d.url); if (!ok) { try { away.add(/^file:/i.test(d.url) ? 'a file outside the folder' : new URL(d.url).host); } catch {} } cb({ cancel: !ok }); });
  const short = (u) => { try { return decodeURIComponent(new URL(u).pathname.split('/').slice(-2).join('/')).replace(/^\//, ''); } catch { return one(u); } };
  ses.webRequest.onCompleted((d) => { if (d.statusCode >= 400 && !/favicon\.ico/i.test(d.url)) missing.add(`${short(d.url)} (${d.statusCode})`); });
  ses.webRequest.onErrorOccurred((d) => { if (/^(file|https?):/i.test(d.url) && allowed(d.url) && !/ABORTED|BLOCKED_BY_CLIENT/.test(d.error) && !/favicon\.ico/i.test(d.url)) missing.add(short(d.url)); });
  ses.setPermissionRequestHandler((_w, _p, cb) => cb(false)); ses.setPermissionCheckHandler(() => false); ses.on('will-download', (e) => e.preventDefault());
  const w = new BrowserWindow({ show: false, width: sizes[0].width, height: sizes[0].height, useContentSize: true, frame: false, skipTaskbar: true, focusable: false, webPreferences: { offscreen: true, session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, backgroundThrottling: false, disableDialogs: true, autoplayPolicy: 'user-gesture-required', spellcheck: false } });
  const c = w.webContents, gone = () => { if (!w.isDestroyed()) w.destroy(); }; c.setAudioMuted(true); signal?.addEventListener('abort', gone, { once: true });
  c.setWindowOpenHandler(() => ({ action: 'deny' })); c.on('will-navigate', (e, to) => { if (!(file ? allowed(to) && /^file:/i.test(to) : isLocal(to))) e.preventDefault(); }); c.on('will-prevent-unload', (e) => e.preventDefault());
  c.on('console-message', (e) => { const text = e.message ?? ''; if ((e.level === 'error' || e.level === 3) && errors.length < 8 && !/^Failed to load resource|ERR_BLOCKED_BY_CLIENT|Content Security Policy|CORS policy/i.test(text)) errors.push(one(`${text}${e.lineNumber ? ` (${path.basename(short(e.sourceId || ''))} line ${e.lineNumber})` : ''}`, 200)); });
  const late = (p, ms, says) => { let t; return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Error(says)), ms); })]).finally(() => clearTimeout(t)); }, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = [];
  try {
    c.setFrameRate(10);
    try { await late(w.loadURL(own), 20000, 'The page did not finish loading in 20 seconds.'); } catch (e) { if (signal?.aborted) throw e; if (!/ERR_ABORTED/.test(e.message)) { if (/did not finish/.test(e.message)) errors.push(e.message); else throw new Error(`The page could not be opened: ${one(e.message, 160)}`); } }
    for (const s of sizes) {
      w.setContentSize(s.width, s.height); await sleep(wait);
      let m = await late(c.executeJavaScriptInIsolatedWorld(77, [{ code: MEASURE }]), 10000, 'The page does not react any more: a script in it seems to run without end.');
      const tall = Math.max(s.height, Math.min(s.most, Math.ceil(m.height))); // all of it, up to three screens
      if (tall !== s.height) { w.setContentSize(s.width, tall); await sleep(400); }
      const img = await late(c.capturePage(), 10000, 'No picture could be taken of the page.');
      out.push({ ...m, name: s.name, width: s.width, tall, img: img.isEmpty() ? null : img });
    }
  } catch (e) { if (signal?.aborted) throw Object.assign(new Error('Stopped'), { name: 'AbortError' }); throw e; } finally { signal?.removeEventListener('abort', gone); gone(); ses.clearStorageData().catch(() => {}); }
  return { ...verdict(out, { errors, missing: [...missing], away: [...away] }), views: out };
}

// A page of a single colour shows nothing, whatever is in it
function blank(img) { if (!img) return true; const s = img.resize({ width: 48 }), b = s.toBitmap(); let lo = 255, hi = 0; for (let i = 0; i < b.length; i += 4) { const v = (b[i] + b[i + 1] + b[i + 2]) / 3; if (v < lo) lo = v; if (v > hi) hi = v; } return hi - lo < 6; }
// bad: it is broken, whoever looks at it. odd: it looks as if something is wrong, but it may be meant so
function verdict(views, { errors, missing, away }) {
  const v = views[0], bad = [], odd = []; if (!v) return { bad: ['Nothing could be seen of the page.'], odd };
  if (!v.words && !v.drawn && !v.img) bad.push('The page is empty.'); else if (views.every((x) => blank(x.img))) bad.push(v.words ? 'The page shows nothing but one colour, although there is text in it: the text may have the colour of the background.' : 'The page is empty.');
  const pics = [...new Set(views.flatMap((x) => x.pics))]; if (pics.length && !away.length) bad.push(`${pics.length > 1 ? 'Pictures are' : 'A picture is'} missing: ${pics.join(', ')}.`);
  const rest = missing.filter((m) => !pics.some((p) => p.includes(m.replace(/ \(\d+\)$/, '').split('/').pop()))); if (rest.length) bad.push(`Not found: ${rest.slice(0, 5).join(', ')}.`);
  if (errors.length) bad.push(`Error in a script: ${errors.slice(0, 3).join(' · ')}`);
  for (const x of views) {
    const at = x.name === 'phone' ? 'On a phone' : 'On a wide screen';
    if (x.over.length) odd.push(`${at}, text lies on other text: ${x.over.slice(0, 2).map(([a, b]) => `“${one(a, 40)}” and “${one(b, 40)}”`).join('; ')}.`);
    if (x.side) odd.push(`${at}, the page is ${x.side} px wider than the screen${x.wide.length ? `, because of “${one(x.wide[0], 50)}”` : ''}.`);
  }
  return { bad, odd, away, title: v.title };
}
const pictures = (r) => r.views.filter((v) => v.img).map((v) => { const s = v.img.getSize(), img = s.width > 1280 ? v.img.resize({ width: 1280, quality: 'good' }) : v.img; return img.toJPEG(80).toString('base64'); });
const words = (r) => [r.title ? `Its title is “${one(r.title)}”.` : '', r.bad.length ? r.bad.join('\n') : '', r.odd.length ? r.odd.join('\n') : '', !r.bad.length && !r.odd.length ? 'Measured: no missing pictures, no errors, no text on other text, and it fits on a wide screen and on a phone.' : '', r.away?.length ? `Not loaded here, because the Web connector may not be used: ${r.away.slice(0, 4).join(', ')}. What comes from there is missing in the pictures.` : ''].filter(Boolean).join('\n');

// asks another model that can see, when the one at work cannot. null: there is none
const LOOK = { type: 'object', properties: { problems: { type: 'array', items: { type: 'string' } } }, required: ['problems'] };
async function judge(r, wanted, { signal, notice } = {}) {
  const got = await eyes?.(`These are pictures of a web page, first as on a wide screen, then as on a phone. What was wanted: “${one(wanted, 600)}”.\n\nLook for what a visitor would call broken: text that covers other text or cannot be read, things cut off, missing pictures, empty areas where something should be, words that are clearly placeholders. Do not judge taste, and do not suggest improvements. The picture may end before the page does.\n\nAnswer only as JSON: {"problems": ["…"]}, with an empty list if nothing is broken. At most three, each in one sentence that says where it is.`, { images: pictures(r), schema: LOOK, signal, notice, temperature: 0.2 });
  return !got ? null : (Array.isArray(got.problems) ? got.problems : []).map((p) => one(typeof p === 'string' ? p : p?.problem || '', 200)).filter(Boolean).slice(0, 3);
}
module.exports = { init, open, pictures, words, judge, isPage, isLocal, SIZES, _verdict: verdict };
