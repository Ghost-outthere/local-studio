// The clip editor: one screen, used by the PC window and by the phone page. `io` does the talking for each of them:
//   info(part) strip(part) hear(part) make(spec) stop() ready()   src(part) -> an address the video plays from
//   own() -> videos from this device   music(use) -> a sound file or a piece made here   list(offset) thumb(file) -> videos in the Gallery
//   queue(result) and gallery(result) -> where a finished clip goes next
//   voices() speak(ask) sound(id) write(ask) -> the narrator   known(part) moments(part) -> the best moments of a long video
//   follow(part, shape) -> where the speaker is   batch(ask) -> several finished clips at once   drafts() -> where those wait
'use strict';

const Clip = { parts: [], sel: 0, shape: '', fit: 'fill', caps: { look: 'outline', place: 'bottom', size: 'm' }, sound: 100, music: null, voice: null, name: '', follow: false, set: { count: 4, cut: 'follow', caps: 'outline' }, batch: null, job: null, result: null, error: '' };
const CLIP_LONG = 45; // seconds from which looking for the best moments makes sense
let clipSeq = 0, clipLive = null;
const clipTime = (s) => { const t = Math.round(Math.max(0, s) * 10) / 10; return `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`; };
const clipSecs = (v) => { const m = /^\s*(?:(\d+):)?(?:(\d+):)?(\d+(?:[.,]\d+)?)\s*$/.exec(String(v)); if (!m) return NaN; const n = parseFloat(m[3].replace(',', '.')); return m[2] !== undefined ? +m[1] * 3600 + +m[2] * 60 + n : m[1] !== undefined ? +m[1] * 60 + n : n; };
const clipTotal = () => Clip.parts.reduce((n, p) => n + p.to - p.from, 0);
const CLIP_SHAPES = [['', 'As it is'], ['tall', 'Upright 9:16'], ['square', 'Square'], ['wide', 'Wide 16:9']];
// where the cut sits at a moment, from what follow() found: [from, to, place at the beginning, place at the end]
const clipPlace = (moves, t) => { const m = moves.find((x) => t < x[1]) || moves.at(-1); return m[1] - m[0] < 1e-6 ? m[2] : m[2] + (m[3] - m[2]) * Math.max(0, Math.min(1, (t - m[0]) / (m[1] - m[0]))); };
const clipSay = (e) => toast(String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'err');

// what you are working on is kept on this device: a phone closes a page when it likes, and an app gets restarted
const CLIP_KEEP = 'ls-clip', CLIP_DAY = 86400000; // videos sent from a phone stay on the PC for a day
let clipKept = '', clipBack = null;
function clipKeep() {
  const c = Clip, some = (o, keys) => Object.fromEntries(keys.map((k) => [k, o[k]])), job = ['make', 'moments', 'batch'].includes(c.job?.kind) ? { kind: c.job.kind } : null;
  const s = c.parts.length ? JSON.stringify({ parts: c.parts.map((p) => some(p, ['file', 'path', 'upload', 'name', 'from', 'to', 'pos', 'caps', 'track'])), ...some(c, ['sel', 'shape', 'fit', 'follow', 'set', 'batch', 'caps', 'sound', 'music', 'name', 'took', 'about', 'result']), voice: c.voice && some(c.voice, ['text', 'voice', 'rate', 'volume', 'captions']), job }) : '';
  if (s === clipKept) return; clipKept = s;
  try { s ? localStorage.setItem(CLIP_KEEP, JSON.stringify({ at: Date.now(), clip: s })) : localStorage.removeItem(CLIP_KEEP); } catch {}
}
document.addEventListener('visibilitychange', () => document.hidden && clipKeep()); addEventListener('pagehide', () => clipKeep());
// once for each time the page is opened. adding: another video is on its way, so a clip that was finished does not come back
function clipRestore(io, adding) {
  return (clipBack ||= (async () => {
    let k; try { const o = JSON.parse(localStorage.getItem(CLIP_KEEP) || 'null'); if (o && Date.now() - o.at < CLIP_DAY) k = JSON.parse(o.clip); } catch {}
    if (!k?.parts?.length || Clip.parts.length || (adding && k.result)) return;
    const parts = []; let gone = 0;
    for (const p of k.parts) try { const i = await io.info(p); parts.push({ ...p, ...i, name: p.name || i.name, key: ++clipSeq, from: Math.min(p.from, i.secs), to: Math.min(p.to, i.secs), caps: p.caps || [], strip: null }); } catch (e) { if (/no longer|any more/i.test(String(e?.message || e))) gone++; else { clipBack = null; return; } } // the PC does not answer now: it is tried again next time
    if (gone) toast(gone === k.parts.length ? 'The video you were working on is no longer on the PC.' : gone === 1 ? 'One piece of your clip is no longer on the PC.' : `${gone} pieces of your clip are no longer on the PC.`, 'err');
    if (!parts.length) { try { localStorage.removeItem(CLIP_KEEP); } catch {} return; }
    for (const q of ['set', 'follow', 'batch']) if (k[q] === undefined) delete k[q]; // kept by an older version
    Object.assign(Clip, { ...k, parts, sel: Math.max(0, Math.min(k.sel || 0, parts.length - 1)), voice: k.voice ? { ...k.voice, id: '', secs: 0, lines: [], for: '' } : null, error: '' });
  })());
}
async function clipAdd(io, list) {
  if (list?.length) await clipRestore(io, true);
  for (const p of list || []) {
    try { const i = await io.info(p); Clip.parts.push({ ...p, ...i, key: ++clipSeq, from: 0, to: i.secs, pos: 0.5, caps: [], strip: null }); Clip.sel = Clip.parts.length - 1; Clip.result = null; Clip.batch = null; }
    catch (e) { clipSay(e); }
  }
}
const clipFresh = () => { Object.assign(Clip, { parts: [], sel: 0, music: null, voice: null, name: '', took: '', about: '', result: null, batch: null, error: '' }); clipKept = null; clipKeep(); };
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

