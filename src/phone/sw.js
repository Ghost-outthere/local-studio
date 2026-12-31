// The page's worker, which also runs while the page is closed. It keeps the page itself on this phone, so that it opens without the PC,
// sends what you wrote while the PC was away (kept.js), shows the alerts the PC sends, and takes what another app shares with
// A. I. Studio (Android's Share menu); that waits on this phone until the page asks what to do with it (share.js).
'use strict';
const EDITION = '%EDITION%', PARTS = '%PARTS%'.split(' '), APP = 'app-' + EDITION; // filled in by the PC (remote.js)
importScripts('/kept.js?v=' + EDITION, '/asking.js?v=' + EDITION);

// ---------------- the page, kept on the phone ----------------
async function stock() {
  const got = await Promise.all(PARTS.map(async (p) => {
    const r = await fetch(p, { cache: 'no-store' }), body = await r.blob(); // read at once: the browser only has a few connections to one PC
    if (!r.ok || (p === '/' && !(await body.text()).includes(EDITION))) throw new Error(p);
    return [p, new Response(body, { headers: r.headers })];
  }));
  const box = await caches.open(APP);
  for (const [p, r] of got.reverse()) await box.put(p, r); // the page itself comes last: where it is kept, all its parts are
  for (const n of await caches.keys()) if (n.startsWith('app-') && n !== APP) await caches.delete(n);
}
self.addEventListener('install', (e) => { self.skipWaiting(); e.waitUntil(stock().catch(() => {})); }); // without the whole set it still shows alerts
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

// The PC is asked first, because it may have a newer page. If it does not answer soon, or only Tailscale does, the kept page opens.
async function page(e) {
  const own = await (await caches.open(APP)).match('/'), kept = own || (await caches.match('/')); // an older edition serves until this one is here
  if (!own) e.waitUntil(stock().catch(() => {}));
  if (!kept) return fetch(e.request);
  const r = await Promise.race([fetch(e.request).catch(() => null), new Promise((done) => setTimeout(done, 2500, null))]);
  if (r && r.status < 500) return r;
  const head = new Headers(kept.headers); head.delete('content-length');
  return new Response((await kept.text()).replace('<html', '<html data-copy="1"'), { headers: head });
}
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url), at = u.pathname + u.search;
  if (u.origin !== self.location.origin) return;
  if (e.request.method === 'POST' && u.pathname === '/share') e.respondWith(shared(e.request));
  else if (e.request.method === 'GET' && e.request.mode === 'navigate' && u.pathname === '/') e.respondWith(page(e));
  else if (e.request.method === 'GET' && u.searchParams.has('v')) e.respondWith((async () => (await caches.match(at)) || fetch(e.request))()); // its address says which edition it is of
  else if (e.request.method === 'GET' && at !== '/' && PARTS.includes(at)) e.respondWith(fetch(e.request).catch(() => caches.match(at)));
}); // everything else goes to the PC as usual

// ---------------- the PC, asked from here ----------------
async function post(name, body, ms = 25000) {
  const token = await Kept.get('token'); let r;
  if (!token) throw Object.assign(new Error('This phone is not paired.'), { status: 401 });
  try { r = await fetch('/api/' + name, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: JSON.stringify(body || {}), signal: AbortSignal.timeout?.(ms) }); }
  catch { throw Object.assign(new Error('Your PC can’t be reached.'), { away: true }); }
  const j = await r.json().catch(() => null);
  if (r.status === 401) await Kept.clear();
  if (!r.ok) throw Object.assign(new Error(j?.error || 'The PC could not do that.'), { status: r.status, away: !j && r.status >= 500 });
  return j;
}
const windows = () => self.clients.matchAll({ type: 'window', includeUncontrolled: true });
async function sendWaiting() {
  const say = (await Kept.jots()).some((n) => !n.problem), out = (await Kept.waiting()).some((m) => !m.problem); if (!say && !out) return;
  const none = { sent: [], bad: [] }, v = say ? await Kept.sendJots((name, body) => post(name, body, 25000 + (body.sound || '').length / 50)) : none;
  const r = out && !v.away ? await Kept.sendAll(post, (await post('state')).running) : none;
  if ([v, r].some((x) => x.sent.length || x.bad.length)) for (const w of await windows()) w.postMessage({ sent: true });
  if (r.away || v.away) throw new Error('away');
}
self.addEventListener('sync', (e) => { if (e.tag === 'out') e.waitUntil(sendWaiting()); }); // the phone is online again; if this fails the browser tries a few more times

