// The browser in the panel at the side of the window. It is the user's own: a page here gets nothing of the app (no bridge, a session of its
// own, apart from the one of the websites that models use), and no model sees it or presses anything in it. Only “Ask about this page” takes
// the words of the page over, when the user presses it. The page stands on top of the window, at the place that the panel says is free.
'use strict';
const store = require('./store');
const MOST = 10, PART = 'persist:panel', BLANK = 'about:blank';
let quiet = { closed: false, hidden: false };
let d = { win: () => null, send() {}, log() {}, tor: async () => '', external() {} }, ses = null, tabs = [], front = '', box = null, shown = false, full = null, n = 0;
const init = (o) => { d = { ...d, ...o }; };
const one = (s, k = 160) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > k ? s.slice(0, k - 1).trimEnd() + '…' : s; };
const hostOf = (u) => { try { return new URL(u).host.replace(/^www\./, ''); } catch { return ''; } };
const web = (u) => { try { const x = new URL(u); return /^https?:$/.test(x.protocol) && !x.username && !x.password; } catch { return false; } };
const alive = (t) => t && !t.view.webContents.isDestroyed();
const get = (id) => tabs.find((t) => t.id === id && alive(t)), now = () => get(front);

// what is written in the address line: an address, or words to look for
function address(text) {
  const t = String(text || '').trim(); if (!t) return '';
  if (/^[a-z]:[\\/]/i.test(t) || /^\\\\/.test(t)) return ''; // a file of this PC
  if (/^https?:\/\//i.test(t)) return web(t) ? t : '';
  if (/^(localhost|127\.\d+\.\d+\.\d+|\[::1\])(:\d{1,5})?([/?#]|$)/i.test(t)) return 'http://' + t;
  if (!/\s/.test(t) && /^[^\s/?#@]+\.[a-z\d-]{2,}(:\d{1,5})?([/?#]|$)/i.test(t) && web('https://' + t)) return 'https://' + t;
  if (/^[a-z][a-z\d+.-]*:/i.test(t) && !/\s/.test(t) && !/^[\w.-]+:\d+$/.test(t)) return ''; // file:, javascript:, data: and the like
  return 'https://duckduckgo.com/?q=' + encodeURIComponent(t.slice(0, 400));
}
// A page from the internet has no business with the programs of this PC and of the home network (Ollama, Colibri, the router)
const inside = (host) => require('./browse').isPrivate(host);
const mixes = (r) => { try { if (r.resourceType === 'mainFrame' || !/^(https?|wss?):/i.test(r.url)) return false; const t = tabs.find((x) => alive(x) && x.view.webContents.id === r.webContentsId), from = t ? t.view.webContents.getURL() : r.referrer; return inside(new URL(r.url).hostname) && !(from && web(from) && inside(new URL(from).hostname)); } catch { return false; } };

async function session() {
  const { session: S } = require('electron');
  if (!ses) {
    ses = S.fromPartition(PART);
    const may = (perm) => ['fullscreen', 'clipboard-sanitized-write', 'pointerLock'].includes(perm); // no camera, microphone, place or messages
    ses.setPermissionRequestHandler((_w, perm, cb) => cb(may(perm))); ses.setPermissionCheckHandler((_w, perm) => may(perm));
    ses.webRequest.onBeforeRequest((r, cb) => cb({ cancel: !/^(https?|wss?|data|blob|about|chrome-error|devtools):/i.test(r.url) || mixes(r) }));
    // a download asks where to, as in any browser. Nothing lands on the PC by itself
    ses.on('will-download', (e, item) => { if (process.env.LS_TEST) { e.preventDefault(); return say({ note: `Download: ${one(item.getFilename(), 80)}` }); } item.setSaveDialogOptions({ title: 'Save the download' }); item.once('done', (_e, how) => say({ note: how === 'completed' ? `Saved: ${one(item.getFilename(), 80)}` : how === 'cancelled' ? '' : 'The download was broken off.' })); });
  }
  const rule = await d.tor(); if (ses.rule !== rule) { await ses.setProxy(rule ? { proxyRules: rule } : { mode: 'system' }); await ses.closeAllConnections(); ses.rule = rule; } // never past Tor when that is switched on
  return ses;
}

const url = (t) => { const u = t.view.webContents.getURL(); return u === BLANK || !u ? t.at || '' : u; };
const show1 = (t) => { const c = t.view.webContents, h = c.navigationHistory; return { id: t.id, url: url(t), title: one(c.getTitle() && c.getTitle() !== BLANK ? c.getTitle() : hostOf(url(t)) || 'New tab', 80), loading: c.isLoadingMainFrame(), back: h.canGoBack(), forward: h.canGoForward(), error: t.error || '', sound: c.isCurrentlyAudible(), icon: t.icon || '' }; };
const state = () => ({ tabs: tabs.filter(alive).map(show1), front, most: MOST });
let told = 0;
function say(extra) { if (extra) return d.send('dock:changed', { ...state(), ...extra }); clearTimeout(told); told = setTimeout(() => d.send('dock:changed', state()), 60); }

// where the page stands. box: what the panel reports, in points of its page; the zoom of the window comes on top
function place() {
  const w = d.win(); if (!w || w.isDestroyed()) return; const z = w.webContents.getZoomFactor() || 1;
  for (const t of tabs) {
    if (!alive(t)) continue; const on = shown && box && t.id === front && !t.error && !!url(t);
    if (full && full === t.id) { const [W, H] = w.getContentSize(); t.view.setBounds({ x: 0, y: 0, width: W, height: H }); t.view.setVisible(true); continue; }
    if (on) t.view.setBounds({ x: Math.round(box.x * z), y: Math.round(box.y * z), width: Math.max(1, Math.round(box.width * z)), height: Math.max(1, Math.round(box.height * z)) });
    if (t.on !== on) { t.on = on; t.view.setVisible(on); }
  }
}
// closed: the whole panel is away, so nothing may go on making noise out of nowhere
function put(o = {}) {
  const r = o.box, num = (v) => Number.isFinite(v) && v >= 0 && v < 20000; if (r && [r.x, r.y, r.width, r.height].every(num)) box = { x: r.x, y: r.y, width: r.width, height: r.height };
  shown = !!o.shown; if (o.closed !== undefined) hush('closed', o.closed); place(); return true;
}
const hush = (what, on) => { quiet[what] = !!on; for (const t of tabs) if (alive(t)) t.view.webContents.setAudioMuted(quiet.closed || quiet.hidden); }; // hidden: the whole window is in the tray
// A page is drawn above everything in the window, also above a dialog. While one is open the page steps aside and a picture of it stands there
async function cover() {
  const t = now(); let pic = ''; if (shown && t && t.on) { const i = await Promise.race([t.view.webContents.capturePage().catch(() => null), new Promise((r) => setTimeout(r, 400, null))]); if (i && !i.isEmpty()) pic = 'data:image/jpeg;base64,' + i.toJPEG(78).toString('base64'); }
  shown = false; place(); return pic;
}

function wire(t) {
  const c = t.view.webContents; c.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  // Links that want a window of their own get a tab. Small windows with a size are what sites use for signing in, and those need the page that opened them
  c.setWindowOpenHandler(({ url: to, disposition, features }) => {
    if (disposition === 'new-window' && /(?:^|,)\s*(?:width|height)\s*=/i.test(features || '') && (to === BLANK || web(to))) return { action: 'allow', overrideBrowserWindowOptions: { width: 560, height: 720, autoHideMenuBar: true, parent: d.win() || undefined, ...(process.env.LS_TEST ? { x: -6000, y: 100 } : {}), webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false } } };
    if (web(to)) open(to, { behind: disposition === 'background-tab', by: t.id }).catch(() => {}); return { action: 'deny' };
  });
  c.on('did-create-window', (kid) => { kid.setMenu(null); const k = kid.webContents; k.setWindowOpenHandler(() => ({ action: 'deny' })); k.on('will-navigate', (e, to) => { if (!web(to)) e.preventDefault(); }); k.on('page-title-updated', (e) => { e.preventDefault(); if (!kid.isDestroyed()) kid.setTitle(hostOf(k.getURL()) || 'A. I. Studio'); }); });
  c.on('will-navigate', (e, to) => { if (/^mailto:/i.test(to)) { e.preventDefault(); return d.external(to); } if (!web(to)) e.preventDefault(); });
  c.on('will-attach-webview', (e) => e.preventDefault()); c.on('login', (e) => e.preventDefault());
  c.on('did-start-navigation', (x) => { if (x.isMainFrame && !x.isSameDocument) { t.error = ''; t.icon = ''; say(); place(); } });
  c.on('did-fail-load', (_e, code, text, at, main) => { if (!main || code === -3) return; t.at = at; t.error = why(code, text, at); say(); place(); });
  c.on('page-favicon-updated', async (_e, l) => { const at = (l || []).find((x) => /^https?:/i.test(x)); if (!at) return; try { const r = await ses.fetch(at, { signal: AbortSignal.timeout(6000) }), b = Buffer.from(await r.arrayBuffer()), type = r.headers.get('content-type') || ''; if (r.ok && /^image\/(png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon|svg\+xml)/.test(type) && b.length < 60000) { t.icon = `data:${type.split(';')[0]};base64,${b.toString('base64')}`; say(); } } catch {} });
  for (const e of ['did-navigate', 'did-navigate-in-page', 'page-title-updated', 'did-stop-loading', 'did-start-loading', 'audio-state-changed']) c.on(e, () => { if (e === 'did-navigate') { t.at = ''; place(); } say(); });
  c.on('render-process-gone', () => { t.error = 'This page has stopped working. Load it again.'; say(); place(); });
  c.on('enter-html-full-screen', () => { full = t.id; place(); }); c.on('leave-html-full-screen', () => { full = null; place(); });
  c.on('before-input-event', (e, i) => { const k = keyOf(i); if (k) { e.preventDefault(); k === 'reload' ? go(t.id, 'reload') : k === 'back' || k === 'forward' ? go(t.id, k) : k === 'close' ? close(t.id) : d.send('dock:key', { key: k }); if (['panel', 'address', 'new'].includes(k)) d.win()?.webContents.focus(); } });
  c.on('context-menu', (_e, p) => { const { Menu, clipboard } = require('electron'), m = [], hr = () => { if (m.length && m.at(-1).type !== 'separator') m.push({ type: 'separator' }); };
    if (web(p.linkURL)) { m.push({ label: 'Open link in a new tab', click: () => open(p.linkURL, { by: t.id }).catch(() => {}) }, { label: 'Open link in your browser', click: () => d.external(p.linkURL) }, { label: 'Copy link address', click: () => clipboard.writeText(p.linkURL) }); hr(); }
    if (p.mediaType === 'image' && /^https?:/i.test(p.srcURL)) { m.push({ label: 'Save picture as…', click: () => c.downloadURL(p.srcURL) }, { label: 'Copy picture', click: () => c.copyImageAt(p.x, p.y) }); hr(); }
    if (p.isEditable) m.push({ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }); else if (p.selectionText) m.push({ role: 'copy' }, { label: `Search for “${one(p.selectionText, 30)}”`, click: () => open(address(one(p.selectionText, 200)), { by: t.id }).catch(() => {}) });
    hr(); m.push({ label: 'Back', enabled: c.navigationHistory.canGoBack(), click: () => go(t.id, 'back') }, { label: 'Load again', click: () => go(t.id, 'reload') });
    if (!process.env.LS_TEST) Menu.buildFromTemplate(m).popup({ window: d.win() }); });
}
// the few keys that people use in a browser without thinking
function keyOf(i) {
  if (i.type !== 'keyDown') return ''; const k = i.key.toLowerCase(), c = i.control || i.meta;
  if (k === 'f5' || c && k === 'r') return 'reload'; if (i.alt && !c && k === 'arrowleft') return 'back'; if (i.alt && !c && k === 'arrowright') return 'forward';
  if (c && i.shift && k === 'b') return 'panel'; if (c && !i.shift && k === 'l' || k === 'f6') return 'address'; if (c && !i.shift && k === 't') return 'new'; if (c && !i.shift && k === 'w') return 'close'; return '';
}
const why = (code, text, at) => { const h = hostOf(at) || 'This site'; return code === -106 ? 'There is no internet connection.' : code === -105 || code === -137 ? `There is no site at ${h}. Look at how it is written.` : code === -102 ? `${h} does not answer.` : code === -118 || code === -7 ? `${h} takes too long to answer.` : code <= -200 && code > -300 ? `The certificate of ${h} is not in order, so the page was not opened.` : [-120, -130, -111].includes(code) ? 'Tor does not answer. It is switched on in Settings.' : `${h} could not be opened (${one(text, 60) || code}).`; };

async function open(to, { behind = false, by = '' } = {}) {
  const w = d.win(); if (!w || w.isDestroyed()) throw new Error('The window is closed.'); if (to && !web(to)) throw new Error('Only addresses that begin with https:// or http:// can be opened.');
  await session(); tabs = tabs.filter(alive); if (tabs.length >= MOST) throw new Error(`${MOST} tabs are open. Close one first.`);
  const { WebContentsView } = require('electron'), view = new WebContentsView({ webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, spellcheck: true, autoplayPolicy: 'user-gesture-required' } });
  const t = { id: 't' + ++n, view, error: '', icon: '', at: to || '', on: false }; view.setVisible(false); view.setBackgroundColor('#ffffff'); w.contentView.addChildView(view); wire(t); view.webContents.setAudioMuted(quiet.closed || quiet.hidden);
  const i = tabs.findIndex((x) => x.id === by); tabs.splice(i < 0 ? tabs.length : i + 1, 0, t); if (!behind || !now()) front = t.id; place(); say();
  if (to) view.webContents.loadURL(to).catch(() => {}); return t.id;
}
async function visit(text, id = front) { // from the address line
  const to = address(text); if (!to) throw new Error('This cannot be opened here. Write the address of a website, or words to search for.');
  const t = get(id); if (!t) return open(to); await session(); t.error = ''; t.at = to; t.view.webContents.loadURL(to).catch(() => {}); place(); say(); return t.id;
}
function go(id, what) {
  const t = get(id || front); if (!t) return false; const c = t.view.webContents, h = c.navigationHistory;
  if (what === 'back') { if (h.canGoBack()) h.goBack(); } else if (what === 'forward') { if (h.canGoForward()) h.goForward(); } else if (what === 'stop') c.stop();
  else if (what === 'reload') { if (t.error || c.getURL() === BLANK) { t.error = ''; if (t.at) c.loadURL(t.at).catch(() => {}); } else c.reload(); } else return false;
  place(); say(); return true;
}
function pick(id) { if (!get(id)) return false; front = id; place(); say(); return true; }
function drop(t) { const w = d.win(); try { if (w && !w.isDestroyed()) w.contentView.removeChildView(t.view); } catch {} try { if (alive(t)) t.view.webContents.close(); } catch {} }
function close(id) {
  const i = tabs.findIndex((t) => t.id === id); if (i < 0) return false; const [t] = tabs.splice(i, 1); if (full === id) full = null; drop(t);
  if (front === id) front = (tabs[i] || tabs[i - 1])?.id || ''; place(); say(); return true;
}
// the words of the page for a question in the chat. Only when the user presses the button for it
async function words(id = front) {
  const t = get(id); if (!t || !web(t.view.webContents.getURL())) throw new Error('Open a page first.'); const c = t.view.webContents;
  const got = await Promise.race([c.executeJavaScriptInIsolatedWorld(79, [{ code: '(() => { const s = String(getSelection() || "").trim(); const m = document.querySelector("main, article, [role=main]"); const all = (document.body?.innerText || "").trim(), t = (m?.innerText || "").trim(); return { picked: s, text: t.length > all.length * 0.4 ? t : all }; })()' }]), new Promise((_r, no) => setTimeout(() => no(new Error('The page does not react.')), 6000))]);
  const text = (got.picked.length > 40 ? got.picked : got.text).replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').slice(0, 60000); if (!text) throw new Error('There are no words on this page.');
  return { url: c.getURL().slice(0, 2000), title: one(c.getTitle(), 120), text, part: got.picked.length > 40, site: hostOf(c.getURL()) };
}
async function forget() { for (const t of tabs.splice(0)) drop(t); front = ''; full = null; const s = await session(); await s.clearStorageData(); await s.clearCache(); await s.clearAuthCache?.(); say(); return true; }
async function kept() { const s = await session(); return [...new Set((await s.cookies.get({})).map((c) => c.domain.replace(/^\./, '').split('.').slice(-2).join('.')))].sort(); }
const quit = () => { for (const t of tabs.splice(0)) drop(t); front = ''; };
module.exports = { hush, init, state, open, visit, go, pick, close, put, cover, words, forget, kept, quit, address, web, keyOf, why, place, mixes, _tabs: () => tabs, _box: () => ({ box, shown, front }) };
