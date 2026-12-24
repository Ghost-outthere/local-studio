// "Your characters": a person, an animal or a figure from a picture, saved under a name. Write the name in a description and they are
// in the picture. One file for the PC and the phone page. `io` does the talking:
//   list() add(ask) look(ask) edit(id, patch) drop(id)   pic(id) source(file) thumb(file) -> an address that shows
//   recent() -> the latest pictures   own() ownLabel -> a photo from this device   picture(name) short(c) -> go on with them
'use strict';

const castWatch = new Set(); // rows and windows that show the list
let castLast = null; // the last list, so that a row is there at once when a page is drawn again
const castChanged = (l) => { castLast = l; for (const f of [...castWatch]) if (f(l) === false) castWatch.delete(f); };
const castAll = (io) => io.list().then((l) => (castLast = l));
const castOn = (el, draw) => { let was = false; castWatch.add((l) => { if (!el.isConnected) return !was; was = true; draw(l); return true; }); };
const castFail = (e) => toast(plainErr(e), 'err');
const CAST_WHAT = ['Woman', 'Man', 'Girl', 'Boy', 'Dog', 'Cat'];

// the row of faces above the Gallery
function castRow(io) {
  const row = h('div', { class: 'castrow', dataset: { castRow: '1' } });
  const draw = (l) => { clear(row).append(...[...l.map((c) => h('button', { class: 'castface', title: `${c.name}, ${c.what}`, dataset: { cast: c.id }, onclick: () => castCard(io, c) }, h('img', { src: c.face, alt: '' }), h('span', {}, c.name))),
    h('button', { class: 'castface', title: 'New character', dataset: { castNew: '1' }, onclick: () => castNew(io) }, h('i', {}, '+'), h('span', {}, 'New')),
    l.length ? null : h('div', { class: 'muted' }, h('b', {}, 'Your characters'), h('br'), 'Save a person, an animal or a figure from a picture, and they look the same in every new one.')].filter(Boolean)); };
  castOn(row, draw); if (castLast) draw(castLast); castAll(io).then(draw).catch(castFail); return row;
}
// which picture? the latest ones, or a photo from this device
function castNew(io) {
  const grid = h('div', { class: 'castpics', dataset: { castPics: '1' } }, h('div', { class: 'muted' }, 'Looking for pictures…'));
  const dlg = modal({ title: 'New character', wide: true, body: h('div', { class: 'castbox' }, h('div', { class: 'muted' }, 'Choose a picture that shows them well: from the front, near, with the face easy to see.'), grid),
    buttons: [{ label: io.ownLabel, onclick: async () => { const f = await io.own(); if (!f) return false; castSave(io, f); } }, { label: 'Cancel' }] });
  io.recent().then((l) => clear(grid).append(...(l.length ? l.map((g) => { const b = h('button', { title: g.prompt, 'aria-label': g.prompt || 'Picture', dataset: { castPic: g.file }, onclick: () => { dlg.close(); castSave(io, g.file); } }); io.thumb(g.file).then((u) => { if (u) b.append(h('img', { src: u, alt: '' })); }).catch(() => {}); return b; })
    : [h('div', { class: 'muted' }, 'There are no pictures yet. Make one first, or use a photo.')]))).catch(castFail);
}

