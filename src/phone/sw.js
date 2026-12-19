// Shows the alerts the PC sends, even when the page is closed. It keeps nothing and never touches the network itself.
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
