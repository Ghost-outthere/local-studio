// What makes the phone page feel like an app: swipes, pull to refresh, the picture viewer, text size, the back button.
'use strict';

// ---------------- the phone's own back button ----------------
// One extra history step is kept while something is open, so Back closes that instead of leaving the page.
function guard() { if (!history.state?.ls) history.pushState({ ls: 1 }, ''); }
window.addEventListener('popstate', () => {
  const layers = document.querySelectorAll('[role=dialog]'), top = layers[layers.length - 1];
  const modals = document.querySelectorAll('.backdrop'), m = modals[modals.length - 1];
  const back = document.querySelector('#bar .icon-btn[title=Back]');
  if (m) m.querySelector('.modal-head .icon-btn').click();
  else if (top) top._close ? top._close() : top.remove();
  else if (back) back.click();
  else if (P.token && P.tab !== 'chats') go('chats');
  else return;
  if (document.querySelector('[role=dialog], .backdrop, #bar .icon-btn[title=Back]')) guard();
});

// ---------------- pull to refresh ----------------
(() => {
  let y0 = 0, x0 = 0, d = 0, on = false;
  const main = $('#main'), pull = $('#pull');
  main.addEventListener('touchstart', (e) => { on = e.touches.length === 1 && main.scrollTop <= 0 && !!P.token; y0 = e.touches[0].clientY; x0 = e.touches[0].clientX; d = 0; }, { passive: true });
  main.addEventListener('touchmove', (e) => {
    if (!on) return;
    const dy = e.touches[0].clientY - y0, dx = Math.abs(e.touches[0].clientX - x0);
    if (dy < 0 || (!d && dx > dy)) { on = false; pull.style.height = 0; return; }
    d = dy; pull.style.height = Math.min(56, dy / 2) + 'px'; pull.textContent = dy > 100 ? 'Let go to refresh' : 'Pull to refresh';
  }, { passive: true });
  const end = async () => {
    if (!on) return; on = false;
    if (d <= 100) { pull.style.height = 0; return; }
    pull.textContent = 'Refreshing…';
    try { if (P.away) await tryNow(); else { await askState(); drawTabs(); if (P.chatId) await openChat(P.chatId, true); else if (!P.editing && !$('#bar .icon-btn[title=Back]')) await go(P.tab); } } catch (e) { toast(e.message, 'err'); }
    pull.style.height = 0; P.pulled = (P.pulled || 0) + 1;
  };
  main.addEventListener('touchend', end); main.addEventListener('touchcancel', () => { on = false; pull.style.height = 0; });
})();

