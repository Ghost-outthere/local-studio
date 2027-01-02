// The phone screens. Everything is asked of the PC. What this phone keeps for the times without it is in kept.js and away.js.
'use strict';

const KEY = 'ls-token';
const P_SYNC_MS = 12000;
// half-written messages are kept on this phone, so a reload or a killed tab does not lose them
const DKEY = 'ls-drafts', going = new Map(); // going: chat id -> its message that is on the way to the PC
function loadDrafts() {
  let o = {}; try { o = JSON.parse(localStorage.getItem(DKEY) || '{}'); } catch {}
  if (!o || typeof o !== 'object' || Array.isArray(o)) o = {};
  let timer = 0;
  const flush = () => { clearTimeout(timer); timer = 0; try {
    const all = { ...o }; for (const [id, m] of going) all[id] = [m.text, o[id]].filter(Boolean).join('\n\n'); // it counts as written until the PC has it
    const keep = Object.entries(all).filter(([, v]) => typeof v === 'string' && v.trim()).slice(-30).map(([k, v]) => [k, v.slice(0, 20000)]);
    if (keep.length) localStorage.setItem(DKEY, JSON.stringify(Object.fromEntries(keep))); else localStorage.removeItem(DKEY);
  } catch {} };
  addEventListener('pagehide', flush); document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });
  return new Proxy(o, { set(t, k, v) { t[k] = v; if (!timer) timer = setTimeout(flush, 300); return true; } });
}
const P = { token: localStorage.getItem(KEY) || '', tab: 'chats', sub: 'connectors', chatId: null, chat: null, state: { running: [], approvals: [], live: {} }, models: [], sought: new Set(), bags: {}, moves: 0, draft: loadDrafts(), stream: null, out: [], away: document.documentElement.dataset.copy ? 'pc' : '', post: { targets: {}, about: '', uploadId: '', name: '', when: '' } };

async function call(name, body, ms) { // ms: how long to wait for an answer; work that takes its time has no limit
  if (P.away) throw unreachable();
  let r;
  try { r = await fetch('/api/' + name, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + P.token }, body: JSON.stringify(body || {}), signal: ms ? AbortSignal.timeout?.(ms) : undefined }); }
  catch { lost('pc'); throw unreachable(); }
  const j = await r.json().catch(() => null);
  if (r.status === 401) { forget(); throw new Error('This phone is no longer paired.'); }
  if (!j && r.status >= 502 && r.status <= 504) { lost('app'); throw unreachable(); } // only Tailscale answered
  if (!r.ok) throw Object.assign(new Error(j?.error || 'The PC could not do that.'), { status: r.status });
  return j;
}
// What goes on on the PC comes as an answer to a question or, by itself, as news (onEvent), and either can be the older one. The PC numbers them: for each chat the newer counts
const told = new Map(); // chat id -> the number of the last news about it
async function askState(ms) {
  const s = await call('state', {}, ms), was = P.state; if (s.n < was.n) return;
  for (const [id, n] of told) if (n > s.n) {
    s.running = s.running.filter((x) => x !== id); if (was.running.includes(id)) s.running.push(id);
    if (was.live[id]) s.live[id] = was.live[id]; else delete s.live[id];
  }
  P.state = s;
}
const attempt = async (fn) => { try { return await fn(); } catch (e) { toast(e.message, 'err'); } };
// photos and files for the next message belong to their chat, like its draft, and stay as long as this page is open
const bagOf = (id) => (P.bags[id] ||= { pics: [], docs: [] });
let drawBag = () => {}; // shows them in the box that is on the screen
const boxOf = (id) => { const s = $('#say'); return s?.dataset.chat === id ? s : null; };
const written = (id) => boxOf(id)?.value ?? P.draft[id] ?? ''; // what is written in a chat and not sent yet: as it stands in the box, if that is on the screen
// a message back into the box of its chat, in front of what was written there since
function giveBack(id, { text, pics = [], docs = [] }) {
  const bag = bagOf(id), box = boxOf(id), all = [text, written(id)].filter((x) => x?.trim()).join('\n\n');
  P.draft[id] = all; bag.pics = [...pics, ...bag.pics].slice(0, 4); bag.docs = [...docs, ...bag.docs].slice(0, 4);
  if (box) { box.value = all; drawBag(); }
}
// P.moves counts what was opened. A chat that was just made opens by itself, unless something else was opened meanwhile
const openMade = async (from, id) => { if (P.chatId === id || from === P.moves) await openChat(id, false, ''); };
const put = (el, ...kids) => el.append(...kids.filter(Boolean)); // append() would print a missing one as “null”
function forget() { P.token = ''; localStorage.removeItem(KEY); localStorage.removeItem(DKEY); localStorage.removeItem('ls-clip'); for (const k of Object.keys(P.draft)) delete P.draft[k]; P.bags = {}; going.clear(); P.stream?.abort(); P.away = ''; P.out = []; P.marks = null; Kept.clear().catch(() => {}); drawAway(); showPair(); }

// ---------------- live updates ----------------
async function listen() {
  P.stream?.abort();
  const ac = (P.stream = new AbortController()), slow = setTimeout(() => ac.abort(), 10000); let open = false, why = 'pc';
  try {
    const r = await fetch('/api/events', { headers: { authorization: 'Bearer ' + P.token }, signal: ac.signal });
    clearTimeout(slow);
    if (r.status === 401) return forget();
    if (!r.ok) { why = 'app'; throw new Error('not running'); }
    const reader = r.body.getReader(), dec = new TextDecoder();
    open = true; P.beat = Date.now(); found(); told.clear(); P.state.n = 0; // a new start: the PC may have been started again meanwhile
    await refresh(); // whatever happened while we were away
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      P.beat = Date.now(); // the PC sends a sign of life every 20 s, so silence means the connection died without telling us
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 2); if (line.startsWith('data: ')) onEvent(JSON.parse(line.slice(6))); }
    }
  } catch {}
  clearTimeout(slow);
  if (P.stream !== ac || !P.token) return; // a newer one has taken over
  if (!open) { P.tried = (P.tried || 0) + 1; lost(why); }
  setTimeout(() => { if (P.stream === ac) listen(); }, open ? 800 : 3000);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && P.token) listen(); });
window.addEventListener('online', () => { if (P.token) listen(); });
// A phone that changes network or sleeps can be left with a connection that looks open but carries nothing. Then a finished reply
// would keep showing "Stop". So: reconnect when it has been silent too long, and while anything shows as running, ask the PC now and then.
const runKey = () => JSON.stringify([...(P.state.running || [])].sort());
setInterval(async () => {
  if (!P.token || document.hidden || P.away) return;
  if (P.beat && Date.now() - P.beat > 55000) { P.beat = Date.now(); return listen(); }
  if (!(P.state.running || []).length) return;
  try { const s = await call('state'); if (JSON.stringify([...(s.running || [])].sort()) !== runKey()) await refresh(); } catch {}
}, P_SYNC_MS);

let drawT = 0;
const drawSoon = () => { if (!drawT) drawT = setTimeout(() => { drawT = 0; drawLive(); }, 120); };
function onEvent(e) {
  if (e.type === 'chat') {
    const live = P.state.live, known = e.n <= P.state.n; if (!known) told.set(e.chatId, e.n); // known: the PC's last answer had it already
    if (e.kind === 'start' && !known) { live[e.chatId] = { content: '', thinking: '', status: '', notices: [] }; if (!P.state.running.includes(e.chatId)) P.state.running.push(e.chatId); }
    const l = known ? null : live[e.chatId];
    if (l && e.kind === 'delta') { if (e.fresh) l.content = l.thinking = ''; l.content += e.content || ''; l.thinking += e.thinking || ''; }
    if (l && e.kind === 'status') l.status = e.text;
    if (l && e.kind === 'notice') l.notices.push(e.text);
    if (e.kind === 'goal') { if (e.chatId === P.chatId && P.chat) { P.chat.goal = e.goal; drawGoal(); } return; }
    if (l && e.kind === 'progress') { l.progress = e.progress; if (e.about) l.about = e.about; drawMaking(); }
    Talk.event(e, l);
    if (e.kind === 'error' && !(e.chatId === P.chatId && atBottom())) toast(e.message || 'The model reported an error.', 'err'); // in the open chat it shows at the end
    if (['done', 'stopped'].includes(e.kind)) { if (!known) { for (const [k, r] of helpNow) if (r.chatId === e.chatId) helpNow.delete(k); delete live[e.chatId]; drawMaking(); P.state.running = P.state.running.filter((x) => x !== e.chatId); } if (waitsIn(e.chatId).some((m) => !m.problem)) setTimeout(refresh, 400); } // the next message that waits there
    if (['assistant', 'tool'].includes(e.kind) && l?.progress && P.tab === 'gallery') P.galFresh?.(); // a new picture shows in the open Gallery by itself
    if (['assistant', 'tool'].includes(e.kind) && l) { l.content = ''; l.thinking = ''; l.status = ''; l.progress = null; }
    if (e.chatId !== P.chatId) return;
    if (['start', 'done', 'stopped', 'assistant', 'tool'].includes(e.kind)) openChat(P.chatId, true); else drawSoon();
  } else if (e.type === 'programs') { if (e.chatId === P.chatId && P.chat) { P.chat.programs = e.list; drawGoal(); } }
  else if (e.type === 'helper') helperNews(e);
  else if (e.type === 'clip') { clipLive?.(e); if (!e.busy && e.kind === 'make' && e.result) { if (P.tab === 'gallery') P.galFresh?.(); if (P.tab !== 'clips' && e.result.ok) toast('Your clip is ready. It is in the Gallery.'); } else if (!e.busy && e.kind === 'batch') { if (P.tab === 'gallery') P.galFresh?.(); if (P.tab !== 'clips' && e.result?.ok) toast(`${e.result.made.length} clip${e.result.made.length === 1 ? ' is' : 's are'} ready. They wait in the Post queue.`); } else if (!e.busy && e.kind === 'moments' && P.tab !== 'clips' && e.result?.ok) toast('The best moments are ready in the Clip editor.'); }
  else if (e.type === 'short') { shortLive?.(e); if (!e.busy && e.kind !== 'speak' && e.result && !e.result.stopped) { if (P.tab === 'gallery') P.galFresh?.(); if (P.tab !== 'shorts') toast(e.result.ok ? { write: 'The script of your short is ready.', draw: 'The pictures of your short are ready.', make: 'Your short is ready. It is in the Gallery.' }[e.kind] : e.result.error, e.result.ok ? '' : 'err'); } }
  else if (e.type === 'cast') castChanged(e.list);
  else if (e.type === 'videos') boardLive?.();
  else if (e.type === 'works') { worksLive?.(e); if (e.done && !e.done.stopped && !$('[data-works]')) toast(e.done.ok ? 'Your videos are sorted by topic.' : e.done.error, e.done.ok ? '' : 'err'); }
  else if (e.type === 'thumb') { thumbLive?.(e); if (e.done && !e.done.stopped && !$('[data-thumbs]')) toast(e.done.ok ? (e.done.kind === 'draw' ? 'The picture for your thumbnail is ready.' : 'The ideas for your thumbnail are ready.') : e.done.error, e.done.ok ? '' : 'err'); }
  else if (e.type === 'check') { filmLive?.(e); checkPct(e); if (e.done && !e.done.stopped && !$('[data-film-check]')) toast(e.done.ok ? `“${e.done.name}” is checked: ${e.done.found ? `${e.done.found} to look at` : 'nothing was found'}.` : e.done.error, e.done.ok ? '' : 'err'); }
  else if (e.type === 'jots') jotsLive?.();
  else if (e.type === 'fact') { factLive?.(e); if (e.done && !e.done.stopped && !$('[data-fact-check]')) toast(e.done.ok ? `The fact check of “${e.done.name}” is done.` : e.done.error, e.done.ok ? '' : 'err'); }
  else if (e.type === 'music') { songLive?.(e); if (e.done && !e.done.stopped && !$('[data-song-maker]')) toast(e.done.ok ? 'Your music is ready.' : e.done.error, e.done.ok ? '' : 'err'); }
  else if (e.type === 'approvals') refresh();
  else if (e.type === 'chats' && e.deleted && e.deleted === P.chatId && P.deleting !== e.deleted) { P.chatId = null; P.chat = null; toast('This chat was deleted on the PC. It is in Recently deleted, below your chats.'); if (P.tab === 'chats') go('chats'); }
  else if (e.type === 'chats' && P.tab === 'chats' && !P.chatId) freshList();
  else if (e.type === 'queue' && P.tab === 'queue' && !P.editing) viewQueue();
  else if (e.type === 'tasks' && P.tab === 'tasks') viewTasks();
  if (['goals', 'chats', 'approvals'].includes(e.type) && P.tab === 'goals' && !P.chatId) goalsSoon();
}
async function refresh() {
  try { await askState(15000); } catch { return; }
  checkEdition(); drawTabs(); Talk.approvals(); if (P.shareWaits) { P.shareWaits = false; attempt(() => openShared()); }
  await flush().catch(() => {}); flushJots().catch(() => {});
  if (P.chatId) await openChat(P.chatId, true);
  else if (P.tab === 'chats') await freshList(); else if (P.tab === 'jots') jotSoon();
  else if (P.needsPc) go(P.tab);
}

// ---------------- frame ----------------
function frame(title, { back, action } = {}) {
  put(clear($('#bar')), back ? h('button', { class: 'icon-btn', title: 'Back', onclick: back }, '‹ Back') : null, h('h1', {}, title), action);
  clear($('#foot')); drawSub(!!back);
  if (back) guard();
  const page = h('div'); clear($('#main')).append(page); return page; // one of its own each time: what an older page still gets from the PC ends up in one that nobody sees, not under the new one
}
// four tabs; a tab with more than one screen shows them as a row under the title
const TABS = [['chats', 'Chats', 'chat', [['chats', 'Chats'], ['jots', 'Voice notes']]], ['create', 'Create', 'image', [['gallery', 'Gallery'], ['videos', 'Videos'], ['shorts', 'Shorts'], ['facts', 'Facts'], ['photos', 'Photos'], ['thumbs', 'Thumbnails'], ['works', 'What works'], ['music', 'Music'], ['clips', 'Clips'], ['queue', 'Posts']]], ['auto', 'Automate', 'bolt', [['goals', 'Goals'], ['tasks', 'Tasks'], ['tools', 'Tools']]], ['more', 'More', 'dots', [['models', 'Models'], ['phone', 'This phone']]]];
const groupOf = (tab) => TABS.find((t) => t[3].some(([id]) => id === tab)) || TABS[0];
function drawSub(hide) {
  const subs = groupOf(P.tab)[3], el = clear($('#sub'));
  if (hide || !P.token || subs.length < 2) return;
  el.append(...subs.map(([id, label]) => h('button', { class: P.tab === id ? 'on' : '', 'aria-current': P.tab === id ? 'page' : null, onclick: () => go(id) }, label)));
  const on = $('.on', el); if (on && el.scrollWidth > el.clientWidth) el.scrollLeft = on.offsetLeft - (el.clientWidth - on.offsetWidth) / 2; // the page that is open stands in view
}
function drawTabs() {
  const n = P.state.approvals.length;
  const now = groupOf(P.tab)[0];
  clear($('#tabs')).append(...TABS.map(([id, label, ic, subs]) => h('button', { class: now === id ? 'on' : '', dataset: { tab: id }, 'aria-label': label + (id === 'chats' && n ? `, ${n} to approve` : ''), onclick: () => go(now === id && !P.chatId ? P.tab : P.last?.[id] || subs[0][0]) },
    h('span', { class: 'tabico' }, icon(ic, 22), id === 'chats' && n ? h('i', { class: 'dot', dataset: { asks: String(n) } }, String(n)) : null), h('span', { class: 'tablabel' }, label))));
}
function go(tab) {
  P.moves++; endEar(); if (Jot.on) jotStop(); P.tab = tab; (P.last ||= {})[groupOf(tab)[0]] = tab === 'jots' ? 'chats' : tab; P.chatId = null; P.chat = null; P.editing = false; P.needsPc = false; drawTabs();
  if (P.away && !['chats', 'phone', 'jots'].includes(tab)) return needsPc(groupOf(tab)[3].find(([id]) => id === tab)[1]);
  return ({ phone: viewPhone, chats: viewChats, jots: viewJots, gallery: viewGallery, clips: viewClips, shorts: viewShorts, videos: viewVideos, facts: viewFacts, photos: viewPhotos, thumbs: viewThumbs, works: viewWorks, music: viewMusic, queue: viewQueue, goals: viewGoals, tasks: viewTasks, tools: viewTools, models: viewModels })[tab]();
}

