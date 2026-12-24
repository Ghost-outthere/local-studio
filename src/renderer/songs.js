// "Music": a few words become a piece without singing, made on the PC. One screen for the PC and the phone page, and also the
// window that opens when a short or a clip wants music. `io` does the talking:
//   state() make(ask) again(id) stop() name(id, name) drop(id)   sound(id) -> an address that plays
//   save(piece, button) saveLabel   own() ownLabel -> a sound file from this device
'use strict';

const SONG_IDEAS = ['Calm piano', 'Warm acoustic guitar', 'Lofi beat', 'Happy ukulele', 'Epic orchestra', 'Dark and tense'];
const songTime = (s) => `${Math.floor(Math.round(s) / 60)}:${String(Math.round(s) % 60).padStart(2, '0')}`;
const Song = { about: '', secs: 60 }; // what was typed is still there after a look at something else
let songLive = null;

// use: { what, secs, words, name, take(piece) } when a short or a clip asks for music
function songMaker(box, io, use) {
  const W = use ? { about: '', secs: 0 } : Song, fits = (use?.words || '').trim().length >= 20, ask = h('div'), list = h('div', { class: 'songs' }), fail = (e) => toast(plainErr(e), 'err');
  let St = null, shown = '', fresh = '', past = '';
  const long = () => W.secs || Math.max(10, Math.min(240, Math.ceil(use?.secs || 60)));
  const start = async (fn) => { try { await fn(); } catch (e) { fail(e); } };

  function drawAsk() {
    const j = St.job, l = St.last, old = $('[data-song-about]', ask), had = old && document.activeElement === old, at = had ? [old.selectionStart, old.selectionEnd] : null;
    const ta = h('textarea', { rows: 2, maxLength: 400, value: W.about, 'aria-label': 'What the music should be like', dataset: { songAbout: '1' }, placeholder: fits ? `Leave this empty and the music fits your ${use.what}. Or say what you want, for example: calm piano` : 'For example: calm piano with soft strings, slow and warm', oninput: () => { W.about = ta.value; } });
    clear(ask).append(h('div', { class: 'clipsect' }, h('b', {}, use ? 'Make new music' : 'What should it be like?'), ta,
      h('div', { class: 'cliprow' }, SONG_IDEAS.map((x) => h('button', { class: 'btn sm', dataset: { songIdea: x }, onclick: () => { W.about = ta.value = x; } }, x))),
      h('div', { class: 'cliprow' }, h('span', { class: 'muted' }, 'Length'), [...(use ? [[0, `Like the ${use.what}`]] : []), ...St.lengths.map((n) => [n, n < 60 ? n + ' s' : n / 60 + ' min'])].map(([n, t]) => h('button', { class: 'btn sm' + (W.secs === n ? ' primary' : ''), 'aria-pressed': String(W.secs === n), dataset: { songSecs: String(n) }, onclick: () => { W.secs = n; drawAsk(); } }, t))),
      j ? workBar(j, () => io.stop().catch(fail), 'songProgress') : h('div', { class: 'cliprow' }, h('button', { class: 'btn' + (use && St.list.length ? '' : ' primary'), dataset: { songMake: '1' }, onclick: () => start(() => io.make({ about: W.about, words: W.about.trim() ? '' : use?.words || '', secs: long(), name: W.about.trim() ? '' : use?.name || '' })) }, 'Make the music'), h('span', { class: 'muted songhint' }, 'The first piece takes about 3 minutes, because the model has to load. More follow quickly.')),
      l && !l.ok && JSON.stringify(l) !== past ? h('div', { class: l.stopped ? 'muted' : 'err', dataset: { songError: '1' } }, l.error) : null));
    if (had) { const n = $('[data-song-about]', ask); n.focus(); n.setSelectionRange(...at); }
  }

  // ---- what there is ----
  const hear = async (m) => { try { await Sound.play('song:' + m.id, io.sound(m.id), () => { if (box.isConnected) drawList(); }); drawList(); } catch (e) { if (e.name === 'NotAllowedError') toast('It is ready. Tap Listen again to hear it.'); else if (e.name !== 'AbortError') fail(e); drawList(); } };
  function card(m) {
    const on = Sound.id === 'song:' + m.id, el = Sound.el, small = (label, key, fn, cls = '') => h('button', { class: 'btn sm' + cls, dataset: { [key]: m.id }, onclick: fn }, label);
    const time = h('span', { class: 'muted' }, songTime(on ? el.currentTime : m.secs)), at = on ? h('input', { type: 'range', class: 'clipgrow', min: 0, max: m.secs, step: 0.5, value: el.currentTime, 'aria-label': 'Where it is playing', dataset: { songAt: m.id }, oninput: () => { el.currentTime = +at.value; } }) : null;
    if (on) el.ontimeupdate = () => { if (!box.isConnected) return Sound.stop(); at.value = el.currentTime; time.textContent = songTime(el.currentTime); };
    return h('div', { class: 'card song' + (m.id === fresh ? ' new' : ''), dataset: { song: m.id } }, h('div', { class: 'cliprow' }, h('b', { class: 'clipgrow one' }, m.name), on ? null : time), m.about.toLowerCase() === m.name.toLowerCase() ? null : h('div', { class: 'muted' }, m.about), on ? h('div', { class: 'cliprow' }, at, time) : null,
      h('div', { class: 'cliprow' }, small(on ? '❚❚ Stop' : '▶ Listen', 'songPlay', () => (on ? Sound.stop() : hear(m))), use ? small('Use this', 'songUse', () => use.take({ song: m.id, name: m.name }), ' primary') : [
        small('Another version', 'songAgain', () => start(() => io.again(m.id))),
        small('Rename', 'songName', () => { const i = h('input', { type: 'text', maxLength: 80, value: m.name, 'aria-label': 'Name' }); modal({ title: 'Rename', body: i, buttons: [{ label: 'Cancel' }, { label: 'Save', primary: true, onclick: async () => { if (!i.value.trim()) return false; await io.name(m.id, i.value); } }] }); }),
        io.save ? small(io.saveLabel, 'songSave', (e) => { const b = e.currentTarget; start(() => io.save(m, b)); }) : null,
        small('Delete', 'songDrop', async () => { if (await confirmBox('Delete this music?', `“${m.name}” goes to the Recycle Bin of the PC. Clips and shorts that are finished keep their sound.`)) start(async () => { if (Sound.id === 'song:' + m.id) Sound.stop(); await io.drop(m.id); }); }),
      ]));
  }
  function drawList() { clear(list); if (St.list.length || !use) list.append(h('b', {}, 'Your music'), ...(St.list.length ? St.list.map(card) : [h('div', { class: 'muted' }, 'Nothing here yet. What you make stays on the PC and can be used in your shorts and clips.')])); }

  function take(s) {
    const was = St; St = s; if (!box.isConnected && was) return; if (!was && use) past = JSON.stringify(s.last);
    if (s.done?.ok) { fresh = s.done.id; if (!use) Song.about = ''; W.about = ''; }
    const j = s.job, key = JSON.stringify([!!j, s.last, !!s.list.length]), bar = $('[data-song-progress]', ask);
    if (key !== shown || !was) { shown = key; drawAsk(); } else if (j && bar) bar.replaceWith(workBar(j, () => io.stop().catch(fail), 'songProgress'));
    if (!was || s.done || JSON.stringify(was.list) !== JSON.stringify(s.list)) drawList();
  }
  songLive = (s) => { if (box.isConnected) take(s); };
  box.append(h('div', { class: 'songmaker', dataset: { songMaker: '1' } }, ...(use ? [list, ask] : [ask, list])));
  io.state().then(take).catch(fail);
}

// a short or a clip wants music: one of yours, a new one, or a file from this device. Gives back what was chosen, or nothing
const songChoice = (io, use) => new Promise((done) => {
  let got = null; const box = h('div'), dlg = modal({ title: 'Add music', wide: true, body: box, onClose: () => { if (String(Sound.id).startsWith('song:')) Sound.stop(); done(got); },
    buttons: [{ label: io.ownLabel, onclick: async () => { got = await io.own(); if (!got) return false; } }, { label: 'Cancel' }] });
  songMaker(box, io, { ...use, take: (m) => { got = m; dlg.close(); } });
});