// finished clips that wait for your OK, at the top of the Post queue
function clipsWaiting(list, io, { setUp, drop }) {
  return h('div', { class: 'clipwaits', dataset: { drafts: String(list.length) } }, list.map((d) => {
    const pic = h('button', { class: 'clipwaitpic', title: 'Watch it', 'aria-label': `Watch “${d.name}”`, dataset: { draftWatch: d.id }, onclick: () => io.gallery(d) }, h('span', { 'aria-hidden': 'true' }, '▶'));
    io.thumb(d.file).then((u) => u && pic.prepend(h('img', { src: u, alt: '' }))).catch(() => {});
    return h('div', { class: 'card clipwait', dataset: { draft: d.id } }, pic, h('div', { class: 'clipsect' }, h('b', {}, d.name), h('div', { class: 'muted' }, `${Math.round(d.secs)} s${d.from ? ` · from “${d.from}”` : ''}`),
      h('div', { class: 'cliprow' }, h('button', { class: 'btn sm primary', dataset: { draftUse: d.id }, onclick: () => setUp(d) }, 'Set up the post'), h('button', { class: 'btn sm', dataset: { draftDrop: d.id }, title: 'Takes it off this list. The clip stays in your Gallery.', onclick: () => drop(d) }, 'Not this one'))));
  }));
}