// ---------------- pairing ----------------
function showPair() {
  P.chatId = null;
  clear($('#tabs')); clear($('#sub'));
  const code = h('input', { type: 'text', placeholder: 'ABCD-2345', autocapitalize: 'characters', autocomplete: 'off', maxLength: 9 });
  const name = h('input', { type: 'text', value: 'My phone' });
  const btn = h('button', { class: 'btn primary wide', onclick: () => attempt(async () => {
    const r = await fetch('/api/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: code.value, name: name.value }) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error);
    P.token = j.token; localStorage.setItem(KEY, j.token); await Kept.put('token', j.token);
    go('chats'); listen(); attempt(() => openShared());
  }) }, 'Pair this phone');
  frame('A. I. Studio').append(h('div', { class: 'stack' },
    h('p', {}, 'On your PC, open A. I. Studio → Settings → Phone access and press “Pair a phone”. Type the code it shows.'),
    code, h('div', { class: 'muted' }, 'A name for this phone'), name, btn));
}

// ---------------- alerts and install ----------------
// Alerts reach this phone even with the page closed. The PC sends short titles only, never what was written.
const canPush = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
  navigator.serviceWorker.addEventListener('message', (e) => { if (e.data?.go) goTo(e.data.go); if (e.data?.sent && P.token) { loadOut().then(refresh); jotSoon(); } }); // sent: the worker has sent what was waiting
}
let installEvent = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvent = e; });
window.addEventListener('appinstalled', () => { installEvent = null; });
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const KIND_LABELS = [['backup', 'Backup problems', 'When the automatic backup failed or has not run for 3 days'], ['updates', 'Updates', 'When a new version has been downloaded and is ready to install'], ['tailscale', 'Tailscale sign-in', 'When Tailscale is about to sign this PC out, which would cut your phone off'], ['disk', 'Low disk space', 'When the PC is running low on disk space, which can make uploads and backups fail'], ['summary', 'Daily summary', 'Each morning: what was posted, what failed, tasks, backup, and anything left paused'], ['approvals', 'Needs your OK', 'When the model wants to use a tool and is waiting for you'], ['replies', 'Reply ready', 'When a long reply you asked for here is finished'], ['tasks', 'Tasks', 'When a scheduled task finishes or fails'], ['posts', 'Posts', 'When a queued video is posted or fails'], ['colibri', 'Colibri ready', 'When a model you asked Colibri to load has finished loading, or could not start']];
const keyBytes = (k) => { const b = atob(k.replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(b, (c) => c.charCodeAt(0)); };
async function alertState(ms = 15000) { // ms: how long to wait for the page's worker, which on the first visit has to fetch a few files
  if (!canPush) return { ok: false };
  const reg = await Promise.race([navigator.serviceWorker.ready, pause(ms)]); if (!reg) return { ok: false, late: true };
  const sub = await reg.pushManager.getSubscription();
  const st = sub ? await call('pushStatus').catch(() => null) : null;
  return { ok: true, reg, sub, on: !!(sub && st?.subscribed), prefs: st?.prefs || {} };
}
async function turnAlertsOn(reg) {
  if ((await Notification.requestPermission()) !== 'granted') throw new Error('Alerts are blocked for this site. In Chrome’s menu choose Settings → Site settings → Notifications to allow them.');
  const { key } = await call('pushKey');
  (await reg.pushManager.getSubscription())?.unsubscribe();
  let sub;
  try { sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) }); }
  catch { throw new Error('This phone could not register for alerts. Check that it is online, then try again.'); }
  await call('pushSubscribe', { subscription: sub.toJSON() });
}
async function turnAlertsOff(st) { await call('pushOff'); await st.sub?.unsubscribe(); }
async function drawAlerts(box) {
  if (P.away) return put(clear(box), h('b', {}, 'Alerts'), h('div', { class: 'muted' }, 'They come from your PC and can be changed when it is back.'));
  const st = await alertState();
  clear(box);
  if (!st.ok) return put(box, h('div', { class: 'muted' }, st.late ? 'Alerts are not ready yet. Open this page again in a moment.' : 'This browser can’t show alerts. Use Chrome on Android, and open this page from its address or the Home screen icon.'));
  const redraw = () => drawAlerts(box);
  put(box, h('div', { class: 'row' }, h('b', { class: 'grow' }, 'Alerts'), h('span', { class: 'pill ' + (st.on ? 'ok' : '') }, st.on ? 'On' : 'Off')),
    h('div', { class: 'muted' }, 'Your phone buzzes when something needs you, even with this page closed. Only short titles are sent, never your messages or the replies.'),
    h('div', { class: 'row' }, h('button', { class: 'btn sm ' + (st.on ? '' : 'primary'), onclick: () => attempt(async () => { st.on ? await turnAlertsOff(st) : await turnAlertsOn(st.reg); await redraw(); }) }, st.on ? 'Switch off' : 'Switch on'),
      st.on ? h('button', { class: 'btn sm', onclick: () => attempt(async () => { await call('pushTest'); toast('A test alert is on its way.'); }) }, 'Send a test') : null));
  if (st.on) {
    const q = await attempt(() => call('quietGet'));
    if (q) {
      const t1 = h('input', { type: 'time', value: q.from, dataset: { quietFrom: '1' } }), t2 = h('input', { type: 'time', value: q.to, dataset: { quietTo: '1' } });
      const through = new Set(q.through || []);
      const save = (on) => attempt(async () => { await call('quietSet', { on, from: t1.value, to: t2.value, through: [...through] }); toast(on ? `Quiet from ${t1.value} to ${t2.value} (PC time).` : 'Quiet hours are off.'); await redraw(); });
      put(box, h('div', { class: 'row', dataset: { quiet: '1' } }, h('div', { class: 'grow' }, h('div', {}, 'Quiet hours'), h('div', { class: 'muted' }, 'No buzzing between these times (PC clock). Everything still shows in Recent activity.' + (q.now ? ' Quiet right now.' : ''))),
        h('button', { class: 'btn sm' + (q.on ? ' primary' : ''), dataset: { quietToggle: '1' }, onclick: () => save(!q.on) }, q.on ? 'On' : 'Off')),
        h('div', { class: 'row' }, t1, h('span', { class: 'muted' }, 'to'), t2, h('button', { class: 'btn sm', dataset: { quietSave: '1' }, onclick: () => save(q.on) }, 'Save times')),
        h('div', { class: 'muted' }, 'Still ring during quiet hours:'),
        h('div', { class: 'row' }, h('button', { class: 'btn sm' + (q.urgent ? ' primary' : ''), dataset: { quietUrgent: '1' }, onclick: () => attempt(async () => { await call('quietSet', { on: q.on, from: t1.value, to: t2.value, through: [...through], urgent: !q.urgent }); await redraw(); }) }, q.urgent ? 'Approvals and failures still ring' : 'Approvals and failures are held'), q.held ? h('span', { class: 'muted', dataset: { quietHeld: '1' } }, `${q.held} held for the morning report`) : null),
        h('div', { class: 'row', style: { flexWrap: 'wrap' }, dataset: { quietThrough: '1' } }, ...KIND_LABELS.map(([id, label]) => h('button', { class: 'btn sm' + (through.has(id) ? ' primary' : ''), dataset: { through: id }, onclick: (e) => { through.has(id) ? through.delete(id) : through.add(id); e.currentTarget.classList.toggle('primary'); attempt(async () => { await call('quietSet', { on: q.on, from: t1.value, to: t2.value, through: [...through] }); }); } }, label))));
    }
  }
  if (st.on) for (const [id, label, about] of KIND_LABELS) {
    const on = st.prefs[id] !== false;
    put(box, h('div', { class: 'row' }, h('div', { class: 'grow' }, h('div', {}, label), h('div', { class: 'muted' }, about)),
      h('button', { class: 'btn sm' + (on ? ' primary' : ''), onclick: () => attempt(async () => { await call('pushPrefs', { prefs: { ...st.prefs, [id]: !on } }); await redraw(); }) }, on ? 'On' : 'Off')));
    if (id === 'approvals' && on) put(box, h('div', { class: 'row', dataset: { alertButtons: '1' } }, h('div', { class: 'grow' }, h('div', {}, 'Answer in the alert'), h('div', { class: 'muted' }, Notification.maxActions ? '“Allow once” and “Deny” right in the alert, with what exactly is asked, fetched straight from your PC. They may also work while the phone is locked. Shell commands, warnings and long requests you answer here.' : 'This browser shows no buttons in alerts. Tap the alert to answer here.')),
      Notification.maxActions ? h('button', { class: 'btn sm' + (st.prefs.buttons !== false ? ' primary' : ''), dataset: { buttonsToggle: '1' }, onclick: () => attempt(async () => { await call('pushPrefs', { prefs: { ...st.prefs, buttons: st.prefs.buttons === false } }); await redraw(); }) }, st.prefs.buttons !== false ? 'On' : 'Off') : null));
  }
}
function drawInstall(box) {
  clear(box);
  if (standalone()) return put(box, h('div', { class: 'row' }, h('b', { class: 'grow' }, 'Home screen icon'), h('span', { class: 'pill ok' }, 'Added')));
  put(box, h('b', {}, 'Home screen icon'),
    h('div', { class: 'muted' }, 'Opens full screen like an app, without the browser bars.'),
    installEvent ? h('button', { class: 'btn sm primary', onclick: async () => { installEvent.prompt(); await installEvent.userChoice.catch(() => {}); installEvent = null; drawInstall(box); } }, 'Add to Home screen')
      : h('div', { class: 'muted' }, 'In Chrome’s menu (⋮), choose “Add to Home screen” or “Install app”.'));
}
// what A. I. Studio has done lately, newest first
const ACT_ICON = { updates: '⬆️', tailscale: '🔑', disk: '💽', summary: '🗞', reply: '💬', task: '⏰', post: '📤', pause: '⏸', stop: '🛑', colibri: '🧠', backup: '💾', phone: '📱' };
function activityRows(items) {
  const rows = []; let day = '';
  for (const it of items) {
    const d = new Date(it.t).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
    if (d !== day) { day = d; rows.push(h('div', { class: 'muted', style: { marginTop: '10px' } }, d)); }
    rows.push(h('div', { class: 'row', dataset: { act: it.kind } }, h('span', {}, ACT_ICON[it.kind] || '•'), h('div', { class: 'grow' }, it.text), h('span', { class: 'muted' }, new Date(it.t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))));
  }
  return rows;
}
async function showActivity() {
  const r = await call('activity');
  const list = h('div', { class: 'stack', dataset: { actList: '1' } }, ...(activityRows(r.items).length ? activityRows(r.items) : [h('div', { class: 'muted' }, 'Nothing yet.')]));
  const q = h('input', { type: 'text', placeholder: 'Search the activity', dataset: { actSearch: '1' }, autocomplete: 'off', style: { width: '100%' } });
  let timer = 0, seq = 0;
  q.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => attempt(async () => {
    const mine = ++seq, got = await call('activity', { q: q.value.trim() });
    if (mine !== seq) return;
    const rows = activityRows(got.items);
    shown = got.items;
    clear(list).append(...(rows.length ? rows : [h('div', { class: 'muted' }, q.value.trim() ? `Nothing matches “${q.value.trim()}”.` : 'Nothing yet.')]));
  }), 250); });
  let shown = r.items;
  const asText = () => {
    const lines = []; let day = '';
    for (const it of shown) {
      const d = new Date(it.t).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' });
      if (d !== day) { day = d; if (lines.length) lines.push(''); lines.push(d); }
      lines.push(`  ${new Date(it.t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}  ${it.text}`);
    }
    return `A. I. Studio activity${q.value.trim() ? ` matching “${q.value.trim()}”` : ''}\n\n` + lines.join('\n') + '\n';
  };
  return modal({ title: 'Recent activity', body: h('div', { class: 'stack' }, q, h('div', { style: { maxHeight: '55vh', overflowY: 'auto' } }, list)), buttons: [
    { label: 'Copy', onclick: async () => { try { await navigator.clipboard.writeText(asText()); toast('Copied.'); } catch { toast('This browser would not copy. Use Save as text.', 'err'); } return false; } },
    { label: 'Save as text', onclick: () => {
      const url = URL.createObjectURL(new Blob([asText()], { type: 'text/plain' })), a = h('a', { href: url, download: 'a-i-studio-activity.txt' });
      document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 4000); toast('Saved to your downloads.'); return false;
    } },
    { label: 'Close', onclick: () => {} }] });
}
// the last day in a few lines, the same text the morning alert carries
const TONE = { ok: '✓', warn: '⚠', bad: '✗' };
async function showSummary() {
  const r = await call('summary');
  return modal({ title: 'Last 24 hours', body: h('div', { class: 'stack' }, r.lines.map((l) => h('div', { class: 'row', dataset: { tone: l.tone } }, h('span', { class: l.tone === 'ok' ? '' : l.tone === 'bad' ? 'err' : 'warn' }, TONE[l.tone] || '•'), h('div', { class: 'grow' }, l.text)))), buttons: [{ label: 'Close', onclick: () => {} }] });
}
// look for a new version, download it, and restart the PC's app into it
async function showUpdate() {
  const body = h('div', { class: 'stack', dataset: { updateBody: '1' } });
  let timer = null, closed = false, old = null;
  const stop = () => { clearInterval(timer); timer = null; };
  modal({ title: 'Updates', body, buttons: [{ label: 'Close' }], onClose: () => { closed = true; stop(); } });
  const say = (...kids) => { clear(body); put(body, ...kids.filter(Boolean)); };
  const draw = (u) => {
    if (u.status === 'dev') return say(h('div', {}, 'Updates only work in the installed app on your PC.'));
    if (u.status === 'checking') return say(h('div', {}, 'Looking for a new version…'));
    if (u.status === 'downloading') return say(h('div', {}, `Downloading version ${u.version}… ${u.percent}%`), h('div', { class: 'muted' }, 'It installs only when you say so.'));
    if (u.status === 'error') return say(h('div', { class: 'err' }, 'Could not check for updates: ' + (u.error || 'unknown problem')), again());
    if (u.status === 'ready') {
      const busy = u.busy.replies ? 'A reply is still being written. Let it finish, or use Stop everything first.' : u.busy.uploading ? 'A video is being uploaded. Let it finish first.' : '';
      return say(h('div', {}, `Version ${u.version} is ready. You have ${u.current}.`), busy ? h('div', { class: 'warn', dataset: { busy: '1' } }, busy) : null,
        h('button', { class: 'btn primary', dataset: { install: '1' }, disabled: !!busy, onclick: () => attempt(async () => {
          if (!(await confirmBox('Restart and install?', 'A. I. Studio closes on your PC and starts again with the new version. This page reconnects by itself in about a minute.', 'Restart and install', false))) return;
          old = u.current; await call('updateInstall'); waitBack();
        }) }, 'Restart and install'));
    }
    return say(h('div', {}, `You have the latest version (${u.current}).`), u.checked ? h('div', { class: 'muted' }, 'Checked ' + when(u.checked)) : null, again());
  };
  const again = () => h('button', { class: 'btn', dataset: { again: '1' }, onclick: () => attempt(async () => { say(h('div', {}, 'Looking for a new version…')); draw(await call('updateCheck')); follow(); }) }, 'Check again');
  const follow = () => { stop(); timer = setInterval(async () => { if (closed) return stop(); try { const u = await call('updateState'); draw(u); if (!['checking', 'downloading', 'ready'].includes(u.status)) stop(); } catch {} }, 2000); };
  // after "Restart and install" the PC goes away for a while: wait for it and say what version it came back as
  const waitBack = () => {
    say(h('div', {}, 'Restarting your PC’s app… this reconnects by itself.'));
    stop(); let tries = 0;
    timer = setInterval(async () => {
      if (closed) return stop();
      if (++tries > 100) { stop(); return say(h('div', { class: 'err' }, 'Your PC has not answered for a while. Check that it is on, then reopen this page.')); }
      try { const u = await call('updateState'); if (u.current && u.current !== old) { stop(); say(h('div', { dataset: { updated: '1' } }, `Updated to version ${u.current} ✓`), h('div', { class: 'muted' }, 'Close and reopen this page once to load the new look.')); } } catch {}
    }, 3000);
  };
  say(h('div', {}, 'Looking for a new version…'));
  let u = await call('updateState');
  if (!['downloading', 'ready', 'dev'].includes(u.status)) { try { u = await call('updateCheck'); } catch (e) { u = { ...u, status: 'error', error: e.message }; } }
  draw(u); if (['checking', 'downloading', 'ready'].includes(u.status)) follow(); // a ready one is watched too, so "a reply is running" clears by itself
}
// a one-time nudge on the chats screen
async function alertNudge() {
  if (!canPush || localStorage.getItem('ls-nudge') || Notification.permission === 'denied') return null;
  const st = await alertState(400).catch(() => null);
  if (st?.late && !P.nudgeLater) { P.nudgeLater = true; navigator.serviceWorker.ready.then(() => { if (P.token && P.tab === 'chats' && !P.chatId && !P.q) freshList(); }); } // the list does not wait for it
  if (!st?.ok || st.on) return null;
  const card = h('div', { class: 'card' }, h('b', {}, 'Get alerts on this phone?'), h('div', { class: 'muted' }, 'Know when the model needs your OK or a long reply is ready, without keeping this page open.'),
    h('div', { class: 'row', style: { marginTop: '8px' } }, h('button', { class: 'btn sm primary', onclick: () => attempt(async () => { await turnAlertsOn(st.reg); card.remove(); toast('Alerts are on.'); }) }, 'Switch on'),
      h('button', { class: 'btn sm', onclick: () => { localStorage.setItem('ls-nudge', '1'); card.remove(); } }, 'Not now')));
  return card;
}
// what tapping an alert opens
function goTo(g) {
  if (!P.token) return;
  if (g.kind === 'shared') return go('chats'), attempt(() => openShared(g.lost));
  if (g.chatId && g.kind === 'replies') { P.tab = 'chats'; drawTabs(); openChat(g.chatId); }
  else if (g.kind === 'summary') { go('chats'); setTimeout(() => attempt(showSummary), 900); }
  else if (g.kind === 'updates') { go('chats'); setTimeout(() => attempt(showUpdate), 900); }
  else if (g.kind === 'posts') { P.focusPost = g.postId || ''; go('queue'); }
  else if (g.kind === 'drafts') go('queue');
  else if (g.kind === 'tasks' && g.chatId) openChat(g.chatId);
  else go({ approvals: 'chats', tasks: 'tasks', clips: 'clips', shorts: 'shorts', music: 'music', facts: 'facts', videos: 'videos', thumbs: 'thumbs', works: 'works', jots: 'jots' }[g.kind] || 'chats');
}

// ---------------- approvals ----------------
function askCard(a, showChat) {
  const reply = (decision) => attempt(async () => { await call('answer', { id: a.id, decision }); await refresh(); });
  let args = null; try { args = JSON.parse(a.args); } catch {} // cut off, because it is very long
  return h('div', { class: 'card ask' },
    h('b', {}, a.hand ? 'Your turn on a website' : Asking.title(a)),
    a.hand ? null : h('div', { class: 'muted' }, `Wants to ${a.risk === 'read' ? 'read data' : 'take an action'} on your PC.`),
    a.by ? h('div', { class: 'muted', dataset: { askedBy: '1' } }, `Asked for by ${a.by}, a helper of this chat.`) : null,
    a.why ? h('div', { class: 'pill warn', dataset: { askWhy: '1' } }, a.why) : null,
    args ? Asking.box(args, a.picture) : h('pre', {}, a.args),
    a.blocked ? h('div', { class: 'muted' }, 'Shell commands can only be approved on the PC.') : null,
    h('div', { class: 'row' },
      a.blocked ? null : h('button', { class: 'btn primary', onclick: () => reply('once') }, a.hand ? 'Done, go on' : 'Allow once'),
      h('button', { class: 'btn danger', onclick: () => reply('deny') }, a.hand ? 'Not now' : 'Deny'),
      showChat ? h('button', { class: 'btn', onclick: () => openChat(a.chatId) }, 'Open chat') : null));
}

