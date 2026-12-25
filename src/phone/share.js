// Sharing on the phone, both ways. Out: a finished picture or clip goes to another app (TikTok, YouTube, Messages). In (Android): what
// another app shares is kept on this phone by the page's worker (sw.js) until you say here what to do with it.
// Both need the phone page's https address; a plain http address on the home network has neither.
'use strict';

const canShareFiles = (() => { try { return !!navigator.canShare?.({ files: [new File(['x'], 'clip.mp4', { type: 'video/mp4' })] }); } catch { return false; } })();
const fullBlobs = new Map(); // file name -> what was fetched, so a second tap shares at once
async function shareFile(g, btn) {
  const label = btn?.textContent; let blob = fullBlobs.get(g.file);
  if (!blob) {
    if (btn) { btn.disabled = true; btn.textContent = 'Getting it…'; }
    try { await mediaUrl(g.file); blob = fullBlobs.get(g.file); } finally { if (btn) { btn.disabled = false; btn.textContent = label; } }
  }
  const file = new File([blob], g.file, { type: blob.type || (g.kind === 'video' ? 'video/mp4' : 'image/png') });
  if (!navigator.canShare({ files: [file] })) throw new Error('This phone cannot share this kind of file. Save it to the phone instead.');
  try { await navigator.share({ files: [file] }); }
  catch (e) {
    if (e.name === 'AbortError') return; // closed without choosing an app
    if (e.name === 'NotAllowedError') return toast('It is ready now. Tap Share again.'); // the phone only opens its menu right after a tap
    throw e;
  }
}
const shareBtn = (g) => (canShareFiles ? h('button', { class: 'btn sm', dataset: { share: '1' }, title: 'Send it to another app on this phone', onclick: (e) => { const b = e.currentTarget; attempt(() => shareFile(g, b)); } }, 'Share') : null);

// ---- what another app shared with us ----
async function takeShared() {
  if (!('caches' in window)) return null;
  const box = await caches.open('shared'), about = await box.match('/shared/about');
  if (!about) return null;
  const { files = [], text = '' } = await about.json(), got = [];
  for (const [i, f] of files.entries()) { const r = await box.match('/shared/' + i); if (r) got.push(new File([await r.blob()], String(f.name || 'shared'), { type: String(f.type || '') })); }
  await caches.delete('shared'); // it is only here now, and gone when this page closes
  return got.length || text ? { files: got, text: String(text).slice(0, 8000) } : null;
}
async function openShared(lost) {
  if (P.away && 'caches' in window) { // videos go to the PC; this phone has them until it is back
    const about = await (await (await caches.open('shared')).match('/shared/about'))?.json().catch(() => null);
    if (about?.files?.some((f) => !String(f.type).startsWith('image/'))) { P.shareWaits = true; return toast('Your PC can’t be reached. What you shared waits on this phone and opens here when it is back.'); }
  }
  const s = await takeShared();
  if (!s) { if (lost) toast('A. I. Studio was not ready yet, so nothing arrived. Share it once more.', 'err'); return; }
  const pics = s.files.filter((f) => f.type.startsWith('image/')), vids = s.files.filter((f) => f.type.startsWith('video/')), back = overlay('sharedSheet');
  const act = (label, key, fn, main) => h('button', { class: 'btn wide' + (main ? ' primary' : ''), dataset: { [key]: '1' }, onclick: (e) => { const b = e.currentTarget; attempt(async () => { b.disabled = true; try { await fn(); } finally { b.disabled = false; } }); } }, label);
  const shut = () => back.remove(), many = pics.length > 1;
  const askAbout = async (images, text) => {
    const from = P.moves; if (!P.models.length) await loadModels();
    const c = P.away ? { id: (P.fresh = newId()) } : await call('newChat', { model: P.models[0]?.name }); if (images.length && !P.away) await call('chatModel', { id: c.id, model: 'auto' }).catch(() => {});
    if (text) P.draft[c.id] = text; bagOf(c.id).pics = images; shut(); await openMade(from, c.id);
  };
  put(back, h('div', { class: 'row' }, h('b', { class: 'grow' }, 'Shared with A. I. Studio'), h('button', { class: 'btn sm', onclick: shut }, 'Cancel')),
    pics.length ? h('div', { class: 'thumbs', dataset: { sharedPics: String(pics.length) } }, pics.slice(0, 8).map((f) => h('img', { src: URL.createObjectURL(f), alt: f.name }))) : null,
    vids.length ? h('div', { class: 'card', dataset: { sharedVideos: String(vids.length) } }, vids.map((f) => h('div', { class: 'one' }, `🎬 ${f.name} · ${Math.max(1, Math.round(f.size / 1048576))} MB`))) : null,
    s.text ? h('div', { class: 'card', style: { whiteSpace: 'pre-wrap', maxHeight: '30vh', overflow: 'auto' }, dataset: { sharedText: '1' } }, s.text) : null,
    pics.length ? act(many ? `Ask about ${pics.length > 4 ? 'the first four' : 'them'}` : 'Ask about it', 'sharedAsk', async () => { const l = []; for (const f of pics.slice(0, 4)) l.push(await smaller(f)); await askAbout(l, s.text); }, true) : null,
    pics.length && !P.away ? act(many ? 'Change, enlarge or animate the first one' : 'Change, enlarge or animate it', 'sharedPhoto', async () => { const d = await smaller(pics[0], 2048); shut(); await photoSheet(d); }) : null,
    vids.length ? act('Open in the Clip editor', 'sharedClip', async () => { const l = await sendAll(vids, 'upload', 'video'); if (!back.isConnected) return; shut(); await clipAdd(clipIO, l); go('clips'); }, true) : null,
    vids.length ? act('Put in the Post queue', 'sharedPost', async () => { const q = await call('queue'); if (!q.accounts.length) throw new Error('Connect social accounts on your PC first.'); const [v] = await sendAll(vids.slice(0, 1), 'upload', 'video'); if (!back.isConnected) return; shut(); P.moves++; P.tab = 'queue'; P.chatId = P.chat = null; drawTabs(); await newPost(q.accounts, v); }) : null,
    s.text && !s.files.length ? act('Ask a model about it', 'sharedAskText', () => askAbout([], s.text), true) : null,
    s.text && !s.files.length && !P.away ? act('Make a short from it', 'sharedShort', async () => { await call('shortSave', { patch: { topic: s.text, own: false } }); shut(); go('shorts'); }) : null,
    !pics.length && !vids.length && !s.text ? h('div', { class: 'err' }, 'Only pictures, videos and text can be used here.') : null);
  document.body.append(back);
}
function shareCard() {
  return h('div', { class: 'card stack', dataset: { shareCard: '1' } }, h('b', {}, 'Sharing'),
    !window.isSecureContext ? h('div', { class: 'muted' }, 'Open this page from its https address (on the PC: Settings, Phone access) to send clips to other apps and to receive photos and videos from them.')
      : [h('div', { class: 'muted' }, canShareFiles ? 'Pictures and clips have a Share button that opens your phone’s own menu, so they can go to TikTok, YouTube or Messages.' : 'This browser cannot send files to other apps. Use “Save to phone” instead.'),
        h('div', { class: 'muted' }, /iphone|ipad/i.test(navigator.userAgent) ? 'iPhones do not let a web page receive from other apps, so add photos with the + button in a chat.' : 'On Android, A. I. Studio also appears in other apps’ Share menus once it is installed on the Home screen. If it does not, remove the icon and add it again.')]);
}