// ---------------- swipe a chat: right pins, left deletes ----------------
async function deleteChat(c) {
  if (!(await confirmBox('Delete this chat?', `“${c.title}” moves to Recently deleted. You can put it back for 30 days.`, 'Delete', true))) return false;
  await attempt(async () => { P.deleting = c.id; try { await call('chatDelete', { id: c.id }); } finally { P.deleting = null; } delete P.draft[c.id]; delete P.bags[c.id]; toast('Chat deleted.'); if (P.chatId === c.id || (P.tab === 'chats' && !P.chatId)) await go('chats'); });
  return true;
}
// chats deleted in the last 30 days, on the PC or here
async function deletedSheet() {
  const back = overlay('deletedSheet'), list = h('div', { class: 'stack' });
  back._close = () => { back.remove(); if (P.tab === 'chats' && !P.chatId) viewChats(); };
  const draw = async () => {
    const items = await attempt(() => call('chatsDeleted')); if (!items) return;
    clear(list);
    if (!items.length) list.append(h('div', { class: 'muted' }, 'Nothing here. Chats you delete wait here for 30 days.'));
    for (const c of items) {
      const days = Math.max(1, Math.ceil((c.goneAt - Date.now()) / 86400000));
      list.append(h('div', { class: 'card stack', dataset: { deletedChat: c.id } }, h('b', { class: 'one' }, c.title), c.preview ? h('div', { class: 'muted one' }, c.preview) : null,
        h('div', { class: 'muted' }, `Deleted ${ago(c.deletedAt)} · ${days} day${days === 1 ? '' : 's'} left`),
        h('div', { class: 'row' }, h('button', { class: 'btn sm primary', dataset: { putBack: c.id }, onclick: () => attempt(async () => { await call('chatPutBack', { id: c.id }); toast('It is back in your chats.'); await draw(); }) }, 'Put back'),
          h('button', { class: 'btn sm danger', dataset: { eraseChat: c.id }, onclick: () => attempt(async () => { if (!(await confirmBox('Remove this chat for good?', `“${c.title}” cannot be brought back afterwards.`, 'Remove', true))) return; await call('chatErase', { id: c.id }); await draw(); }) }, 'Remove for good'))));
    }
  };
  await draw();
  put(back, h('div', { class: 'row' }, h('b', { class: 'grow' }, 'Recently deleted'), h('button', { class: 'btn sm', onclick: () => back._close() }, 'Close')), list);
  document.body.append(back);
}
function swipeRow(c, card) {
  const wrap = h('div', { class: 'swipe', dataset: { swipe: c.id } }, h('div', { class: 'under', 'aria-hidden': 'true' }, h('span', {}, c.pinned ? 'Unpin' : 'Pin'), h('span', {}, 'Delete')), card);
  let x0 = 0, y0 = 0, dx = 0, on = false, moved = false;
  card.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse') return; on = true; moved = false; dx = 0; x0 = e.clientX; y0 = e.clientY; });
  card.addEventListener('pointermove', (e) => {
    if (!on) return;
    dx = e.clientX - x0;
    if (!moved) { if (Math.abs(dx) < 12) return; if (Math.abs(e.clientY - y0) > Math.abs(dx)) { on = false; return; } moved = true; try { card.setPointerCapture(e.pointerId); } catch {} }
    card.style.transform = `translateX(${Math.max(-150, Math.min(150, dx))}px)`; wrap.className = 'swipe ' + (dx > 0 ? 'pin' : 'del');
  });
  const end = (e) => {
    if (!on) return; on = false;
    card.style.transform = ''; wrap.className = 'swipe';
    if (!moved || e.type === 'pointercancel' || Math.abs(dx) < 90) return;
    localStorage.setItem('ls-swiped', '1');
    if (dx > 0) attempt(async () => { await call('chatPin', { id: c.id, pinned: !c.pinned }); toast(c.pinned ? 'Unpinned.' : 'Pinned to the top.'); await viewChats(); });
    else deleteChat(c);
  };
  card.addEventListener('pointerup', end); card.addEventListener('pointercancel', end);
  card.addEventListener('click', (e) => { if (moved) { e.stopImmediatePropagation(); e.preventDefault(); moved = false; } }, true); // a swipe is not a tap
  return wrap;
}

// ---------------- progress of a picture or video ----------------
const etaText = (s) => (!s ? '' : s >= 90 ? `about ${Math.round(s / 60)} min left` : `about ${s} s left`);
const progressEl = (p) => h('div', { class: 'making', dataset: { making: String(p.pct) }, role: 'progressbar', 'aria-valuenow': String(p.pct), 'aria-valuemin': '0', 'aria-valuemax': '100' }, h('div', { class: 'bar' }, h('i', { style: { width: p.pct + '%' } })), h('div', { class: 'muted' }, [p.stage, p.pct ? p.pct + '%' : '', etaText(p.eta)].filter(Boolean).join(' · ')));
function drawMaking() {
  const box = $('#making'); if (!box) return;
  clear(box).append(...Object.entries(P.state.live || {}).filter(([, l]) => l.progress).map(([id, l]) => h('button', { class: 'card tap', dataset: { makingCard: id }, onclick: () => (id === 'short' ? go('shorts') : openChat(id, false, '')) }, h('b', { class: 'one', style: { display: 'block' } }, l.about || 'Being made now'), progressEl(l.progress))));
}

