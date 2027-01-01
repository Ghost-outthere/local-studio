// Working on pictures (change, enlarge, animate) and the progress bar shown while something is being made.
const etaText = (s) => (!s ? '' : s >= 90 ? `about ${Math.round(s / 60)} min left` : `about ${s} s left`);
function progressEl(p) {
  const pct = Math.max(0, Math.min(100, p?.pct || 0));
  return h('div', { class: 'making', dataset: { making: String(pct) }, role: 'progressbar', 'aria-valuenow': String(pct), 'aria-valuemin': '0', 'aria-valuemax': '100' },
    h('div', { class: 'bar' }, h('i', { style: { width: pct + '%' } })),
    h('div', { class: 'faint', style: { fontSize: '12px', marginTop: '4px' } }, [p?.stage || 'Getting ready', pct ? pct + '%' : '', etaText(p?.eta)].filter(Boolean).join(' · ')));
}

async function startEdit(file, op, prompt, preset, chatId, { begun, ...more } = {}) {
  const from = S.moves, r = await api('image:edit', { file, op, prompt, preset, chatId, ...more });
  $$('.backdrop').forEach((b) => b.remove()); begun?.();
  await openMade(from, r.chatId);
}
// ask what to change, or how it should move
async function editModal(file, op, { chatId = '', source = '', words = '', begun } = {}) {
  const st = await api('comfy:status').catch(() => null), list = st?.presets?.[op] || [];
  if (st?.running && !list.length) return toast(CHANGE[op].none, 'err');
  const say = h('textarea', { rows: 3, value: words, dataset: { editPrompt: '1' }, placeholder: CHANGE[op].hint });
  const model = h('select', { dataset: { editModel: '1' } }, h('option', { value: '' }, 'Model: automatic'), list.map((p) => h('option', { value: p.id }, p.label)));
  const pic = h('img', { class: 'galbig', style: { maxHeight: '34vh' }, alt: source || 'The picture' });
  api(op === 'continue' ? 'clips:last' : 'image:get', { file }).then((u) => { u ? pic.src = u : pic.remove(); }).catch(() => {});
  const who = op === 'edit' ? castChips(say, castIO) : null;
  let dlg = null; const pad = op === 'edit' ? paintBox(pic, say, (t) => { const b = dlg?.box.querySelector('.modal-foot .primary'); if (b) b.textContent = t; }) : null;
  dlg = modal({ wide: !!pad, title: CHANGE[op].title, body: h('div', { style: { display: 'grid', gap: '10px' } }, pad ? pad.box : pic, say, who?.el, list.length > 1 ? model : null,
    h('div', { class: 'faint', style: { fontSize: '12.5px' } }, CHANGE[op].note)),
  buttons: [{ label: 'Cancel' }, { label: CHANGE[op].go, primary: true, onclick: async () => {
    try { await startEdit(file, op, say.value.trim(), model.value, chatId, { ...pad?.ready(), cast: who?.ids(), begun }); } catch (e) { toast(cleanErr(e), 'err'); return false; }
  } }] });
}
// ---- the clip editor in this window ----
const clipPartOf = (p) => (p.file ? { file: p.file } : { path: p.path });
const clipIO = {
  ownLabel: 'Add from this PC', ref: clipPartOf, musicRef: (m) => (m.song ? { song: m.song } : { path: m.path }),
  ready: () => api('clips:ready'), info: (p) => api('clips:info', { part: clipPartOf(p) }), strip: (p) => api('clips:strip', { part: clipPartOf(p) }), src: async (p) => p.url,
  hear: (p) => api('clips:hear', { part: { ...clipPartOf(p), from: p.from, to: p.to } }), make: (spec) => api('clips:make', { spec }), stop: () => api('clips:stop'),
  own: () => api('clips:pick'), music: (use) => songChoice(songIO, use), list: (offset) => api('gallery:list', { kind: 'video', offset, limit: 40 }), thumb: (file) => api('gallery:thumb', { file }),
  ownVoices, voices: () => api('say:voices'), speak: (ask) => api('say:speak', ask), sound: (id) => api('say:sound', { id }), write: (ask) => api('say:write', ask),
  follow: (p, shape) => api('clips:follow', { part: { ...clipPartOf(p), from: p.from, to: p.to, pos: p.pos }, shape }), batch: (ask) => api('clips:batch', ask), drafts: () => go('queue'),
  known: (p) => api('moments:known', { part: clipPartOf(p) }), moments: (p) => api('moments:find', { part: clipPartOf(p) }),
  queue: (r) => { Object.assign(QForm, { open: true, path: `${S.dataDir}\\images\\${r.file}`, about: QForm.about || r.name, title: '', from: '' }); go('queue'); },
  gallery: (r) => galleryViewer({ file: r.file, kind: 'video', prompt: r.name, w: r.w, h: r.h, secs: r.secs, op: 'clip', when: Date.now(), size: 0 }),
};
function viewClips() {
  const box = h('div');
  page('Clip editor', 'Cut a video, join several, make it upright, and add captions or music. Your own videos are never changed.', null, box);
  clipEditor(box, clipIO);
}
// ---- your own music ----
const songIO = {
  state: () => api('music:state'), make: (ask) => api('music:make', ask), again: (id) => api('music:again', { id }), stop: () => api('music:stop'), name: (id, name) => api('music:name', { id, name }), drop: (id) => api('music:delete', { id }), sound: (id) => api('music:sound', { id }),
  saveLabel: 'Save a copy', save: async (m) => { const p = await api('music:save', { id: m.id }); if (p) toast('Saved as ' + p.split(/[\\/]/).pop()); }, ownLabel: 'Choose a file from this PC', own: () => api('clips:pickMusic'),
};
// ---- your own characters ----
const castIO = {
  list: () => api('cast:list'), add: (ask) => api('cast:add', ask), look: (ask) => api('cast:look', ask), edit: (id, p) => api('cast:edit', { id, ...p }), drop: (id) => api('cast:delete', { id }), pic: (id) => api('cast:pic', { id }),
  source: (file) => api('image:get', { file }), thumb: (file) => api('gallery:thumb', { file }), recent: async () => (await api('gallery:list', { kind: 'image', limit: 30 })).items, ownLabel: 'Use a photo from this PC', own: () => pickPhoto(true),
  picture: (name) => makeModal(name + ' '), short: (c) => castShort(c, shortIO, () => go('shorts')),
};
function viewMusic() { const box = h('div'); page('Music', 'Say what it should be like, and a model on this PC plays it. Use it in your shorts and clips, or save it.', null, box); songMaker(box, songIO); }
function onMusicEvent(s) { songLive?.(s); if (s.done && !s.done.stopped && !$('[data-song-maker]')) toast(s.done.ok ? 'Your music is ready.' : s.done.error, s.done.ok ? '' : 'err'); }
// ---- what a script says, looked up on the web ----
const factIO = {
  state: () => api('facts:state'), get: (id) => api('facts:get', { id }), check: (ask) => api('facts:check', ask), go: (id) => api('facts:go', { id }), again: (id, claim) => api('facts:again', { id, claim }), stop: () => api('facts:stop'), mark: (id, claim, mine) => api('facts:mark', { id, claim, mine }), drop: (id) => api('facts:delete', { id }),
  text: (id) => api('facts:text', { id }), save: (id) => api('facts:save', { id }), undo: (id) => api('facts:undo', { id }), models: () => chatModels(), videos: () => api('videos:list'), script: (id) => api('videos:script', { id }), short: () => api('facts:short'), file: () => api('facts:file'), saveAs: (id) => api('facts:saveAs', { id }), copy: (t) => navigator.clipboard.writeText(t),
};
let factFrom = null;
function viewFacts() { const box = h('div'), from = factFrom; factFrom = null; page('Fact check', 'Paste a script. Every name, date and number in it is looked up on the web, and you see what the pages say.', null, box); factChecker(box, factIO, from); }
function onFactEvent(s) { factLive?.(s); if (s.done && !s.done.stopped && !$('[data-fact-check]')) toast(s.done.ok ? `The fact check of “${s.done.name}” is done.` : s.done.error, s.done.ok ? '' : 'err'); }
// ---- what you said into the phone ----
const jotIO = {
  list: () => api('jots:list'), add: (n) => api('jots:add', n), edit: (id, p) => api('jots:edit', { id, ...p }), again: (id, anew) => api('jots:again', { id, anew }), drop: (id) => api('jots:delete', { id }), clear: () => api('jots:clear'), sound: (id) => api('jots:sound', { id }), copy: (t) => navigator.clipboard.writeText(t),
  short: (t) => ideaToShort(t, shortIO, () => go('shorts')), open: (id) => openChat(id), chat: async (t) => { await newChat(); if (!C.ta) return; C.ta.value = [C.ta.value.trim(), t].filter(Boolean).join('\n\n'); autosize(); C.ta.focus(); },
  empty: 'On your phone, open Chats, then Voice notes, and tap the microphone. It works while this PC is off too: the note comes over later and is written out here.',
};
function viewJots() { const box = h('div'); page('Voice notes', 'What you said into your phone, written out by a model on this PC: ideas for videos, to-dos, and messages to a chat.', null, box); jotList(box, jotIO); }
async function jotCount() { const n = (await api('jots:list')).filter((x) => x.kind === 'todo' && x.text && !x.done).length; if (n !== S.jots) { S.jots = n; renderNav(); } } // the to-dos that are open
// ---- real photos from free archives ----
const photoIO = {
  search: (ask) => api('archive:search', ask), pic: (id, big) => api('archive:pic', { id, big }), take: (id) => api('archive:take', { id }), kept: () => api('archive:kept'), credits: (ids) => api('archive:credits', { ids }), videos: () => api('videos:list'), lacks: (video) => api('archive:lacks', { video }), toVideo: (id, video, as) => api('archive:video', { id, video, as }), undo: (id) => api('archive:undo', { id }),
  copy: (t) => navigator.clipboard.writeText(t), thumb: (file) => api('gallery:thumb', { file, width: 480 }), full: (file) => api('image:get', { file }), show: (file, x) => { go('gallery'); galleryViewer({ file, kind: 'image', prompt: x?.title || (typeof x === 'string' ? x : ''), credit: x?.credit || '', when: Date.now() }); },
};
let photoFrom = null;
function viewPhotos() { const box = h('div'), from = photoFrom; photoFrom = null; page('Archive photos', 'Real photos from the Library of Congress and Wikimedia Commons, with what the archive says about the rights.', null, box); archiveFinder(box, photoIO, from || {}); }
// ---- what works ----
const worksIO = { get: (x) => api('works:get', x), topics: (x) => api('works:topics', x), move: (id, topic) => api('works:move', { id, topic }), stop: () => api('works:stop'), models: () => chatModels(), connect: () => go('connectors') };
function viewWorks() { const box = h('div'); page('What works', 'How your YouTube and TikTok videos did, and what the good ones have in common.', null, box); worksPage(box, worksIO); }
function onWorksEvent(s) { worksLive?.(s); if (s.done && !s.done.stopped && !$('[data-works]')) toast(s.done.ok ? 'Your videos are sorted by topic.' : s.done.error, s.done.ok ? '' : 'err'); }
// ---- the same video in a second language ----
const dubIO = {
  state: () => api('dub:state'), take: (key) => api('dub:take', { key }), save: (patch) => api('dub:save', { patch }), listen: () => api('dub:listen'), translate: (id) => api('dub:translate', { id }), hear: (id) => api('dub:hear', { id }), make: () => api('dub:make'), stop: () => api('dub:stop'), both: () => api('dub:both'), picture: (at) => api('dub:picture', { at }), short: () => api('dub:short'),
  videos: () => api('videos:list', { all: true }), films: async () => (await api('gallery:list', { kind: 'video', limit: 20 })).items, voices: () => api('say:voices'), ownVoices, sound: (id) => api('say:sound', { id }), models: () => chatModels(), music: (use) => songChoice(songIO, use), copy: (t) => navigator.clipboard.writeText(t), view: (r) => galleryViewer({ file: r.file, kind: 'video', prompt: r.name, label: r.to, w: r.w, h: r.h, secs: r.secs, op: 'dub', when: Date.now(), size: 0 }), queue: clipIO.queue, edit: (r) => openInClips({ file: r.file, prompt: r.name }),
};
function viewDub() { const box = h('div'); page('Second language', 'The same video again, translated and read by your narrator in another language.', null, box); dubPage(box, dubIO); }
async function dubFor(key) { try { const s = await api('dub:state'); if (s.src !== key) { if (s.lines.some((l) => l.out) && !(await confirmBox('Begin with another video?', `The translation of “${s.name}” is cleared. Finished videos stay in the Gallery.`, 'Begin', false))) return; await api('dub:take', { key }); } go('dub'); } catch (e) { toast(cleanErr(e), 'err'); } }
function onDubEvent(s) { dubLive?.(s); const d = s.done; if (d?.ok && d.kind === 'make' && S.view === 'gallery') GalleryState.fresh?.(); if (d && !d.stopped && d.kind !== 'hear' && !$('[data-dub]')) toast(d.ok ? { make: `The ${s.to} video is ready. It is in the Gallery.`, translate: 'The translation is ready.', listen: 'What is said is written down.' }[d.kind] : d.error, d.ok ? '' : 'err'); }
// ---- thumbnails ----
const thumbIO = {
  state: () => api('thumbs:state'), save: (patch) => api('thumbs:save', { patch }), take: (key) => api('thumbs:take', { key }), fresh: () => api('thumbs:new'), ideas: () => api('thumbs:ideas'), draw: () => api('thumbs:draw'), stop: () => api('thumbs:stop'), offer: () => api('thumbs:offer'), look: (n) => api('thumbs:look', { n }), use: (x) => api('thumbs:use', x), picture: () => api('thumbs:picture'), keep: (i, image) => api('thumbs:keep', { i, image }), toVideo: (i, image) => api('thumbs:toVideo', { i, image }), undo: (id) => api('archive:undo', { id }),
  videos: () => api('videos:list', { all: true }), films: async () => (await api('gallery:list', { kind: 'video', limit: 20 })).items, recent: async () => (await api('gallery:list', { kind: 'image', limit: 60 })).items, thumb: (file) => api('gallery:thumb', { file }), ownLabel: 'A photo from this PC…', own: () => pickPhoto(true), archive: (text) => archivePick(photoIO, text), models: () => chatModels(), copy: (t) => navigator.clipboard.writeText(t), show: photoIO.show,
};
function viewThumbs() { const box = h('div'); page('Thumbnails', 'Three designs for a video, each with a title. You see them as small as on a phone too.', null, box); thumbMaker(box, thumbIO); }
async function thumbFor(key) { try { await api('thumbs:take', { key }); go('thumbs'); } catch (e) { toast(cleanErr(e), 'err'); } }
function onThumbEvent(s) { thumbLive?.(s); if (s.done && !s.done.stopped && !$('[data-thumbs]')) toast(s.done.ok ? (s.done.kind === 'draw' ? 'The picture for your thumbnail is ready.' : 'The ideas for your thumbnail are ready.') : s.done.error, s.done.ok ? '' : 'err'); }
// ---- a finished video, checked before it is posted ----
const checkIO = {
  get: (key) => api('check:get', { key }), check: (key) => api('check:run', { key }), stop: (key) => api('check:stop', { key }), okay: (key, what, on) => api('check:okay', { key, what, on }), moment: (key, at) => api('check:moment', { key, at }),
  src: (key) => (key.startsWith('v:') ? api('videos:watch', { id: key.slice(2) }) : api('image:get', { file: key.slice(2) })),
};
const checkButton = (file, cls = 'btn') => h('button', { class: cls, dataset: { galCheck: '1' }, title: 'Look for black pictures, silent gaps, uneven volume and a wrong shape', onclick: () => filmCheckDialog('g:' + file, checkIO, { start: true }).catch((e) => toast(cleanErr(e), 'err')) }, 'Check it');
// ---- the board of your videos ----
const videoIO = {
  check: checkIO,
  board: (fresh) => api('videos:board', { fresh }), thumb: (id) => api('videos:thumb', { id }), run: (id, stage) => api('videos:run', { id, stage }), rest: (id) => api('videos:rest', { id }), stop: (id) => api('videos:stop', { id }), mark: (id, on) => api('videos:mark', { id, on }), queue: (id) => api('videos:queue', { id }), posts: () => go('queue'),
  facts: async (v) => { factFrom = await api('videos:script', { id: v.id }); go('facts'); }, photos: (v) => { photoFrom = { video: { id: v.id, name: v.name }, text: v.name }; go('photos'); }, thumbs: (v) => thumbFor('v:' + v.id), dub: (v) => dubFor('v:' + v.id), watch: (id) => api('videos:watch', { id }), addFolder: () => api('videos:addFolder', {}), dropFolder: (dir) => api('videos:dropFolder', { dir }), steps: (group) => api('videos:steps', { group }), setSteps: (group, steps) => api('videos:setSteps', { group, steps }), folder: (id) => api('videos:folder', { id }),
};
function viewVideos() { const box = h('div'); page('My videos', 'One card per video: how far it is, what is missing, and a button for its next step.', null, box); videoBoard(box, videoIO); }
// ---- a topic becomes a short ----
const shortIO = {
  state: () => api('shorts:state'), save: (patch) => api('shorts:save', { patch }), fresh: () => api('shorts:new'), write: () => api('shorts:write', {}), draw: (id) => api('shorts:draw', { id }), listen: (id) => api('shorts:listen', { id }), make: () => api('shorts:make', {}), stop: () => api('shorts:stop'),
  ownVoices, voices: () => api('say:voices'), sound: (id) => api('say:sound', { id }), thumb: (file) => api('gallery:thumb', { file }), models: () => chatModels(), music: (use) => songChoice(songIO, use), cast: castIO,
  archive: (text) => archivePick(photoIO, text), ownPic: () => pickPhoto(true), setPic: (id, file) => api('shorts:pic', { id, file }), pic: (file) => galleryViewer({ file, kind: 'image', prompt: '', when: Date.now() }),
  view: clipIO.gallery, queue: clipIO.queue, edit: (r) => openInClips({ file: r.file, prompt: r.name }), dub: () => dubFor('short'),
};
function viewShorts() {
  const box = h('div');
  page('Make a short', 'Say what it should be about. A model writes the scenes, ComfyUI draws a picture for each, and a narrator reads it.', null, box);
  shortMaker(box, shortIO);
}
function onShortEvent(e) {
  shortLive?.(e);
  if (e.busy || e.kind === 'speak' || !e.result) return;
  if (S.view === 'gallery') GalleryState.fresh?.();
  if (S.view !== 'shorts' && !e.result.stopped) toast(!e.result.ok ? 'Make a short: ' + e.result.error : { write: 'The script of your short is ready.', draw: 'The pictures of your short are ready.', make: 'Your short is ready. It is in the Gallery.' }[e.kind], e.result.ok ? '' : 'err');
}
function onClipEvent(e) {
  clipLive?.(e);
  if (!e.busy && e.kind === 'moments' && S.view !== 'clips' && e.result && !e.result.stopped) toast(e.result.ok ? 'The best moments are ready in the Clip editor.' : e.result.error, e.result.ok ? '' : 'err');
  if (!e.busy && e.kind === 'batch') { if (S.view === 'gallery') GalleryState.fresh?.(); if (S.view !== 'clips' && e.result && !e.result.stopped) toast(e.result.ok ? `${e.result.made.length} clip${e.result.made.length === 1 ? ' is' : 's are'} ready. They wait in the Post queue for your OK.` : e.result.error, e.result.ok ? '' : 'err'); }
  if (e.busy || e.kind !== 'make') return;
  if (S.view === 'gallery') GalleryState.fresh?.();
  if (S.view !== 'clips' && e.result && !e.result.stopped) toast(e.result.ok ? 'Your clip is ready. It is in the Gallery.' : e.result.error, e.result.ok ? '' : 'err');
}
async function openInClips(g) { $$('.backdrop').forEach((b) => b.remove()); await clipAdd(clipIO, [{ file: g.file, name: g.prompt || '' }]); go('clips'); }
const videoButtons = (g, { chatId = '', cls = 'btn' } = {}) => [h('button', { class: cls, dataset: { op: 'continue' }, title: 'Make about 3 more seconds that go on from the last picture', onclick: () => { if (chatId && S.running.has(chatId)) return toast('This chat is still busy. Let it finish first.', 'err'); editModal(g.file, 'continue', { chatId }); } }, 'Continue…'),
  h('button', { class: cls, dataset: { clipOpen: '1' }, title: 'Cut it, join it with others, make it upright, add captions or music', onclick: () => openInClips(g) }, 'Edit clip…')];