function clipEditor(box, io) {
  const vid = h('video', { playsInline: true, preload: 'auto', dataset: { clipVideo: '1' } }), capEl = h('div', { class: 'clipcap' }), back = h('div', { class: 'clipback' }), note = h('div', { class: 'clipnote', hidden: true });
  const stage = h('div', { class: 'clipstage' }, back, vid, h('div', { class: 'clipcapbox' }, capEl), note);
  const stageBox = h('div', { class: 'clipstagebox' }, stage), trim = h('div'), best = h('div', { class: 'clipbest' }), parts = h('div', { class: 'cliprows' }), talk = h('div'), shape = h('div'), capBox = h('div'), sound = h('div'), end = h('div');
  const cur = () => Clip.parts[Clip.sel], sect = (title, ...kids) => [h('b', {}, title), ...kids];
  const chips = (list, value, set, key) => h('div', { class: 'cliprow' }, list.map(([v, l]) => h('button', { class: 'btn sm' + (v === value ? ' primary' : ''), dataset: { [key]: v }, 'aria-pressed': String(v === value), onclick: () => set(v) }, l)));
  let all = false, raf = 0, drawTrim = () => {};

  // ---- the picture ----
  // where we are in the whole clip, and what the narrator says there
  const overall = () => Clip.parts.slice(0, Clip.sel).reduce((n, q) => n + q.to - q.from, 0) + Math.max(0, vid.currentTime - (cur()?.from || 0)), voiceEl = new Audio();
  const spoken = () => (Clip.voice?.id && Clip.voice.captions ? Clip.voice.lines.find((l) => overall() >= l.from && overall() < l.to)?.text || '' : '');
  const alongside = async () => {
    const v = Clip.voice; if (vid.paused || !v?.id || !vid.isConnected) { voiceEl.pause(); return; }
    if (voiceEl.dataset.id !== v.id) { voiceEl.dataset.id = v.id; try { voiceEl.src = await io.sound(v.id); } catch { return; } }
    const t = overall(); if (t >= v.secs) { voiceEl.pause(); vid.volume = Math.min(1, Clip.sound / 100); return; }
    voiceEl.volume = Math.min(1, v.volume / 100); vid.volume = Math.min(1, Clip.sound / 100) * 0.3;
    if (Math.abs(voiceEl.currentTime - t) > 0.35) voiceEl.currentTime = t; if (voiceEl.paused) voiceEl.play().catch(() => {});
  };
  const captionAt = (p, t) => (p?.caps || []).find((c) => t >= c.from && t < c.to)?.text || spoken();
  const showCaption = () => { const p = cur(); capEl.textContent = p ? captionAt(p, vid.currentTime) : ''; };
  // what follow() found, as long as it still fits this piece
  const tracked = () => { const p = cur(), t = p?.track; return Clip.follow && Clip.fit === 'fill' && t && t.shape === Clip.shape && p.from >= t.from - 0.05 && p.to <= t.to + 0.05 ? t : null; };
  const place = () => { const p = cur(), t = tracked(); if (!p) return; const at = t?.moves?.length ? clipPlace(t.moves, vid.currentTime - t.from) : p.pos; vid.style.objectPosition = `${at * 100}% ${at * 100}%`; };
  const look = () => {
    const p = cur(); if (!p) return;
    const first = Clip.parts[0], ratio = { tall: 9 / 16, square: 1, wide: 16 / 9 }[Clip.shape] || first.w / first.h, blur = Clip.fit === 'blur';
    stage.style.aspectRatio = String(ratio); stage.style.setProperty('--ratio', String(ratio));
    vid.style.objectFit = blur ? 'contain' : 'cover'; place();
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
    cancelAnimationFrame(raf); const p = cur(); if (!p || !vid.isConnected) { voiceEl.pause(); return; }
    showCaption(); place(); drawTrim(); alongside();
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
    if (voiceEl.src && Clip.voice?.id === voiceEl.dataset.id) voiceEl.play().catch(() => {}); // iPhones only start a sound from inside a tap; alongside() puts it in the right place
    vid.play().catch((e) => { if (e.name === 'NotAllowedError') toast('It is ready. Tap play to hear it.'); });
  };
  const pick = (i) => { Clip.sel = i; drawParts(); drawTrimBox(); drawBest(); drawShape(); drawCaps(); load(); };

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

  // ---- the best moments of a long video ----
  const sameSource = (p, q) => (p.file || p.path || p.upload) === (q.file || q.path || q.upload);
  function drawBest() {
    const p = cur(); clear(best); if (!p || p.secs < CLIP_LONG || !p.audio) return;
    const busy = Clip.job?.kind === 'moments', m = p.best;
    if (m === undefined) { p.best = null; io.known(p).then((r) => { for (const q of Clip.parts) if (sameSource(p, q)) q.best = r || null; if (r && box.isConnected) drawBest(); }).catch(() => {}); }
    const time = (s) => { const t = Math.round(s); return t >= 3600 ? `${Math.floor(t / 3600)}:${String(Math.floor(t / 60) % 60).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}` : `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };
    const use = (x) => { p.from = x.from; p.to = x.to; if (!Clip.name || Clip.name === Clip.took) Clip.name = Clip.took = x.score ? x.title : ''; vid.currentTime = x.from; drawTrimBox(); drawParts(); drawBest(); drawEnd(); if (x.text && !Clip.job && !p.caps.some((c) => c.to > p.from && c.from < p.to)) hear(p); };
    const add = (x) => { Clip.parts.push({ ...p, key: ++clipSeq, from: x.from, to: x.to, caps: [] }); draw(); toast('Added as another piece.'); };
    best.append(drawSet(p), h('div', { class: 'clipsect', dataset: { clipBest: '1' } }, ...sect('Best moments', busy ? progress(Clip.job) : null,
      m && !busy ? [m.failed ? h('div', { class: 'err' }, 'The speech could not be read: ' + m.failed) : null, m.silent && !m.failed ? h('div', { class: 'muted' }, 'Nobody speaks in this video, so these are only the places where it gets loud.') : null, m.clipped ? h('div', { class: 'muted' }, 'This video is very long, so only its liveliest hour of talk was read.') : null,
        m.list.length ? h('div', { class: 'cliplines clipmoments' }, m.list.map((x, i) => { const on = Math.abs(p.from - x.from) < 0.05 && Math.abs(p.to - x.to) < 0.05; return h('div', { class: 'clippart clipmoment' + (on ? ' on' : ''), dataset: { moment: String(i) } }, h('div', { class: 'clipgrow' }, h('b', {}, x.title), h('div', { class: 'muted' }, `${time(x.from)} to ${time(x.to)} · ${Math.round(x.to - x.from)} s${x.score ? ` · ${Math.min(10, Math.round(x.score))} of 10` : ''}`), h('div', {}, x.why)),
          h('div', { class: 'cliprow' }, h('button', { class: 'btn sm primary', dataset: { momentUse: String(i) }, onclick: () => use(x) }, 'Use'), Clip.parts.length < 30 ? h('button', { class: 'btn sm', title: 'Add it to this clip as another piece', dataset: { momentAdd: String(i) }, onclick: () => add(x) }, '+') : null)); })) : h('div', { class: 'muted' }, 'Nothing in this video stood out.')] : null,
      busy ? null : h('div', { class: 'cliprow' }, h('button', { class: 'btn sm' + (m ? '' : ' primary'), dataset: { clipFind: '1' }, disabled: !!Clip.job, onclick: () => find(p) }, m ? 'Look again' : 'Find the best moments'), m ? null : h('span', { class: 'muted clipgrow' }, `A model listens to the whole video and suggests clips. Works best when people talk. Allow about ${Math.max(1, Math.round(p.secs / 60 / 4))} minute${Math.round(p.secs / 60 / 4) > 1 ? 's' : ''}.`)))));
  }
  // ---- several finished clips at once ----
  function drawSet(p) {
    const busy = Clip.job?.kind === 'batch', set = Clip.set, b = Clip.batch, sel = (key, label, list) => { const s = h('select', { dataset: { ['set' + key[0].toUpperCase() + key.slice(1)]: '1' }, 'aria-label': label, onchange: () => { set[key] = key === 'count' ? +s.value : s.value; } }, list.map(([v, l]) => h('option', { value: String(v) }, l))); s.value = String(set[key]); return s; };
    const mins = Math.max(1, Math.round((p.best ? 0 : p.secs / 60 / 4) + set.count * 0.5)), many = (n) => `${n} clip${n === 1 ? '' : 's'}`;
    return h('div', { class: 'clipsect', dataset: { clipSet: '1' } }, ...sect('Finished clips in one go', busy ? progress(Clip.job) : [
      h('div', { class: 'muted' }, 'The best moments of this video become upright clips, all by themselves. They go to your Gallery and wait in the Post queue for your OK.'),
      h('div', { class: 'cliprow' }, sel('count', 'How many clips', [3, 4, 5, 8].map((n) => [n, `Up to ${n} clips`])), sel('cut', 'What to keep in the picture', [['follow', 'Follow the speaker'], ['middle', 'Keep the middle'], ['blur', 'Show all, blurred edges']]), sel('caps', 'Captions', [['outline', 'White captions'], ['yellow', 'Yellow captions'], ['box', 'Captions on a dark box'], ['', 'No captions']])),
      h('div', { class: 'cliprow' }, h('button', { class: 'btn sm primary', dataset: { setMake: '1' }, disabled: !!Clip.job, onclick: () => several(p) }, 'Make the clips'), h('span', { class: 'muted clipgrow' }, `Allow about ${mins} minute${mins > 1 ? 's' : ''}. You can keep using the app.`))],
    b && !busy ? h('div', { class: 'card', dataset: { setDone: String(b.made.length) } }, h('b', {}, b.stopped ? `Stopped. ${many(b.made.length)} ${b.made.length === 1 ? 'was' : 'were'} finished before.` : `${many(b.made.length)} ${b.made.length === 1 ? 'is' : 'are'} ready`),
      ...b.made.map((x) => h('div', { class: 'cliprow', style: { marginTop: '6px' } }, h('span', { class: 'clipgrow' }, x.name, h('span', { class: 'muted' }, ` · ${Math.round(x.secs)} s`)), h('button', { class: 'btn sm', dataset: { setWatch: x.file }, onclick: () => io.gallery(x) }, 'Watch it'))),
      b.few && !b.stopped ? h('div', { class: 'muted' }, 'No more moments than these stood out.') : null, b.note ? h('div', { class: 'muted' }, b.note) : null, b.failed?.length ? h('div', { class: 'err' }, `${many(b.failed.length)} could not be made: ${b.failed[0].error}`) : null,
      h('div', { class: 'cliprow', style: { marginTop: '8px' } }, h('button', { class: 'btn sm primary', dataset: { setQueue: '1' }, onclick: () => io.drafts() }, 'Open the Post queue'))) : null));
  }
  async function several(p) {
    vid.pause(); Clip.batch = null; Clip.error = ''; Clip.job = { kind: 'batch', pct: 0, stage: 'Looking for the best moments' }; drawAll();
    const { count, cut, caps } = Clip.set;
    try { await io.batch({ part: { ...io.ref(p), name: p.name }, count, follow: cut === 'follow', fit: cut === 'blur' ? 'blur' : 'fill', caps: caps ? { ...Clip.caps, look: caps } : false }); } catch (e) { clipSay(e); Clip.job = null; drawAll(); }
  }
  const drawAll = () => { drawBest(); drawShape(); drawCaps(); drawTalk(); drawEnd(); };
  async function find(p) {
    vid.pause(); Clip.error = ''; Clip.job = { kind: 'moments', pct: 0, stage: 'Looking for loud moments' }; drawBest(); drawCaps(); drawEnd();
    try { await io.moments(p); } catch (e) { clipSay(e); Clip.job = null; drawBest(); drawCaps(); drawEnd(); }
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
      ...(reshaped && Clip.fit === 'fill' && Clip.shape ? speakerRow(p) : []),
      reshaped && Clip.fit === 'fill' && (!Clip.follow || !Clip.shape || tracked()?.faces === 0) ? h('label', { class: 'cliprow' }, h('span', { class: 'muted' }, 'Part to keep'), h('input', { type: 'range', min: 0, max: 100, value: p.pos * 100, class: 'clipgrow', dataset: { clipPos: '1' }, 'aria-label': 'Which part of the picture to keep', oninput: (e) => { p.pos = e.target.value / 100; look(); } })) : null));
  }

  // ---- the cut follows the one who speaks ----
  function speakerRow(p) {
    const t = tracked(), busy = Clip.job?.kind === 'follow';
    return [chips([['', 'Stay in one place'], ['1', 'Follow the speaker']], Clip.follow ? '1' : '', (v) => { Clip.follow = !!v; if (v && !tracked()) return seek(p); drawShape(); look(); }, 'clipFollow'),
      !Clip.follow ? null : busy ? progress(Clip.job) : h('div', { class: 'cliprow', dataset: { clipFollowed: t ? String(t.people) : '' } }, h('span', { class: 'muted clipgrow' }, !t ? 'This piece is new or has changed. The speaker is looked for when the clip is made.' : !t.faces ? 'No face was found in this piece, so the cut stays in one place.' : `${t.people === 1 ? 'One person' : t.people + ' people'} found. Play it to see the picture move along.`), t ? null : h('button', { class: 'btn sm', dataset: { clipSeek: '1' }, disabled: !!Clip.job, onclick: () => seek(p) }, 'Look now'))];
  }
  async function seek(p) {
    vid.pause(); Clip.job = { kind: 'follow', pct: 0, stage: 'Looking for the speaker' }; drawAll(); const shape = Clip.shape;
    try { const t = await io.follow(p, shape); p.track = { ...t, shape }; } catch (e) { if (!/stopped/i.test(String(e.message || e))) clipSay(e); if (!p.track) Clip.follow = false; }
    Clip.job = null; if (box.isConnected) { drawAll(); look(); }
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
    vid.pause(); Clip.job = { kind: 'hear', pct: 0, stage: 'Listening' }; drawCaps(); drawEnd(); drawBest(); drawTalk();
    try { const got = await io.hear(p); p.caps = [...p.caps.filter((c) => c.to <= p.from || c.from >= p.to), ...got].sort((x, y) => x.from - y.from); toast(got.length ? `${got.length} caption${got.length === 1 ? '' : 's'} written. Read them through: a model can mishear.` : 'No speech was found in this piece.'); }
    catch (e) { if (!/stopped/i.test(String(e.message || e))) clipSay(e); }
    Clip.job = null; if (box.isConnected) { drawCaps(); drawParts(); drawEnd(); drawBest(); drawTalk(); showCaption(); }
  }

  // ---- the narrator ----
  const stale = () => { const v = Clip.voice; return !!v && !!v.text.trim() && v.for !== [v.text.trim(), v.voice, v.rate].join('|'); };
  let voices = null;
  function drawTalk() {
    clear(talk); if (!Clip.parts.length) return; const v = Clip.voice, busy = ['speak', 'write'].includes(Clip.job?.kind);
    if (!v) return void talk.append(h('div', { class: 'clipsect' }, ...sect('Narrator', h('div', { class: 'cliprow' }, h('button', { class: 'btn sm', dataset: { clipVoice: '1' }, onclick: () => { Clip.voice = { text: '', voice: '', rate: 1.05, volume: 100, captions: true, id: '', secs: 0, lines: [], for: '' }; drawTalk(); $('[data-clip-voice-text]', talk)?.focus(); } }, 'Add a narrator'), h('span', { class: 'muted clipgrow' }, 'A voice reads your text over the clip, with captions.')))));
    if (!voices) io.voices().then((l) => { voices = l; drawTalk(); }).catch(() => { voices = []; drawTalk(); });
    const about = () => { const n = (v.text.match(/\S+/g) || []).length, s = v.id && !stale() ? v.secs : (n / 2.8) / v.rate; return !n ? `Your clip is ${Math.round(clipTotal())} s long, which is about ${Math.round(clipTotal() * 2.6)} words.` : `${v.id && !stale() ? 'Takes' : 'Takes about'} ${Math.round(s)} s, and the clip is ${Math.round(clipTotal())} s.${s > clipTotal() + 0.5 ? ' Its last picture stays until the words are over.' : ''}`; };
    const line = h('div', { class: 'muted', dataset: { clipVoiceAbout: '1' } }, about()), ta = h('textarea', { rows: 4, value: v.text, maxLength: 5000, placeholder: 'What the narrator should say', 'aria-label': 'What the narrator should say', dataset: { clipVoiceText: '1' }, oninput: () => { v.text = ta.value; line.textContent = about(); hearBtn.disabled = !!Clip.job || !v.text.trim(); hearBtn.textContent = v.id && !stale() ? '▶ Play it' : '▶ Hear it'; } });
    const opts = (list, value, key, label, set) => { const s = h('select', { dataset: { [key]: '1' }, 'aria-label': label, onchange: () => { set(s.value); drawTalk(); } }, list.map(([a, b]) => h('option', { value: a }, b))); s.value = String(value); if (s.selectedIndex < 0) s.selectedIndex = 0; return s; };
    if (voices?.length && !voices.some((x) => x.id === v.voice)) v.voice = voices[0].id;
    const hearBtn = h('button', { class: 'btn sm primary', dataset: { clipVoiceHear: '1' }, disabled: !!Clip.job || !v.text.trim(), onclick: async () => { if (stale() || !v.id) { if (!(await say())) return; } vid.pause(); vid.currentTime = Clip.parts[0].from; play(true); } }, v.id && !stale() ? '▶ Play it' : '▶ Hear it');
    talk.append(h('div', { class: 'clipsect' }, ...sect('Narrator', ta, line, h('div', { class: 'cliprow' }, voices ? opts(voices.length ? voices.map((x) => [x.id, x.name]) : [['', 'No voice found']], v.voice, 'clipVoiceWho', 'Voice', (x) => { v.voice = x; }) : h('span', { class: 'muted' }, 'Looking for voices…'), opts([['0.85', 'Slow'], ['1', 'Normal'], ['1.05', 'A little faster'], ['1.15', 'Fast'], ['1.3', 'Very fast']], v.rate, 'clipVoiceRate', 'Speed', (x) => { v.rate = Number(x); }),
      io.ownVoices ? h('button', { class: 'btn sm', dataset: { clipOwnVoice: '1' }, title: 'Your narrator speaks in a voice of your own', disabled: !!Clip.job, onclick: async () => { const id = await io.ownVoices(); voices = await io.voices().catch(() => voices); if (id && voices.some((x) => x.id === 'q:' + id) && Clip.voice) Clip.voice.voice = 'q:' + id; if (box.isConnected) drawTalk(); } }, 'Your voices…') : null),
      busy ? progress(Clip.job) : h('div', { class: 'cliprow' }, hearBtn, h('button', { class: 'btn sm', dataset: { clipVoiceWrite: '1' }, disabled: !!Clip.job, onclick: write }, 'Write it for me'), h('button', { class: 'btn sm', dataset: { clipVoiceCaps: '1' }, 'aria-pressed': String(v.captions), onclick: () => { v.captions = !v.captions; drawTalk(); showCaption(); } }, v.captions ? 'Captions on' : 'Captions off'), h('span', { class: 'clipgrow' }), h('button', { class: 'btn sm', title: 'Remove the narrator', 'aria-label': 'Remove the narrator', dataset: { clipVoiceOff: '1' }, onclick: () => { Clip.voice = null; voiceEl.pause(); drawTalk(); look(); } }, '✕')))));
  }
  // the text becomes sound; true when it worked
  async function say() {
    const v = Clip.voice, key = [v.text.trim(), v.voice, v.rate].join('|'); Clip.job = { kind: 'speak', pct: 0, stage: 'The narrator is speaking' }; drawTalk(); drawEnd(); drawCaps(); drawBest();
    let ok = false; try { const r = await io.speak({ text: v.text, voice: v.voice, rate: v.rate }); Object.assign(v, { id: r.id, secs: r.secs, lines: r.lines, for: key }); ok = true; } catch (e) { if (!/stopped/i.test(String(e.message || e))) clipSay(e); }
    Clip.job = null; if (box.isConnected) { drawTalk(); drawEnd(); drawCaps(); drawBest(); } return ok;
  }
  function write() {
    const v = Clip.voice, ta = h('textarea', { rows: 4, value: Clip.about || '', maxLength: 3000, placeholder: 'What happens in the clip, and what people should know. If you leave this empty, the model goes by the pictures.', dataset: { clipAbout: '1' } });
    modal({ title: 'What is the clip about?', body: h('div', { style: { display: 'grid', gap: '10px' } }, ta, h('div', { class: 'muted' }, `A model writes about ${Math.round(clipTotal())} seconds of text. Read it through before you use it: a model can be wrong.`)), buttons: [{ label: 'Cancel' }, { label: 'Write it', primary: true, onclick: () => { Clip.about = ta.value; (async () => {
      Clip.job = { kind: 'write', pct: 0, stage: 'Writing the text' }; drawTalk(); drawEnd(); drawCaps(); drawBest();
      try { v.text = (await io.write({ about: ta.value, secs: clipTotal(), parts: Clip.parts.map((p) => ({ ...io.ref(p), from: p.from, to: p.to })) })).text; } catch (e) { if (!/stopped/i.test(String(e.message || e))) clipSay(e); }
      Clip.job = null; if (box.isConnected) { drawTalk(); drawEnd(); drawCaps(); drawBest(); }
    })(); } }] });
  }

  // ---- sound ----
  function drawSound() {
    clear(sound); if (!Clip.parts.length) return;
    const slide = (label, key, value, set) => { const out = h('span', { class: 'muted', style: { minWidth: '3.4em', textAlign: 'right' } }, value + '%'); return h('label', { class: 'cliprow' }, h('span', { class: 'muted', style: { minWidth: '6.5em' } }, label), h('input', { type: 'range', min: 0, max: 150, step: 5, value, class: 'clipgrow', dataset: { [key]: '1' }, oninput: (e) => { set(+e.target.value); out.textContent = e.target.value + '%'; look(); } }), out); };
    const m = Clip.music;
    sound.append(h('div', { class: 'clipsect' }, ...sect('Sound', slide('Video sound', 'clipSound', Clip.sound, (v) => { Clip.sound = v; }),
      m ? h('div', { class: 'cliprow' }, h('span', { class: 'one clipgrow' }, '♪ ' + m.name), h('label', { class: 'cliprow' }, h('span', { class: 'muted' }, 'from'), h('input', { type: 'text', inputMode: 'decimal', class: 'cliptime', value: clipTime(m.from || 0), 'aria-label': 'Where in the music to begin', dataset: { clipMusicFrom: '1' }, onchange: (e) => { const v = clipSecs(e.target.value); m.from = Number.isFinite(v) ? v : 0; e.target.value = clipTime(m.from); } })), h('button', { class: 'btn sm', dataset: { clipMusicOff: '1' }, title: 'Remove the music', 'aria-label': 'Remove the music', onclick: () => { Clip.music = null; drawSound(); } }, '✕')) : null,
      m ? slide('Music', 'clipMusicVol', m.volume, (v) => { m.volume = v; }) : h('div', {}, h('button', { class: 'btn sm', dataset: { clipMusic: '1' }, onclick: async () => { try { const x = await io.music({ what: 'clip', secs: clipTotal(), words: [Clip.voice?.text || '', ...Clip.parts.flatMap((p) => (p.caps || []).map((c) => c.text))].join(' '), name: Clip.name || Clip.parts[0]?.name || '' }); if (x) { Clip.music = { volume: 40, from: 0, ...x }; drawSound(); } } catch (e) { clipSay(e); } } }, 'Add music')),
      m ? h('div', { class: 'muted' }, 'It repeats if the clip is longer, and fades out at the end.' + (m.song ? '' : ' Post only music you may use.')) : null)));
  }

  // ---- making it ----
  const progress = (j) => { const pct = j.pct || 0; return h('div', { class: 'making', dataset: { clipProgress: String(pct) }, role: 'progressbar', 'aria-valuenow': String(pct), 'aria-valuemin': '0', 'aria-valuemax': '100' }, h('div', { class: 'bar' }, h('i', { style: { width: pct + '%' } })), h('div', { class: 'cliprow', style: { marginTop: '6px' } }, h('span', { class: 'muted clipgrow' }, `${j.stage || 'Working'} · ${pct}%`), h('button', { class: 'btn sm', dataset: { clipStop: '1' }, onclick: () => io.stop().catch(clipSay) }, 'Stop'))); };
  function drawEnd() {
    clear(end); if (!Clip.parts.length) return;
    const making = Clip.job?.kind === 'make', r = Clip.result;
    const name = h('input', { type: 'text', maxLength: 120, value: Clip.name, placeholder: 'Name in the Gallery (optional)', 'aria-label': 'Name in the Gallery', dataset: { clipName: '1' }, oninput: (e) => { Clip.name = e.target.value; } });
    end.append(h('div', { class: 'clipsect' }, making ? progress(Clip.job) : h('div', { style: { display: 'grid', gap: '8px' } }, name, h('div', { class: 'cliprow' }, h('button', { class: 'btn primary', dataset: { clipMake: '1' }, disabled: !!Clip.job, onclick: make }, 'Make the clip'), h('span', { class: 'muted', dataset: { clipTotal: '1' } }, `${clipTime(clipTotal())} long. Your videos stay as they are.`))),
      Clip.error ? h('div', { class: 'err', dataset: { clipError: '1' } }, Clip.error) : null,
      r ? h('div', { class: 'card', dataset: { clipResult: r.file } }, h('b', {}, 'Your clip is ready'), h('div', { class: 'muted' }, `${r.name} · ${r.w}×${r.h} · ${clipTime(r.secs)}. It is in your Gallery.`), r.note ? h('div', { class: 'muted' }, r.note) : null, h('div', { class: 'cliprow', style: { marginTop: '8px' } }, h('button', { class: 'btn sm primary', dataset: { clipView: '1' }, onclick: () => io.gallery(r) }, 'Watch it'), h('button', { class: 'btn sm', dataset: { clipQueue: '1' }, onclick: () => io.queue(r) }, 'Put in the Post queue'), io.share ? h('button', { class: 'btn sm', dataset: { share: '1' }, onclick: (e) => io.share(r, e.currentTarget) }, 'Share') : null, h('button', { class: 'btn sm', dataset: { clipNew: '1' }, onclick: () => { clipFresh(); draw(); } }, 'Start a new one'))) : null));
  }
  async function make() {
    vid.pause(); Clip.error = ''; Clip.result = null; if (stale() && !(await say())) return;
    Clip.job = { kind: 'make', pct: 0, stage: 'Making the clip' }; drawEnd(); drawCaps();
    const only = Clip.parts[0].name || '', name = Clip.name.trim() || (only ? `Clip from “${only.replace(/\.\w{2,4}$/, '').slice(0, 80)}”` : 'Edited clip');
    try { await io.make({ parts: Clip.parts.map((p) => ({ ...io.ref(p), name: p.name, from: p.from, to: p.to, pos: p.pos, follow: Clip.follow && Clip.fit === 'fill', caps: p.caps })), shape: Clip.shape, fit: Clip.fit, caps: Clip.caps, sound: Clip.sound, music: Clip.music && { ...io.musicRef(Clip.music), volume: Clip.music.volume, from: Clip.music.from }, voice: Clip.voice?.id && Clip.voice.text.trim() ? { id: Clip.voice.id, at: 0, volume: Clip.voice.volume, captions: Clip.voice.captions } : null, name }); }
    catch (e) { Clip.job = null; Clip.error = String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); drawEnd(); drawCaps(); }
  }
  function batchDone(r) { if (!r) return; for (const q of Clip.parts) delete q.best; if (r.ok || r.made?.length) Clip.batch = { made: r.made, failed: r.failed || [], note: r.note || '', few: !!r.few, stopped: !!r.stopped }; else if (!r.stopped && box.isConnected) clipSay(r.error); }
  clipLive = (e) => {
    if (e.busy) { const same = Clip.job?.kind === e.kind; Clip.job = { kind: e.kind, pct: e.pct, stage: e.stage }; if (box.isConnected) { const el = $('[data-clip-progress]', box); if (same && el) el.replaceWith(progress(Clip.job)); else drawAll(); } return; }
    if (e.kind === 'batch') { Clip.job = null; batchDone(e.result); if (box.isConnected) drawAll(); return; }
    if (e.kind === 'moments') {
      Clip.job = null; if (e.result && !e.result.ok && !e.result.stopped) { if (box.isConnected) clipSay(e.result.error); }
      for (const q of Clip.parts) if (e.result?.ok) delete q.best; // asked for again below, for the piece in view
      if (box.isConnected) { drawBest(); drawCaps(); drawEnd(); drawTalk(); } return;
    }
    // listening, speaking and writing may have been started on the other screen (PC or phone)
    if (['hear', 'speak', 'write', 'follow'].includes(e.kind) && Clip.job?.kind === e.kind) { Clip.job = null; if (box.isConnected) drawAll(); return; }
    if (e.kind === 'make') { Clip.job = null; if (e.result?.ok) Clip.result = e.result; else if (e.result && !e.result.stopped) Clip.error = e.result.error; if (box.isConnected) { drawEnd(); drawCaps(); drawBest(); drawTalk(); } }
  };

  const adder = () => h('div', { class: 'cliprow' }, h('button', { class: 'btn sm' + (Clip.parts.length ? '' : ' primary'), dataset: { clipAddGallery: '1' }, onclick: async () => { const l = await clipFromGallery(io); if (l.length) { await clipAdd(io, l); draw(); } } }, 'Add from the Gallery'), h('button', { class: 'btn sm', dataset: { clipAddOwn: '1' }, onclick: async () => { try { const l = await io.own(); if (l?.length) { await clipAdd(io, l); draw(); } } catch (e) { clipSay(e); } } }, io.ownLabel), Clip.parts.length ? h('button', { class: 'btn sm', dataset: { clipClear: '1' }, onclick: async () => { if (!(await confirmBox('Start over?', 'This clears the clip you are working on. Your videos and finished clips stay as they are.', 'Start over', false))) return; clipFresh(); draw(); } }, 'Start over') : null);
  const addTop = h('div');
  function draw() {
    const has = Clip.parts.length > 0; stageBox.hidden = !has;
    clear(addTop); if (!has) addTop.append(h('div', { class: 'clipsect' }, h('div', { class: 'muted' }, 'Choose one video to cut, or several to join. Then set the shape, captions and music.'), adder()));
    drawParts();
    drawTrimBox(); drawBest(); drawShape(); drawCaps(); drawTalk(); drawSound(); drawEnd();
    if (has) load(); else { vid.pause(); vid.removeAttribute('src'); delete vid.dataset.key; }
  }
  box.append(h('div', { class: 'clipedit', dataset: { clipEditor: '1' } }, h('div', { class: 'clipmain' }, addTop, stageBox, trim), h('div', { class: 'clipside' }, parts, best, shape, capBox, talk, sound, end)));
  const keeper = setInterval(() => { clipKeep(); if (!box.isConnected) clearInterval(keeper); }, 1500), had = Clip.parts.length;
  clipRestore(io).then(() => { if (!had && Clip.parts.length) draw(); return io.ready(); }).then((r) => { if (!r.ok) { clear(box).append(h('div', { class: 'card err', dataset: { clipMissing: '1' } }, r.why)); return; } if (r.busy) { Clip.job = { kind: r.kind, pct: r.pct, stage: r.stage }; } else if (Clip.job) { Clip.job = null; if (r.last?.kind === 'moments') { for (const q of Clip.parts) delete q.best; } else if (r.last?.kind === 'batch') batchDone(r.last); else if (r.last?.ok) Clip.result = r.last; else if (r.last && !r.last.stopped) Clip.error = r.last.error; } drawEnd(); drawCaps(); drawBest(); drawTalk(); }).catch(clipSay);
  draw();
  return { draw };
}