// ---------------- alerts ----------------
const show = (title, o) => self.registration.showNotification(String(title || 'A. I. Studio'), { icon: '/icon-192.png', badge: '/icon-192.png', tag: 'local-studio', ...o });
// A request for your OK. What exactly is asked comes from the PC itself, not through the alert service. “Allow once” is only offered
// when the alert shows all of it and nothing about it is unusual; everything else you look at on the page first.
async function look(id) {
  try {
    const a = (await post('state', {}, 8000)).approvals.find((x) => x.id === id); let args = null;
    if (!a) return { text: 'It has already been answered.', actions: [] };
    try { args = JSON.parse(a.args); } catch {} // not whole, because it is long
    // each detail begins a line of its own and is shown whole, with ↵ for its line breaks. An alert has room for about six lines of forty letters
    const text = args ? Asking.parts(args, a.picture).map(([k, v]) => `${k}: ${v.trim().replace(/\s*\n\s*/g, ' ↵ ')}`).join('\n').replace(/[^\S\n]+/g, ' ').trim() : '';
    const all = args && text.split('\n').reduce((n, l) => n + Math.ceil(l.length / 40), 0) <= 6, odd = text.replace(/\n/g, '').match(Asking.HIDDEN); // signs you would not see
    const why = a.blocked ? 'Shell commands can only be approved on the PC.' : a.why || (a.safe ? 'Safe mode is on, so look at it first.' : !all ? 'It is too long to show here.' : odd ? 'It holds signs that cannot be shown here.' : '');
    return { text: [all && !odd ? text : '', why].filter(Boolean).join('\n'), actions: [why ? { action: 'open', title: 'Look at it' } : { action: 'once', title: 'Allow once' }, { action: 'deny', title: 'Deny' }] };
  } catch { return null; } // the PC cannot be reached from here now: the plain alert
}
// a button in the alert; the answer is shown in its place, because nothing else on the phone would tell
async function reply(n, decision) {
  const d = n.data, plain = { kind: d.kind, chatId: d.chatId }, quiet = { tag: n.tag, silent: true, renotify: false };
  try { await post('answer', { id: d.ask, decision, from: 'alert' }, 12000); }
  catch (e) {
    if (e.away) return show('Your PC did not answer', { ...quiet, body: 'Nothing was allowed or denied. Try again.\n' + d.what, data: d, actions: n.actions });
    return show(e.status === 404 ? 'Already answered' : 'That did not work', { ...quiet, body: e.status === 404 ? d.what : e.message, data: plain });
  }
  await show(decision === 'deny' ? 'Denied' : 'Allowed once', { ...quiet, body: d.what, data: { ...plain, done: d.ask } });
  await new Promise((r) => setTimeout(r, 4000));
  for (const x of await self.registration.getNotifications({ tag: n.tag })) if (x.data?.done === d.ask) x.close();
}
self.addEventListener('push', (e) => {
  let m = {};
  try { m = e.data.json(); } catch {}
  e.waitUntil((async () => {
    // no need to buzz about something already on the screen in front of you
    if (m.data?.kind !== 'test' && (await windows()).some((w) => w.visibilityState === 'visible' && w.focused)) return;
    const d = m.data || {}, body = String(m.body || ''), about = d.ask ? await look(d.ask) : null;
    await show(m.title, { body: about?.text ? body + '\n' + about.text : body, tag: String(m.tag || 'local-studio'), renotify: true, data: { ...d, what: body }, ...(about ? { actions: about.actions } : {}) });
  })());
  e.waitUntil(sendWaiting().catch(() => {})); // an alert means that the PC is there
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const go = e.notification.data || {};
  if (go.ask && ['once', 'deny'].includes(e.action)) return e.waitUntil(reply(e.notification, e.action));
  e.waitUntil((async () => {
    const wins = await windows();
    if (wins.length) { const w = wins[0]; await w.focus(); w.postMessage({ go }); return; }
    const hash = new URLSearchParams({ kind: String(go.kind || ''), chat: String(go.chatId || ''), post: String(go.postId || '') }).toString();
    await self.clients.openWindow('/#' + hash);
  })());
});

// ---------------- what another app shares ----------------
async function shared(request) {
  const to = new URLSearchParams({ kind: 'shared' }), from = request.referrer;
  try {
    if (from && from !== 'about:client' && new URL(from).origin !== self.location.origin) throw new Error('not from this phone'); // a web page may not post here
    const form = await request.formData();
    await caches.delete('shared');
    const box = await caches.open('shared'), files = [];
    for (const f of form.getAll('files')) {
      if (!f || typeof f === 'string' || !f.size || files.length >= 10) continue;
      await box.put('/shared/' + files.length, new Response(f, { headers: { 'content-type': f.type || 'application/octet-stream' } }));
      files.push({ name: f.name, type: f.type });
    }
    const text = [...new Set(['title', 'text', 'url'].map((k) => String(form.get(k) || '').trim()).filter(Boolean))].join('\n');
    await box.put('/shared/about', new Response(JSON.stringify({ files, text })));
  } catch { to.set('lost', '1'); }
  return Response.redirect('/#' + to, 303);
}