// ---------------- what the PC is doing ----------------
const whenIn = (t) => { const d = new Date(t), mins = Math.round((t - Date.now()) / 60000); return mins <= 0 ? 'now' : mins < 60 ? `in ${mins} min` : d.toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }); };
const clockOf = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const dtLocal = (t) => new Date(t - new Date(t).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
const COLIBRI = { idle: ['Idle', 'ok'], busy: ['Busy', 'warn'], loading: ['Starting', 'warn'], stopped: ['Not running', ''] };
function drawStatus(card, s) {
  clear(card); if (s === undefined) return put(card, h('b', {}, 'Your PC'), h('div', { class: 'muted' }, 'Asking your PC…'));
  if (!s) return put(card, h('div', { class: 'muted' }, 'Can’t reach your PC right now.'));
  const c = s.colibri, g = s.gpu, w = s.work, hold = s.paused?.queue || s.paused?.tasks;
  const bits = [c ? `Colibri ${COLIBRI[c.state][0].toLowerCase()}` : null, g ? `GPU ${g.temp ?? '?'}°C` : null, w.replies ? `${w.replies} replying` : null].filter(Boolean);
  put(card, h('div', { class: 'row' }, h('b', { class: 'grow' }, 'Your PC'), hold ? h('span', { class: 'pill warn' }, 'Paused') : null, c ? h('span', { class: 'pill ' + COLIBRI[c.state][1] }, COLIBRI[c.state][0]) : null, h('span', { class: 'muted' }, P.statusOpen ? '▴' : '▾')),
    h('div', { class: 'muted' }, bits.join(' · ') || 'A. I. Studio is running.'));
  if (c?.line) put(card, h('div', {}, c.line));
  if (w.drafts) put(card, h('button', { class: 'btn sm primary', style: { marginTop: '8px' }, dataset: { drafts: String(w.drafts) }, onclick: (e) => { e.stopPropagation(); go('queue'); } }, `${w.drafts} finished clip${w.drafts === 1 ? ' waits' : 's wait'} for your OK`));
  if (hold) put(card, h('div', {}, [s.paused.queue ? 'Posting is held.' : '', s.paused.tasks ? 'Scheduled tasks are held.' : '', s.paused.until ? `Resumes by itself at ${clockOf(s.paused.until)}.` : ''].filter(Boolean).join(' ')),
    h('button', { class: 'btn sm primary', style: { marginTop: '8px' }, dataset: { resume: '1' }, onclick: (e) => { e.stopPropagation(); attempt(async () => { await call('resumeAll'); toast('Posting and tasks are running again.'); card._s = await call('status'); drawStatus(card, card._s); }); } }, 'Resume everything'));
  if (!P.statusOpen) return;
  const line = (k, v) => v ? h('div', { class: 'row' }, h('span', { class: 'muted grow' }, k), h('span', {}, v)) : null;
  put(card,
    line('Colibri', c ? `${COLIBRI[c.state][0]}${c.queued ? ` · ${c.queued} waiting` : ''}${c.models?.length ? ' · ' + c.models.join(', ') : ''}` : null),
    line('Graphics card', g ? g.name : null), line('Card use', g && g.util != null ? `${g.util}%` : null),
    line('Card memory', g && g.used != null && g.total != null ? `${g.used} of ${g.total} GB` : null),
    line('Card temperature', g && g.temp != null ? `${g.temp}°C` : null), line('Card power', g && g.power != null ? `${g.power} W` : null),
    line('In memory', s.loaded.length ? s.loaded.join(', ') : null),
    line('Replies running', String(w.replies)), line('Waiting for you', w.approvals ? `${w.approvals} to approve` : null),
    line('Scheduled tasks', w.tasks ? `${w.tasks} on${w.nextTask ? ' · next ' + whenIn(w.nextTask) : ''}` : 'None on'),
    line('Posts waiting', w.posts ? `${w.posts}${w.nextPost ? ' · next ' + whenIn(w.nextPost) : ''}` : 'None'),
    line('Disk space', s.disk?.drives?.length ? s.disk.drives.map((d) => `${d.drive} ${d.freeGb} GB free${d.low ? ' · low' : ''}`).join(', ') : null),
    line('Tailscale sign-in', s.tailscale ? (s.tailscale.expires ? (s.tailscale.days <= 0 ? 'Ended' : 'Ends in ' + s.tailscale.days + ' day' + (s.tailscale.days === 1 ? '' : 's')) + (s.tailscale.days <= 7 ? ' · sign in again soon' : '') : 'Does not end') : null),
    s.backupHealth && ['failed', 'old'].includes(s.backupHealth.state) ? h('div', { class: 'row', dataset: { backupWarn: '1' } }, h('span', { class: 'pill warn' }, 'Backup problem'), h('span', { class: 'muted grow' }, s.backupHealth.state === 'failed' ? 'The last automatic backup failed.' : `No automatic backup for ${s.backupHealth.days == null ? 'a while' : s.backupHealth.days + ' days'}.`), h('button', { class: 'btn sm', dataset: { backupFix: '1' }, onclick: (e) => { e.stopPropagation(); const b = e.currentTarget; attempt(async () => { b.disabled = true; b.textContent = 'Backing up…'; try { const r = await call('backupNow'); toast(`Backed up ${r.chats} chat${r.chats === 1 ? '' : 's'}.`); card._s = await call('status'); drawStatus(card, card._s); } finally { b.disabled = false; b.textContent = 'Back up now'; } }); } }, 'Back up now')) : null,
    line('Last backup', s.backup ? (s.backup.last ? when(s.backup.last) + (s.backup.error ? ' · last try failed' : '') : s.backup.auto ? 'Not yet' : 'Off') : null),
    line('A. I. Studio', 'Version ' + s.version),
    hold ? null : h('button', { class: 'btn', dataset: { pausehour: '1' }, style: { marginTop: '10px', marginRight: '8px' }, onclick: (e) => { e.stopPropagation(); attempt(async () => {
      const r = await call('pauseFor', { minutes: 60 }); toast(`Posting and tasks are paused until ${clockOf(r.until)}.`);
      card._s = await call('status'); drawStatus(card, card._s); await refresh();
    }); } }, 'Pause for an hour'),
    h('button', { class: 'btn', dataset: { backup: '1' }, style: { marginTop: '10px', marginRight: '8px' }, onclick: (e) => { e.stopPropagation(); const b = e.currentTarget; attempt(async () => {
      b.disabled = true; b.textContent = 'Backing up…';
      try { const r = await call('backupNow'); toast(`Backed up ${r.chats} chat${r.chats === 1 ? '' : 's'}.`); card._s = await call('status'); drawStatus(card, card._s); }
      finally { b.disabled = false; b.textContent = 'Back up now'; }
    }); } }, 'Back up now'),
    h('button', { class: 'btn', dataset: { update: '1' }, style: { marginTop: '10px', marginRight: '8px' }, onclick: (e) => { e.stopPropagation(); attempt(showUpdate); } }, 'Check for updates'),
    h('button', { class: 'btn', dataset: { summary: '1' }, style: { marginTop: '10px', marginRight: '8px' }, onclick: (e) => { e.stopPropagation(); attempt(showSummary); } }, 'Last 24 hours'),
    h('button', { class: 'btn', dataset: { activity: '1' }, style: { marginTop: '10px', marginRight: '8px' }, onclick: (e) => { e.stopPropagation(); attempt(showActivity); } }, 'Recent activity'),
    h('button', { class: 'btn danger', dataset: { stopall: '1' }, style: { marginTop: '10px' }, onclick: (e) => { e.stopPropagation(); attempt(async () => {
      if (!(await confirmBox('Stop everything?', 'This stops any reply being written, holds every waiting post and pauses scheduled tasks, until you press Resume. Goals are paused too; you continue each one in its chat. Nothing is deleted. An upload that has already started will finish.', 'Stop everything', true))) return;
      const r = await call('stopAll');
      toast(`Stopped ${r.replies} repl${r.replies === 1 ? 'y' : 'ies'}. Posting and tasks are paused${r.uploading ? `. ${r.uploading} upload${r.uploading === 1 ? '' : 's'} already running will finish` : ''}.`);
      card._s = await call('status'); drawStatus(card, card._s); await refresh();
    }); } }, 'Stop everything'));
}
function statusCard() { // drawn at once with what was last known; the answer of the PC follows
  const card = h('div', { class: 'card tap', onclick: () => { P.statusOpen = !P.statusOpen; drawStatus(card, card._s); } });
  const load = async () => { try { card._s = P.status = await call('status'); } catch { card._s = null; } drawStatus(card, card._s); };
  drawStatus(card, card._s = P.status); load();
  const t = setInterval(() => { if (!card.isConnected) return clearInterval(t); if (!document.hidden) load(); }, 5000);
  return card;
}

// ---------------- chats ----------------
async function loadModels() {
  if (P.away) { if (!P.models.length) P.models = (await Kept.get('models')) || []; return; }
  P.models = (await attempt(() => call('models'))) || P.models; if (P.models.length && keeping()) Kept.put('models', P.models);
}
let listAsked = 0, listDrawn = 0;
// something changed: the whole page is drawn again, but under the fingers of somebody who types in its search field only the rows are, unless a model asks for an OK
async function freshList() {
  const page = P.listPage; if (!page?.isConnected || document.activeElement?.id !== 'chatq' || P.state.approvals.length) return viewChats();
  const no = ++listAsked, l = await attempt(chatList); if (l && page.isConnected && no > listDrawn) { listDrawn = no; page._fresh(l); }
}
async function viewChats() {
  const no = ++listAsked; let [list, nudge] = await Promise.all([attempt(chatList), P.away ? null : alertNudge().catch(() => null)]); // from here on nothing waits, so two of them cannot mix
  if (!list || P.tab !== 'chats' || P.chatId || no < listDrawn) return;
  const top = P.listPage?.isConnected ? $('#main').scrollTop : 0; listDrawn = no;
  const main = P.listPage = frame('Chats', { action: h('button', { class: 'btn primary sm', onclick: () => attempt(async () => {
    if (P.begins) return; P.begins = true; const from = P.moves; // one, however often it is tapped
    try {
      if (!P.models.length) await loadModels();
      if (P.away) { P.fresh = newId(); return await openMade(from, P.fresh); }
      const last = list[0]?.model;
      const c = await call('newChat', { model: P.models.some((m) => m.name === last) ? last : P.models[0]?.name });
      await openMade(from, c.id);
    } finally { P.begins = false; }
  }) }, 'New chat') });
  main.append(...P.state.approvals.map((a) => askCard(a, true)));
  main.append(...P.out.filter((m) => m.problem && !list.some((c) => c.id === m.chatId && !c.begun)).map((m) => waitRow(m, true)));
  if (!P.away) put(main, statusCard(), nudge);
  const found = h('div', { class: 'stack' });
  const rows = h('div', { class: 'stack' });
  const q = h('input', { type: 'search', id: 'chatq', placeholder: 'Search all chats', value: P.q || '', autocomplete: 'off', enterkeyhint: 'search' });
  let timer = 0, seq = 0;
  const showList = () => {
    clear(found); clear(rows);
    if (!list.length) rows.append(h('div', { class: 'muted' }, P.away ? 'No chats on this phone yet.' : 'No chats yet.'));
    else if (P.away && P.asOf) rows.append(h('div', { class: 'muted', dataset: { asOf: '1' } }, `Kept on this phone ${ago(P.asOf)}.`));
    rows.append(...list.map((c) => {
      const w = waitsIn(c.id), card = h('button', { class: 'card tap' + (c.far ? ' far' : ''), dataset: c.far ? { far: '1' } : {}, onclick: () => openChat(c.id) },
        h('div', { class: 'row' }, h('b', { class: 'grow one' }, (c.pinned ? '📌 ' : '') + c.title), w.length ? h('span', { class: 'pill ' + (w.some((m) => m.problem) ? 'err' : 'warn') }, w.some((m) => m.problem) ? 'Not sent' : `${w.length} waiting`) : null, P.state.running.includes(c.id) ? h('span', { class: 'pill warn' }, 'Replying') : h('span', { class: 'muted' }, ago(c.updated))),
        h('div', { class: 'muted one' }, Goals.mark(c.goal), c.far ? 'Not on this phone' : c.preview || 'No reply yet'));
      return P.away ? card : swipeRow(c, card);
    }));
    if (P.away) return;
    rows.append(h('button', { class: 'btn sm', dataset: { deletedOpen: '1' }, style: { alignSelf: 'center' }, onclick: deletedSheet }, 'Recently deleted'));
    if (list.length && !localStorage.getItem('ls-swiped')) rows.prepend(h('div', { class: 'muted', dataset: { swipeTip: '1' } }, 'Swipe a chat right to pin it, left to delete it. Pull down to refresh.'));
  };
  const runSearch = async () => {
    const term = q.value.trim(), mine = ++seq;
    P.q = q.value;
    if (term.length < 2) return showList();
    const r = await attempt(() => (P.away ? searchKept(term) : call('searchChats', { q: term })));
    if (mine !== seq || !r) return;
    clear(rows); clear(found);
    if (!r.items.length) found.append(h('div', { class: 'muted' }, `Nothing found for “${term}”.`));
    found.append(...r.items.map((x) => h('button', { class: 'card tap', onclick: () => openChat(x.id, false, term) },
      h('div', { class: 'row' }, h('b', { class: 'grow one' }, x.title), h('span', { class: 'muted' }, ago(x.updated))),
      x.snippet ? h('div', { class: 'muted' }, x.snippet) : null,
      h('div', { class: 'muted' }, x.count ? `${x.count} message${x.count === 1 ? '' : 's'} match` : 'Matches the title'))));
  };
  q.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(runSearch, 250); });
  main._fresh = (l) => { list = l; if ((P.q || '').trim().length < 2) showList(); };
  main.append(q, found, rows);
  showList(); if (top) $('#main').scrollTop = top;
  if ((P.q || '').trim().length >= 2) runSearch();
}

// wrap every match of the search words inside a message in <mark>, so you can see why it was found
function markHits(root, term) {
  const t = String(term || '').toLowerCase();
  if (t.length < 2) return null;
  let first = null;
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walk.nextNode()) nodes.push(walk.currentNode);
  for (const n of nodes) {
    const s = n.nodeValue, low = s.toLowerCase();
    let i = low.indexOf(t);
    if (i < 0 || n.parentElement.closest('pre, summary')) continue;
    const frag = document.createDocumentFragment();
    let at = 0;
    while (i >= 0) {
      frag.append(s.slice(at, i));
      const m = h('mark', {}, s.slice(i, i + t.length));
      first = first || m;
      frag.append(m);
      at = i + t.length; i = low.indexOf(t, at);
    }
    frag.append(s.slice(at));
    n.replaceWith(frag);
  }
  return first;
}

// pictures and videos the model made: fetched with the pairing key, shown from a local blob
const mediaCache = new Map();
function mediaEl(list) {
  if (list?.length > 1 && list.every((g) => g.kind !== 'video')) return h('div', { class: 'media' }, h('div', { class: 'genfour', dataset: { genFour: String(list.length) } }, list.map((g, i) => {
    const im = h('img', { alt: `Version ${i + 1}: ${g.prompt || ''}` }), b = h('button', { 'aria-label': `Open version ${i + 1}`, dataset: { version: String(i + 1) }, disabled: !!P.away, onclick: () => galleryViewer(g, null, list) }, im);
    mediaUrl(g.file, true).then((u) => { im.src = u; }).catch((e) => { b.disabled = true; clear(b).append(h('span', { class: 'muted' }, 'Picture not shown: ' + (e.message || 'could not load'))); });
    return b;
  })), h('div', { class: 'muted' }, P.away ? 'Small copies. The pictures themselves are on your PC.' : 'Tap the one you like to change, enlarge or save it.'));
  return h('div', { class: 'media' }, (list || []).map((g) => {
    const vid = g.kind === 'video';
    const el = vid ? h('video', { controls: true, loop: true, muted: true, playsinline: true, preload: 'metadata', title: g.prompt || '' }) : h('img', { alt: g.prompt || 'Picture', title: g.prompt || '' });
    const note = h('div', { class: 'muted' }, vid ? 'Loading video…' : 'Loading picture…');
    const wrap = h('div', { class: 'gen' }, note, el);
    if (!vid) el.addEventListener('click', () => { if (!P.away) galleryViewer(g, null, (list || []).filter((x) => x.kind !== 'video')); });
    if (!P.away) wrap.append(h('div', { class: 'row', style: { marginTop: '6px' } }, ...(vid ? videoRow(g, P.chatId) : editRow(g, P.chatId))));
    el.hidden = true;
    (async () => {
      try {
        if (!mediaCache.has(g.file)) {
          if (P.away) throw unreachable();
          const r = await fetch('/api/media', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + P.token }, body: JSON.stringify({ file: g.file }) });
          if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Could not load it.');
          const b = await r.blob(); fullBlobs.set(g.file, b); mediaCache.set(g.file, URL.createObjectURL(b));
        }
        el.src = mediaCache.get(g.file); el.hidden = false; note.remove();
      } catch (e) {
        const small = P.away && (await smallCopy(g.file));
        if (P.away) { if (small) el.replaceWith(h('img', { alt: g.prompt || (vid ? 'Video' : 'Picture'), dataset: { smallCopy: '1' }, src: small })); note.textContent = small && !vid ? 'A small copy. The picture itself is on your PC.' : `${small ? 'A still. ' : ''}The ${vid ? 'video' : 'picture'} is on your PC.`; return; }
        note.textContent = (vid ? 'Video' : 'Picture') + ' not shown: ' + (e.message || 'could not load'); }
    })();
    return wrap;
  }));
}

// ---------------- gallery, create, chat doctor ----------------
const blobCache = new Map();
async function mediaUrl(file, thumb, upload) { // upload: a video this phone sent
  const key = upload ? 'u:' + upload : (thumb ? 't:' : '') + file;
  if (blobCache.has(key)) return blobCache.get(key);
  if (P.away) { const small = thumb && !upload && (await smallCopy(file)); if (small) return small; throw unreachable(); }
  const r = await fetch('/api/media', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + P.token }, body: JSON.stringify(upload ? { upload } : { file, thumb: !!thumb }) });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Could not load it.');
  const b = await r.blob(), u = URL.createObjectURL(b); if (!thumb && !upload) fullBlobs.set(file, b); blobCache.set(key, u); return u;
}
const overlay = (name) => (guard(), h('div', { role: 'dialog', dataset: { [name]: '1' }, style: { position: 'fixed', inset: 0, background: 'var(--bg, #111)', zIndex: 50, display: 'flex', flexDirection: 'column', padding: '12px', gap: '10px', overflow: 'auto' } }));

async function viewGallery() {
  P.gal ||= { q: '', kind: '', fav: false };
  const main = frame('Gallery', { action: h('div', { class: 'row' }, h('button', { class: 'btn sm', dataset: { editPhoto: '1' }, onclick: () => photoStart() }, 'Edit a photo'), h('button', { class: 'btn sm primary', dataset: { createOpen: '1' }, onclick: () => phoneCreate('') }, 'Create')) });
  main.append(h('div', { id: 'making' }), castRow(castIO)); drawMaking();
  const grid = h('div', { dataset: { galGrid: '1' }, style: { display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '6px' } });
  const info = h('div', { class: 'muted' });
  const more = h('button', { class: 'btn', style: { display: 'none' }, dataset: { galMore: '1' }, onclick: () => load(false) }, 'Show more');
  const q = h('input', { type: 'search', placeholder: 'Search what you asked for…', value: P.gal.q, dataset: { galSearch: '1' } });
  let timer = 0, offset = 0, token = 0;
  q.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { P.gal.q = q.value; load(true); }, 300); });
  const chip = (label, on, set, key) => h('button', { class: 'btn sm' + (on ? ' primary' : ''), dataset: { galChip: key }, onclick: () => { set(); viewGallery(); } }, label);
  const shownItems = [];
  const tile = (g) => {
    const vid = g.kind === 'video', img = h('img', { hidden: vid, alt: g.prompt, style: { width: '100%', height: '100%', objectFit: 'cover', display: 'block' } });
    const box = h('button', { dataset: { galFile: g.file }, style: { aspectRatio: '1', padding: 0, border: '1px solid var(--border)', borderRadius: '8px', overflow: 'hidden', position: 'relative', background: 'var(--panel2)', color: 'var(--muted)' },
      onclick: () => galleryViewer(g, (gone) => { if (gone) load(true); else box.style.outline = g.fav ? '2px solid var(--accent)' : ''; }, shownItems.slice()) },
      img, vid ? h('span', { class: 'vidmark' }, '▶ Video' + (g.secs ? ' ' + g.secs + 's' : '')) : null, g.fav ? h('span', { style: { position: 'absolute', top: '3px', right: '5px', color: '#f5c542' } }, '★') : null);
    mediaUrl(g.file, true).then((u) => { img.src = u; img.hidden = false; }).catch(() => {});
    return box;
  };
  async function load(reset) {
    const mine = ++token;
    if (reset) { offset = 0; clear(grid); shownItems.length = 0; }
    const r = await attempt(() => call('galleryList', { q: P.gal.q, kind: P.gal.kind, fav: P.gal.fav, offset }));
    if (!r || mine !== token || P.tab !== 'gallery') return;
    shownItems.push(...r.items); r.items.forEach((g) => grid.append(tile(g)));
    offset += r.items.length;
    say(r);
  }
  const say = (r) => {
    info.textContent = r.total ? `${r.total} file${r.total === 1 ? '' : 's'}${r.favourites ? ' · ' + r.favourites + ' favorite' + (r.favourites === 1 ? '' : 's') : ''}` : (P.gal.q || P.gal.kind || P.gal.fav ? 'Nothing matches.' : 'Nothing made yet. Tap Create, or type /image in a chat.');
    more.style.display = offset < r.total ? '' : 'none';
  };
  P.galFresh = async () => {
    const r = await call('galleryList', { q: P.gal.q, kind: P.gal.kind, fav: P.gal.fav, offset: 0 }).catch(() => null);
    if (!r || !grid.isConnected) return;
    const have = new Set(shownItems.map((g) => g.file)), fresh = r.items.filter((g) => !have.has(g.file));
    if (!fresh.length) return;
    shownItems.unshift(...fresh); grid.prepend(...fresh.map(tile)); offset += fresh.length; say(r);
  };
  info.style.margin = '6px 0';
  put(main, q, h('div', { class: 'row', style: { flexWrap: 'wrap', marginTop: '10px' } }, chip('All', !P.gal.kind && !P.gal.fav, () => { P.gal.kind = ''; P.gal.fav = false; }, 'all'), chip('Pictures', P.gal.kind === 'image', () => { P.gal.kind = 'image'; }, 'image'), chip('Videos', P.gal.kind === 'video', () => { P.gal.kind = 'video'; }, 'video'), chip('★ Favorites', P.gal.fav, () => { P.gal.fav = !P.gal.fav; }, 'fav')), info, grid, more);
  await load(true);
}

