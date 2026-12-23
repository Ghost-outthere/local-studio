// Shows the alerts the PC sends, even when the page is closed, and takes what another app shares with A. I. Studio (Android's Share menu).
// It never touches the network itself: what is shared waits on this phone until the page asks what to do with it (share.js).
'use strict';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let m = {};
  try { m = e.data.json(); } catch {}
  e.waitUntil((async () => {
    // no need to buzz about something already on the screen in front of you
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (m.data?.kind !== 'test' && wins.some((w) => w.visibilityState === 'visible' && w.focused)) return;
    await self.registration.showNotification(String(m.title || 'A. I. Studio'), {
      body: String(m.body || ''), tag: String(m.tag || 'local-studio'), renotify: true,
      icon: '/icon-192.png', badge: '/icon-192.png', data: m.data || {},
    });
  })());
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const go = e.notification.data || {};
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (wins.length) { const w = wins[0]; await w.focus(); w.postMessage({ go }); return; }
    const hash = new URLSearchParams({ kind: String(go.kind || ''), chat: String(go.chatId || ''), post: String(go.postId || '') }).toString();
    await self.clients.openWindow('/#' + hash);
  })());
});

self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'POST' || u.origin !== self.location.origin || u.pathname !== '/share') return; // everything else goes to the PC as usual
  e.respondWith((async () => {
    const to = new URLSearchParams({ kind: 'shared' }), from = e.request.referrer;
    try {
      if (from && from !== 'about:client' && new URL(from).origin !== self.location.origin) throw new Error('not from this phone'); // a web page may not post here
      const form = await e.request.formData();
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
  })());
});
