// The clip editor: one screen, used by the PC window and by the phone page. `io` does the talking for each of them:
//   info(part) strip(part) hear(part) make(spec) stop() ready()   src(part) -> an address the video plays from
//   own() -> videos from this device   music() -> a sound file   list(offset) thumb(file) -> videos in the Gallery
//   queue(result) and gallery(result) -> where a finished clip goes next
'use strict';

const Clip = { parts: [], sel: 0, shape: '', fit: 'fill', caps: { look: 'outline', place: 'bottom', size: 'm' }, sound: 100, music: null, name: '', job: null, result: null, error: '' };
let clipSeq = 0, clipLive = null;
const clipTime = (s) => { const t = Math.round(Math.max(0, s) * 10) / 10; return `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`; };
const clipSecs = (v) => { const m = /^\s*(?:(\d+):)?(?:(\d+):)?(\d+(?:[.,]\d+)?)\s*$/.exec(String(v)); if (!m) return NaN; const n = parseFloat(m[3].replace(',', '.')); return m[2] !== undefined ? +m[1] * 3600 + +m[2] * 60 + n : m[1] !== undefined ? +m[1] * 60 + n : n; };
const clipTotal = () => Clip.parts.reduce((n, p) => n + p.to - p.from, 0);
const CLIP_SHAPES = [['', 'As it is'], ['tall', 'Upright 9:16'], ['square', 'Square'], ['wide', 'Wide 16:9']];
const clipSay = (e) => toast(String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'err');

async function clipAdd(io, list) {
  for (const p of list || []) {
    try { const i = await io.info(p); Clip.parts.push({ ...p, ...i, key: ++clipSeq, from: 0, to: i.secs, pos: 0.5, caps: [], strip: null }); Clip.sel = Clip.parts.length - 1; Clip.result = null; }
    catch (e) { clipSay(e); }
  }
}
// choose videos from the Gallery
function clipFromGallery(io) {
  return new Promise((done) => {
    const picked = new Map(), grid = h('div', { class: 'clippick' }), more = h('button', { class: 'btn', hidden: true, onclick: () => load() }, 'Show more');
    let at = 0, chosen = [];
    const load = async () => {
      let r; try { r = await io.list(at); } catch (e) { return clipSay(e); }
      if (!r.total) grid.append(h('div', { class: 'muted' }, 'There are no videos in the Gallery yet.'));
      for (const g of r.items) {
        const b = h('button', { class: 'cliptile', dataset: { clipPick: g.file }, title: g.prompt || g.file, onclick: () => { picked.has(g.file) ? picked.delete(g.file) : picked.set(g.file, { file: g.file, name: g.prompt || g.file }); b.classList.toggle('on', picked.has(g.file)); } }, h('span', { class: 'cap' }, g.prompt || g.file));
        io.thumb(g.file).then((u) => u && b.prepend(h('img', { src: u, alt: '' }))).catch(() => {});
        grid.append(b);
      }
      at += r.items.length; more.hidden = at >= r.total;
    };
    load();
    modal({ title: 'Videos in your Gallery', body: h('div', { style: { display: 'grid', gap: '10px' } }, grid, more), wide: true, onClose: () => done(chosen), buttons: [{ label: 'Cancel' }, { label: 'Add', primary: true, onclick: () => { if (!picked.size) { toast('Tap the videos you want first.', 'err'); return false; } chosen = [...picked.values()]; } }] });
  });
}

