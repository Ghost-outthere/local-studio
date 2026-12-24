// the window that lies over the screen: draw a box on the picture of it
'use strict';
const call = (c, a) => window.ls.call(c, a), $ = (id) => document.getElementById(id), LEAST = 8;
let from = null, over = false;
const cancel = () => { if (!over) { over = true; call('snip:cancel'); } };
const take = (box) => { if (over) return; over = true; call('snip:take', { box }).then((ok) => { if (!ok) { over = false; stop(); } }).catch(() => { over = false; cancel(); }); };
const stop = () => { from = null; $('box').hidden = true; $('dim').hidden = $('bar').hidden = false; };
const area = (e) => { const x = Math.max(0, Math.min(innerWidth, e.clientX)), y = Math.max(0, Math.min(innerHeight, e.clientY)); return { x: Math.min(from.x, x), y: Math.min(from.y, y), w: Math.abs(x - from.x), h: Math.abs(y - from.y) }; };
addEventListener('pointerdown', (e) => { if (e.button !== 0 || over || e.target.closest('button')) return; from = { x: e.clientX, y: e.clientY }; try { document.documentElement.setPointerCapture(e.pointerId); } catch {} });
addEventListener('pointermove', (e) => {
  if (!from) return; const r = area(e); if ($('box').hidden && Math.max(r.w, r.h) < 4) return;
  $('box').hidden = false; $('dim').hidden = $('bar').hidden = true; Object.assign($('box').style, { left: r.x + 'px', top: r.y + 'px', width: r.w + 'px', height: r.h + 'px' });
});
addEventListener('pointerup', (e) => { if (!from) return; const r = area(e); if (r.w < LEAST || r.h < LEAST) return stop(); from = null; take({ x: r.x / innerWidth, y: r.y / innerHeight, w: r.w / innerWidth, h: r.h / innerHeight }); });
addEventListener('pointercancel', stop);
addEventListener('contextmenu', (e) => { e.preventDefault(); cancel(); });
addEventListener('keydown', (e) => { if (e.key === 'Escape') cancel(); else if (e.key === 'Enter') { e.preventDefault(); take(null); } });
$('all').onclick = () => take(null); $('no').onclick = cancel;
(async () => {
  try { const s = await call('settings:get'); document.body.dataset.theme = s.theme === 'light' ? 'light' : 'dark'; if (/^#[0-9a-f]{6}$/i.test(s.accent || '')) document.body.style.setProperty('--accent', s.accent); } catch {}
  const u = await call('snip:get').catch(() => ''); if (!u) return cancel();
  $('shot').src = u; try { await $('shot').decode(); } catch { return cancel(); }
  call('snip:ready');
})();