// ---------------- the clip editor ----------------
const clipPartOf = (p) => (p.file ? { file: p.file } : { upload: p.upload });
// a file from this phone, sent to the PC with its progress in a message at the bottom
function phoneFiles(accept, many) { return new Promise((done) => { const i = h('input', { type: 'file', accept, multiple: many, hidden: true }); i.onchange = () => { i.remove(); done([...i.files]); }; i.oncancel = () => { i.remove(); done([]); }; document.body.append(i); i.click(); }); }
async function sendAll(files, route, what) {
  const out = [];
  for (const f of files) {
    const bar = h('div', { class: 'toast', dataset: { sending: '1' } }, `Sending ${f.name} to your PC…`); $('#layer').append(bar);
    try { out.push({ upload: (await upload(f, (n) => { bar.textContent = `Sending ${f.name} to your PC… ${n}%`; }, route, what)).uploadId, name: f.name, blob: URL.createObjectURL(f) }); } finally { bar.remove(); }
  }
  return out;
}
const clipIO = {
  ownLabel: 'Add from this phone', ref: clipPartOf, musicRef: (m) => (m.song ? { song: m.song } : { upload: m.upload }),
  ready: () => call('clipReady'), info: (p) => call('clipInfo', { part: clipPartOf(p) }), strip: (p) => call('clipStrip', { part: clipPartOf(p) }), src: async (p) => p.blob || mediaUrl(p.file, false, p.upload),
  hear: (p) => call('clipHear', { part: { ...clipPartOf(p), from: p.from, to: p.to } }), make: (spec) => call('clipMake', { spec }), stop: () => call('clipStop'),
  own: async () => sendAll(await phoneFiles('video/*', true), 'upload', 'video'), music: (use) => songChoice(songIO, use),
  list: (offset) => call('galleryList', { kind: 'video', offset }), thumb: (file) => mediaUrl(file, true),
  queue: async (r) => { const q = await attempt(() => call('queue')); if (!q) return; if (!q.accounts.length) return toast('Connect social accounts on your PC first.', 'err'); P.tab = 'queue'; drawTabs(); await newPost(q.accounts, r); },
  gallery: (r) => galleryViewer({ file: r.file, kind: 'video', prompt: r.name, secs: r.secs }, () => {}),
  voices: () => call('sayVoices'), speak: (ask) => call('saySpeak', ask), sound: soundUrl, write: (ask) => call('sayWrite', ask),
  follow: (p, shape) => call('clipFollow', { part: { ...clipPartOf(p), from: p.from, to: p.to, pos: p.pos }, shape }), batch: (ask) => call('clipBatch', ask), drafts: () => go('queue'),
  known: (p) => call('momentsKnown', { part: clipPartOf(p) }), moments: (p) => call('momentsFind', { part: clipPartOf(p) }),
  ...(canShareFiles ? { share: (r, btn) => attempt(() => shareFile({ file: r.file, kind: 'video' }, btn)) } : {}),
};
// a voice made on the PC, as an address this page may play
const sounds = new Map();
async function soundUrl(id) {
  if (!sounds.has(id)) { const { data } = await call('saySound', { id }); sounds.set(id, URL.createObjectURL(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: 'audio/wav' }))); }
  return sounds.get(id);
}
// a piece of music made on the PC, fetched once
const songBlobs = new Map();
async function songBlob(id) {
  if (!songBlobs.has(id)) { const r = await fetch('/api/media', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + P.token }, body: JSON.stringify({ song: id }) }); if (!r.ok) throw new Error((await r.json().catch(() => null))?.error || 'It could not be loaded.'); const b = await r.blob(); songBlobs.set(id, { b, url: URL.createObjectURL(b) }); }
  return songBlobs.get(id);
}
const songIO = {
  state: () => call('music'), make: (ask) => call('musicMake', ask), again: (id) => call('musicAgain', { id }), stop: () => call('musicStop'), name: (id, name) => call('musicName', { id, name }), drop: (id) => call('musicDrop', { id }), sound: async (id) => (await songBlob(id)).url,
  saveLabel: 'Save to phone', save: async (m) => { const a = h('a', { href: (await songBlob(m.id)).url, download: m.name.replace(/[\\/:*?"<>|]+/g, ' ').trim() + '.m4a' }); document.body.append(a); a.click(); a.remove(); toast('Saving to your phone…'); },
  ownLabel: 'Choose a file on this phone', own: async () => (await sendAll((await phoneFiles('audio/*', false)).slice(0, 1), 'uploadSound', 'music'))[0],
};
// ---------------- your own characters ----------------
const castIO = {
  list: () => call('cast'), add: (ask) => call('castAdd', ask), look: (ask) => call('castLook', ask), edit: (id, p) => call('castEdit', { id, ...p }), drop: (id) => call('castDrop', { id }), pic: async (id) => (await call('castPic', { id })).data,
  source: (file) => mediaUrl(file), thumb: (file) => mediaUrl(file, true), recent: async () => (await call('galleryList', { kind: 'image', offset: 0 })).items, ownLabel: 'Use a photo from this phone',
  own: async () => { const [f] = await phoneFiles('image/*', false); if (!f) return ''; toast('Sending the photo to your PC…'); return (await call('photoAdd', { image: (await smaller(f, 2048)).split(',')[1] })).file; },
  picture: (name) => phoneCreate('', name + ' '), short: (c) => castShort(c, shortIO, () => go('shorts')),
};
// ---------------- the fact check and the board of your videos ----------------
const copyText = async (t) => { try { await navigator.clipboard.writeText(t); } catch { const ta = h('textarea', { value: t, style: { position: 'fixed', opacity: 0 } }); document.body.append(ta); ta.select(); const ok = document.execCommand('copy'); ta.remove(); if (!ok) throw new Error('This browser would not copy.'); } };
const factIO = {
  state: () => call('facts'), get: (id) => call('factGet', { id }), check: (ask) => call('factCheck', ask), go: (id) => call('factGo', { id }), again: (id, claim) => call('factAgain', { id, claim }), stop: () => call('factStop'), mark: (id, claim, mine) => call('factMark', { id, claim, mine }), drop: (id) => call('factDrop', { id }),
  text: async (id) => (await call('factText', { id })).text, save: (id) => call('factSave', { id }), undo: (id) => call('factUndo', { id }), models: () => P.models, videos: () => call('videoList'), script: (id) => call('videoScript', { id }), short: () => call('factShort'), copy: copyText,
};
let factFrom = null;
async function viewFacts() {
  const box = h('div'), from = factFrom; factFrom = null; frame('Fact check').append(h('div', { class: 'muted', style: { marginBottom: '10px' } }, 'Paste a script. Every name, date and number in it is looked up on the web, and you see what the pages say.'), box);
  if (!P.models.length) await loadModels(); if (P.tab === 'facts' && box.isConnected) factChecker(box, factIO, from);
}
const photoIO = {
  search: (ask) => call('photos', ask), pic: async (id, big) => (await call('photoPic', { id, big })).data, take: (id) => call('photoTake', { id }), kept: async () => (await call('photoKept')).items, credits: async (ids) => (await call('photoCredits', { ids })).text, videos: () => call('videoList'), lacks: (video) => call('photoLacks', { video }), toVideo: (id, video, as) => call('photoVideo', { id, video, as }), undo: (id) => call('photoUndo', { id }),
  copy: copyText, thumb: (file) => mediaUrl(file, true), full: (file) => mediaUrl(file), show: (file, x) => { go('gallery'); galleryViewer({ file, kind: 'image', prompt: x?.title || (typeof x === 'string' ? x : ''), credit: x?.credit || '' }, null); },
};
let photoFrom = null;
function viewPhotos() { const box = h('div'), from = photoFrom; photoFrom = null; frame('Archive photos').append(box); archiveFinder(box, photoIO, from || {}); }
const worksIO = { get: (x) => call('works', x), topics: (x) => call('worksTopics', x), move: (id, topic) => call('worksMove', { id, topic }), stop: () => call('worksStop'), models: () => P.models };
async function viewWorks() { const box = h('div'); frame('What works').append(box); if (!P.models.length) await loadModels(); if (P.tab === 'works' && box.isConnected) worksPage(box, worksIO); }
const thumbIO = {
  state: () => call('thumbs'), save: (patch) => call('thumbSave', { patch }), take: (key) => call('thumbTake', { key }), fresh: () => call('thumbNew'), ideas: () => call('thumbIdeas'), draw: () => call('thumbDraw'), stop: () => call('thumbStop'), offer: async () => (await call('thumbOffer')).items, look: async (n) => (await call('thumbLook', { n })).data, use: (x) => call('thumbUse', x), picture: async () => (await call('thumbPicture')).data, keep: (i, image) => call('thumbKeep', { i, image }), toVideo: (i, image) => call('thumbKeep', { i, image, video: true }), undo: (id) => call('photoUndo', { id }),
  videos: () => call('videoList', { all: true }), films: async () => (await call('galleryList', { kind: 'video', offset: 0 })).items.slice(0, 20), recent: castIO.recent, thumb: (file) => mediaUrl(file, true), ownLabel: 'A photo from this phone…', own: castIO.own, archive: (text) => archivePick(photoIO, text), models: () => P.models, copy: copyText, show: photoIO.show,
};
async function viewThumbs() { const box = h('div'); frame('Thumbnails').append(box); if (!P.models.length) await loadModels(); if (P.tab === 'thumbs' && box.isConnected) thumbMaker(box, thumbIO); }
const thumbFor = async (key) => { await call('thumbTake', { key }); go('thumbs'); };
const checkIO = {
  get: (key) => call('checkGet', { key }), check: (key) => call('checkRun', { key }), stop: (key) => call('checkStop', { key }), okay: (key, what, on) => call('checkOkay', { key, what, on }), moment: async (key, at) => (await call('checkMoment', { key, at })).data,
  src: (key) => (key.startsWith('v:') ? videoIO.watch(key.slice(2)) : mediaUrl(key.slice(2))),
};
const videoIO = {
  check: checkIO,
  board: (fresh) => call('videos', { fresh }), thumb: async (id) => (await call('videoThumb', { id })).data, run: (id, stage) => call('videoRun', { id, stage }), rest: (id) => call('videoRest', { id }), stop: (id) => call('videoStop', { id }), mark: (id, on) => call('videoMark', { id, on }), queue: (id) => call('videoQueue', { id }), posts: () => go('queue'),
  facts: async (v) => { factFrom = await call('videoScript', { id: v.id }); go('facts'); }, photos: (v) => { photoFrom = { video: { id: v.id, name: v.name }, text: v.name }; go('photos'); }, thumbs: (v) => thumbFor('v:' + v.id),
  watch: async (id) => { toast('Fetching the video from your PC…'); const r = await fetch('/api/media', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + P.token }, body: JSON.stringify({ video: id }) }); if (!r.ok) throw new Error((await r.json().catch(() => null))?.error || 'Could not load it.'); return URL.createObjectURL(await r.blob()); },
};
function viewVideos() { const box = h('div'); frame('My videos').append(box); videoBoard(box, videoIO); }
function viewMusic() { const box = h('div'); frame('Music').append(h('div', { class: 'muted', style: { marginBottom: '10px' } }, 'Say what it should be like, and a model on your PC plays it. Use it in your shorts and clips, or save it.'), box); songMaker(box, songIO); }
const shortIO = {
  state: () => call('shortState'), save: (patch) => call('shortSave', { patch: patch.music ? { ...patch, music: patch.music.song ? { song: patch.music.song } : { upload: patch.music.upload, name: patch.music.name } } : patch }), fresh: () => call('shortNew'), write: () => call('shortWrite'), draw: (id) => call('shortDraw', { id }), listen: (id) => call('shortListen', { id }), make: () => call('shortMake'), stop: () => call('shortStop'),
  voices: clipIO.voices, sound: soundUrl, thumb: (file) => mediaUrl(file, true), models: () => P.models, music: clipIO.music,
  cast: castIO,
  archive: (text) => archivePick(photoIO, text), ownPic: async () => { const [f] = await phoneFiles('image/*', false); return f ? (await call('photoAdd', { image: (await smaller(f, 2048)).split(',')[1] })).file : ''; },
  setPic: (id, file) => call('shortPic', { id, file }), pic: (file) => galleryViewer({ file, kind: 'image', prompt: 'A picture of your short' }, null),
  view: clipIO.gallery, queue: clipIO.queue, edit: (r) => openInClips({ file: r.file, prompt: r.name }), share: clipIO.share,
};
async function viewShorts() {
  const box = h('div'); frame('Make a short').append(h('div', { class: 'muted', style: { marginBottom: '10px' } }, 'Say what it should be about. A model on your PC writes the scenes, draws a picture for each, and a narrator reads it.'), box);
  if (!P.models.length) await loadModels(); if (P.tab === 'shorts' && box.isConnected) shortMaker(box, shortIO);
}
function viewClips() { const box = h('div'); frame('Clip editor').append(box); clipEditor(box, clipIO); }
async function openInClips(g) { document.querySelectorAll('[role=dialog]').forEach((x) => (x._close ? x._close() : x.remove())); const from = P.moves; await clipAdd(clipIO, [{ file: g.file, name: g.prompt || '' }]); if (from === P.moves) go('clips'); }

// ask for a picture or video: made by ComfyUI on the PC, shown in the chat when ready
async function phoneCreate(chatId, prefill = '') {
  const info = await attempt(() => call('makeInfo')); if (!info) return;
  const back = overlay('phoneCreate');
  const prompt = h('textarea', { rows: 4, placeholder: 'Describe what to make, e.g. a red fox in snow at sunrise', value: prefill, dataset: { createPrompt: '1' } });
  let kind = 'image', shape = 'square', count = 1;
  const kindRow = h('div', { class: 'row' }), shapeRow = h('div', { class: 'row' }), countRow = h('div', { class: 'row' }), presetSel = h('select', { dataset: { createPreset: '1' } });
  const fillPresets = () => { clear(presetSel).append(h('option', { value: '' }, 'Model: automatic'), ...(info[kind] || []).map((p) => h('option', { value: p.id }, p.label))); presetSel.style.display = (info[kind] || []).length ? '' : 'none'; };
  const draw = () => {
    clear(kindRow).append(...[['image', 'Picture'], ['video', 'Video']].map(([k, l]) => h('button', { class: 'btn sm' + (kind === k ? ' primary' : ''), dataset: { createKind: k }, onclick: () => { kind = k; draw(); fillPresets(); } }, l)));
    clear(shapeRow).append(...(kind === 'video' ? [h('span', { class: 'muted' }, 'Videos use the model’s own size. They take 10–30 minutes.')] : [['square', 'Square'], ['tall', 'Tall'], ['wide', 'Wide']].map(([k, l]) => h('button', { class: 'btn sm' + (shape === k ? ' primary' : ''), dataset: { createShape: k }, onclick: () => { shape = k; draw(); } }, l))));
    clear(countRow).append(...(kind === 'video' ? [] : [[1, 'One picture'], [4, 'Four to choose from']].map(([k, l]) => h('button', { class: 'btn sm' + (count === k ? ' primary' : ''), dataset: { createCount: String(k) }, onclick: () => { count = k; draw(); } }, l))));
  };
  draw(); fillPresets();
  const who = castChips(prompt, castIO);
  put(back, h('div', { class: 'row' }, h('b', { class: 'grow' }, 'Create'), h('button', { class: 'btn sm', onclick: () => back.remove() }, 'Cancel')),
    !info.enabled ? h('div', { class: 'card err' }, 'ComfyUI is switched off on the PC (Settings → Use ComfyUI).') : !info.installed && !info.running ? h('div', { class: 'card ask' }, 'ComfyUI was not found on the PC. Set it up in Settings first.') : null,
    prompt, who.el, kindRow, shapeRow, countRow, presetSel,
    h('div', { class: 'muted' }, info.running ? 'ComfyUI is running on the PC.' : 'ComfyUI starts by itself when needed, which adds a minute or two.'),
    h('button', { class: 'btn primary', dataset: { createGo: '1' }, onclick: (ev) => { const go = ev.currentTarget; return attempt(async () => {
      if (!prompt.value.trim()) throw new Error('Describe what to make first.');
      go.disabled = true; const from = P.moves;
      try { const r = await call('make', { chatId, prompt: prompt.value, kind, shape, preset: presetSel.value, count, cast: who.ids() }); back.remove(); toast('Started. It appears in the chat when it is ready, and your phone will tell you.'); 
        const box = boxOf(chatId); if (prefill && written(chatId).trim() === prefill) { P.draft[chatId] = ''; if (box) box.value = ''; } // the words from the box went into it
        await askState(); await openMade(from, r.chatId); }
      finally { go.disabled = false; }
    }); } }, 'Make it'));
  document.body.append(back);
  prompt.focus();
}

// why does this chat fail? the PC says, and can repair it
async function phoneDoctor(chatId) {
  const r = await attempt(() => call('doctorCheck', { chatId })); if (!r) return;
  const back = overlay('phoneDoctor');
  const body = h('div', { class: 'stack' });
  const draw = (x) => {
    clear(body);
    if (x.hint) body.append(h('div', { class: 'card' }, h('b', {}, x.hint.title), h('div', { class: 'muted' }, x.hint.detail)));
    else if (x.lastError) body.append(h('div', { class: 'card' }, h('b', {}, 'Last error'), h('div', { class: 'muted' }, x.lastError)));
    if (!x.issues.length) body.append(h('div', { class: 'muted', dataset: { doctorOk: '1' } }, x.lastError ? 'Nothing in this chat needs repairing. If the error comes back, the cause is outside the chat (the model, its memory or the server).' : 'This chat looks healthy.'));
    for (const i of x.issues) body.append(h('div', { class: 'card', dataset: { doctorIssue: i.id } }, h('b', {}, i.title), h('div', { class: 'muted' }, i.detail)));
    if (x.issues.length) body.append(h('button', { class: 'btn primary', dataset: { doctorFix: '1' }, onclick: () => attempt(async () => { const f = await call('doctorFix', { chatId, ids: x.issues.map((i) => i.id) }); const n = Object.values(f.done).reduce((a, b) => a + b, 0); toast(n ? `Repaired (${n} change${n === 1 ? '' : 's'}). Send your message again.` : 'Nothing needed changing.'); back.remove(); if (P.chatId === chatId) await openChat(chatId, false, ''); }) }, 'Fix this chat'));
  };
  draw(r);
  put(back, h('div', { class: 'row' }, h('b', { class: 'grow' }, 'Check this chat'), h('button', { class: 'btn sm', onclick: () => back.remove() }, 'Close')), body);
  document.body.append(back);
}
// a copy of the open chat, up to a message or as far as it is now. The original stays as it is
const branchOff = (id, msgId) => attempt(async () => { const from = P.moves, r = await call('chatBranch', { id, msgId }); await openMade(from, r.id); toast(P.chatId === r.id ? 'You are in a copy now. The original stays as it is.' : `It is in your list of chats: “${r.title}”.`); });
const branchLine = (b) => h('div', { class: 'branched', dataset: { branched: b.id } }, h('span', {}, `Branched from “${b.title}”`), b.id && !P.away ? h('button', { class: 'btn sm', onclick: () => openChat(b.id) }, 'Original') : null);
function bubble(m) {
  if (m.role === 'user') return h('div', { class: 'msg user' }, m.goal ? h('div', { class: 'muted' }, icon('target', 13), ' Goal', m.recipe?.length ? ` with “${m.recipe.join('”, “')}”` : '') : null, m.answered?.length ? h('div', { class: 'goalsaid' }, m.answered.map((a) => h('div', {}, h('span', {}, a.ask), ' ', h('b', {}, a.say)))) : null, m.source ? sourcePic(m.source) : null, m.content, m.pictures ? h('div', { class: 'muted' }, `${m.pictures} picture${m.pictures === 1 ? '' : 's'}`) : null, m.files?.length ? h('div', { class: 'muted' }, m.files.join(', ')) : null);
  if (m.role === 'tool' && m.helper?.id) { const d = helperDone(m); return m.media?.length ? h('div', {}, d, mediaEl(m.media)) : d; }
  if (m.role === 'tool') { const d = h('details', { class: 'msg tool' }, h('summary', {}, `Used ${String(m.name || 'a tool').replace(/__/g, ' › ').replace(/_/g, ' ')}${m.did ? `: ${m.did}` : ''}`), h('pre', {}, m.content), m.helper?.calls.length ? [h('div', { class: 'muted' }, `What ${m.helper.name} did:`), h('ol', { class: 'helpercalls', dataset: { helperCalls: '1' } }, m.helper.calls.map((c) => h('li', { class: c.status === 'done' ? '' : 'bad' }, `${c.name.replace(/__/g, ' › ').replace(/_/g, ' ')} ${c.what || ''}`)))] : null); return m.media?.length ? h('div', {}, d, mediaEl(m.media)) : d; }
  if (m.role === 'error') return h('div', { class: 'msg err' }, m.content, h('div', { class: 'row' }, m.last && (!m.last.making || m.last.again) ? h('button', { class: 'btn sm', dataset: { again: '1' }, onclick: () => attempt(() => call('regenerate', { chatId: P.chatId })) }, 'Try again') : null, P.away ? null : h('button', { class: 'btn sm', dataset: { doctor: '1' }, onclick: () => phoneDoctor(P.chatId) }, 'Check this chat')));
  return h('div', { class: 'msg' }, m.auto ? h('div', { class: 'muted', dataset: { autoWhy: '1' }, style: { fontSize: '12.5px' } }, `${P.models.find((x) => x.name === m.model)?.display || m.model} · ${m.auto}`) : null, m.content ? h('div', { html: md(m.content) }) : null, m.content && canSpeak ? h('button', { class: 'icon-btn say', dataset: { readAloud: '1' }, 'aria-label': 'Read aloud', onclick: (e) => readAloud(m.content, e.currentTarget) }, icon('speaker', 16)) : null, m.content && m.id && !P.away ? h('button', { class: 'icon-btn say', dataset: { branchHere: m.id }, 'aria-label': 'Branch: go on from here in a copy of the chat', onclick: () => branchOff(P.chatId, m.id) }, icon('branch', 16)) : null, m.media?.length ? mediaEl(m.media) : m.made?.length ? h('div', { class: 'muted' }, `Made a ${m.made[0]}. Open it on your PC.`) : null, m.warning ? h('div', { class: 'err', dataset: { warning: '1' } }, m.warning) : null);
}
const atBottom = () => { const m = $('#main'); return m.scrollHeight - m.scrollTop - m.clientHeight < 80; };
// The end of a chat stays in view while its pictures and videos load, the keyboard opens or an answer grows, until you
// scroll away. P.stuck says whether it does; a scroll counts as yours when nothing on the page changed its height.
let seen = {};
const look = (m) => { seen = { h: m.scrollHeight, c: m.clientHeight, top: m.scrollTop }; };
const toBottom = () => { const m = $('#main'); m.scrollTop = m.scrollHeight; look(m); };
(() => {
  const m = $('#main'), grown = () => { if (P.chatId && P.tab === 'chats' && P.stuck) toBottom(); else look(m); };
  for (const t of ['load', 'loadedmetadata']) m.addEventListener(t, grown, true);
  new ResizeObserver(grown).observe(m);
  m.addEventListener('scroll', () => { if (m.scrollHeight === seen.h && m.clientHeight === seen.c && Math.abs(m.scrollTop - seen.top) > 1) P.stuck = atBottom(); look(m); }, { passive: true });
})();

// a question without an answer: nothing came yet, or the model only got as far as thinking or using a tool
const noAnswer = (m) => pausedText(m) || (m?.role === 'user' ? 'No reply yet.' : m?.role === 'tool' || (m?.role === 'assistant' && m.calls?.length) ? 'Stopped before it was finished.' : m?.role !== 'assistant' || String(m.content || '').trim() || m.made?.length || !(m.thinking || m.stopped) ? '' : m.stopped ? 'Stopped before it answered.' : 'The model stopped thinking without an answer.');

let chatAsked = 0, chatDrawn = 0;
const useModel = (chat, name) => { if (chat) { chat.auto = name === 'auto'; if (!chat.auto) chat.model = name; } };
async function openChat(id, keep, find) {
  const other = P.chatId !== id, fresh = other || !P.chat, no = ++chatAsked, late = () => P.chatId !== id || no < chatDrawn; // late: something else was opened, or a newer answer is there already
  if (other) { P.moves++; endEar(); }
  if (find !== undefined || fresh) P.find = find || '';
  if (!keep || fresh) P.toEnd = true;
  P.chatId = id; P.tab = 'chats';
  if (fresh) frame('Loading…', { back: () => go('chats') });
  const list = P.models.length ? null : loadModels().then(() => true);
  let chat;
  try { chat = await chatFor(id, P.find || undefined); } catch (e) { if (late()) return; toast(e.message, 'err'); return go('chats'); }
  // a busy PC can take ten seconds over the list of models: then the chat is drawn without it, and once more when it is there
  const slow = !!list && !(await Promise.race([list, new Promise((r) => setTimeout(r, 300))]));
  if (slow) list.then(() => { if (P.chatId === id && P.tab === 'chats' && P.models.length) attempt(() => openChat(id, true)); });
  const known = () => chat.auto || !chat.model || P.models.some((m) => m.name === chat.model);
  if (!late() && !slow && !known() && !P.away && !P.sought.has(chat.model)) { P.sought.add(chat.model); await loadModels(); } // it came to the PC after this page was opened
  if (late()) return; chatDrawn = no; if (P.picked?.id === id && no <= P.picked.no) useModel(chat, P.picked.to); // asked for before the model was changed
  const stick = (P.toEnd || P.stuck || atBottom()) && !P.find; P.toEnd = false;
  P.chat = chat;
  const box = boxOf(id), typing = box && document.activeElement === box ? [box.selectionStart, box.selectionEnd] : null;
  if (box) P.draft[id] = box.value;
  const running = P.state.running.includes(id), off = !!(P.away || chat.fresh); // off: the chat is not on the PC now, or not yet
  const sel = h('select', { style: { width: '42%' }, disabled: running || off }, h('option', { value: 'auto', selected: chat.auto }, 'Auto'), known() ? [] : h('option', { value: chat.model, selected: true }, `${slow ? '' : 'Missing: '}${chat.model.split('::').pop()}`), P.models.map((m) => h('option', { value: m.name, selected: !chat.auto && m.name === chat.model }, m.display)));
  sel.addEventListener('change', () => attempt(async () => {
    const to = sel.value, was = chat.auto ? 'auto' : chat.model, mine = P.picked = { id, to, no: Infinity }; // no: up to which answer of the PC a chat may still have the model from before
    const show = (name) => { useModel(chat, name); if (P.chatId !== id) return; useModel(P.chat, name); const now = $('#bar select'); if (now) now.value = name; }; // it may be drawn anew in the meantime
    show(to); // at once: a message says which model it is for, so one that is sent now would bring back the old one
    // one is sent after the other: the PC may take longer over the first of two quick ones, and the last one counts
    try { await (P.switched = (P.switched || Promise.resolve()).catch(() => {}).then(() => call('chatModel', { id, model: to }))); } catch (e) { if (P.picked === mine) { P.picked = null; show(was); } throw e; }
    mine.no = chatAsked; if (P.picked === mine) { show(to); toast(chat.auto ? 'Auto picks a model for each message.' : `This chat now uses ${P.models.find((m) => m.name === to)?.display || to}.`); }
  }));
  const main = frame(chat.title, { back: () => go('chats'), action: chat.fresh ? null : sel });
  if (!off) main.append(h('div', { class: 'row', dataset: { chatbar: '1' } },
    h('button', { class: 'btn sm', dataset: { rename: '1' }, onclick: () => renameChat(chat) }, '✎ Rename'),
    chat.taskId ? h('button', { class: 'btn sm', dataset: { rerun: '1' }, disabled: running, onclick: () => attempt(async () => { if (!(await confirmBox('Run this task again?', 'It starts now on your PC, as if its time had come.', 'Run again', false))) return; await call('runTask', { id: chat.taskId }); toast('The task has started. Its result will show in Tasks.'); }) }, '▶ Run again') : null,
    h('button', { class: 'btn sm', dataset: { pin: '1' }, onclick: () => attempt(async () => { await call('chatPin', { id, pinned: !chat.pinned }); toast(chat.pinned ? 'Unpinned.' : 'Pinned to the top of your chats.'); if (P.chatId === id) await openChat(id, true); }) }, chat.pinned ? '📌 Unpin' : '📌 Pin'),
    chat.messages.length ? h('button', { class: 'btn sm', dataset: { branch: '1' }, onclick: () => branchOff(id) }, icon('branch', 14), ' Branch') : null,
    ['working', 'waiting'].includes(chat.goal?.state) ? null : h('button', { class: 'btn sm', dataset: { goalNew: '1' }, disabled: running, onclick: () => attempt(() => newGoal(id)) }, icon('target', 14), ' Goal'),
    h('button', { class: 'btn sm danger', dataset: { chatDelete: '1' }, disabled: running, onclick: () => deleteChat(chat) }, 'Delete')));
  main.append(h('div', { id: 'goalplace' })); drawGoal();
  if (chat.earlier) main.append(h('div', { class: 'muted' }, `${chat.earlier} earlier messages are on your PC.`));
  const end = chat.messages.at(-1), idle = !chat.later && !P.state.running.includes(id) && !off && !['working', 'waiting', 'paused'].includes(chat.goal?.state); // a goal says itself how it goes on
  if (end?.role === 'error' && idle) end.last = [...chat.messages].reverse().find((m) => m.role === 'user');
  const from = chat.branch, line = from && (from.after ? chat.messages.findIndex((m) => m.id === from.after) : chat.earlier ? null : -1); // after which message the copy goes on by itself; an old message may have no id
  if (from && line === -1 && !from.after) main.append(branchLine(from));
  chat.messages.forEach((m, i) => { main.append(bubble(m)); if (from && i === line) main.append(branchLine(from)); });
  if (chat.messages.at(-1)?.making && idle) main.append(h('div', { class: 'row', dataset: { unfinished: '1' }, style: { justifyContent: 'flex-end' } }, h('span', { class: 'muted' }, 'Stopped before it was finished.'), chat.messages.at(-1).again ? h('button', { class: 'btn sm', dataset: { again: '1' }, onclick: () => attempt(() => call('regenerate', { chatId: id })) }, 'Try again') : null));
  else if (noAnswer(chat.messages.at(-1)) && idle) main.append(h('div', { class: 'row', dataset: { unanswered: '1' }, style: { justifyContent: chat.messages.at(-1).role === 'user' ? 'flex-end' : 'flex-start' } }, h('span', { class: 'muted' }, noAnswer(chat.messages.at(-1))), h('button', { class: 'btn sm', dataset: { getReply: '1' }, onclick: () => attempt(() => call('regenerate', { chatId: id })) }, chat.messages.at(-1).paused ? 'Continue' : 'Get a reply'), ['steps', 'same'].includes(chat.messages.at(-1).paused?.why) && !off ? h('button', { class: 'btn sm', dataset: { asGoal: '1' }, onclick: () => attempt(() => newGoal(id, [...chat.messages].reverse().find((m) => m.role === 'user')?.content)) }, 'Go on as a goal') : null));
  if (chat.later) main.append(h('button', { class: 'btn sm', onclick: () => openChat(id, false, '') }, `${chat.later} later messages. Jump to the latest`));
  main.append(...waitsIn(id).map((m) => waitRow(m)));
  const g = going.get(id); if (g && ![...chat.messages, ...P.out].some((m) => m.id === g.id)) main.append(goingRow(g));
  if (chat.fresh && !waitsIn(id).length) main.append(h('div', { class: 'muted', dataset: { freshNote: '1' } }, P.away ? 'A new chat. What you write waits on this phone and is sent when your PC is back.' : 'A new chat. Write something to begin.'));
  main.append(h('div', { id: 'helperplace' }), h('div', { id: 'live' })); if (!running) for (const r of helpersOf(id)) helpNow.delete(r.id); drawHelpers(); if (running && !off) askHelpers(id); // the end of one may have been missed while the phone slept
 
  const hit = P.find ? markHits(main, P.find) : null;
  composer(running);
  if (typing) { $('#say').focus({ preventScroll: true }); $('#say').setSelectionRange(...typing); } // the keyboard stays open
  drawTabs();
  drawLive(stick);
  if (hit) hit.scrollIntoView({ block: 'center' });
}
// ---------------- helpers, step by step ----------------
// While one works, a line stands at the end of the chat that says what it does. Unfolded it shows each step (renderer/helpersteps.js)
const helpNow = new Map(), helpBox = new Map(), helpOpen = new Set(); let helpT = 0, helpAsked = 0; // id -> what the PC said last, its drop-down, whether it is unfolded
const helpersOf = (chatId) => [...helpNow.values()].filter((r) => r.chatId === chatId);
function helperNews(e) {
  if (e.state !== 'work') { helpNow.delete(e.id); helpBox.delete(e.id); } else helpNow.set(e.id, { ...helpNow.get(e.id), id: e.id, chatId: e.chatId, name: e.name, kind: e.kind, state: e.state, n: e.count, now: { ...(helpNow.get(e.id)?.now?.since === e.now?.since ? { text: helpNow.get(e.id).now?.text } : {}), ...e.now }, began: e.began, t: e.t });
  if (e.chatId !== P.chatId) return; drawHelpers(); drawSoon();
  if (e.state === 'work' && helpOpen.has(e.id) && !helpT) helpT = setTimeout(() => { helpT = 0; askHelpers(P.chatId); }, 500); // the steps themselves only while somebody looks at them
}
async function askHelpers(id) {
  const no = ++helpAsked; let l; try { l = await call('helpers', { chatId: id }); } catch { return; } if (no !== helpAsked || P.chatId !== id) return;
  for (const r of helpersOf(id)) if (!l.some((x) => x.id === r.id)) helpNow.delete(r.id);
  for (const r of l) helpNow.set(r.id, r); drawHelpers(); drawSoon();
}
function drawHelpers() {
  const at = $('#helperplace'); if (!at) return; const l = P.away ? [] : helpersOf(P.chatId), stick = P.stuck;
  for (const r of l) {
    let b = helpBox.get(r.id);
    if (!b) { const line = h('span', { class: 'grow' }, h('b', {}), h('span', { class: 'helpnow' })), view = HelperSteps.view(), el = h('details', { class: 'helpdrop', dataset: { helperDrop: r.id }, open: helpOpen.has(r.id) }, h('summary', {}, icon(r.kind === 'model' ? 'cpu' : 'users', 16), line, icon('down', 16)), h('div', { class: 'helptask' }), view.el);
      el.addEventListener('toggle', () => { el.open ? helpOpen.add(r.id) : helpOpen.delete(r.id); if (el.open) askHelpers(r.chatId); }); helpBox.set(r.id, b = { el, line, view }); }
    b.line.firstChild.textContent = `${r.name} is at work`; b.line.lastChild.textContent = [r.n ? `Step ${r.n}` : '', HelperSteps.now(r)].filter(Boolean).join(' · ');
    if (r.steps) { const t = b.el.querySelector('.helptask'); if (r.task && t.textContent !== r.task) t.textContent = r.task; b.view.show(r); }
    if (b.el.parentNode !== at) at.append(b.el);
  }
  for (const k of [...at.children]) if (!l.some((r) => r.id === k.dataset.helperDrop)) k.remove();
  if (stick) toBottom();
}
// one that is finished stands in the chat where it worked. Its steps come from the PC when it is unfolded; without the PC there is the short list
function helperDone(m) {
  const r = m.helper, view = HelperSteps.view(), body = h('div'), d = h('details', { class: 'msg tool helpdrop', dataset: { helperDone: r.id } }, h('summary', {}, icon(r.kind === 'model' ? 'cpu' : 'users', 16), h('span', { class: 'grow' }, h('b', {}, r.name), h('span', { class: 'helpnow' }, [HelperSteps.STATE[r.state || (m.status === 'error' ? 'failed' : 'done')], HelperSteps.sum(r)].filter(Boolean).join(' · '))), icon('down', 16)), body);
  const fill = async () => {
    if (d._filled) return; d._filled = true; const short = HelperSteps.kept(r); view.show({ ...short, kind: r.kind, report: String(m.content || '').replace(/^(?:Report|Answer) from [^\n]*\n\n/, '') }); body.append(view.el);
    if (!P.away) try { const x = await call('helperRun', { chatId: P.chatId, id: r.id }); if (d.isConnected) { if (x.task) view.el.before(h('div', { class: 'helptask' }, x.task)); view.show(x); } } catch {}
  };
  d.addEventListener('toggle', () => { d.open ? helpOpen.add(r.id) : helpOpen.delete(r.id); if (d.open) fill(); }); if (helpOpen.has(r.id)) { d.open = true; fill(); } return d;
}
// ---------------- a goal ----------------
const goalOpen = {}, progOpen = {}; // chatId -> whether its plan, its list of programs is unfolded
function drawGoal() {
  const at = $('#goalplace'), g = P.chat?.goal, id = P.chatId; if (!at || !P.chat || P.chat.id !== id) return; clear(at);
  if (P.chat.programs?.length && !P.away) at.append(Goals.programs(P.chat.programs, { open: !!progOpen[id], onOpen: (v) => { progOpen[id] = v; drawGoal(); }, stop: (p) => call('programStop', { chatId: id, n: p.n }), output: async (p) => Goals.printed(await call('programOutput', { chatId: id, n: p.n })) }));
  if (!g) return;
  at.prepend(Goals.plan(g, { open: !!goalOpen[id], onOpen: (v) => { goalOpen[id] = v; drawGoal(); }, folder: g.folder, names: g.allow.tools.length ? [`${g.allow.tools.length} connector${g.allow.tools.length === 1 ? '' : 's'}`] : [], off: !!P.away,
    hint: g.shellOff && g.state === 'working' ? 'Commands are off because it was set going from the phone. Continue it on your PC to allow them again.' : '',
    changed: !!g.changed && !P.away, changes: () => goalChanges(id),
    keepWay: async (better) => { const r = await call('routineKeep', { chatId: id, better: !!better }); P.chat.goal.kept = r; drawGoal(); toast(`Kept as the routine “${r.name}”. You find it under Automate, Goals.`); },
    learn: async (name) => { P.chat.goal = await call(name === 'keep' ? 'recipeKeep' : 'recipeDrop', { chatId: id }); drawGoal(); },
    act: async (name) => { if (name === 'stop' && !(await confirmBox('Stop this goal for good?', 'What it made stays. To go on later, pause it instead.', 'Stop it'))) return; await call({ pause: 'goalPause', resume: 'goalResume', stop: 'goalStop', more: 'goalMore' }[name], { chatId: id }); if (P.chatId === id) await openChat(id, true); } }));
}
const goalChanges = (chatId, busy = P.chat?.id === chatId && P.chat?.goal?.state === 'working') => Changes.open({ title: 'What this goal changed', list: () => call('goalChanges', { chatId }), show: (id) => call('goalChange', { chatId, id }), keep: (id, on) => call('goalChangeKeep', { chatId, id, on }), back: (id, force) => call('goalChangeBack', { chatId, id, force }), busy: busy ? 'It is still at work: pause it to take something back.' : '',
  all: async (left) => { if (!left.length) return toast('Everything here is kept.'); if (!(await confirmBox(`Undo the changes to ${left.length === 1 ? left[0].name : `these ${left.length} files`}?`, 'New files are removed, changed ones go back to how they were. What you kept stays.', 'Undo them'))) return; const r = await call('goalUndo', { chatId }); toast(`${r.restored} undone${r.skipped ? `, ${r.skipped} left alone (${r.why})` : ''}`, r.skipped ? 'err' : ''); } });
const aheadOf = (o, where) => (o.ahead ? { ahead: (r, key) => call('goalAhead', { key, text: r.text, model: r.model, ...where(r) }), aheadStop: (key) => call('goalAheadStop', { key }).catch(() => {}) } : {}); // what the model asks before it starts
async function newGoal(id, words) {
  const o = await call('goalOptions', { id }), msgId = crypto.randomUUID?.(), done = (text) => { if (P.draft[id]?.trim() === text || !P.draft[id]) { P.draft[id] = ''; const b = boxOf(id); if (b) { b.value = ''; b.dispatchEvent(new Event('input')); } } }; if (P.chatId !== id) return;
  Goals.start({ ...aheadOf(o, () => ({ chatId: id })), sites: o.sitesOff, text: words || P.draft[id] || '', ...(o.busy ? { lineFirst: true, line: async (r) => { const x = await call('goalNew', { ...r, folder: undefined, place: o.folder ? id : '', model: P.chat.auto ? 'auto' : P.chat.model, line: true }); done(r.text); toast(x.waiting ? 'It is in the line and begins in a chat of its own. You see it under Automate, Goals.' : 'It has begun in a chat of its own.'); } } : {}), folder: o.folder, tools: o.tools, noShell: o.noShell, match: (text) => call('recipeMatch', { text }), like: (text) => call('routineMatch', { text }), model: P.chat.auto ? 'Auto' : P.models.find((m) => m.name === P.chat.model)?.display, start: async (r) => { await call('goalStart', { chatId: id, msgId, text: r.text, minutes: r.minutes, allow: r.allow, recipes: r.recipes, points: r.points, answers: r.answers, routine: r.routine }); done(r.text); P.toEnd = true; await refresh(); } });
}
function renameChat(chat) {
  const input = h('input', { type: 'text', value: chat.title, maxlength: 120, dataset: { renameInput: '1' }, style: { width: '100%' } });
  const save = () => attempt(async () => { await call('chatRename', { id: chat.id, title: input.value }); if (P.chatId === chat.id) await openChat(chat.id, true); });
  modal({ title: 'Rename chat', body: input, buttons: [{ label: 'Cancel' }, { label: 'Save', primary: true, onclick: async () => { await save(); } }] });
  input.select();
}
function drawLive(stick = P.stuck || atBottom()) {
  const box = $('#live');
  if (!box || !P.chatId) return;
  const l = P.state.live[P.chatId];
  const asks = P.state.approvals.filter((a) => a.chatId === P.chatId);
  clear(box);
  if (l) put(box,
    ...l.notices.map((t) => h('div', { class: 'muted' }, t)),
    l.content ? h('div', { class: 'msg', html: md(l.content) }) : null,
    l.progress ? progressEl(l.progress) : null,
    asks.length || (l.progress && !l.status) || helpersOf(P.chatId).length ? null : h('div', { class: 'waiting' }, l.status || (l.content ? 'Writing…' : l.thinking ? 'Thinking…' : 'Waiting for the model…')));
  box.append(...asks.map((a) => askCard(a)));
  P.stuck = stick; if (stick) toBottom();
}

// a phone photo is several megabytes: make it small enough to send and for the model to read
async function smaller(f, max = 1280) {
  const img = await createImageBitmap(f);
  const k = Math.min(1, max / Math.max(img.width, img.height));
  const c = h('canvas', { width: Math.round(img.width * k), height: Math.round(img.height * k) });
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.85);
}
// A message goes out: it stands in the chat at once, and the box is free for the next one. If the PC refuses it, it comes back into the box
async function sendFrom(id) {
  const bag = bagOf(id), text = written(id), c = P.chat, was = { text, ...bag };
  if (going.has(id) || (!text.trim() && !bag.pics.length && !bag.docs.length)) return;
  const m = { id: newId(), at: Date.now(), chatId: id, fresh: c.fresh, text, images: bag.pics.map((u) => u.split(',')[1]), fileIds: bag.docs.map((d) => d.fileId), files: bag.docs.map((d) => d.name), model: c.fresh ? P.models[0]?.name : c.auto ? 'auto' : c.model };
  hush(); going.set(id, m); boxOf(id).value = P.draft[id] = ''; bag.pics = []; bag.docs = []; drawBag();
  const row = goingRow(m), btn = $('#foot [data-send]'); btn.disabled = true; $('#live').before(row); P.stuck = true; toBottom();
  let went;
  try { went = await sendOrHold(m); }
  catch (e) { going.delete(id); $(`[data-going="${m.id}"]`)?.remove(); giveBack(id, was); const b = P.chatId === id && $('#foot [data-send]'); if (b) b.disabled = false; throw e; }
  going.delete(id); P.draft[id] = P.draft[id] || ''; // kept from now on without the words that went
  if (went) await askState();
  if (P.chatId === id) await openChat(id, false, '');
}
// Dictate: the phone's own speech recognition types into the box; nothing is sent until you press Send. It goes on when the chat is drawn again, and its words stay with that chat
let ear = null; // { id, rec } while it listens
const drawMic = () => { const b = $('#foot [data-mic]'), on = !!ear && ear.id === P.chatId; if (b) { b.classList.toggle('listening', on); b.textContent = on ? '⏹' : '🎤'; } };
const endEar = () => { try { ear?.rec.stop(); } catch {} }; // what was said last still arrives
const hush = () => { const was = ear; ear = null; if (was) { was.over = true; try { was.rec.abort(); } catch {} } drawMic(); };
function dictate(id) {
  if (ear?.id === id) return endEar();
  hush();
  const rec = new (SRec())(), me = ear = { id, rec }, end = () => { if (ear === me) ear = null; drawMic(); };
  let base = written(id).replace(/\s*$/, ' ').trimStart();
  rec.lang = navigator.language || 'en-US'; rec.interimResults = true; rec.continuous = false;
  rec.onresult = (e) => {
    if (me.over) return;
    let said = ''; for (const r of e.results) said += r[0].transcript;
    const box = boxOf(id); P.draft[id] = base + said; if (box) box.value = P.draft[id];
    if (e.results[e.results.length - 1].isFinal) base = P.draft[id].replace(/\s*$/, ' ');
  };
  rec.onerror = (e) => { if (e.error === 'not-allowed' || e.error === 'service-not-allowed') toast('The microphone is blocked for this page. In Chrome’s menu choose Settings → Site settings → Microphone to allow it.', 'err'); else if (e.error !== 'no-speech' && e.error !== 'aborted') toast('Dictation stopped: ' + e.error, 'err'); };
  rec.onend = end;
  drawMic(); try { rec.start(); } catch { end(); }
}
const CHIPS = ['Shorter', 'More detail', 'Summarize in 3 bullets', 'Run it again with fresh results'];
const refused = {}; // chatId -> the words for which a goal was not wanted
function composer(running) {
  const id = P.chatId, bag = bagOf(id), off = !!(P.away || P.chat?.fresh);
  const say = h('textarea', { id: 'say', rows: 2, placeholder: 'Message your model…', value: P.draft[id] || '', dataset: { chat: id } });
  say.addEventListener('input', () => { P.draft[id] = say.value; clearTimeout(offerT); offerT = setTimeout(offer, 450); });
  const offerLine = h('div'); let offerT = 0; // a message that asks for a whole job: a line above the box offers to work on it as a goal
  const offer = () => {
    const c = P.chat, text = say.value.trim(), m = P.models.find((x) => x.name === c?.model); if (P.chatId !== id || !c) return; if (!text) delete refused[id];
    clear(offerLine); if (off || running || !P.state.offer || ['working', 'waiting', 'paused'].includes(c.goal?.state) || m?.tools === false || refused[id] && text.startsWith(refused[id]) || !Bigjob.big(text)) return;
    offerLine.append(Bigjob.line({ yes: () => attempt(() => newGoal(id)), no: () => { refused[id] = say.value.trim().slice(0, 25); offer(); } }));
  };
  setTimeout(offer, 0);
  const thumbs = h('div', { class: 'thumbs' });
  const sees = () => { if (P.chat?.auto) return P.models.some((x) => x.vision); const m = P.models.find((x) => x.name === P.chat?.model); return m ? m.vision : true; }; // unknown counts as yes
  const note = h('div', { class: 'muted' });
  const showThumbs = () => {
    clear(thumbs).append(...bag.pics.map((url, i) => h('img', { src: url, title: 'Tap to remove', onclick: () => { bag.pics.splice(i, 1); showThumbs(); } })));
    clear(note); if (bag.pics.length && !sees()) note.append('This model can’t see pictures, so it will only get your words. Pick a model marked vision (More, then Models), or start a new chat with one.');
  };
  const take = (input) => attempt(async () => {
    const files = [...input.files]; input.value = ''; let full = false;
    if (!P.models.length) await loadModels();
    try { for (const f of files) { const url = bag.pics.length < 4 && (await smaller(f)); if (url && bag.pics.length < 4) bag.pics.push(url); else full = true; } }
    finally { if (P.chatId === id) drawBag(); }
    if (full) toast('Up to 4 photos in one message.');
  });
  const camera = h('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true, onchange: () => take(camera) });
  const pick = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true, onchange: () => take(pick) });
  const docsRow = h('div', { class: 'row', style: { flexWrap: 'wrap' } });
  const showDocs = () => clear(docsRow).append(...bag.docs.map((d, i) => h('button', { class: 'btn sm', dataset: { doc: d.fileId }, title: 'Tap to remove', onclick: () => { bag.docs.splice(i, 1); showDocs(); } }, '📄 ' + d.name + ' ✕')));
  const docPick = h('input', { type: 'file', accept: '.txt,.md,.csv,.json,.log,.pdf,.docx,.xlsx,.pptx,.html,.htm,.xml,.yml,.yaml,.py,.js,.ts,.rtf', hidden: true, onchange: () => attempt(async () => {
    const f = docPick.files[0]; docPick.value = '';
    if (!f) return;
    if (bag.docs.length >= 4) throw new Error('Up to 4 files in one message.');
    toast('Sending ' + f.name + '…');
    const r = await upload(f, () => {}, 'sendFile', 'file');
    bag.docs.push({ fileId: r.fileId, name: r.name }); if (P.chatId === id) drawBag();
    toast(f.name + (P.chatId === id ? ' is on your PC and will go with your message.' : ' is on your PC. It waits in the chat you chose it for.'));
  }) });
  const chips = !P.chat?.taskId || running || off ? null : h('div', { class: 'row', style: { flexWrap: 'wrap' }, dataset: { continueChips: '1' } }, h('span', { class: 'muted' }, 'Continue:'),
    ...CHIPS.map((t) => h('button', { class: 'btn sm', dataset: { chip: t }, onclick: () => { const own = say.value.trim(); say.value = P.draft[id] = own && !CHIPS.includes(own) ? t + '\n' + own : t; say.focus(); } }, t)));
  const photoMenu = h('div', { class: 'row' });
  const main = running
    ? h('button', { class: 'btn danger', onclick: () => attempt(() => call('stop', { chatId: id })) }, 'Stop')
    : h('button', { class: 'btn primary', dataset: { send: '1' }, disabled: going.has(id), onclick: () => attempt(() => sendFrom(id)) }, P.away ? 'Send later' : 'Send');
  const panel = h('div', { class: 'stack' });
  const create = h('button', { class: 'btn', title: 'Make a picture or video', dataset: { create: '1' }, onclick: () => phoneCreate(id, say.value.trim()) }, '🎨');
  const tools = h('button', { class: 'btn', 'aria-label': 'Connectors for this chat', title: 'Choose which connectors this chat can use', onclick: () => attempt(async () => {
    if (panel.children.length) return clear(panel);
    const list = await call('chatTools', { id });
    put(clear(panel), h('div', { class: 'muted' }, list.length ? 'Connectors this chat can use' : 'No connectors are switched on. See Automate, then Tools.'),
      ...list.map((c) => { const b = h('button', { class: 'btn sm' + (c.on ? ' primary' : ''), onclick: () => attempt(async () => { c.on = !c.on; await call('setChatTool', { chatId: id, id: c.id, on: c.on }); b.className = 'btn sm' + (c.on ? ' primary' : ''); b.textContent = c.on ? 'On' : 'Off'; }) }, c.on ? 'On' : 'Off'); return h('div', { class: 'row' }, h('span', { class: 'grow one' }, `${c.icon || ''} ${c.name}`), b); }));
  }) }, '🔌');
  const mic = !SRec() ? null : h('button', { class: 'btn', dataset: { mic: '1' }, title: 'Dictate', onclick: () => dictate(id) }, '🎤');
  clear($('#foot')).append(panel, ...(chips ? [chips] : []), offerLine, photoMenu, docsRow, thumbs, note, h('div', { class: 'row' }, h('button', { class: 'btn', title: 'Add a photo', onclick: () => { if (photoMenu.children.length) return clear(photoMenu); put(photoMenu, h('button', { class: 'btn sm', onclick: () => { clear(photoMenu); camera.click(); } }, '📷 Take a photo'), h('button', { class: 'btn sm', onclick: () => { clear(photoMenu); pick.click(); } }, '🖼 Choose photos'), P.away ? null : h('button', { class: 'btn sm', dataset: { sendfile: '1' }, onclick: () => { clear(photoMenu); docPick.click(); } }, '📄 Send a file')); } }, '+'), ...(off ? [] : [create, tools]), ...(mic ? [mic] : []), ...(running || off ? [] : [talkButton(id)]), main), h('div', { style: { marginTop: '8px' } }, say), pick, camera, docPick);
  drawBag = () => { showThumbs(); showDocs(); }; drawBag(); drawMic();
}

// ---------------- post queue ----------------
const NAMES = { youtube: 'YouTube', tiktok: 'TikTok', facebook: 'Facebook', instagram: 'Instagram' };
const CHECKS = { pending: ['Will be checked shortly', ''], recheck: ['Will be checked again shortly', ''], processing: ['Still processing there', ''], ok: ['Confirmed on the account', 'ok'], missing: ['Not found on the account', 'err'], problem: ['Rejected', 'err'], slow: ['Still processing after a long time', 'warn'], unknown: ['Could not confirm', 'warn'] };
const STATUS = { waiting: ['Waiting', ''], posting: ['Uploading', 'warn'], posted: ['Posted', 'ok'], failed: ['Failed', 'err'], missed: ['Missed', 'warn'], unknown: ['Check account', 'warn'] };
async function showStats(it, i, t) {
  const body = h('div', { class: 'stack', dataset: { statsBody: '1' } }, h('div', { class: 'muted' }, 'Asking YouTube…'));
  modal({ title: `${NAMES[t.platform]} · ${t.label}`, body, buttons: [{ label: 'Close', onclick: () => {} }] });
  let r; try { r = await call('postStats', { id: it.id, index: i }); } catch (e) { r = { ok: false, reason: e.message }; }
  clear(body);
  if (!r.ok) return body.append(h('div', { class: 'muted' }, r.reason));
  const days = r.t ? Math.max(0, Math.floor((Date.now() - r.t) / 86400000)) : null;
  const line = (k, v) => v == null ? null : h('div', { class: 'row' }, h('span', { class: 'muted grow' }, k), h('b', {}, Number(v).toLocaleString()));
  put(body, h('div', {}, r.title || it.name), h('div', { class: 'muted' }, days == null ? '' : days === 0 ? 'Posted today' : `Posted ${days} day${days === 1 ? '' : 's'} ago`),
    line('Views', r.views), line('Likes', r.likes), line('Comments', r.comments),
    r.usual != null ? h('div', { class: 'muted' }, r.views >= r.usual * 1.2 ? `Above your usual (about ${r.usual.toLocaleString()} views).` : r.views <= r.usual * 0.8 ? `Below your usual (about ${r.usual.toLocaleString()} views). It may still be picking up.` : `About your usual (${r.usual.toLocaleString()} views).`) : h('div', { class: 'muted' }, 'Not enough older videos to compare with.'));
}
async function viewQueue() {
  const was = P.editing, q = await attempt(() => call('queue'));
  if (!q || P.tab !== 'queue' || (P.editing && !was)) return; // a new post was begun meanwhile
  P.editing = false;
  const main = frame('Post queue', { action: q.accounts.length ? h('button', { class: 'btn primary sm', onclick: () => newPost(q.accounts) }, 'New post') : null });
  put(main, q.accounts.length || q.items.length ? h('div', { class: 'card' + (q.paused ? ' ask' : '') }, h('div', { class: 'row' }, h('b', { class: 'grow' }, q.paused ? 'Posting is paused' : 'Posting is on'),
      h('button', { class: 'btn sm' + (q.paused ? ' primary' : ''), onclick: () => attempt(async () => { await call('setPause', { queue: !q.paused }); await viewQueue(); }) }, q.paused ? 'Resume posting' : 'Pause posting'),
      q.paused ? null : h('button', { class: 'btn sm', dataset: { pausefor: '1' }, onclick: () => attempt(async () => { const r = await call('pauseFor', { minutes: 60 }); toast(`Posting and tasks are paused until ${clockOf(r.until)}.`); await viewQueue(); }) }, 'Pause for an hour')),
    h('div', { class: 'muted' }, q.paused ? (q.until ? `Resumes by itself at ${clockOf(q.until)}. ` : '') + 'Nothing goes out until you resume. A post that came due meanwhile goes out when you resume, unless it is then more than an hour late. Then it is held for you. “Post now” on one video still works.' : 'Waiting posts go out at their time. Pause holds them all without removing any.')) : null);
  const failedN = q.items.filter((it) => it.targets.some((t) => t.status === 'failed')).length;
  if (failedN) main.append(h('div', { class: 'card ask' }, h('div', { class: 'row' }, h('b', { class: 'grow' }, `${failedN} post${failedN === 1 ? '' : 's'} failed`),
    h('button', { class: 'btn sm primary', dataset: { retryfailed: '1' }, onclick: () => attempt(async () => {
      if (!(await confirmBox('Retry every failed post?', `${failedN} post${failedN === 1 ? '' : 's'} with a failed account will be uploaded again now. A post that also has something waiting, or that may already be up, is left alone.`, 'Retry failed', false))) return;
      const r = await call('queueRetryFailed'); toast(r.retried ? `Retrying ${r.retried} post${r.retried === 1 ? '' : 's'}.` + (r.skipped ? ` ${r.skipped} left for you to look at.` : '') : `Nothing was retried. ${r.skipped} need a look first.`); await viewQueue();
    }) }, 'Retry failed'))));
  if (q.drafts?.length) main.append(h('h3', {}, 'Waiting for your OK'), h('div', { class: 'muted' }, 'Clips that were made for you. Nothing is posted until you set up a post and approve it.'),
    clipsWaiting(q.drafts, clipIO, { setUp: (d) => (q.accounts.length ? newPost(q.accounts, { ...d, waits: true }) : toast('Connect social accounts on your PC first.', 'err')), drop: (d) => attempt(async () => { await call('queueDropDraft', { id: d.id }); toast('Taken off this list. The clip stays in your Gallery.'); await viewQueue(); }) }));
  if (!q.accounts.length) main.append(h('div', { class: 'muted' }, 'Connect social accounts on your PC first.'));
  if (!q.items.length) main.append(h('div', { class: 'muted' }, 'Nothing in the queue.'));
  for (const it of q.items) {
    const act = (name, ask) => attempt(async () => { if (ask && !(await confirmBox(ask[0], ask[1], ask[2], false))) return; await call(name, { id: it.id }); await viewQueue(); });
    const again = it.targets.some((t) => t.status !== 'posted');
    const busy = it.targets.some((t) => t.status === 'posting');
    main.append(h('div', { class: 'card', dataset: { post: it.id } },
      h('b', {}, it.name), h('div', { class: 'muted' }, when(it.when)),
      ...it.targets.map((t) => h('div', {}, h('div', { class: 'row' }, h('span', { class: 'grow one' }, `${NAMES[t.platform]} · ${t.label}`), h('span', { class: 'pill ' + STATUS[t.status][1] }, STATUS[t.status][0])), t.result && t.status !== 'posted' ? h('div', { class: 'muted' }, t.result) : null, t.status === 'posted' && t.check && CHECKS[t.check.state] ? h('div', { class: 'row', dataset: { check: t.check.state } }, h('span', { class: 'pill ' + CHECKS[t.check.state][1] }, CHECKS[t.check.state][0]), t.check.note ? h('span', { class: 'muted' }, t.check.note) : null) : null)),
      busy ? null : h('div', { class: 'row', style: { marginTop: '8px' } },
        again ? h('button', { class: 'btn sm', onclick: () => act('queueRun', ['Post now?', `Upload “${it.name}” to every account on it that has not had it yet.`, 'Post now']) }, 'Post now') : null,
        ...it.targets.map((t, i) => t.stats ? h('button', { class: 'btn sm', dataset: { stats: String(i) }, onclick: () => showStats(it, i, t) }, `How did ${NAMES[t.platform]} · ${t.label} do?`) : null),
        it.targets.some((t) => t.status === 'posted' && t.check) ? h('button', { class: 'btn sm', onclick: () => act('queueCheck') }, 'Check again') : null,
        h('button', { class: 'btn sm danger', onclick: () => act('queueRemove', ['Remove from the queue?', 'Anything already posted stays posted.', 'Remove']) }, 'Remove'))));
  }
  if (P.focusPost) { // coming from an alert: show that post
    const el = main.querySelector(`[data-post="${String(P.focusPost).replace(/[^\w-]/g, '')}"]`); P.focusPost = '';
    if (el) { el.classList.add('flash'); el.scrollIntoView({ block: 'center' }); } else toast('That post is no longer in the queue.');
  }
}

function upload(f, onProgress, route = 'upload', what = 'video') {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest(); // fetch cannot report how much has been sent
    x.open('POST', '/api/' + route + '?name=' + encodeURIComponent(f.name));
    x.setRequestHeader('authorization', 'Bearer ' + P.token);
    x.setRequestHeader('content-type', 'application/octet-stream');
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100)); };
    x.onload = () => { let j = {}; try { j = JSON.parse(x.responseText); } catch {} x.status === 200 ? resolve(j) : reject(new Error(j.error || `The ${what} did not arrive.`)); };
    x.onerror = () => reject(new Error(`The connection dropped while sending the ${what}.`));
    x.send(f);
  });
}
const choice = (options, value) => h('select', {}, options.map(([v, label]) => h('option', { value: v, selected: v === value }, label)));
// was: what the fields start with, when the post begins with a finished clip
function fieldsOf(a, was = {}) {
  const title = h('input', { type: 'text', value: was.name || '', placeholder: a.platform === 'instagram' ? 'Caption' : a.platform === 'tiktok' ? 'Caption' : 'Title' });
  const desc = h('textarea', { rows: 3, placeholder: 'Description' });
  let extra = [], read;
  if (a.platform === 'youtube') {
    const privacy = choice([['private', 'Private'], ['unlisted', 'Unlisted'], ['public', 'Public']], was.privacy || 'private');
    const kids = choice([['', 'Made for kids? Choose…'], ['no', 'No, not made for kids'], ['yes', 'Yes, made for kids']], was.made_for_kids === true ? 'yes' : was.made_for_kids === false ? 'no' : '');
    extra = [desc, privacy, kids];
    read = () => ({ title: title.value, description: desc.value, privacy: privacy.value, made_for_kids: kids.value ? kids.value === 'yes' : undefined });
  } else if (a.platform === 'tiktok') {
    const privacy = choice([['SELF_ONLY', 'Only me'], ['MUTUAL_FOLLOW_FRIENDS', 'Friends'], ['FOLLOWER_OF_CREATOR', 'Followers'], ['PUBLIC_TO_EVERYONE', 'Everyone']], was.privacy || 'SELF_ONLY');
    extra = [privacy]; read = () => ({ title: title.value, privacy: privacy.value });
  } else if (a.platform === 'facebook') {
    const vis = choice([['draft', 'Save as draft'], ['public', 'Public']], was.visibility || 'draft');
    extra = [desc, vis]; read = () => ({ title: title.value, description: desc.value, visibility: vis.value });
  } else read = () => ({ caption: title.value });
  const box = h('div', { class: 'stack', style: { display: 'none', marginTop: '8px' } }, title, ...extra, a.platform === 'instagram' ? h('div', { class: 'muted' }, 'Instagram Reels are always public.') : null);
  return { box, title, desc, read };
}
// clip: a video already in the PC's Gallery. waits: a finished clip, filled in like the last post and a day later
async function newPost(accounts, clip) {
  const last = clip?.waits ? P.lastPost : null;
  P.editing = true;
  if (!P.models.length) await loadModels(); if (P.tab !== 'queue') return;
  const main = frame('New post', { back: viewQueue });
  let uploadId = '', name = '', made = '';
  const note = h('div', { class: 'muted' }, 'Choose a video from your phone.');
  if (clip?.upload) { uploadId = clip.upload; name = clip.name; note.textContent = `${clip.name} is on your PC.`; }
  else if (clip) { made = clip.file; name = clip.name; note.textContent = `“${clip.name}” from your Gallery. Choose another above if you want.`; note.dataset.fromGallery = '1'; }
  const pick = h('input', { type: 'file', accept: 'video/*', onchange: () => attempt(async () => {
    const f = pick.files[0];
    if (!f) return;
    uploadId = ''; send.disabled = true;
    try { uploadId = (await upload(f, (n) => { note.textContent = `Sending to your PC… ${n}%`; })).uploadId; made = ''; name = f.name; note.textContent = `${f.name} is on your PC.`; }
    catch (e) { note.textContent = 'The video was not sent.'; throw e; }
    finally { send.disabled = false; }
  }) });
  const rows = accounts.map((a) => {
    const was = last?.sel[a.id], f = fieldsOf(a, clip?.waits ? { ...was, name: clip.name, ...(clip.from === last?.from ? {} : { made_for_kids: undefined }) } : {});
    const on = h('input', { type: 'checkbox', checked: !!was, onchange: () => { f.box.style.display = on.checked ? '' : 'none'; } }); if (was) f.box.style.display = '';
    return { a, on, ...f, el: h('div', { class: 'card' }, h('label', { class: 'row' }, on, h('span', {}, `${NAMES[a.platform]} · ${a.label}`)), f.box) };
  });
  const about = h('textarea', { rows: 3, value: clip?.waits ? [clip.name, clip.about].filter(Boolean).join('\n') : '', placeholder: 'What happens in the video? The model writes from this.' });
  const model = choice(P.models.map((m) => [m.name, m.display]), P.models.find((m) => m.loaded)?.name || P.models[0]?.name);
  const draft = h('button', { class: 'btn', onclick: () => attempt(async () => {
    const chosen = rows.filter((r) => r.on.checked);
    if (!chosen.length) throw new Error('Tick the accounts first.');
    draft.disabled = true; draft.textContent = 'Writing… this can take a few minutes';
    try {
      const out = await call('queueDraft', { model: model.value, about: about.value, targets: chosen.map((r) => r.a) });
      chosen.forEach((r, i) => { r.title.value = ['youtube', 'facebook'].includes(r.a.platform) ? out[i].title : out[i].caption; r.desc.value = out[i].caption; });
    } finally { draft.disabled = false; draft.textContent = 'Draft captions'; }
  }) }, 'Draft captions');
  const time = h('input', { type: 'datetime-local', value: last && last.when + 86400000 > Date.now() ? dtLocal(last.when + 86400000) : '' });
  const bestBtn = !accounts.some((a) => a.platform === 'youtube') ? null : h('button', { class: 'btn sm', dataset: { besttimes: '1' }, onclick: () => attempt(async () => {
    const ticked = rows.filter((r) => r.on.checked && r.a.platform === 'youtube'), yts = (ticked.length ? ticked : rows.filter((r) => r.a.platform === 'youtube')).map((r) => r.a);
    const body = h('div', { class: 'stack', dataset: { bestBody: '1' } }, h('div', { class: 'muted' }, 'Looking at your recent videos…'));
    const m = modal({ title: 'Best times to post', body, buttons: [{ label: 'Close' }] });
    clear(body);
    for (const a of yts) {
      const box = h('div', { class: 'stack' }, h('b', {}, `YouTube · ${a.label}`), h('div', { class: 'muted' }, 'Reading…')); body.append(box);
      let r; try { r = await call('bestTimes', { accountId: a.id }); } catch (e) { r = { ok: false, reason: e.message }; }
      clear(box).append(h('b', {}, `YouTube · ${a.label}`));
      if (!r.ok) { box.append(h('div', { class: 'muted' }, r.reason)); continue; }
      if (!r.slots.length) box.append(h('div', { class: 'muted' }, r.note));
      for (const s of r.slots) box.append(h('button', { class: 'btn', dataset: { slot: String(s.at) }, onclick: () => { time.value = dtLocal(s.at); m.close(); } },
        `${s.dayName} ${s.part}, about ${new Date(2000, 0, 1, s.hour).toLocaleTimeString([], { hour: 'numeric' })} · about ${s.score}× the usual views (${s.n} videos) · next: ${when(s.at)}`));
      box.append(h('div', { class: 'muted' }, `Based on your last ${r.used} videos. A hint, not a promise.`));
    }
  }) }, 'Suggest a time');
  const send = h('button', { class: 'btn primary wide', onclick: () => attempt(async () => {
    if (!uploadId && !made) throw new Error('Choose a video first.');
    const chosen = rows.filter((r) => r.on.checked);
    if (!chosen.length) throw new Error('Tick at least one account.');
    const at = time.value ? new Date(time.value).getTime() : Date.now();
    const list = chosen.map((r) => `${NAMES[r.a.platform]} · ${r.a.label}`).join(', ');
    if (!(await confirmBox(time.value ? 'Approve and queue?' : 'Post now?', `“${name}” will be uploaded to ${list}${time.value ? ' on ' + when(at) : ' right away'}.`, 'Approve', false))) return;
    const targets = chosen.map((r) => ({ accountId: r.a.id, fields: r.read() }));
    await call('queueAdd', { uploadId, file: made, when: at, targets });
    P.lastPost = { when: at, from: clip?.from || '', sel: Object.fromEntries(targets.map((t) => [t.accountId, (({ privacy, visibility, made_for_kids }) => ({ privacy, visibility, made_for_kids }))(t.fields)])) };
    viewQueue();
  }) }, 'Review and post');
  main.append(h('div', { class: 'stack' }, pick, note, ...rows.map((r) => r.el), about, model, draft, h('div', { class: 'muted' }, 'When (leave empty to post now)'), time, bestBtn, send));
}

