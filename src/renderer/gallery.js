// Gallery: every picture and video the models made, plus the chat doctor window.
const GalleryState = { q: '', kind: '', fav: false };

// one picture or video, large, with everything you can do with it (also opened from Home)
async function galleryViewer(g, cardEl, onGone) {
  const vid = g.kind === 'video';
  const big = vid ? h('video', { controls: true, loop: true, class: 'galbig' }) : h('img', { class: 'galbig', alt: g.prompt });
  api('image:get', { file: g.file }).then((u) => { big.src = u; }).catch((e) => toast(cleanErr(e), 'err'));
  const star = h('button', { class: 'btn' + (g.fav ? ' primary' : ''), onclick: async () => { try { g.fav = await api('gallery:fav', { file: g.file, on: !g.fav }); star.classList.toggle('primary', g.fav); cardEl?.querySelector('.galstar')?.classList.toggle('on', g.fav); } catch (e) { toast(cleanErr(e), 'err'); } } }, icon('star', 14), ' Favorite');
  const again = (ask, said) => async (e) => { const from = S.moves, dlg = e.currentTarget.closest('.backdrop'); try { const r = await api('gallery:again', ask); dlg?.remove(); await openMade(from, r.chatId, said); } catch (er) { toast(cleanErr(er), 'err'); } };
  const body = h('div', { style: { display: 'grid', gap: '10px' } }, big,
    h('div', {}, g.prompt || h('span', { class: 'faint' }, 'The request for this file is not saved.')), g.credit ? h('div', { class: 'muted', dataset: { galCredit: '1' }, style: { fontSize: '12.5px', overflowWrap: 'anywhere', userSelect: 'text' } }, 'Credit: ' + g.credit) : null,
    h('div', { class: 'faint', style: { fontSize: '12px' } }, [g.w && g.h ? `${g.w}×${g.h}` : '', g.label, g.size ? fmtBytes(g.size) : '', new Date(g.when).toLocaleString()].filter(Boolean).join(' · ')),
    h('div', { class: 'row', style: { gap: '8px', flexWrap: 'wrap' } }, star, ...(vid ? videoButtons(g) : editButtons(g.file)),
      h('button', { class: 'btn', onclick: async () => { try { const f = await api('image:save', { file: g.file }); if (f) toast('Saved ' + f); } catch (e) { toast(cleanErr(e), 'err'); } } }, 'Save as…'),
      vid ? checkButton(g.file) : castButton(g.file), vid ? h('button', { class: 'btn', dataset: { galThumb: '1' }, title: 'Three designs with a title each', onclick: () => { document.querySelectorAll('.backdrop').forEach((b) => b.remove()); thumbFor('g:' + g.file); } }, 'Thumbnail…') : null, vid ? h('button', { class: 'btn', dataset: { galDub: '1' }, title: 'The same video, translated and read in another language', onclick: () => { document.querySelectorAll('.backdrop').forEach((b) => b.remove()); dubFor('g:' + g.file); } }, 'Second language…') : null,
      h('button', { class: 'btn', onclick: () => api('gallery:open', { file: g.file }).catch((e) => toast(cleanErr(e), 'err')) }, 'Show in folder'),
      g.again ? toldButton(g, async (full) => { const from = S.moves, r = await api('gallery:again', { file: g.file, full }); $$('.backdrop').forEach((b) => b.remove()); await openMade(from, r.chatId, 'Making it again in a new chat.'); }) : null,
      g.again && g.op !== 'upscale' ? h('button', { class: 'btn', dataset: { galAgain: '1' }, onclick: again({ file: g.file }, 'Making another in a new chat.') }, 'Make another') : null,
      g.again && !vid && !g.op ? h('button', { class: 'btn', dataset: { galFour: '1' }, onclick: again({ file: g.file, count: 4 }, 'Making four versions in a new chat.') }, 'Four versions') : null,
      g.chatId ? h('button', { class: 'btn', onclick: () => { document.querySelector('.backdrop')?.remove(); openChat(g.chatId); } }, 'Open the chat') : null,
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn danger', dataset: { galDelete: '1' }, onclick: async () => {
        if (!(await confirmBox('Move to the Recycle Bin?', 'This ' + (vid ? 'video' : 'picture') + ' goes to the Recycle Bin. You can restore it from there. Chats that show it will say it is no longer on the PC.', 'Move to Recycle Bin', true))) return;
        try { await api('gallery:delete', { file: g.file }); cardEl?.remove(); document.querySelector('.backdrop')?.remove(); toast('Moved to the Recycle Bin.'); onGone?.(); } catch (e) { toast(cleanErr(e), 'err'); } } }, 'Delete')));
  modal({ title: vid ? 'Video' : 'Picture', body, wide: true, buttons: [{ label: 'Close' }] });
}
async function viewGallery() {
  const grid = h('div', { class: 'galgrid', dataset: { gallery: '1' } });
  const count = h('span', { class: 'faint' });
  const more = h('button', { class: 'btn', style: { display: 'none' }, onclick: () => load(false) }, 'Show more');
  const q = h('input', { type: 'search', placeholder: 'Search by what you asked for…', value: GalleryState.q, style: { flex: 1, minWidth: '180px' }, dataset: { galQ: '1' } });
  const kind = h('select', { style: { width: 'auto' }, dataset: { galKind: '1' } }, [['', 'Pictures and videos'], ['image', 'Pictures'], ['video', 'Videos']].map(([v, l]) => h('option', { value: v, selected: v === GalleryState.kind }, l)));
  const favBtn = h('button', { class: 'btn' + (GalleryState.fav ? ' primary' : ''), dataset: { galFav: '1' }, onclick: () => { GalleryState.fav = !GalleryState.fav; favBtn.classList.toggle('primary', GalleryState.fav); load(true); } }, icon('star', 14), ' Favorites');
  let t = 0, offset = 0, token = 0;
  q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { GalleryState.q = q.value; load(true); }, 250); });
  kind.addEventListener('change', () => { GalleryState.kind = kind.value; load(true); });
  const thumbs = new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) { thumbs.unobserve(e.target); e.target._load?.(); } }, { rootMargin: '300px' });
  const card = (g) => {
    const vid = g.kind === 'video';
    const star = h('button', { class: 'galstar' + (g.fav ? ' on' : ''), title: g.fav ? 'Remove from favorites' : 'Add to favorites', onclick: async (e) => { e.stopPropagation(); try { g.fav = await api('gallery:fav', { file: g.file, on: !g.fav }); star.classList.toggle('on', g.fav); } catch (er) { toast(cleanErr(er), 'err'); } } }, icon('star', 14));
    const pic = h('div', { class: 'galpic' }, vid ? h('div', { class: 'galvid' }, icon('play', 24), h('span', {}, `Video${g.secs ? ' · ' + g.secs + 's' : ''}`)) : null);
    pic._load = async () => { try { const u = await api('gallery:thumb', { file: g.file }); if (u) pic.append(h('img', { src: u, alt: g.prompt })); } catch {} };
    const el = h('div', { class: 'galcard', dataset: { galFile: g.file }, onclick: () => galleryViewer(g, el, () => load(true)), title: g.prompt }, pic, star, h('div', { class: 'galcap' }, g.prompt || g.file));
    thumbs.observe(pic);
    return el;
  };
  const say = (r) => {
    count.textContent = `${r.total} ${r.total === 1 ? 'file' : 'files'}${r.favourites ? ' · ' + r.favourites + ' favorite' + (r.favourites === 1 ? '' : 's') : ''}`;
    more.style.display = offset < r.total ? '' : 'none';
  };
  // a picture that was just finished shows by itself, without losing your place
  GalleryState.fresh = async () => {
    if (!grid.isConnected) return;
    const r = await api('gallery:list', { q: GalleryState.q, kind: GalleryState.kind, fav: GalleryState.fav, offset: 0, limit: 40 }).catch(() => null);
    if (!r || !grid.isConnected) return;
    const have = new Set([...grid.querySelectorAll('[data-gal-file]')].map((x) => x.dataset.galFile)), fresh = r.items.filter((g) => !have.has(g.file));
    if (!fresh.length) return;
    if (!have.size) clear(grid);
    grid.prepend(...fresh.map(card)); offset += fresh.length; say(r);
  };
  async function load(reset) {
    const mine = ++token;
    if (reset) { offset = 0; clear(grid); }
    let r; try { r = await api('gallery:list', { q: GalleryState.q, kind: GalleryState.kind, fav: GalleryState.fav, offset, limit: 40 }); } catch (e) { return toast(cleanErr(e), 'err'); }
    if (mine !== token) return;
    r.items.forEach((g) => grid.append(card(g)));
    offset += r.items.length; say(r);
    if (!r.total && reset) grid.append(emptyState(GalleryState.q || GalleryState.fav || GalleryState.kind ? 'Nothing matches' : 'No pictures or videos yet', GalleryState.q || GalleryState.fav || GalleryState.kind ? 'Try a different search or filter.' : 'Type /image or /video and a description in any chat. What the models make appears here.'));
  }
  page('Gallery', 'Every picture and video your models made, newest first.', [h('button', { class: 'btn', dataset: { galPhoto: '1' }, onclick: pickPhoto }, 'Edit a photo'), h('button', { class: 'btn primary', dataset: { galMake: '1' }, onclick: makeModal }, 'Make a picture')],
    castRow(castIO), h('div', { class: 'row', style: { gap: '8px', flexWrap: 'wrap', margin: '4px 0 12px' } }, q, kind, favBtn, count), grid, h('div', { style: { margin: '14px 0' } }, more));
  await load(true);
}