// ---------------- change, enlarge, animate ----------------
function sourcePic(file) {
  const im = h('img', { alt: 'The picture being worked on', dataset: { sourcePic: file }, style: { maxHeight: '96px', borderRadius: '8px', display: 'block', marginBottom: '6px' } });
  mediaUrl(file, true).then((u) => { im.src = u; }).catch(() => im.remove());
  return im;
}
async function runEdit(file, op, prompt, preset, chatId, more) {
  const from = P.moves, r = await call('edit', { chatId: chatId || '', file, op, prompt, preset, ...more });
  document.querySelectorAll('[role=dialog]').forEach((x) => x.remove());
  toast(['animate', 'continue'].includes(op) ? 'Started. A clip takes several minutes, and your phone will tell you.' : 'Started. It appears in the chat when it is ready.');
  await askState(); await openMade(from, r.chatId);
}
const editRow = (g, chatId) => [['edit', 'Change…'], ['upscale', 'Upscale'], ['animate', 'Animate…']].map(([op, label]) => h('button', { class: 'btn sm', dataset: { op }, onclick: (e) => {
  if (op !== 'upscale') return editSheet(g, op, chatId);
  const b = e.currentTarget; attempt(async () => { b.disabled = true; try { await runEdit(g.file, 'upscale', '', '', chatId); } finally { b.disabled = false; } });
} }, label));
const videoRow = (g, chatId) => [h('button', { class: 'btn sm', dataset: { op: 'continue' }, onclick: () => editSheet(g, 'continue', chatId) }, 'Continue…'), h('button', { class: 'btn sm', dataset: { clipOpen: '1' }, onclick: () => attempt(() => openInClips(g)) }, 'Edit clip'), ...(g.full ? [h('button', { class: 'btn sm', dataset: { toldOpen: '1' }, onclick: () => toldSheet(g, chatId) }, 'Words…')] : []), shareBtn(g)];
function toldSheet(g, chatId) {
  const back = overlay('toldSheet'), say = h('textarea', { rows: 9, dataset: { told: '1' } }); say.value = g.full;
  const go = h('button', { class: 'btn primary', dataset: { toldGo: '1' }, onclick: () => attempt(async () => {
    if (!say.value.trim()) throw new Error(TOLD.need); go.disabled = true; const from = P.moves;
    try { const r = await call('galleryAgain', { file: g.file, chatId: chatId || '', full: say.value.trim() }); document.querySelectorAll('[role=dialog]').forEach((x) => (x._close ? x._close() : x.remove())); toast('Started. A clip takes several minutes, and your phone will tell you.'); await askState(); await openMade(from, r.chatId); } finally { go.disabled = false; }
  }) }, TOLD.go);
  put(back, h('div', { class: 'row' }, h('b', { class: 'grow' }, TOLD.title), h('button', { class: 'btn sm', onclick: () => back.remove() }, 'Cancel')), g.prompt ? h('div', {}, TOLD.wrote(g)) : null, say, TOLD.kept(g) ? h('div', { dataset: { toldKept: '1' } }, TOLD.kept(g)) : null, h('div', { class: 'muted' }, TOLD.note), go);
  document.body.append(back);
}
async function editSheet(g, op, chatId) {
  const info = await attempt(() => call('makeInfo')); if (!info) return;
  const list = info[op] || [], back = overlay('editSheet');
  const say = h('textarea', { rows: 3, dataset: { editPrompt: '1' }, placeholder: CHANGE[op].hint });
  const model = h('select', { dataset: { editModel: '1' } }, h('option', { value: '' }, 'Model: automatic'), ...list.map((p) => h('option', { value: p.id }, p.label)));
  const pic = h('img', { alt: 'The picture', style: { maxHeight: '36vh', maxWidth: '100%', objectFit: 'contain', borderRadius: '10px', alignSelf: 'center' } });
  (op === 'continue' ? call('clipLast', { file: g.file }).then((r) => r.data) : mediaUrl(g.file)).then((u) => { u ? pic.src = u : pic.remove(); }).catch((e) => toast(e.message, 'err'));
  const start = h('button', { class: 'btn primary', dataset: { editGo: '1' }, onclick: () => attempt(async () => { const more = { ...pad?.ready(), cast: who?.ids() }; start.disabled = true; try { await runEdit(g.file, op, say.value.trim(), model.value, chatId, more); } finally { start.disabled = false; } }) }, CHANGE[op].go);
  const pad = op === 'edit' ? paintBox(pic, say, (t) => { start.textContent = t; }) : null, who = op === 'edit' ? castChips(say, castIO) : null;
  put(back, h('div', { class: 'row' }, h('b', { class: 'grow' }, CHANGE[op].title), h('button', { class: 'btn sm', onclick: () => back.remove() }, 'Cancel')), pad ? pad.box : pic,
    !info.enabled ? h('div', { class: 'card err' }, 'ComfyUI is switched off on the PC (Settings → Use ComfyUI).') : null, say, who?.el, list.length > 1 ? model : null,
    h('div', { class: 'muted' }, CHANGE[op].note), start);
  document.body.append(back);
}
// a photo from this phone: sent to the PC, then changed, enlarged or animated there
function photoStart() {
  const inp = h('input', { type: 'file', accept: 'image/*', hidden: true });
  inp.onchange = () => attempt(async () => { const f = inp.files[0]; inp.remove(); if (!f) return; toast('Sending the photo to your PC…'); await photoSheet(await smaller(f, 2048)); });
  document.body.append(inp); inp.click();
}
async function photoSheet(dataUrl) {
  const { file } = await call('photoAdd', { image: dataUrl.split(',')[1] });
  galleryViewer({ file, kind: 'image', prompt: 'Your photo' }, () => { if (P.tab === 'gallery' && !P.chatId) viewGallery(); });
}