// ---------------- all goals ----------------
let goalsT = 0;
const goalsSoon = () => { if (!goalsT) goalsT = setTimeout(() => { goalsT = 0; if (P.tab === 'goals' && !P.chatId) drawGoals(); }, 400); };
const boardIo = { list: async (name, l) => {
    if (name === 'look') return void Goalboard.listRows(await call('listGet', { id: l.id }), (id) => openChat(id));
    if (name === 'stop' && !(await confirmBox('Stop this list?', 'What is done stays. To go on later, pause it instead.', 'Stop it'))) return; if (name === 'remove' && !(await confirmBox('Delete this list?', 'The chats of its items are deleted with it. The table and the files stay on your PC.', 'Delete'))) return;
    await (name === 'remove' ? call('listRemove', { id: l.id }) : call('listAct', { id: l.id, what: name })); await drawGoals(); },
  routine: async (name, id) => { if (name === 'run') return goalAnywhere(await call('routineGet', { id })); if (!(await confirmBox('Delete this routine?', 'What it made before stays.', 'Delete'))) return; await call('routineRemove', { id }); await drawGoals(); }, open: (id) => openChat(id), model: (n) => P.models?.find((m) => m.name === n)?.display || (n === 'auto' ? 'Auto' : String(n || '').split('::').pop()), hold: async (on) => { await call('lineHold', { on }); await drawGoals(); }, changes: (g) => goalChanges(g.id, g.state === 'working'),
  act: async (name, id) => { if (name === 'stop' && !(await confirmBox('Stop this goal for good?', 'What it made stays. To go on later, pause it instead.', 'Stop it'))) return; await call({ pause: 'goalPause', resume: 'goalResume', stop: 'goalStop' }[name], { chatId: id }); await drawGoals(); },
  line: async (name, id, more) => { if (name === 'remove' && !(await confirmBox('Take this goal out of the line?', 'Its words are gone then.', 'Remove'))) return; await call({ remove: 'lineRemove', move: 'lineMove', now: 'lineNow' }[name], { id, ...more }); await drawGoals(); } };