const castField = (label, el) => h('label', { class: 'castfield' }, h('span', {}, label), el);
// the words that go with a character, the same in both windows. ask() says which picture a model should look at
function castWords(io, c, ask) {
  const name = h('input', { type: 'text', maxLength: 40, value: c.name || '', placeholder: 'For example: Mara', dataset: { castName: '1' } }), what = h('input', { type: 'text', maxLength: 40, value: c.what || '', placeholder: 'For example: young woman, grey dog, toy robot', dataset: { castWhat: '1' } });
  const look = h('textarea', { rows: 3, maxLength: 300, value: c.look || '', placeholder: 'For example: a woman of about 30 with short red curls and freckles, in a yellow sweater', dataset: { castLook: '1' } });
  const fill = h('button', { class: 'btn sm', dataset: { castFill: '1' }, onclick: async () => { fill.disabled = true; fill.textContent = 'Looking at the picture…'; try { const r = await io.look(ask()); if (r.what && !what.value.trim()) what.value = r.what; if (r.look) look.value = r.look; w.onfill?.(); } catch (e) { castFail(e); } fill.disabled = false; fill.textContent = 'Let a model describe them'; } }, 'Let a model describe them');
  const el = [castField('Name', name), h('div', { class: 'castfield' }, castField('What is it?', what), c.id ? null : h('div', { class: 'cliprow' }, CAST_WHAT.map((w) => h('button', { class: 'btn sm', dataset: { castIs: w }, onclick: () => { what.value = w.toLowerCase(); } }, w)))),
    h('details', { dataset: { castMore: '1' } }, h('summary', {}, 'How they look (not needed)'), h('div', { class: 'castbox' }, look, h('div', { class: 'cliprow' }, fill), h('div', { class: 'muted' }, 'The picture says it already. The words help when a model writes a short with them.')))];
  const w = { el, get: () => ({ name: name.value.trim(), what: what.value.trim(), look: look.value.trim() }) }; return w;
}
// save somebody from a picture. Dragging over it cuts out one of several
function castSave(io, file) {
  let box = null, from = null; const img = h('img', { alt: 'The picture', draggable: false }), frame = h('i', { hidden: true }), pad = h('div', { class: 'castcut', dataset: { castCut: '1' } }, img, frame), whole = h('button', { class: 'btn sm', hidden: true, dataset: { castWhole: '1' }, onclick: () => { box = null; show(); } }, 'Use the whole picture');
  const show = () => { frame.hidden = whole.hidden = !box; if (box) Object.assign(frame.style, { left: box.x * 100 + '%', top: box.y * 100 + '%', width: box.w * 100 + '%', height: box.h * 100 + '%' }); };
  const at = (e) => { const r = img.getBoundingClientRect(), one = (v) => Math.max(0, Math.min(1, v)); return [one((e.clientX - r.left) / r.width), one((e.clientY - r.top) / r.height)]; };
  pad.addEventListener('pointerdown', (e) => { if (e.button) return; e.preventDefault(); from = at(e); try { pad.setPointerCapture(e.pointerId); } catch {} });
  pad.addEventListener('pointermove', (e) => { if (!from) return; const [x, y] = at(e); box = { x: Math.min(x, from[0]), y: Math.min(y, from[1]), w: Math.abs(x - from[0]), h: Math.abs(y - from[1]) }; show(); });
  const end = () => { if (!from) return; from = null; if (box && (box.w < 0.08 || box.h < 0.08)) box = null; show(); }; pad.addEventListener('pointerup', end); pad.addEventListener('pointercancel', end);
  io.source(file).then((u) => { img.src = u; }).catch(castFail);
  const w = castWords(io, {}, () => ({ file, box })), dlg = modal({ title: 'Save as character', wide: true, body: h('div', { class: 'castbox', dataset: { castSaving: file } }, h('div', { class: 'casttop' }, h('div', { class: 'castbox' }, pad, h('div', { class: 'cliprow' }, h('span', { class: 'muted' }, 'More than one in it? Drag over the one you mean.'), whole)), h('div', { class: 'castbox' }, ...w.el, h('div', { class: 'muted' }, 'Save a real person only if they said yes to it.')))),
    buttons: [{ label: 'Cancel' }, { label: 'Save', primary: true, onclick: async () => { try { const c = await io.add({ file, box, ...w.get() }); castCard(io, c); } catch (e) { castFail(e); return false; } } }] });
  $('.modal-foot .primary', dlg.box).dataset.castAdd = '1';
}
// one character: how they look, and what to do with them
function castCard(io, c) {
  const img = h('img', { class: 'castbig', alt: c.name }), w = castWords(io, c, () => ({ id: c.id })), away = (fn) => () => { dlg.close(); fn(); }; io.pic(c.id).then((u) => { img.src = u; }).catch(castFail);
  const dlg = modal({ title: c.name, wide: true, body: h('div', { class: 'castbox', dataset: { castCard: c.id } }, h('div', { class: 'casttop' }, img, h('div', { class: 'castbox' },
    h('div', {}, `Write “${c.name}” in a description, also in a chat after /image or /video, and they are in the picture.`),
    h('div', { class: 'cliprow' }, h('button', { class: 'btn primary', dataset: { castPicture: '1' }, onclick: away(() => io.picture(c.name)) }, 'Make a picture'), h('button', { class: 'btn', dataset: { castShort: '1' }, onclick: away(() => io.short(c)) }, 'Make a short')), ...w.el))),
  buttons: [{ label: 'Delete', danger: true, onclick: async () => { if (!(await confirmBox('Delete this character?', `${c.name} goes to the Recycle Bin of the PC. Pictures and shorts you made with them stay.`))) return false; try { await io.drop(c.id); toast(`${c.name} is deleted.`); } catch (e) { castFail(e); return false; } } },
    { label: 'Close' }, { label: 'Save', primary: true, onclick: async () => { try { await io.edit(c.id, w.get()); toast('Saved.'); } catch (e) { castFail(e); return false; } } }] });
  // there is something to save only after a change
  const save = $('.modal-foot .primary', dlg.box), look = () => { const n = w.get(); save.hidden = ['name', 'what', 'look'].every((k) => n[k] === (c[k] || '')); }; save.dataset.castKeep = '1'; look(); dlg.box.addEventListener('input', look); w.onfill = look;
}

