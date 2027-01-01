/* The check before posting, on the PC and on the phone: what was found in a finished video, each with its time.
   key: “v:” and the number of a video on the board, or “g:” and the name of one in the Gallery
   io: get(key) check(key) stop(key) okay(key, what, on) moment(key, at) -> a picture   src(key) -> the video to play */
'use strict';
let filmLive = null;
// how far it is, on the card of the board
const checkPct = (s) => { const el = s.now && document.querySelector(`[data-checking="${s.now.key}"]`); if (el) el.textContent = `The app is checking it: ${s.now.pct}%`; };
const filmClock = (s) => `${Math.floor(Math.round(s) / 60)}:${String(Math.round(s) % 60).padStart(2, '0')}`;
async function filmCheckDialog(key, io, { start = false, after } = {}) {
  const fail = (e) => toast(String(e?.message || e).replace(/^Error invoking remote method '[^']*': (Error: )?/, ''), 'err'), body = h('div', { class: 'filmcheck', dataset: { filmCheck: key } }); let X = null, dead = false;
  const btn = (text, data, fn, cls = '') => h('button', { class: 'btn sm ' + cls, dataset: data, onclick: async (e) => { const b = e.currentTarget; b.disabled = true; try { await fn(b); } catch (x) { fail(x); } b.disabled = false; } }, text);
  const begin = async () => { await io.check(key); X = await io.get(key); draw(); };
  function row(x) {
    const r = X.result, fine = (r.okay || []).includes(x.key), more = h('div', { class: 'fcmore', hidden: true }); let open = false;
    const show = async (b) => { if (open) { open = false; more.hidden = true; clear(more); return; } const u = await io.moment(key, x.at + Math.min(0.4, ((x.to || x.at) - x.at) / 2)); open = true; more.hidden = false; clear(more); if (u) more.append(h('img', { src: u, alt: `The video at ${filmClock(x.at)}` })); more.append(btn('Play from here', { fcPlay: x.key }, () => play(x.at))); };
    return h('div', { class: 'fcrow' + (fine ? ' fine' : ''), dataset: { fc: x.key, level: x.level } }, x.at === null ? h('span', { class: 'fcat all' }, 'All') : h('button', { class: 'fcat', title: 'Show this moment', 'aria-label': `Show the video at ${filmClock(x.at)}`, dataset: { fcAt: String(x.at) }, onclick: (e) => show(e.currentTarget).catch(fail) }, filmClock(x.at)),
      h('div', { class: 'fctext' }, h('b', {}, x.text), x.hint && !fine ? h('div', { class: 'vidnote' }, x.hint) : null, more), btn(fine ? 'Undo' : 'That is fine', { fcFine: x.key }, async () => { X = await io.okay(key, x.key, !fine); draw(); }));
  }
  async function play(at) { const src = await io.src(key), v = h('video', { src, controls: true, playsInline: true, style: { width: '100%', maxHeight: '64vh', background: '#000', borderRadius: '8px' } }); v.addEventListener('loadedmetadata', () => { v.currentTime = Math.max(0, at - 1); v.play().catch(() => {}); }, { once: true }); modal({ title: X?.name || 'Video', body: v, wide: true, buttons: [{ label: 'Close' }], onClose: () => { v.pause(); v.removeAttribute('src'); } }); }
  function draw() {
    if (dead) return; clear(body); const r = X.result, d = X.doing; if (d) return body.append(h('div', { class: 'vidnote', dataset: { fcStage: '1' } }, `${d.stage}${d.pct ? ` · ${d.pct}%` : ''}`), h('div', { class: 'vbar', style: { margin: 0 } }, h('i', { style: { width: d.pct + '%' } })), h('div', {}, btn('Stop', { fcStop: '1' }, () => io.stop(key))));
    if (!r) return body.append(h('div', { class: 'muted' }, 'The app watches the whole video and lists what looks wrong: black or frozen pictures, silent gaps, uneven volume, an ending that is cut off, captions that do not match the script, and a shape or size that does not suit YouTube or TikTok. It changes nothing.'), h('div', {}, btn('Check it', { fcGo: '1' }, begin, 'primary')));
    const left = r.list.filter((x) => !(r.okay || []).includes(x.key)).length;
    body.append(h('div', { class: 'fcsum', dataset: { fcSum: String(left), old: r.old ? '1' : '' } }, h('b', {}, left ? `${left} thing${left === 1 ? '' : 's'} to look at` : r.list.length ? 'You have seen everything that was found' : 'Nothing was found'), h('div', { class: 'vidnote' }, [`${filmClock(r.secs)} long`, `${r.w} × ${r.h}`, r.loud === null ? 'no sound' : `volume ${Math.round(r.loud)} LUFS`, `checked ${ago(r.at)}`].join(' · '))));
    if (r.old) body.append(h('div', { class: 'vnote' }, 'The video was changed after this check. Check it again.')); body.append(...r.list.map(row));
    body.append(h('div', { class: 'vidnote' }, `It finds faults that can be measured. Whether the pictures fit and the story is right, only you can tell.${r.captions ? (r.script ? '' : ' There was no script to compare the captions with.') : ' It found no caption file, so captions in the picture were not read.'}`), h('div', {}, btn('Check again', { fcGo: '1' }, begin, r.old ? 'primary' : '')));
  }
  X = await io.get(key); const me = modal({ title: X.name, body, wide: true, buttons: [{ label: 'Close' }], onClose: () => { dead = true; if (filmLive === live) filmLive = null; after?.(); } });
  const live = async (s) => { if (dead) return; if (s.done?.key === key) { if (!s.done.ok && !s.done.stopped) fail(new Error(s.done.error)); X = await io.get(key).catch(() => X); return draw(); } if (s.now?.key === key) { X.doing = s.now; draw(); } }; filmLive = live; draw(); if (start && !X.doing && (!X.result || X.result.old)) try { await begin(); } catch (e) { fail(e); } return me;
}