async function drawGoals() {
  const box = $('[data-goal-board]'); if (!box) return; const d = await attempt(() => call('goals')); if (!d || !box.isConnected) return;
  clear(box).append(Goalboard.any(d) ? Goalboard.view(d, boardIo) : h('div', { class: 'muted' }, 'No goals yet. Hand over a whole job: the model makes a plan, does one step after the other and checks each one.'));
}
async function viewGoals() {
  const main = frame('Goals', { action: h('button', { class: 'btn sm primary', dataset: { newGoal: '1' }, onclick: () => attempt(() => goalAnywhere()) }, 'New goal') }); main.append(h('div', { dataset: { goalBoard: '1' } })); if (!P.models?.length) P.models = await attempt(() => call('models')) || []; await drawGoals();
}
async function goalAnywhere(way) { // way: a routine it is to follow
  const [o, d] = await Promise.all([call('goalPlaces'), call('goals')]); if (!P.models?.length) P.models = await call('models'); const begin = (line) => async (r) => { const x = await call('goalNew', { text: r.text, minutes: r.minutes, allow: r.allow, place: r.folder, model: r.model, recipes: r.recipes, points: r.points, answers: r.answers, routine: r.routine, line }); if (line) { toast(x.waiting ? 'It is in the line. It begins when no other goal is at work.' : 'It has begun, as no other goal is at work.'); await drawGoals(); } else await openChat(x.chatId); };
  Goals.start({ ...aheadOf(o, (r) => ({ place: r.folder })), sites: o.sitesOff, ...(way ? { routine: way, allow: way.allow, time: way.minutes } : { like: (text) => call('routineMatch', { text }) }), text: way?.text || '', folder: way?.folder ? 'routine:' + way.id : '', folders: way?.folder ? [{ id: 'routine:' + way.id, name: way.folder }, ...o.folders] : o.folders, tools: o.tools, noShell: o.noShell, match: (text) => call('recipeMatch', { text }), models: [{ name: 'auto', display: 'Auto' }, ...P.models.filter((m) => m.tools !== false)], model: way && P.models.some((m) => m.name === way.model) ? way.model : o.model, start: begin(false), line: begin(true), lineFirst: d.working || d.line.some((j) => j.from === 'line') });
}