function clipEditor(box, io) {
  const vid = h('video', { playsInline: true, preload: 'auto', dataset: { clipVideo: '1' } }), capEl = h('div', { class: 'clipcap' }), back = h('div', { class: 'clipback' }), note = h('div', { class: 'clipnote', hidden: true });
  const stage = h('div', { class: 'clipstage' }, back, vid, h('div', { class: 'clipcapbox' }, capEl), note);
  const stageBox = h('div', { class: 'clipstagebox' }, stage), trim = h('div'), parts = h('div', { class: 'cliprows' }), shape = h('div'), capBox = h('div'), sound = h('div'), end = h('div');
  const cur = () => Clip.parts[Clip.sel], sect = (title, ...kids) => [h('b', {}, title), ...kids];
  const chips = (list, value, set, key) => h('div', { class: 'cliprow' }, list.map(([v, l]) => h('button', { class: 'btn sm' + (v === value ? ' primary' : ''), dataset: { [key]: v }, 'aria-pressed': String(v === value), onclick: () => set(v) }, l)));
  let all = false, raf = 0, drawTrim = () => {};

  // ---- the picture ----
  const captionAt = (p, t) => (p?.caps || []).find((c) => t >= c.from && t < c.to)?.text || '';
  const showCaption = () => { const p = cur(); capEl.textContent = p ? captionAt(p, vid.currentTime) : ''; };
  const look = () => {
    const p = cur(); if (!p) return;
    const first = Clip.parts[0], ratio = { tall: 9 / 16, square: 1, wide: 16 / 9 }[Clip.shape] || first.w / first.h, blur = Clip.fit === 'blur';
    stage.style.aspectRatio = String(ratio); stage.style.setProperty('--ratio', String(ratio));
    vid.style.objectFit = blur ? 'contain' : 'cover'; vid.style.objectPosition = `${p.pos * 100}% ${p.pos * 100}%`;
    const pic = blur && p.strip?.find(Boolean); back.style.backgroundImage = pic ? `url(${pic})` : '';
    stage.dataset.capLook = Clip.caps.look; stage.dataset.capPlace = Clip.caps.place; stage.dataset.capSize = Clip.caps.size; stage.dataset.upright = ratio < 1 ? '1' : '';
    vid.volume = Math.min(1, Clip.sound / 100); showCaption();
  };
  const load = async () => {
    const p = cur(); if (!p) return;
    look();
    if (vid.dataset.key === String(p.key)) return;
    vid.dataset.key = String(p.key); note.hidden = true; vid.pause();
    try { vid.src = await io.src(p); vid.currentTime = p.from; } catch (e) { note.textContent = String(e.message || e); note.hidden = false; }
  };
  vid.addEventListener('error', () => { if (!vid.src) return; note.textContent = 'This video cannot be played here, but it can still be cut. Use the pictures and times below.'; note.hidden = false; });
  const tick = () => {
    cancelAnimationFrame(raf); const p = cur(); if (!p || !vid.isConnected) return;
    showCaption(); drawTrim();
    if (vid.paused) return;
    if (vid.currentTime >= p.to - 0.02) {
      if (all && Clip.sel < Clip.parts.length - 1) { const go = () => { vid.removeEventListener('loadeddata', go); vid.currentTime = cur().from; vid.play().catch(() => {}); }; vid.addEventListener('loadeddata', go); vid.pause(); pick(Clip.sel + 1); return; }
      all = false; vid.pause(); return;
    }
    raf = requestAnimationFrame(tick);
  };
  for (const ev of ['play', 'pause', 'seeked', 'loadeddata']) vid.addEventListener(ev, () => { tick(); const b = $('[data-clip-play]', trim); if (b) b.textContent = vid.paused ? '▶ Play this piece' : '❚❚ Pause'; });
  const play = async (whole) => {
    if (!vid.paused) { all = false; return vid.pause(); }
    all = whole; if (whole && Clip.sel) { pick(0); await new Promise((r) => { vid.addEventListener('loadeddata', r, { once: true }); setTimeout(r, 2500); }); }
    const p = cur(); if (whole || vid.currentTime < p.from - 0.05 || vid.currentTime >= p.to - 0.1) vid.currentTime = p.from;
    vid.play().catch(() => {});
  };
  const pick = (i) => { Clip.sel = i; drawParts(); drawTrimBox(); drawShape(); drawCaps(); load(); };

  // ---- cutting ----
  function drawTrimBox() {
    const p = cur(); clear(trim); drawTrim = () => {}; if (!p) return;
    const film = h('div', { class: 'clipfilm' }), fill = () => clear(film).append(...(p.strip || []).map((u) => h('i', { style: u ? { backgroundImage: `url(${u})` } : {} })));
    const a = h('b', { class: 'cliphandle', dataset: { clipFrom: '1' } }), b = h('b', { class: 'cliphandle', dataset: { clipTo: '1' } }), left = h('i', { class: 'clipshade' }), right = h('i', { class: 'clipshade' }), head = h('i', { class: 'cliphead' });
    const bar = h('div', { class: 'cliptrim', dataset: { clipBar: '1' } }, film, left, right, head, a, b);
    const field = (key, label) => h('input', { type: 'text', inputMode: 'decimal', 'aria-label': label, dataset: { [key]: '1' }, class: 'cliptime', onchange: (e) => { const v = clipSecs(e.target.value); if (Number.isFinite(v)) set(key === 'clipStart' ? 'from' : 'to', v); drawTrim(); drawParts(); drawEnd(); } });
    const from = field('clipStart', 'Start of this piece'), to = field('clipEnd', 'End of this piece'), len = h('span', { class: 'muted' });
    const set = (which, v) => { if (which === 'from') p.from = Math.max(0, Math.min(p.to - 0.1, v)); else p.to = Math.min(p.secs, Math.max(p.from + 0.1, v)); vid.currentTime = which === 'from' ? p.from : Math.max(p.from, p.to - 0.05); };
    drawTrim = () => {
      const pc = (t) => `${(t / p.secs) * 100}%`;
      a.style.left = pc(p.from); b.style.left = pc(p.to); left.style.width = pc(p.from); right.style.left = pc(p.to); right.style.right = 0; head.style.left = pc(Math.min(p.secs, vid.currentTime || 0));
      if (document.activeElement !== from) from.value = clipTime(p.from); if (document.activeElement !== to) to.value = clipTime(p.to); len.textContent = `${clipTime(p.to - p.from)} long`;
    };
    let drag = '';
    const at = (e) => { const r = bar.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.x) / r.width)) * p.secs; };
    bar.addEventListener('pointerdown', (e) => { const r = bar.getBoundingClientRect(), x = e.clientX - r.x, xa = (p.from / p.secs) * r.width, xb = (p.to / p.secs) * r.width, da = Math.abs(x - xa), db = Math.abs(x - xb); drag = Math.min(da, db) < 18 ? (da < db || (da === db && x < xa) ? 'from' : 'to') : 'head'; try { bar.setPointerCapture(e.pointerId); } catch {} vid.pause(); move(e); });
    const move = (e) => { if (!drag) return; const t = at(e); if (drag === 'head') vid.currentTime = t; else set(drag, t); drawTrim(); };
    bar.addEventListener('pointermove', move);
    const drop = () => { if (drag && drag !== 'head') { drawParts(); drawEnd(); } drag = ''; }; bar.addEventListener('pointerup', drop); bar.addEventListener('pointercancel', drop);
    const here = () => vid.currentTime, btn = (key, label, fn, title) => h('button', { class: 'btn sm', dataset: { [key]: '1' }, title, onclick: fn }, label);
    trim.append(h('div', { class: 'clipsect' }, h('div', { class: 'cliprow' }, h('button', { class: 'btn sm primary', dataset: { clipPlay: '1' }, onclick: () => play(false) }, '▶ Play this piece'), Clip.parts.length > 1 ? btn('clipPlayAll', '▶ Play all', () => play(true)) : null, h('span', { class: 'clipgrow' }), len), bar,
      h('div', { class: 'cliprow' }, from, h('span', { class: 'muted' }, 'to'), to, btn('clipSetFrom', 'Start here', () => { set('from', here()); drawTrim(); drawParts(); drawEnd(); }, 'Begin this piece at the picture you see'), btn('clipSetTo', 'End here', () => { set('to', here()); drawTrim(); drawParts(); drawEnd(); }, 'End this piece at the picture you see'),
        btn('clipSplit', 'Split here', () => { const t = here(); if (t < p.from + 0.1 || t > p.to - 0.1) return toast('Move to a moment inside this piece first.', 'err'); Clip.parts.splice(Clip.sel + 1, 0, { ...p, key: ++clipSeq, from: t, caps: p.caps.map((c) => ({ ...c })) }); p.to = t; draw(); }, 'Make two pieces of this one, so you can drop or move one of them'))));
    fill(); drawTrim();
    if (!p.strip) io.strip(p).then((s) => { p.strip = s; for (const q of Clip.parts) if (!q.strip && (q.file || q.path || q.upload) === (p.file || p.path || p.upload)) q.strip = s; if (cur() === p) { fill(); look(); } drawParts(); }).catch(() => { p.strip = []; });
  }

  // ---- the pieces ----
  function drawParts() {
    const move = (i, d) => { const [x] = Clip.parts.splice(i, 1); Clip.parts.splice(i + d, 0, x); Clip.sel = i + d; draw(); };
    const small = (label, title, key, i, fn, off) => h('button', { class: 'btn sm', title, 'aria-label': title, disabled: off, dataset: { [key]: String(i) }, onclick: (e) => { e.stopPropagation(); fn(); } }, label);
    clear(parts).append(...Clip.parts.map((p, i) => h('div', { class: 'clippart' + (i === Clip.sel ? ' on' : ''), dataset: { clipPart: String(i) }, onclick: () => { if (i !== Clip.sel) pick(i); } },
      h('i', { class: 'clipmini', style: p.strip?.find(Boolean) ? { backgroundImage: `url(${p.strip[Math.min(p.strip.length - 1, Math.floor((p.from / p.secs) * p.strip.length))] || p.strip.find(Boolean)})` } : {} }),
      h('div', { class: 'clipgrow' }, h('div', { class: 'one' }, `${i + 1}. ${p.name || 'Video'}`), h('div', { class: 'muted' }, `${clipTime(p.from)} to ${clipTime(p.to)}${p.caps.length ? ' · captions' : ''}`)),
      Clip.parts.length > 1 ? small('↑', 'Move up', 'clipUp', i, () => move(i, -1), i === 0) : null, Clip.parts.length > 1 ? small('↓', 'Move down', 'clipDown', i, () => move(i, 1), i === Clip.parts.length - 1) : null,
      small('✕', 'Remove this piece', 'clipRemove', i, () => { Clip.parts.splice(i, 1); Clip.sel = Math.max(0, Math.min(Clip.sel - (i < Clip.sel ? 1 : 0), Clip.parts.length - 1)); draw(); }))), ...(Clip.parts.length ? [adder()] : []));
  }

  function drawShape() {
    const p = cur(); clear(shape); if (!p) return;
    const reshaped = Clip.parts.some((q) => Math.abs(q.w / q.h - ({ tall: 9 / 16, square: 1, wide: 16 / 9 }[Clip.shape] || Clip.parts[0].w / Clip.parts[0].h)) > 0.02);
    shape.append(h('div', { class: 'clipsect' }, ...sect('Shape', chips(CLIP_SHAPES, Clip.shape, (v) => { Clip.shape = v; drawShape(); look(); drawEnd(); }, 'clipShape')),
      reshaped ? chips([['fill', 'Fill the frame'], ['blur', 'Show all, blurred edges']], Clip.fit, (v) => { Clip.fit = v; drawShape(); look(); }, 'clipFit') : null,
      reshaped && Clip.fit === 'fill' ? h('label', { class: 'cliprow' }, h('span', { class: 'muted' }, 'Part to keep'), h('input', { type: 'range', min: 0, max: 100, value: p.pos * 100, class: 'clipgrow', dataset: { clipPos: '1' }, 'aria-label': 'Which part of the picture to keep', oninput: (e) => { p.pos = e.target.value / 100; look(); } })) : null));
  }

  // ---- captions ----
  function drawCaps() {
    const p = cur(); clear(capBox); if (!p) return;
    const listening = Clip.job?.kind === 'hear', any = Clip.parts.some((q) => q.caps.length);
    const row = (c) => { const time = (k) => h('input', { type: 'text', inputMode: 'decimal', class: 'cliptime', value: clipTime(c[k]), 'aria-label': k === 'from' ? 'Caption starts' : 'Caption ends', onfocus: () => { vid.currentTime = c.from + 0.01; }, onchange: (e) => { const v = clipSecs(e.target.value); if (Number.isFinite(v)) c[k] = Math.max(0, Math.min(p.secs, v)); if (c.to <= c.from) c.to = Math.min(p.secs, c.from + 1); p.caps.sort((x, y) => x.from - y.from); drawCaps(); showCaption(); } });
      return h('div', { class: 'cliprow clipline', dataset: { clipLine: '1' } }, time('from'), time('to'), h('input', { type: 'text', class: 'clipgrow', value: c.text, maxLength: 300, placeholder: 'What it should say', 'aria-label': 'Caption', onfocus: () => { vid.pause(); vid.currentTime = c.from + 0.01; }, oninput: (e) => { c.text = e.target.value; showCaption(); } }), h('button', { class: 'btn sm', title: 'Remove this caption', 'aria-label': 'Remove this caption', onclick: () => { p.caps.splice(p.caps.indexOf(c), 1); drawCaps(); drawParts(); showCaption(); } }, '✕')); };
    const sel = (key, list) => { const s = h('select', { dataset: { ['clipCap' + key[0].toUpperCase() + key.slice(1)]: '1' }, 'aria-label': 'Captions: ' + key, onchange: (e) => { Clip.caps[key] = e.target.value; look(); } }, list.map(([v, l]) => h('option', { value: v }, l))); s.value = Clip.caps[key]; return s; };
    capBox.append(h('div', { class: 'clipsect' }, ...sect(Clip.parts.length > 1 ? `Captions on piece ${Clip.sel + 1}` : 'Captions', p.caps.length ? h('div', { class: 'cliplines' }, p.caps.map(row)) : null,
      h('div', { class: 'cliprow' }, h('button', { class: 'btn sm', dataset: { clipCapAdd: '1' }, onclick: () => { const t = Math.max(p.from, Math.min(p.to - 0.2, vid.currentTime || p.from)); p.caps.push({ from: Math.round(t * 10) / 10, to: Math.min(p.to, Math.round((t + 2.5) * 10) / 10), text: '' }); p.caps.sort((x, y) => x.from - y.from); drawCaps(); drawParts(); [...capBox.querySelectorAll('.clipline input.clipgrow')].find((i) => !i.value)?.focus(); } }, 'Add a caption here'),
        p.audio ? h('button', { class: 'btn sm', dataset: { clipHear: '1' }, disabled: !!Clip.job, onclick: () => hear(p) }, listening ? 'Listening…' : 'Write them from the speech') : null),
      listening ? h('div', {}, progress(Clip.job)) : null,
      any ? h('div', { class: 'cliprow' }, sel('look', [['outline', 'White'], ['yellow', 'Yellow'], ['box', 'White on a dark box']]), sel('place', [['bottom', 'At the bottom'], ['middle', 'In the middle'], ['top', 'At the top']]), sel('size', [['s', 'Small'], ['m', 'Medium'], ['l', 'Large']])) : null)));
  }
  async function hear(p) {
    vid.pause(); Clip.job = { kind: 'hear', pct: 0, stage: 'Listening' }; drawCaps(); drawEnd();
    try { const got = await io.hear(p); p.caps = [...p.caps.filter((c) => c.to <= p.from || c.from >= p.to), ...got].sort((x, y) => x.from - y.from); toast(got.length ? `${got.length} caption${got.length === 1 ? '' : 's'} written. Read them through: a model can mishear.` : 'No speech was found in this piece.'); }
    catch (e) { if (!/stopped/i.test(String(e.message || e))) clipSay(e); }
    Clip.job = null; if (box.isConnected) { drawCaps(); drawParts(); drawEnd(); showCaption(); }
  }

  // ---- sound ----
  function drawSound() {
    clear(sound); if (!Clip.parts.length) return;
    const slide = (label, key, value, set) => { const out = h('span', { class: 'muted', style: { minWidth: '3.4em', textAlign: 'right' } }, value + '%'); return h('label', { class: 'cliprow' }, h('span', { class: 'muted', style: { minWidth: '6.5em' } }, label), h('input', { type: 'range', min: 0, max: 150, step: 5, value, class: 'clipgrow', dataset: { [key]: '1' }, oninput: (e) => { set(+e.target.value); out.textContent = e.target.value + '%'; look(); } }), out); };
    const m = Clip.music;
    sound.append(h('div', { class: 'clipsect' }, ...sect('Sound', slide('Video sound', 'clipSound', Clip.sound, (v) => { Clip.sound = v; }),
      m ? h('div', { class: 'cliprow' }, h('span', { class: 'one clipgrow' }, '♪ ' + m.name), h('label', { class: 'cliprow' }, h('span', { class: 'muted' }, 'from'), h('input', { type: 'text', inputMode: 'decimal', class: 'cliptime', value: clipTime(m.from || 0), 'aria-label': 'Where in the music to begin', dataset: { clipMusicFrom: '1' }, onchange: (e) => { const v = clipSecs(e.target.value); m.from = Number.isFinite(v) ? v : 0; e.target.value = clipTime(m.from); } })), h('button', { class: 'btn sm', dataset: { clipMusicOff: '1' }, title: 'Remove the music', 'aria-label': 'Remove the music', onclick: () => { Clip.music = null; drawSound(); } }, '✕')) : null,
      m ? slide('Music', 'clipMusicVol', m.volume, (v) => { m.volume = v; }) : h('div', {}, h('button', { class: 'btn sm', dataset: { clipMusic: '1' }, onclick: async () => { try { const x = await io.music(); if (x) { Clip.music = { volume: 40, from: 0, ...x }; drawSound(); } } catch (e) { clipSay(e); } } }, 'Add music')),
      m ? h('div', { class: 'muted' }, 'It repeats if the clip is longer, and fades out at the end. Post only music you may use.') : null)));
  }

  // ---- making it ----
  const progress = (j) => { const pct = j.pct || 0; return h('div', { class: 'making', dataset: { clipProgress: String(pct) }, role: 'progressbar', 'aria-valuenow': String(pct), 'aria-valuemin': '0', 'aria-valuemax': '100' }, h('div', { class: 'bar' }, h('i', { style: { width: pct + '%' } })), h('div', { class: 'cliprow', style: { marginTop: '6px' } }, h('span', { class: 'muted clipgrow' }, `${j.stage || 'Working'} · ${pct}%`), h('button', { class: 'btn sm', dataset: { clipStop: '1' }, onclick: () => io.stop().catch(clipSay) }, 'Stop'))); };
  function drawEnd() {
    clear(end); if (!Clip.parts.length) return;
    const making = Clip.job?.kind === 'make', r = Clip.result;
    const name = h('input', { type: 'text', maxLength: 120, value: Clip.name, placeholder: 'Name in the Gallery (optional)', 'aria-label': 'Name in the Gallery', dataset: { clipName: '1' }, oninput: (e) => { Clip.name = e.target.value; } });
    end.append(h('div', { class: 'clipsect' }, making ? progress(Clip.job) : h('div', { style: { display: 'grid', gap: '8px' } }, name, h('div', { class: 'cliprow' }, h('button', { class: 'btn primary', dataset: { clipMake: '1' }, disabled: !!Clip.job, onclick: make }, 'Make the clip'), h('span', { class: 'muted', dataset: { clipTotal: '1' } }, `${clipTime(clipTotal())} long. Your videos stay as they are.`))),
      Clip.error ? h('div', { class: 'err', dataset: { clipError: '1' } }, Clip.error) : null,
      r ? h('div', { class: 'card', dataset: { clipResult: r.file } }, h('b', {}, 'Your clip is ready'), h('div', { class: 'muted' }, `${r.name} · ${r.w}×${r.h} · ${clipTime(r.secs)}. It is in your Gallery.`), h('div', { class: 'cliprow', style: { marginTop: '8px' } }, h('button', { class: 'btn sm primary', dataset: { clipView: '1' }, onclick: () => io.gallery(r) }, 'Watch it'), h('button', { class: 'btn sm', dataset: { clipQueue: '1' }, onclick: () => io.queue(r) }, 'Put in the Post queue'), h('button', { class: 'btn sm', dataset: { clipNew: '1' }, onclick: () => { Object.assign(Clip, { parts: [], sel: 0, music: null, name: '', result: null, error: '' }); draw(); } }, 'Start a new one'))) : null));
  }
  async function make() {
    vid.pause(); Clip.error = ''; Clip.result = null; Clip.job = { kind: 'make', pct: 0, stage: 'Making the clip' }; drawEnd(); drawCaps();
    const only = Clip.parts[0].name || '', name = Clip.name.trim() || (only ? `Clip from “${only.replace(/\.\w{2,4}$/, '').slice(0, 80)}”` : 'Edited clip');
    try { await io.make({ parts: Clip.parts.map((p) => ({ ...io.ref(p), name: p.name, from: p.from, to: p.to, pos: p.pos, caps: p.caps })), shape: Clip.shape, fit: Clip.fit, caps: Clip.caps, sound: Clip.sound, music: Clip.music && { ...io.musicRef(Clip.music), volume: Clip.music.volume, from: Clip.music.from }, name }); }
    catch (e) { Clip.job = null; Clip.error = String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); drawEnd(); drawCaps(); }
  }
  clipLive = (e) => {
    if (e.busy) { const same = Clip.job?.kind === e.kind; Clip.job = { kind: e.kind, pct: e.pct, stage: e.stage }; if (box.isConnected) { const el = $('[data-clip-progress]', box); if (same && el) el.replaceWith(progress(Clip.job)); else { drawEnd(); drawCaps(); } } return; }
    if (e.kind === 'make') { Clip.job = null; if (e.result?.ok) Clip.result = e.result; else if (e.result && !e.result.stopped) Clip.error = e.result.error; if (box.isConnected) { drawEnd(); drawCaps(); } }
  };

  const adder = () => h('div', { class: 'cliprow' }, h('button', { class: 'btn sm' + (Clip.parts.length ? '' : ' primary'), dataset: { clipAddGallery: '1' }, onclick: async () => { const l = await clipFromGallery(io); if (l.length) { await clipAdd(io, l); draw(); } } }, 'Add from the Gallery'), h('button', { class: 'btn sm', dataset: { clipAddOwn: '1' }, onclick: async () => { try { const l = await io.own(); if (l?.length) { await clipAdd(io, l); draw(); } } catch (e) { clipSay(e); } } }, io.ownLabel));
  const addTop = h('div');
  function draw() {
    const has = Clip.parts.length > 0; stageBox.hidden = !has;
    clear(addTop); if (!has) addTop.append(h('div', { class: 'clipsect' }, h('div', { class: 'muted' }, 'Choose one video to cut, or several to join. Then set the shape, captions and music.'), adder()));
    drawParts();
    drawTrimBox(); drawShape(); drawCaps(); drawSound(); drawEnd();
    if (has) load(); else { vid.pause(); vid.removeAttribute('src'); delete vid.dataset.key; }
  }
  box.append(h('div', { class: 'clipedit', dataset: { clipEditor: '1' } }, h('div', { class: 'clipmain' }, addTop, stageBox, trim), h('div', { class: 'clipside' }, parts, shape, capBox, sound, end)));
  io.ready().then((r) => { if (!r.ok) { clear(box).append(h('div', { class: 'card err', dataset: { clipMissing: '1' } }, r.why)); return; } if (r.busy) { Clip.job = { kind: r.kind, pct: r.pct, stage: r.stage }; } else if (Clip.job) { Clip.job = null; if (r.last?.ok) Clip.result = r.last; else if (r.last && !r.last.stopped) Clip.error = r.last.error; } drawEnd(); drawCaps(); }).catch(clipSay);
  draw();
  return { draw };
}