// The faces under a description: tap one to put the name in. A name that is in the text can be switched off
function castChips(ta, io) {
  const row = h('div', { class: 'castchips', hidden: true, dataset: { castChips: '1' } }), off = new Set(); let l = [], shown = '';
  const named = () => castNamed(ta.value, l).list;
  const draw = () => {
    const on = named(), live = on.filter((c) => !off.has(c.id)).slice(0, 3), key = JSON.stringify([l.map((c) => c.id), on.map((c) => c.id), [...off]]); if (key === shown) return; shown = key; row.hidden = !l.length;
    clear(row).append(...l.map((c) => { const yes = live.includes(c); return h('button', { type: 'button', class: 'castchip' + (yes ? ' on' : ''), 'aria-pressed': String(yes), dataset: { castChip: c.id }, title: yes ? `Drawn from the picture of ${c.name}. Click to switch that off` : on.includes(c) ? (off.has(c.id) ? 'The name is in the text, but their picture is not used' : 'At most three fit into one picture') : `Put ${c.name} in`, onclick: () => tap(c) }, h('img', { src: c.face, alt: '' }), c.name); }));
  };
  const tap = (c) => {
    if (named().includes(c)) { off.has(c.id) ? off.delete(c.id) : off.add(c.id); return draw(); }
    off.delete(c.id); const a = ta.value.slice(0, ta.selectionStart ?? ta.value.length), z = ta.value.slice(ta.selectionEnd ?? ta.value.length), put = (a && !/\s$/.test(a) ? ' ' : '') + c.name + (/^[\s.,;:!?]/.test(z) ? '' : ' ');
    ta.value = a + put + z; ta.focus(); ta.setSelectionRange(a.length + put.length, a.length + put.length); ta.dispatchEvent(new Event('input', { bubbles: true }));
  };
  ta.addEventListener('input', draw); castOn(row, (v) => { l = v; draw(); }); if (castLast) { l = castLast; draw(); } castAll(io).then((v) => { l = v; draw(); }).catch(() => {});
  return { el: row, ids: () => (off.size ? l.filter((c) => !off.has(c.id)).map((c) => c.id) : undefined) };
}
// a new short with somebody: the one that is there is only cleared when you say so
async function castShort(c, io, open) {
  try { const s = await io.state(); if (s.scenes.length && !(await confirmBox(`Start a new short with ${c.name}?`, 'The script you have now is cleared. Finished videos and pictures stay in the Gallery.', 'Start a new one', false))) return; if (s.scenes.length) await io.fresh(); await io.save({ cast: [c.id] }); open(); } catch (e) { castFail(e); }
}
// who plays in a short: the first one chosen is the main character
function castPlay(io, ids, set, most = 3) {
  const row = h('div', { class: 'castchips', hidden: true, dataset: { castPlay: '1' } });
  const draw = (l) => { row.hidden = !l.length; clear(row).append(h('span', { class: 'muted' }, 'Who is in it?'), ...l.map((c) => { const at = ids.indexOf(c.id); return h('button', { type: 'button', class: 'castchip' + (at >= 0 ? ' on' : ''), 'aria-pressed': String(at >= 0), dataset: { castPlayer: c.id }, onclick: () => { if (at < 0 && ids.length >= most) return toast(`At most ${most} can play in one short.`, 'err'); set(at >= 0 ? ids.filter((x) => x !== c.id) : [...ids, c.id]); } }, h('img', { src: c.face, alt: '' }), c.name + (at === 0 && ids.length > 1 ? ' (main)' : '')); })); };
  castOn(row, draw); if (castLast) draw(castLast); castAll(io).then(draw).catch(() => {}); return row;
}