// ---------------- tasks and models ----------------
async function viewTasks() {
  const t = await attempt(() => call('tasks'));
  if (!t || P.tab !== 'tasks') return;
  const main = frame('Tasks');
  put(main, t.schedules.length || t.watched?.length ? h('div', { class: 'card' + (t.paused ? ' ask' : '') }, h('div', { class: 'row' }, h('b', { class: 'grow' }, t.paused ? 'Tasks are paused' : 'Tasks are on'),
      h('button', { class: 'btn sm' + (t.paused ? ' primary' : ''), onclick: () => attempt(async () => { await call('setPause', { tasks: !t.paused }); await viewTasks(); }) }, t.paused ? 'Resume tasks' : 'Pause all tasks')),
    h('div', { class: 'muted' }, t.paused ? 'None will start until you resume. What came due or arrived meanwhile starts when you resume. “Run now” still works.' : 'Pause holds every schedule without changing any.')) : null);
  if (!t.schedules.length) main.append(h('div', { class: 'muted' }, 'No scheduled tasks. Make them on your PC.'));
  main.append(...t.schedules.map((s) => h('div', { class: 'card' },
    h('b', {}, s.name), h('div', { class: 'muted' }, s.enabled ? s.describe : s.finished ? 'Finished' : 'Switched off', s.goal ? ` · goal${{ working: ', at work now', queued: ', waits for its turn', waiting: ', needs you', paused: ', paused', done: ', last one done' }[s.goal] || ''}` : ''),
    h('div', { class: 'row', style: { marginTop: '8px' } },
      h('button', { class: 'btn sm primary', onclick: () => attempt(async () => { await call('runTask', { id: s.id }); toast('Started. It will appear in Chats.'); }) }, 'Run now'),
      h('button', { class: 'btn sm', onclick: () => attempt(async () => { await call('toggleTask', { id: s.id, enabled: !s.enabled }); await viewTasks(); }) }, s.enabled ? 'Switch off' : 'Switch on')))));
  if (t.watched?.length) main.append(h('h3', {}, 'Watched folders'), ...t.watched.map((r) => h('div', { class: 'card', dataset: { watched: r.id } }, h('div', { class: 'row' }, h('div', { class: 'grow' }, h('b', {}, r.name), h('div', { class: 'muted' }, r.on ? `${t.paused ? 'New files wait until you resume' : 'A new file starts this goal'}${r.waiting ? ` · ${r.waiting} waiting` : ''}` : 'Switched off')),
    h('button', { class: 'btn sm', onclick: () => attempt(async () => { await call('toggleWatched', { id: r.id, on: !r.on }); await viewTasks(); }) }, r.on ? 'Switch off' : 'Switch on')))));
  if (t.digest.length) main.append(h('h3', {}, 'Recent results'), ...t.digest.map((d) => h('button', { class: 'card tap', onclick: () => d.chatId && openChat(d.chatId) },
    h('div', { class: 'row' }, h('b', { class: 'grow one' }, d.name), h('span', { class: 'muted' }, ago(d.ts))), h('div', { class: d.error ? 'err' : 'muted' }, d.error || String(d.snippet || '').replace(/\*\*|__|`/g, '')))));
}
// connectors, skills and plugins: switch on and off. Adding, editing and signing in happen on the PC.
const STATE = { connected: ['Ready', 'ok'], connecting: ['Starting', 'warn'], error: ['Problem', 'err'], idle: ['', ''] };
// what the models did on the PC, flagged ones first
// what a job printed, last part first
async function phoneOutput(id) {
  const o = await attempt(() => call('jobOutput', { id })); if (!o) return;
  const back = h('div', { dataset: { phoneOut: '1' }, style: { position: 'fixed', inset: 0, background: 'var(--bg, #111)', zIndex: 50, display: 'flex', flexDirection: 'column', padding: '12px', gap: '8px' } },
    h('div', { class: 'row' }, h('b', { class: 'grow one' }, o.title), h('button', { class: 'btn sm', onclick: () => back.remove() }, 'Close')),
    h('pre', { style: { flex: 1, overflow: 'auto', fontSize: '11px', whiteSpace: 'pre-wrap', wordBreak: 'break-all', margin: 0 } }, o.text || '(nothing printed)'));
  document.body.append(back);
  back.querySelector('pre').scrollTop = 1e9;
}

// the files a finished job made: keep or discard each (discard goes to the PC's Recycle Bin)
async function phoneReview(id) {
  const back = h('div', { dataset: { phoneReview: '1' }, style: { position: 'fixed', inset: 0, background: 'var(--bg, #111)', zIndex: 50, display: 'flex', flexDirection: 'column', padding: '12px', gap: '8px' } });
  const list = h('div', { class: 'stack', style: { flex: 1, overflow: 'auto' } });
  const draw = async () => {
    const r = await attempt(() => call('reviewGet', { id })); if (!r) return back.remove();
    clear(list);
    list.append(h('div', { class: 'muted', dataset: { reviewSummary: '1' } }, r.files.length ? `${r.files.length} file(s). ${r.undecided} not decided yet.` : 'Nothing new to look at.'));
    for (const f of r.files) {
      const decide = (verdict) => attempt(async () => { await call('reviewDecide', { id, file: f.file, verdict }); await draw(); });
      list.append(h('div', { class: 'card stack', dataset: { reviewFile: f.name, verdict: f.verdict }, style: { opacity: f.verdict === 'discard' ? 0.55 : 1 } },
        f.thumb ? h('img', { src: f.thumb, style: { width: '100%', borderRadius: '6px' } }) : null,
        h('div', { class: 'row' }, h('span', { class: 'grow one' }, f.name), h('span', { class: 'muted' }, f.gone ? 'discarded' : f.verdict === 'keep' ? 'kept' : f.kind)),
        f.gone ? null : h('div', { class: 'row' },
          f.verdict !== 'keep' ? h('button', { class: 'btn sm', dataset: { rvKeep: f.name }, onclick: () => decide('keep') }, 'Keep') : null,
          f.verdict !== 'discard' ? h('button', { class: 'btn sm danger', dataset: { rvDiscard: f.name }, onclick: async () => { if (await confirmBox('Discard this file?', f.name + ' moves to the PC’s Recycle Bin.', 'Discard', true)) decide('discard'); } }, 'Discard') : null,
          f.verdict ? h('button', { class: 'btn sm ghost', onclick: () => decide('clear') }, 'Undo') : null)));
    }
  };
  back.append(h('div', { class: 'row' }, h('b', { class: 'grow one' }, 'Review outputs'), h('button', { class: 'btn sm', onclick: () => back.remove() }, 'Close')), list);
  document.body.append(back); await draw();
}

// look through chats, tool results, the audit log and GPU jobs
async function phoneSearch(main) {
  const input = h('input', { placeholder: 'Search everything on the PC', value: P.q || '', dataset: { phoneSearch: '1' }, style: { width: '100%' } }), out = h('div', { class: 'stack' });
  main.append(input, out);
  let t = 0;
  const run = async () => {
    P.q = input.value.trim(); clear(out);
    if (P.q.length < 2) return;
    const r = await attempt(() => call('searchAll', { q: P.q })); if (!r || P.q !== input.value.trim()) return;
    const rows = [...r.chats.map((x) => ['Chat', x]), ...r.tools.map((x) => ['Tool result', x]), ...r.audit.map((x) => ['Audit', x]), ...r.jobs.map((x) => ['GPU job', x])];
    if (!rows.length) { out.append(h('div', { class: 'card muted' }, 'Nothing found.')); return; }
    for (const [kind, x] of rows) out.append(h('div', { class: 'card stack', dataset: { phoneHit: '1' }, onclick: x.chatId ? () => goTo({ kind: 'tasks', chatId: x.chatId }) : null }, h('div', { class: 'row' }, h('b', { class: 'grow one' }, x.chat || x.title || kind), h('span', { class: 'pill' }, kind)), h('div', { class: 'muted', style: { fontSize: '13px' } }, x.snippet)));
  };
  input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(run, 350); });
  if (P.q) run();
}

async function phoneAudit(main) {
  P.auditFilter = P.auditFilter || 'flagged';
  const safe = await attempt(() => call('safeMode'));
  main.append(h('div', { class: 'card stack', dataset: { phoneSafe: '1' } }, h('div', { class: 'row' }, h('b', { class: 'grow' }, 'Safe mode'), h('span', { class: 'pill ' + (safe ? 'warn' : '') }, safe ? 'on' : 'off')),
    h('div', { class: 'muted' }, 'Every action on the PC asks first, whatever a chat is allowed. Switch it on before you leave; it can only be switched off at the PC.'),
    safe ? null : h('button', { class: 'btn sm primary', onclick: () => attempt(async () => { await call('safeMode', { on: true }); toast('Safe mode is on'); await viewTools(); }) }, 'Turn on safe mode')));
  main.append(h('div', { class: 'muted' }, 'Everything the models did through tools on your PC. Risky ones are flagged.'),
    h('div', { class: 'row seg' }, ...[['flagged', 'Flagged'], ['all', 'Everything'], ['shell', 'Shell'], ['files', 'Files']].map(([id, label]) => h('button', { class: 'btn sm' + (P.auditFilter === id ? ' primary' : ''), onclick: () => { P.auditFilter = id; viewTools(); } }, label))));
  const rows = await attempt(() => call('auditList', { filter: P.auditFilter, limit: 40 }));
  if (!rows) return;
  if (!rows.length) { main.append(h('div', { class: 'card muted' }, P.auditFilter === 'flagged' ? 'Nothing flagged. No model has done anything that looks risky.' : 'Nothing yet.')); return; }
  for (const r of rows) main.append(h('div', { class: 'card stack' },
    h('div', { class: 'row' }, h('b', { class: 'grow one' }, r.tool.replace(/_/g, ' ')), r.flag ? h('span', { class: 'pill err' }, 'flagged') : null, r.decision === 'deny' ? h('span', { class: 'pill warn' }, 'denied') : null),
    r.flag ? h('div', { class: 'muted' }, 'It ' + r.flag + '.') : null,
    h('div', { style: { fontFamily: 'ui-monospace, monospace', fontSize: '12px', wordBreak: 'break-all' } }, r.what),
    h('div', { class: 'muted' }, `${r.chat || 'a chat'} · ${new Date(r.t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`)));
}

async function viewTools() {
  const t = await attempt(() => call('tools'));
  if (!t || P.tab !== 'tools') return;
  const main = frame('Tools', { action: h('button', { class: 'btn sm', onclick: viewTools }, 'Refresh') });
  main.append(h('div', { class: 'row seg' }, ...[['connectors', 'Connectors'], ['skills', 'Skills'], ['plugins', 'Plugins'], ['audit', 'Activity'], ['search', 'Search']].map(([id, label]) => h('button', { class: 'btn sm' + (P.sub === id ? ' primary' : ''), onclick: () => { P.sub = id; viewTools(); } }, label))));
  const flip = (call_, item, extra) => attempt(async () => { await call(call_, { id: item.id, enabled: !item.enabled }); await viewTools(); });
  if (P.sub === 'audit') { await phoneAudit(main); return; }
  if (P.sub === 'search') { await phoneSearch(main); return; }
  if (P.sub === 'connectors') {
    main.append(h('div', { class: 'muted' }, 'Connectors give the model things it can use on your PC. Adding or signing in to one is done on the PC.'));
    const groups = [['Switched on', t.connectors.filter((c) => c.enabled)], ['Switched off', t.connectors.filter((c) => !c.enabled)]];
    for (const [title, list] of groups) {
      if (!list.length) continue;
      main.append(h('h3', {}, title), ...list.map((c) => {
        const [label, cls] = STATE[c.state] || STATE.idle;
        return h('div', { class: 'card' },
          h('div', { class: 'row' }, h('b', { class: 'grow one' }, `${c.icon || '🔌'} ${c.name}`), label && c.enabled ? h('span', { class: 'pill ' + cls }, label) : null),
          h('div', { class: 'muted' }, [c.plugin ? `From the ${c.plugin} plugin. ` : '', c.description, c.tools ? ` ${c.tools} tools.` : ''].join('').trim()),
          c.error ? h('div', { class: 'err' }, c.error) : null,
          c.signedOut && c.enabled ? h('div', { class: 'muted' }, 'Needs signing in on the PC.') : null,
          c.locked ? h('div', { class: 'muted' }, 'Shell can only be switched on at the PC.') : null,
          h('div', { class: 'row', style: { marginTop: '8px' } },
            c.locked ? null : h('button', { class: 'btn sm' + (c.enabled ? '' : ' primary'), onclick: () => flip('setConnector', c) }, c.enabled ? 'Switch off' : 'Switch on'),
            c.enabled && c.id !== 'time' && c.state ? h('button', { class: 'btn sm', onclick: (e) => attempt(async () => { e.target.disabled = true; e.target.textContent = 'Testing…'; try { const r = await call('testConnector', { id: c.id }); toast(`Works: ${r.tools} tools found.`); } finally { await viewTools(); } }) }, 'Test') : null));
      }));
    }
  } else if (P.sub === 'skills') {
    main.append(h('div', { class: 'muted' }, 'Skills are instructions the model can follow when they fit. Writing your own is done on the PC.'));
    if (!t.skills.length) main.append(h('div', { class: 'muted' }, 'No skills yet.'));
    main.append(...t.skills.map((s) => {
      const text = h('pre', { style: { display: 'none' } });
      return h('div', { class: 'card' },
        h('div', { class: 'row' }, h('b', { class: 'grow one' }, s.name), s.source !== 'You' ? h('span', { class: 'pill' }, s.source) : null),
        h('div', { class: 'muted' }, s.description),
        h('div', { class: 'row', style: { marginTop: '8px' } },
          h('button', { class: 'btn sm' + (s.enabled ? '' : ' primary'), onclick: () => flip('setSkill', s) }, s.enabled ? 'Switch off' : 'Switch on'),
          h('button', { class: 'btn sm', onclick: () => attempt(async () => { if (text.style.display === '') { text.style.display = 'none'; return; } if (!text.textContent) text.textContent = (await call('skillText', { id: s.id })).text; text.style.display = ''; }) }, 'Read')),
        text);
    }));
    if (t.starters.length) main.append(h('h3', {}, 'Ready-made skills you can add'), ...t.starters.map((x) => h('div', { class: 'card' },
      h('b', {}, x.name), h('div', { class: 'muted' }, x.description),
      h('button', { class: 'btn sm primary', style: { marginTop: '8px' }, onclick: () => attempt(async () => { await call('installSkill', { id: x.id }); toast(`${x.name} added.`); await viewTools(); }) }, 'Add'))));
  } else {
    main.append(h('div', { class: 'muted' }, 'A plugin bundles skills and connectors. Installing or removing one is done on the PC.'));
    if (!t.plugins.length) main.append(h('div', { class: 'muted' }, 'No plugins installed.'));
    main.append(...t.plugins.map((p) => h('div', { class: 'card' },
      h('div', { class: 'row' }, h('b', { class: 'grow one' }, p.name), p.version ? h('span', { class: 'muted' }, p.version) : null),
      h('div', { class: 'muted' }, p.description),
      h('div', { class: 'muted' }, `${p.skills} skills · ${p.connectors} connectors`),
      h('button', { class: 'btn sm' + (p.enabled ? '' : ' primary'), style: { marginTop: '8px' }, onclick: () => flip('setPlugin', p) }, p.enabled ? 'Switch off' : 'Switch on'))));
  }
}
// a template with blanks asks for each value
async function askBlanks(t) {
  const v = {};
  for (const n of t.params || []) { const x = window.prompt(`${t.name}: ${n}`, (t.last || {})[n] || ''); if (x === null) return null; v[n] = x; }
  return v;
}
async function viewModels() {
  if (P.tab !== 'models') return; // something that took its time is done, and another page is open
  frame('Models').append(h('div', { class: 'muted' }, 'Asking your PC…'));
  const [models, colibri] = await Promise.all([attempt(() => call('models')), attempt(() => call('colibri'))]);
  if (!models || P.tab !== 'models') return;
  P.models = models;
  const main = frame('Models', { action: h('button', { class: 'btn sm', onclick: viewModels }, 'Refresh') });
  if (colibri?.enabled && colibri.installed) main.append(h('div', { class: 'card' }, h('b', {}, 'Colibri'),
    h('div', { class: 'muted' }, colibri.loading ? `Loading ${colibri.loading}…` : colibri.running ? `Running ${colibri.models.join(', ')}` : 'Not running'),
    colibri.running || colibri.loading ? null : h('button', { class: 'btn sm primary', onclick: () => attempt(async () => { await call('colibriStart'); toast('Starting Colibri. This takes a minute or two.'); }) }, 'Start')));
  const gpu = await attempt(() => call('gpuStatus'));
  if (gpu && P.tab === 'models') {
    const live = (gpu.jobs || []).filter((j) => ['waiting', 'queued', 'running'].includes(j.status)), done = (gpu.jobs || []).filter((j) => !live.includes(j)).slice(0, 4);
    main.append(h('div', { class: 'card stack', dataset: { gpuCard: '1' } }, h('b', {}, 'Graphics card'),
      gpu.budget && gpu.budget.cap ? h('div', { class: 'muted', dataset: { budgetLine: '1' } }, `Card time today: ${gpu.budget.used} of ${gpu.budget.cap} min${gpu.budget.left <= 0 ? '. New jobs wait.' : ''}`) : null,
      h('div', { class: 'muted' }, `${gpu.vram ? `${(gpu.vram.usedMB / 1024).toFixed(1)} of ${(gpu.vram.totalMB / 1024).toFixed(0)} GB in use. ` : ''}${gpu.busy ? gpu.holder + ' is using it.' : gpu.colibri.running ? 'Colibri has it.' : gpu.comfy.running ? 'ComfyUI has it.' : 'Nothing is using it.'}`),
      ...live.map((j) => h('div', { class: 'row' }, h('span', { class: 'grow one' }, `${j.title} · ${j.status === 'waiting' && j.runAt ? 'at ' + new Date(j.runAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : j.status === 'running' && j.progress != null ? j.progress + '%' + (j.eta ? ', ' + (j.eta >= 90 ? Math.round(j.eta / 60) + ' min' : j.eta + ' s') + ' left' : '') : j.status}`), h('button', { class: 'btn sm danger', onclick: () => attempt(async () => { await call('jobStop', { id: j.id }); await viewModels(); }) }, 'Stop'))),
      ...done.map((j) => h('div', { class: 'row' }, h('span', { class: 'grow one muted', dataset: { jobWhy: j.id } }, `${j.title} · ${j.status}${j.why ? ' · ' + j.why.reason : ''}${j.memo && j.memo.text ? ' · “' + j.memo.text + '”' : ''}`), h('button', { class: 'btn sm ghost', dataset: { jobNote: j.id }, onclick: () => attempt(async () => { const t = window.prompt('Note for this run', j.memo?.text || ''); if (t === null) return; const g = window.prompt('Tags, separated by commas', (j.memo?.tags || []).join(', ')); await call('jobNote', { id: j.id, text: t, tags: g || '' }); toast('Note saved'); await viewModels(); }) }, 'Note'), j.hasLog ? h('button', { class: 'btn sm ghost', dataset: { jobOut: j.id }, onclick: () => phoneOutput(j.id) }, 'Output') : null, j.outDir && ['done', 'failed', 'stopped'].includes(j.status) ? h('button', { class: 'btn sm', dataset: { jobReview: j.id }, onclick: () => phoneReview(j.id) }, 'Review') : null, j.status === 'done' ? null : h('button', { class: 'btn sm', dataset: { jobRetry: j.id }, onclick: () => attempt(async () => { await call('jobRetry', { id: j.id, resume: j.status === 'interrupted' }); toast(j.status === 'interrupted' ? 'Resuming the job' : 'Running it again'); await viewModels(); }) }, j.status === 'interrupted' ? 'Resume' : 'Retry'))),
      h('button', { class: 'btn sm', dataset: { statsOpen: '1' }, onclick: () => attempt(async () => { P.stats = !P.stats; await viewModels(); }) }, P.stats ? 'Hide stats' : 'GPU stats'),
      live.length ? h('button', { class: 'btn sm', dataset: { tlOpen: '1' }, onclick: () => attempt(async () => { P.tl = !P.tl; await viewModels(); }) }, P.tl ? 'Hide timeline' : 'Queue timeline') : null,
      h('button', { class: 'btn sm', onclick: () => attempt(async () => { const r = await call('gpuFree'); toast(r.ok ? (r.did.length ? r.did.join(', ') : 'Nothing was loaded') : r.error); await viewModels(); }) }, 'Free the GPU now')));
  }
  if (P.tl && P.tab === 'models') {
    const tl = await attempt(() => call('jobTimeline'));
    if (tl && tl.items.length) {
      const t12 = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      const movers = tl.items.filter((x) => x.movable);
      main.append(h('div', { class: 'card stack', dataset: { phoneTl: '1' } }, h('b', {}, 'Queue timeline'),
        h('div', { class: 'muted', dataset: { tlSummary: '1' } }, `Done about ${t12(tl.endsAt)}.${tl.late ? ` ${tl.late} past 7:00.` : ''}${tl.overLimit ? ` ${tl.overLimit} may go over the daily limit.` : ''}`),
        ...tl.items.map((x) => { const mi = movers.indexOf(x); return h('div', { class: 'row', dataset: { tlJob: x.id } }, h('span', { class: 'grow one' }, `${t12(x.start)}–${t12(x.end)} · ${x.title}${x.late ? ' · past 7:00' : ''}${x.overLimit ? ' · over limit' : ''}`),
          x.movable ? h('button', { class: 'btn sm ghost', dataset: { tlUp: x.id }, disabled: mi === 0, onclick: () => attempt(async () => { await call('jobMove', { id: x.id, dir: -1 }); await viewModels(); }) }, '↑') : null,
          x.movable ? h('button', { class: 'btn sm ghost', dataset: { tlDown: x.id }, disabled: mi === movers.length - 1, onclick: () => attempt(async () => { await call('jobMove', { id: x.id, dir: 1 }); await viewModels(); }) }, '↓') : null); })));
    }
  }
  if (P.stats && P.tab === 'models') {
    const s = await attempt(() => call('jobStats', { days: P.statsDays || 7 }));
    if (s) main.append(h('div', { class: 'card stack', dataset: { phoneStats: '1' } }, h('b', {}, 'GPU stats'),
      h('div', { class: 'row' }, ...[7, 30].map((d) => h('button', { class: 'btn sm' + ((P.statsDays || 7) === d ? ' primary' : ''), dataset: { statsDays: d }, onclick: () => attempt(async () => { P.statsDays = d; await viewModels(); }) }, `${d} days`))),
      s.runs ? h('div', { class: 'muted', dataset: { statsSummary: '1' } }, `${s.totalMins < 60 ? s.totalMins + ' min' : s.hours + ' h'} of card time, ${s.runs} job(s)${s.change === null ? '' : ` (${s.change >= 0 ? '+' : ''}${s.change}% vs before)`}${s.rate === null ? '' : `, ${s.rate}% finished without failing`}.`) : h('div', { class: 'muted' }, 'No finished jobs in this time yet.'),
      s.runs ? h('div', { style: { display: 'flex', alignItems: 'flex-end', gap: '3px', height: '60px' } }, ...s.perDay.map((d) => h('div', { dataset: { bar: d.date }, title: `${d.date}: ${d.mins} min`, style: { flex: 1, height: Math.max(2, Math.round((d.mins / Math.max(1, ...s.perDay.map((x) => x.mins))) * 56)) + 'px', background: d.failed ? 'var(--danger, #e5534b)' : 'var(--accent, #6aa3ff)', borderRadius: '2px 2px 0 0' } }))) : null,
      ...s.failing.slice(0, 3).map((t) => h('div', { class: 'muted', dataset: { statsFail: t.key } }, `${t.title}: ${t.failed} failed of ${t.runs}`)),
      ...s.slowest.slice(0, 3).map((t) => h('div', { class: 'muted' }, `Slowest: ${t.title} · ${t.mins} min`))));
  }
  const wl = await attempt(() => call('watchList'));
  if (wl?.length && P.tab === 'models') main.append(h('div', { class: 'card stack', dataset: { phoneWatch: '1' } }, h('b', {}, 'Watch folders'),
    ...wl.map((r) => h('div', { class: 'stack' }, h('div', { class: 'row' }, h('span', { class: 'grow one' }, `${r.tplName} · ${r.dir.split(/[\\/]/).pop() || r.dir}`), h('button', { class: 'btn sm', dataset: { watchOn: r.id }, onclick: () => attempt(async () => { await call('watchToggle', { id: r.id, on: !r.on }); await viewModels(); }) }, r.on ? 'Turn off' : 'Turn on')), r.error ? h('div', { class: 'err', dataset: { watchErr: r.id } }, r.error) : null))));
  const gd = await attempt(() => call('guardGet'));
  if (gd && P.tab === 'models') main.append(h('div', { class: 'card stack', dataset: { phoneGuard: '1' } }, h('b', {}, 'GPU guard'),
    h('div', { class: 'muted' }, `${gd.on ? `On: pauses a running job above ${gd.maxTemp} °C` : 'Off'}${gd.temp ? ` · card is ${gd.temp} °C` : ''}.${gd.paused.length ? ' Paused now: ' + gd.paused.map((p) => p.title).join(', ') + '.' : ''}`),
    h('button', { class: 'btn sm', dataset: { guardToggle: '1' }, onclick: () => attempt(async () => { await call('guardSet', { on: !gd.on }); await viewModels(); }) }, gd.on ? 'Turn off' : 'Turn on')));
  const pipes = await attempt(() => call('pipelines'));
  if (pipes?.length && P.tab === 'models') main.append(h('div', { class: 'card stack', dataset: { phonePipes: '1' } }, h('b', {}, 'Pipelines'),
    ...pipes.map((p) => h('div', { class: 'stack' }, h('div', { class: 'muted' }, `${p.name}: ${p.names.join(' → ')}`), h('div', { class: 'row' }, h('button', { class: 'btn sm', dataset: { pipeRun: p.id }, onclick: () => attempt(async () => { const r = await call('pipelineRun', { id: p.id }); toast(`Started ${r.steps} steps`); await viewModels(); }) }, 'Run'), h('button', { class: 'btn sm', onclick: () => attempt(async () => { const r = await call('pipelineRun', { id: p.id, night: true }); toast(`${r.steps} steps held until tonight`); await viewModels(); }) }, 'Tonight'))))));
  const tpls = await attempt(() => call('jobTemplates'));
  if (tpls?.length && P.tab === 'models') main.append(h('div', { class: 'card stack', dataset: { phoneTpl: '1' } }, h('b', {}, 'Job templates'),
    ...tpls.map((t) => h('div', { class: 'row' }, h('span', { class: 'grow one' }, t.name + ((t.params || []).length ? ' ' + t.params.map((n) => '{' + n + '}').join(' ') : '') + (t.typical ? ' · ~' + t.typical.mins + ' min' : '')), h('button', { class: 'btn sm ghost', dataset: { tplCheck: t.id }, onclick: () => attempt(async () => { const r = await call('jobTemplateCheck', { id: t.id }); toast(r.ok ? (r.warnings.length ? 'Ready, but: ' + r.warnings[0] : 'Ready to run') : 'Would not start: ' + r.blockers[0]); }) }, 'Check'), h('button', { class: 'btn sm', dataset: { tplRun: t.id }, onclick: () => attempt(async () => { const values = await askBlanks(t); if (!values) return; const r = await call('jobTemplateRun', { id: t.id, values }); toast('Started'); await viewModels(); }) }, 'Run'), h('button', { class: 'btn sm', onclick: () => attempt(async () => { const values = await askBlanks(t); if (!values) return; const r = await call('jobTemplateRun', { id: t.id, night: true, values }); toast(r?.late || 'Held until tonight'); await viewModels(); }) }, 'Tonight')))));
  const loaded = models.filter((m) => m.loaded);
  main.append(h('h3', {}, 'In memory now'), ...(loaded.length ? loaded.map((m) => h('div', { class: 'card row' }, h('span', { class: 'grow one' }, m.display),
    h('button', { class: 'btn sm', onclick: () => attempt(async () => { if (!(await confirmBox('Unload this model?', m.provider === 'colibri' ? 'This stops Colibri.' : 'It loads again the next time you use it.', 'Unload', false))) return; await call('unload', { name: m.name }); await viewModels(); }) }, 'Unload'))) : [h('div', { class: 'muted' }, 'Nothing is loaded.')]));
  main.append(h('div', { class: 'muted', style: { marginTop: '16px' } }, `${models.length} model${models.length === 1 ? '' : 's'} on your PC. Pick one inside a chat.`));
}
function viewPhone() {
  const main = frame('This phone'); P.needsPc = !!P.away;
  const alerts = h('div', { class: 'card stack' }), install = h('div', { class: 'card stack' });
  main.append(textSizeCard(), voiceCard(), alerts, awayCard(), shareCard(), install);
  drawAlerts(alerts); drawInstall(install);
  main.append(
    h('button', { class: 'btn danger', style: { marginTop: '16px' }, onclick: async () => { const n = (await Kept.jots().catch(() => [])).length; if (await confirmBox('Unpair this phone?', `You will need a new code from the PC to use it again.${n ? ` ${n === 1 ? 'A voice note that your PC does not have yet is' : `${n} voice notes that your PC does not have yet are`} deleted too.` : ''}`, 'Unpair', true)) forget(); } }, 'Unpair this phone'));
}

// how much of the screen the box and the tabs take at the bottom: short messages show above them
{ const below = new ResizeObserver(() => document.documentElement.style.setProperty('--below', $('#foot').offsetHeight + $('#tabs').offsetHeight + 'px')); below.observe($('#foot')); below.observe($('#tabs')); }
document.addEventListener('click', (e) => { const a = e.target.closest('a[data-ext]'); if (a) { e.preventDefault(); window.open(a.href, '_blank', 'noopener'); } });

if (P.token) (async () => {
  await loadOut(); jotRescue().catch(() => {}).then(jotSoon); go('chats'); listen(); if (P.away) drawAway();
  const q = new URLSearchParams(location.hash.slice(1));
  if (q.get('kind')) { goTo({ kind: q.get('kind'), chatId: q.get('chat'), postId: q.get('post'), lost: q.get('lost') }); history.replaceState(null, '', location.pathname); }
  else if (Kept.can && (await caches.has('shared'))) attempt(() => openShared()); // it came while the PC was away
  Kept.put('token', P.token); if (standalone()) navigator.storage?.persist?.().catch(() => {}); // for the worker; and ask the browser not to clear this storage by itself
})(); else showPair();