const toldButton = (g, go, cls = 'btn') => (g.full ? h('button', { class: cls, dataset: { toldOpen: '1' }, title: TOLD.hint, onclick: () => {
  const say = h('textarea', { rows: 7, value: g.full, dataset: { told: '1' } });
  modal({ title: TOLD.title, body: h('div', { style: { display: 'grid', gap: '10px' } }, g.prompt ? h('div', {}, TOLD.wrote(g)) : null, say, TOLD.kept(g) ? h('div', { dataset: { toldKept: '1' } }, TOLD.kept(g)) : null, h('div', { class: 'faint', style: { fontSize: '12.5px' } }, TOLD.note)),
    buttons: [{ label: 'Close' }, { label: TOLD.go, primary: true, onclick: async () => { try { if (!say.value.trim()) throw new Error(TOLD.need); await go(say.value.trim()); } catch (e) { toast(cleanErr(e), 'err'); return false; } } }] });
} }, 'Words…') : null);

// the same three buttons in the Gallery and under a picture in a chat
function editButtons(file, { chatId = '', cls = 'btn' } = {}) {
  const busy = () => { if (chatId && S.running.has(chatId)) { toast('This chat is still busy. Let it finish first.', 'err'); return true; } return false; };
  return [
    h('button', { class: cls, dataset: { op: 'edit' }, title: 'Describe a change to this picture', onclick: () => { if (!busy()) editModal(file, 'edit', { chatId }); } }, 'Change…'),
    h('button', { class: cls, dataset: { op: 'upscale' }, title: 'Make it twice as large, with more detail', onclick: async (e) => { if (busy()) return; const b = e.currentTarget; b.disabled = true; try { await startEdit(file, 'upscale', '', '', chatId); } catch (er) { toast(cleanErr(er), 'err'); } b.disabled = false; } }, 'Upscale'),
    h('button', { class: cls, dataset: { op: 'animate' }, title: 'Turn this picture into a short clip', onclick: () => { if (!busy()) editModal(file, 'animate', { chatId }); } }, 'Animate…'),
  ];
}
const castButton = (file, cls = 'btn') => h('button', { class: cls, dataset: { castSave: '1' }, title: 'Give them a name and use them in new pictures and shorts', onclick: () => { document.querySelector('.backdrop')?.remove(); castSave(castIO, file); } }, 'Save as character');
// bring in a photo of your own, then choose what to do with it
// with only: the answer is its name in the Gallery, and nothing opens
function pickPhoto(only) {
  const inp = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp' }); let give = () => {};
  inp.oncancel = () => give('');
  inp.onchange = async () => {
    const f = inp.files[0]; if (!f) return give('');
    try {
      if (f.size > 40 * 1024 * 1024) throw new Error('That picture is too large (40 MB at most).');
      const data = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => no(new Error('Could not read that file.')); r.readAsDataURL(f); });
      const { file } = await api('image:import', { data });
      only === true ? give(file) : photoModal(file);
    } catch (e) { toast(cleanErr(e), 'err'); give(''); }
  };
  inp.click();
  return only === true ? new Promise((ok) => { give = ok; }) : undefined;
}
function photoModal(file) {
  const pic = h('img', { class: 'galbig', alt: 'Your photo' });
  api('image:get', { file }).then((u) => { pic.src = u; }).catch(() => {});
  modal({ title: 'Your photo', body: h('div', { style: { display: 'grid', gap: '10px' }, dataset: { photo: file } }, pic, h('div', { class: 'faint' }, 'A copy is in your Gallery. What do you want to do with it?'), h('div', { class: 'row', style: { gap: '8px', flexWrap: 'wrap' } }, editButtons(file), castButton(file))), buttons: [{ label: 'Close' }] });
}
