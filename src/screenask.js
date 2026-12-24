// "Ask about your screen": press the shortcut, draw a box around something, and ask about it. The screen is looked at only after that
// press. Its picture stays in memory while the box is drawn; only what is in the box is kept, and a model on this PC looks at it.
'use strict';
const path = require('path');
const { BrowserWindow, desktopCapturer, screen } = require('electron');

const MOST = 2048, LEAST = 1000; // the longest side that a model gets; a small part is enlarged, because small print is hard to read
let now = null; // the box that is being drawn: { d, shot, win, done, late }
// what a test puts in place of the real screen
const real = {
  display: () => screen.getDisplayNearestPoint(screen.getCursorScreenPoint()),
  grab: async (d) => {
    const at = Math.max(0, screen.getAllDisplays().findIndex((x) => x.id === d.id)), l = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor) } });
    const s = l.find((x) => x.display_id === String(d.id)) || l[at]; if (!s || s.thumbnail.isEmpty()) throw new Error('Windows gave no picture of it.');
    return s.thumbnail;
  },
};

// Lays the picture of the screen over the screen, to draw on. It shows up once the picture is in it, so nothing flashes.
// Gives the part in the box, or null when it was called off
function pick() {
  if (now) { now.done(null); return Promise.resolve(null); } // the shortcut pressed again: never mind
  const d = real.display(), me = { d, shot: real.grab(d) };
  return new Promise((ok, fail) => {
    const end = (f, v) => { if (now !== me) return; now = null; clearTimeout(me.late); try { if (me.win && !me.win.isDestroyed()) me.win.destroy(); } catch {} f(v); };
    now = me; me.done = (v) => end(ok, v); me.shot.catch((e) => end(fail, e));
    const w = (me.win = new BrowserWindow({ ...d.bounds, show: false, frame: false, thickFrame: false, roundedCorners: false, hasShadow: false, resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, enableLargerThanScreen: true, backgroundColor: '#000000',
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true } }));
    w.setAlwaysOnTop(true, 'screen-saver'); w.setBounds(d.bounds); // also over the taskbar
    w.on('closed', () => me.done(null)); w.webContents.on('render-process-gone', () => me.done(null)); w.on('unresponsive', () => me.done(null));
    w.on('focus', () => { me.had = Date.now(); }); w.on('blur', () => { if (me.had && Date.now() - me.had > 400) me.done(null); }); // Alt+Tab or a click elsewhere: a picture of the screen must never stay in the way
    me.late = setTimeout(() => end(fail, new Error('It took too long to show it.')), 10000);
    w.loadFile(path.join(__dirname, 'renderer', 'snip.html')).catch((e) => end(fail, e));
  });
}
const cancel = () => { now?.done(null); return true; };
// for the window: the picture to draw on, and the word that it is ready to be seen
const url = async () => { const me = now; if (!me) return ''; return 'data:image/jpeg;base64,' + (await me.shot).toJPEG(90).toString('base64'); };
const ready = () => { if (!now) return false; clearTimeout(now.late); now.win.show(); now.win.focus(); return true; };
// the box, in shares of the width and the height; without one, all of it
async function take(box) {
  const me = now; if (!me) return false; let img = await me.shot; const s = img.getSize(), n = (v, hi) => Math.max(0, Math.min(hi, Number(v) || 0));
  if (box) { const x = Math.round(n(box.x, 1) * s.width), y = Math.round(n(box.y, 1) * s.height), width = Math.min(s.width - x, Math.round(n(box.w, 1) * s.width)), height = Math.min(s.height - y, Math.round(n(box.h, 1) * s.height)); if (width < 8 || height < 8) return false; img = img.crop({ x, y, width, height }); }
  const b = me.d.bounds; me.done({ ...fit(img), work: me.d.workArea, box: box ? { x: b.x + n(box.x, 1) * b.width, y: b.y + n(box.y, 1) * b.height, width: n(box.w, 1) * b.width, height: n(box.h, 1) * b.height } : null }); return true;
}
function fit(img) {
  const s = img.getSize(), long = Math.max(s.width, s.height), k = long > MOST ? MOST / long : long < LEAST ? Math.min(3, LEAST / long) : 1, size = (f) => ({ width: Math.max(1, Math.round(s.width * f)), height: Math.max(1, Math.round(s.height * f)), quality: 'best' });
  const out = k === 1 ? img : img.resize(size(k)), png = out.toPNG(), buf = png.length < 4e6 ? png : out.toJPEG(93), t = Math.min(1, 900 / long); // print stays sharp in a PNG; a photo would be too large as one
  return { data: buf.toString('base64'), type: buf === png ? 'image/png' : 'image/jpeg', small: 'data:image/jpeg;base64,' + (t === 1 ? img : img.resize(size(t))).toJPEG(86).toString('base64'), width: s.width, height: s.height };
}
// Where the window for the question goes: beside the box when there is room, so that both can be seen; otherwise near the top
function beside(work, box, w = 680, h = 600) {
  const right = work.x + work.width, end = work.y + work.height, hold = (v, lo, hi) => Math.round(Math.max(lo, Math.min(hi, v))), LEAST_HIGH = 360; h = Math.min(h, work.height); w = Math.min(w, work.width);
  if (box) {
    const x = hold(box.x + (box.width - w) / 2, work.x, right - w), y = hold(box.y - 8, work.y, end - h), under = Math.floor(end - box.y - box.height), over = Math.floor(box.y - work.y);
    if (box.x + box.width + w <= right) return { x: Math.round(box.x + box.width), y, width: w, height: h };
    if (box.x - w >= work.x) return { x: Math.round(box.x - w), y, width: w, height: h };
    if (under >= LEAST_HIGH) return { x, y: Math.round(box.y + box.height), width: w, height: Math.min(h, under) };
    if (over >= LEAST_HIGH) return { x, y: Math.round(box.y - Math.min(h, over)), width: w, height: Math.min(h, over) };
  }
  return { x: Math.round(work.x + (work.width - w) / 2), y: hold(work.y + work.height * 0.18, work.y, end - h), width: w, height: h };
}
module.exports = { pick, cancel, url, ready, take, fit, beside, real, get open() { return !!now; } };