// ---------------- full-screen viewer: swipe through the pictures ----------------
function galleryViewer(g0, after, list) {
  const items = list?.length ? list : [g0];
  let at = Math.max(0, items.indexOf(g0)), g = g0, gone = false;
  const back = h('div', { class: 'viewer', role: 'dialog', dataset: { galleryViewer: '1' } });
  const top = h('div', { class: 'vtop row' }), stage = h('div', { class: 'stage' }), bot = h('div', { class: 'vbot stack' });
  const close = () => { back.remove(); document.removeEventListener('keydown', onKey); after?.(gone); };
  back._close = close;
  const step = (d) => { const n = at + d; if (n < 0 || n >= items.length) return; at = n; g = items[at]; draw(); };
  const onKey = (e) => { if (e.key === 'ArrowLeft') step(-1); else if (e.key === 'ArrowRight') step(1); else if (e.key === 'Escape') close(); };
  function draw() {
    const mine = g, vid = g.kind === 'video';
    clear(top).append(h('b', { class: 'grow', dataset: { viewerAt: String(at + 1) } }, items.length > 1 ? `${at + 1} of ${items.length}` : vid ? 'Video' : 'Picture'), h('button', { class: 'btn sm', onclick: close }, 'Close'));
    const big = vid ? h('video', { controls: true, loop: true, playsinline: true }) : h('img', { alt: g.prompt || 'Picture' }), note = h('div', { class: 'muted' }, 'Loading…');
    clear(stage).append(note, big, h('button', { class: 'arrow l', 'aria-label': 'Previous', disabled: at === 0, onclick: () => step(-1) }, '‹'), h('button', { class: 'arrow r', 'aria-label': 'Next', disabled: at === items.length - 1, onclick: () => step(1) }, '›'));
    big.hidden = true;
    mediaUrl(g.file).then((u) => { if (g !== mine) return; big.src = u; big.hidden = false; note.remove(); }).catch((e) => { note.textContent = e.message; });
    const next = items[at + 1]; if (next && next.kind !== 'video') mediaUrl(next.file).catch(() => {}); // ready before you swipe to it
    const star = g.fav === undefined ? null : h('button', { class: 'btn sm' + (g.fav ? ' primary' : ''), dataset: { gvFav: '1' }, onclick: () => attempt(async () => { const r = await call('galleryFav', { file: mine.file, on: !mine.fav }); mine.fav = r.fav; star.className = 'btn sm' + (mine.fav ? ' primary' : ''); star.textContent = mine.fav ? '♥ Favorite' : '♡ Favorite'; }) }, g.fav ? '♥ Favorite' : '♡ Favorite');
    clear(bot);
    put(bot, h('div', { style: { maxHeight: '4.6em', overflow: 'auto' } }, g.prompt || h('span', { class: 'muted' }, 'The request for this file is not saved.'), g.credit ? h('div', { class: 'muted', dataset: { galCredit: '1' }, style: { overflowWrap: 'anywhere' } }, 'Credit: ' + g.credit) : ''),
      h('div', { class: 'row wrap' }, ...(vid ? videoRow(g, P.chatId) : editRow(g, P.chatId))),
      h('div', { class: 'row wrap' }, star,
        h('button', { class: 'btn sm', dataset: { gvSave: '1' }, onclick: () => attempt(async () => { const a = h('a', { href: await mediaUrl(mine.file), download: mine.file }); document.body.append(a); a.click(); a.remove(); toast('Saving to your phone…'); }) }, 'Save to phone'),
        vid ? h('button', { class: 'btn sm', dataset: { galCheck: '1' }, onclick: () => attempt(() => filmCheckDialog('g:' + mine.file, checkIO, { start: true })) }, 'Check it') : shareBtn(g), vid ? h('button', { class: 'btn sm', dataset: { galThumb: '1' }, onclick: () => attempt(async () => { const f = mine.file; back.remove(); await thumbFor('g:' + f); }) }, 'Thumbnail…') : null,
        vid ? null : h('button', { class: 'btn sm', dataset: { castSave: '1' }, onclick: () => { back.remove(); document.removeEventListener('keydown', onKey); castSave(castIO, mine.file); } }, 'Save as character'),
        g.again ? h('button', { class: 'btn sm', dataset: { gvAgain: '1' }, onclick: () => attempt(async () => { const from = P.moves, r = await call('galleryAgain', { file: mine.file }); back.remove(); toast('Making another. It appears in the chat when ready.'); await openMade(from, r.chatId); }) }, 'Make another') : null,
        g.again && !vid && !g.op ? h('button', { class: 'btn sm', dataset: { gvFour: '1' }, onclick: () => attempt(async () => { const from = P.moves, r = await call('galleryAgain', { file: mine.file, count: 4 }); back.remove(); toast('Making four versions. They appear in the chat when ready.'); await openMade(from, r.chatId); }) }, 'Four versions') : null,
        g.chatId ? h('button', { class: 'btn sm', onclick: () => { back.remove(); openChat(mine.chatId, false, ''); } }, 'Open chat') : null,
        g.fav === undefined ? null : h('button', { class: 'btn sm danger', dataset: { gvDelete: '1' }, onclick: () => attempt(async () => { if (!(await confirmBox('Delete this ' + (vid ? 'video' : 'picture') + '?', 'It moves to the PC’s Recycle Bin.', 'Delete', true))) return; await call('galleryDelete', { file: mine.file }); gone = true; toast('Moved to the PC’s Recycle Bin.'); close(); }) }, 'Delete')));
  }
  let x0 = 0, y0 = 0, one = false;
  stage.addEventListener('touchstart', (e) => { one = e.touches.length === 1; x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
  stage.addEventListener('touchmove', (e) => { if (e.touches.length > 1) one = false; }, { passive: true }); // two fingers zoom
  stage.addEventListener('touchend', (e) => { if (!one || (window.visualViewport?.scale || 1) > 1.05) return; const t = e.changedTouches[0], dx = t.clientX - x0, dy = t.clientY - y0; if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) step(dx < 0 ? 1 : -1); else if (dy > 110 && dy > Math.abs(dx) * 1.5) close(); });
  document.addEventListener('keydown', onKey);
  back.append(top, stage, bot); draw(); document.body.append(back); guard();
}

// ---------------- text size ----------------
const SIZES = [['0.9', 'Small'], ['1', 'Normal'], ['1.15', 'Large'], ['1.35', 'Largest']];
const applyText = () => document.documentElement.style.setProperty('--textsize', SIZES.some(([v]) => v === localStorage.getItem('ls-text')) ? localStorage.getItem('ls-text') : '1');
applyText();
function textSizeCard() {
  const row = h('div', { class: 'row wrap' }), draw = () => clear(row).append(...SIZES.map(([v, l]) => h('button', { class: 'btn sm' + ((localStorage.getItem('ls-text') || '1') === v ? ' primary' : ''), dataset: { textSize: v }, onclick: () => { localStorage.setItem('ls-text', v); applyText(); draw(); } }, l)));
  draw();
  return h('div', { class: 'card stack' }, h('b', {}, 'Text size'), row);
}