// the chat doctor: why this chat fails, and a one-click repair
async function doctorModal(chatId) {
  let r; try { r = await api('doctor:check', { chatId }); } catch (e) { return toast(cleanErr(e), 'err'); }
  const body = h('div', { style: { display: 'grid', gap: '10px' }, dataset: { doctor: '1' } });
  const draw = (res) => {
    clear(body);
    if (res.hint) body.append(h('div', { class: 'card', style: { padding: '10px 12px' } }, h('b', {}, 'Last error: ' + res.hint.title), h('div', { class: 'faint', style: { marginTop: '4px' } }, res.hint.detail)));
    else if (res.lastError) body.append(h('div', { class: 'card', style: { padding: '10px 12px' } }, h('b', {}, 'Last error'), h('div', { class: 'faint', style: { marginTop: '4px' } }, res.lastError)));
    if (!res.issues.length) body.append(h('div', {}, res.lastError ? 'Nothing in this chat needs repairing. If the error comes back, the cause is outside the chat (the model, its memory, or the server).' : 'This chat looks healthy. Nothing to repair.'));
    for (const i of res.issues) body.append(h('div', { class: 'card', dataset: { doctorIssue: i.id }, style: { padding: '10px 12px' } }, h('b', {}, i.title), h('div', { class: 'faint', style: { marginTop: '4px' } }, i.detail)));
  };
  draw(r);
  const fixBtn = { label: 'Fix this chat', primary: true, onclick: async () => {
    try { const x = await api('doctor:fix', { chatId, ids: r.issues.map((i) => i.id) }); const n = Object.values(x.done).reduce((a, b) => a + b, 0); toast(n ? `Repaired (${n} change${n === 1 ? '' : 's'}). Send your message again.` : 'Nothing needed changing.'); } catch (e) { toast(cleanErr(e), 'err'); }
  } };
  modal({ title: 'Check this chat', body, buttons: r.issues.length ? [{ label: 'Close' }, fixBtn] : [{ label: 'Close' }] });
}
