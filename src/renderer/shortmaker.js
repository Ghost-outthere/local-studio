// "Make a short": a topic, a script in scenes, a picture for each, a narrator, and one upright video. One screen for the PC and the
// phone page, like the clip editor. `io` does the talking:
//   state() save(patch) fresh() write() draw(id) listen(id) make() stop()   voices() sound(id) -> an address that plays
//   thumb(file) ownPic() -> a picture in the Gallery   music(use) models()   view(result) edit(result) queue(result) pic(file)
'use strict';

const RATES = [['0.85', 'Slow'], ['1', 'Normal'], ['1.05', 'A little faster'], ['1.15', 'Fast'], ['1.3', 'Very fast']];
const picker = (list, value, key, label, set) => { const s = h('select', { dataset: { [key]: '1' }, 'aria-label': label, onchange: () => set(s.value) }, list.map(([v, l]) => h('option', { value: v }, l))); s.value = String(value); if (s.selectedIndex < 0) s.selectedIndex = 0; return s; };
const plainErr = (e) => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const workBar = (j, stop, key = 'shortProgress') => { const pct = j.pct || 0; return h('div', { class: 'making', dataset: { [key]: String(pct) }, role: 'progressbar', 'aria-valuenow': String(pct), 'aria-valuemin': '0', 'aria-valuemax': '100' }, h('div', { class: 'bar' }, h('i', { style: { width: pct + '%' } })), h('div', { class: 'cliprow', style: { marginTop: '6px' } }, h('span', { class: 'muted clipgrow' }, `${j.stage || 'Working'} · ${pct}%`), h('button', { class: 'btn sm', dataset: { shortStop: '1' }, onclick: stop }, 'Stop'))); };
// one sound at a time, wherever it was started
const Sound = { el: null, id: '', async play(id, src, onEnd) { this.stop(); const el = (this.el = new Audio(await src)); this.id = id; this.end = onEnd; el.onended = () => this.stop(); el.onpause = () => { if (this.el === el) this.stop(); }; await el.play(); }, stop() { const { el, end } = this; this.el = null; this.id = ''; this.end = null; if (el) { el.onpause = null; el.pause(); } end?.(); } };

let shortLive = null;
function shortMaker(box, io) {
  let St = null, saving = 0, voices = null, ids = '', wantPlay = '';
  const cards = new Map(), idea = h('div'), list = h('div', { class: 'shortscenes' }), opts = h('div', { class: 'shortopts' }), end = h('div');
  const sect = (title, ...kids) => h('div', { class: 'clipsect' }, h('b', {}, title), ...kids);
  const chips = (items, value, key, set) => h('div', { class: 'cliprow' }, items.map(([v, l]) => h('button', { class: 'btn sm' + (v === value ? ' primary' : ''), dataset: { [key]: String(v) }, 'aria-pressed': String(v === value), onclick: () => set(v) }, l)));
  const fail = (e) => toast(plainErr(e), 'err');
  // what was typed is sent a moment later, and always before anything is started
  let waiting = {};
  const later = (patch) => { Object.assign(waiting, patch); clearTimeout(saving); saving = setTimeout(() => flush().catch(fail), 700); };
  const flush = async () => { clearTimeout(saving); saving = 0; if (!Object.keys(waiting).length) return; const p = waiting; waiting = {}; take(await io.save(p)); };
  const set = async (patch) => { Object.assign(waiting, patch); try { await flush(); } catch (e) { fail(e); } };
  const start = async (fn) => { try { await flush(); await fn(); } catch (e) { fail(e); } };
  const scenes = () => St.scenes.map(({ id, say, show }) => ({ id, say, show }));
  const typing = (el) => document.activeElement === el;
  // a new state from the PC. What is being typed here is newer than what comes in
  function take(s) {
    if (!s) return;
    if (waiting.scenes) s = { ...s, scenes: waiting.scenes.map((w, i) => ({ pic: '', secs: 0, id: 'new' + i, ...s.scenes.find((q) => q.id === w.id), ...w })) };
    if (waiting.topic !== undefined) s = { ...s, topic: waiting.topic };
    const was = St; St = s; if (!box.isConnected) return;
    if (!was || was.own !== s.own || was.secs !== s.secs || was.look !== s.look || String(was.cast) !== String(s.cast) || !!was.job !== !!s.job || (!was.scenes.length) !== (!s.scenes.length)) drawIdea();
    drawScenes(); if (!was || JSON.stringify([was.voice, was.rate, was.motion, was.caps, was.music, !was.scenes.length]) !== JSON.stringify([s.voice, s.rate, s.motion, s.caps, s.music, !s.scenes.length])) drawOpts();
    drawEnd();
  }

  // somebody chosen after the script was written is not in it by himself
  const playing = () => { const el = h('div', { class: 'muted', hidden: true, dataset: { castAbsent: '1' } }); if (St.cast?.length && St.scenes.length) io.cast.list().then((l) => { const all = St.cast.map((id) => l.find((c) => c.id === id)).filter(Boolean), n = all.filter((c) => !St.scenes.some((x) => castNamed(castLinked(x.show, all), [c]).list.length)).map((c) => c.name); el.hidden = !n.length; el.textContent = `${n.join(', ').replace(/, ([^,]*)$/, ' and $1')} ${n.length > 1 ? 'are' : 'is'} in no picture yet. Write it again, or put the name into what a picture shows.`; }).catch(() => {}); return el; };
  function drawIdea() {
    const old = $('[data-short-topic]', idea), had = old && typing(old), at = had ? [old.selectionStart, old.selectionEnd] : null;
    const ta = h('textarea', { rows: St.own ? 7 : 3, value: St.topic, maxLength: 6000, dataset: { shortTopic: '1' }, 'aria-label': St.own ? 'Your text' : 'What the short is about', placeholder: St.own ? 'Paste the words the narrator should say. They stay exactly as they are.' : 'For example: the pitcher who left the mound to chase fire trucks', oninput: () => { St.topic = ta.value; later({ topic: ta.value }); } }), hint = St.own ? null : h('div', { class: 'muted' }, 'Put in the facts that you know. The model uses those first and has less to guess.');
    const model = h('select', { dataset: { shortModel: '1' }, 'aria-label': 'Model that writes', onchange: () => set({ model: model.value }) }, h('option', { value: 'auto' }, 'Model: automatic'), io.models().map((m) => h('option', { value: m.name }, m.display))); model.value = St.model; if (model.selectedIndex < 0) model.selectedIndex = 0;
    clear(idea).append(sect(St.own ? 'Your text' : 'What is it about?', chips([[false, 'Write it for me'], [true, 'I have my own text']], St.own, 'shortOwn', (v) => set({ own: v, topic: ta.value })), ta, hint, castPlay(io.cast, St.cast || [], (v) => set({ cast: v })), playing(),
      St.own ? null : h('div', { class: 'cliprow' }, h('span', { class: 'muted' }, 'Length'), ...St.lengths.map((n) => h('button', { class: 'btn sm' + (St.secs === n ? ' primary' : ''), dataset: { shortSecs: String(n) }, onclick: () => set({ secs: n }) }, n + ' s'))),
      h('div', { class: 'cliprow' }, h('span', { class: 'muted' }, 'Look'), picker(St.looks.map((l) => [l.id, l.name]), St.look, 'shortLook', 'Look of the pictures', (v) => set({ look: v })), model),
      h('div', { class: 'cliprow' }, h('button', { class: 'btn' + (St.scenes.length ? '' : ' primary'), dataset: { shortWrite: '1' }, disabled: !!St.job, onclick: async () => {
        if (St.scenes.length && !(await confirmBox('Write it again?', `This replaces the ${St.scenes.length} scene${St.scenes.length === 1 ? '' : 's'} you have now. Pictures already made stay in the Gallery.`, 'Write it again', false))) return;
        start(() => io.write());
      } }, St.scenes.length ? 'Write it again' : St.own ? 'Divide it into scenes' : 'Write the script'))));
    if (had) { const n = $('[data-short-topic]', idea); n.focus(); n.setSelectionRange(...at); }
  }

  // ---- scenes ----
  // marks on nearly every scene help nobody: then it is said once, above them
  const mostly = () => { const n = St.scenes.filter((x) => x.added).length; return n >= 5 && n > St.scenes.length * 0.8; }, warn = h('div', { class: 'muted', dataset: { shortWarn: '1' } });
  function sceneCard(x) {
    const now = () => St.scenes.find((q) => q.id === x.id), at = () => St.scenes.findIndex((q) => q.id === x.id);
    const change = (k, v) => { const q = now(); if (q) { q[k] = v; later({ scenes: scenes() }); } };
    const say = h('textarea', { rows: 2, value: x.say, maxLength: 600, 'aria-label': 'What the narrator says', placeholder: 'What the narrator says', dataset: { sceneSay: x.id }, oninput: () => change('say', say.value) });
    const show = h('textarea', { rows: 2, value: x.show, maxLength: 800, 'aria-label': 'What the picture shows', placeholder: 'What the picture shows', class: 'shortshow', dataset: { sceneShow: x.id }, oninput: () => change('show', show.value) });
    const more = h('div', { class: 'shortadded', dataset: { sceneAdded: x.id }, hidden: true });
    const pic = h('button', { class: 'shortpic', title: 'Look at this picture', dataset: { scenePic: x.id }, onclick: () => { const q = now(); if (q?.pic) io.pic(q.pic); } }), num = h('b', {}), note = h('span', { class: 'muted' });
    const small = (label, title, key, fn) => h('button', { class: 'btn sm', title, 'aria-label': title, dataset: { [key]: x.id }, onclick: fn }, label);
    const move = (d) => { const i = at(), l = St.scenes; if (i + d < 0 || i + d >= l.length) return; const [q] = l.splice(i, 1); l.splice(i + d, 0, q); drawScenes(); later({ scenes: scenes() }); };
    const play = small('▶ Listen', 'Hear the narrator say this', 'sceneListen', () => { if (Sound.id === x.id) return Sound.stop(); start(async () => { const r = await io.listen(x.id); if (r.voice) hearIt(x.id, r.voice); else wantPlay = x.id; }); });
    const redo = small('New picture', 'Make another picture for this scene', 'sceneDraw', () => start(() => io.draw(x.id)));
    const own = small('Own picture', 'Use a picture of your own', 'sceneOwn', () => start(async () => { const f = await io.ownPic(); if (f) take(await io.setPic(x.id, f)); }));
    const old = io.archive ? small('Archive photo', 'Look for a real photo in the free archives', 'sceneArchive', async () => { const f = await io.archive(''); if (f) start(async () => take(await io.setPic(x.id, f))); }) : null;
    const el = h('div', { class: 'card shortscene', dataset: { scene: x.id } }, pic, h('div', { class: 'shorttext' }, h('div', { class: 'cliprow' }, num, note, h('span', { class: 'clipgrow' }), small('↑', 'Move up', 'sceneUp', () => move(-1)), small('↓', 'Move down', 'sceneDown', () => move(1)), small('✕', 'Remove this scene', 'sceneRemove', () => { St.scenes.splice(at(), 1); drawScenes(); later({ scenes: scenes() }); })), say, more, show, h('div', { class: 'cliprow' }, play, redo, own, old)));
    let shown = null;
    return { el, update() {
      const q = now(), i = at(); if (!q) return;
      num.textContent = String(i + 1); note.textContent = [q.secs ? q.secs.toFixed(1) + ' s' : '', q.moves && St.motion === 'moving' ? 'moves' : ''].filter(Boolean).join(' · ');
      if (!typing(say) && say.value !== q.say) say.value = q.say; if (!typing(show) && show.value !== q.show) show.value = q.show;
      more.hidden = !q.added || mostly(); more.textContent = more.hidden ? '' : `Not in your text${q.added === '?' ? '' : ': ' + q.added}. Check this.`;
      const busy = St.job?.id === x.id && ['draw', 'make'].includes(St.job.kind);
      pic.classList.toggle('busy', busy); pic.dataset.old = q.old ? '1' : ''; pic.disabled = !q.pic; redo.textContent = q.pic ? 'New picture' : 'Make picture'; redo.disabled = own.disabled = !!St.job; if (old) old.disabled = !!St.job; play.disabled = !!St.job; play.textContent = Sound.id === x.id ? '❚❚ Stop' : '▶ Listen';
      if (shown !== q.pic) { shown = q.pic; clear(pic); if (q.pic) io.thumb(q.pic).then((u) => { if (u && shown === q.pic) clear(pic).append(h('img', { src: u, alt: 'Picture of scene ' + (i + 1) })); }).catch(() => {}); else pic.append(h('span', { class: 'muted' }, 'No picture yet')); }
    } };
  }
  function drawScenes() {
    const key = St.scenes.map((x) => x.id).join();
    if (key !== ids) {
      ids = key; for (const id of [...cards.keys()]) if (!St.scenes.some((x) => x.id === id)) cards.delete(id);
      for (const x of St.scenes) if (!cards.has(x.id)) cards.set(x.id, sceneCard(x));
      const focus = document.activeElement; clear(list);
      if (St.scenes.length) list.append(h('b', {}, St.title || 'Scenes'), warn, ...St.scenes.map((x) => cards.get(x.id).el), h('div', {}, h('button', { class: 'btn sm', dataset: { sceneAdd: '1' }, onclick: () => set({ scenes: [...scenes(), { say: '', show: '' }] }) }, 'Add a scene')));
      if (list.contains(focus)) focus.focus();
    }
    const marked = St.scenes.some((x) => x.added);
    warn.textContent = mostly() ? 'Change what you like. Most of this is not in what you wrote: the model added it and can be wrong. Check it before you post it.' : marked ? 'Change what you like. The model added what is marked below, and it can be wrong. Check that before you post it.' : 'Change what you like. A model wrote this and can be wrong, so check names, dates and numbers before you post it.';
    for (const c of cards.values()) c.update();
  }
  const hearIt = async (id, voice) => { try { await Sound.play(id, io.sound(voice), () => { if (box.isConnected) cards.get(id)?.update(); }); cards.get(id)?.update(); } catch (e) { if (e.name === 'NotAllowedError') toast('It is ready. Tap Listen again to hear it.'); else if (e.name !== 'AbortError') fail(e); cards.get(id)?.update(); } };

  // ---- voice, movement, captions, music ----
  function drawOpts() {
    clear(opts); if (!St.scenes.length) return;
    const c = St.caps, cap = (p) => set({ caps: { ...c, ...p } }), vs = (voices || []).map((v) => [v.id, v.name]); if (voices && St.voice && !vs.some(([id]) => id === St.voice)) vs.unshift([St.voice, 'The voice you chose (not available now)']);
    opts.append(sect('Narrator', voices ? h('div', { class: 'cliprow' }, picker(vs.length ? vs : [['', 'No voice found']], St.voice || vs[0]?.[0] || '', 'shortVoice', 'Voice', (v) => set({ voice: v })), picker(RATES, St.rate, 'shortRate', 'Speed', (v) => set({ rate: Number(v) })), io.ownVoices ? h('button', { class: 'btn sm', dataset: { shortOwnVoice: '1' }, title: 'Your narrator speaks in a voice of your own', onclick: async () => { const id = await io.ownVoices(); voices = await io.voices().catch(() => voices); if (id && voices.some((v) => v.id === 'q:' + id)) set({ voice: 'q:' + id }); else if (St) drawOpts(); } }, 'Your voices…') : null) : h('div', { class: 'muted' }, 'Looking for voices…')),
      sect('Pictures', chips([['still', 'Slow zoom'], ['moving', 'Moving scenes']], St.motion, 'shortMotion', (v) => set({ motion: v })), h('div', { class: 'muted' }, St.motion === 'moving' ? 'Every picture is turned into a moving scene. That takes longer at first, while the video model loads (up to 6 minutes), and then about 2 to 5 minutes for each one.' : 'The picture moves slowly while the narrator speaks. This is quick.')),
      sect('Captions', h('div', { class: 'cliprow' }, h('button', { class: 'btn sm' + (c.on ? ' primary' : ''), dataset: { shortCaps: '1' }, 'aria-pressed': String(c.on), onclick: () => cap({ on: !c.on }) }, c.on ? 'On' : 'Off'), c.on ? [picker([['outline', 'White'], ['yellow', 'Yellow'], ['box', 'White on a dark box']], c.look, 'shortCapLook', 'Captions: look', (v) => cap({ look: v })), picker([['bottom', 'Bottom'], ['middle', 'Middle'], ['top', 'Top']], c.place, 'shortCapPlace', 'Captions: place', (v) => cap({ place: v })), picker([['s', 'Small'], ['m', 'Medium'], ['l', 'Large']], c.size, 'shortCapSize', 'Captions: size', (v) => cap({ size: v }))] : null)),
      sect('Music', St.music ? h('div', { class: 'cliprow' }, h('span', { class: 'one clipgrow' }, '♪ ' + St.music.name), h('input', { type: 'range', min: 0, max: 100, step: 5, value: St.music.volume, 'aria-label': 'Music volume', dataset: { shortMusicVol: '1' }, onchange: (e) => set({ musicVolume: +e.target.value }) }), h('button', { class: 'btn sm', title: 'Remove the music', 'aria-label': 'Remove the music', dataset: { shortMusicOff: '1' }, onclick: () => set({ music: null }) }, '✕')) : h('div', {}, h('button', { class: 'btn sm', dataset: { shortMusic: '1' }, onclick: async () => { try { const m = await io.music({ what: 'short', secs: St.about, words: St.scenes.map((x) => x.say).join(' '), name: St.title }); if (m) await set({ music: m }); } catch (e) { fail(e); } } }, 'Add music')), h('div', { class: 'muted' }, 'It gets quieter while the narrator speaks.' + (St.music?.made ? '' : ' Post only music you may use.'))));
  }

  function drawEnd() {
    const j = St.job, r = St.result, need = St.scenes.filter((x) => !x.pic || x.old).length, l = St.last;
    const bar = $('[data-short-progress]', end); if (j && bar && end.children.length === 1 && end.firstChild.children.length === 1) return bar.replaceWith(workBar(j, () => io.stop().catch(fail)));
    clear(end); if (!St.scenes.length && !j && !l?.error) return;
    if (j) return end.append(h('div', { class: 'clipsect' }, workBar(j, () => io.stop().catch(fail))));
    const m = Math.floor(St.about / 60), long = m ? `${m} min ${St.about % 60} s` : St.about + ' s';
    end.append(h('div', { class: 'clipsect' },
      l && !l.ok ? h('div', { class: l.stopped ? 'muted' : 'err', dataset: { shortError: '1' } }, l.error) : l?.note ? h('div', { class: 'muted' }, l.note) : null,
      r ? h('div', { class: 'card', dataset: { shortResult: r.file } }, h('b', {}, 'Your short is ready'), h('div', { class: 'muted' }, `${r.name} · ${Math.round(r.secs)} s. It is in your Gallery.`), h('div', { class: 'cliprow', style: { marginTop: '8px' } }, h('button', { class: 'btn sm primary', dataset: { shortView: '1' }, onclick: () => io.view(r) }, 'Watch it'), h('button', { class: 'btn sm', dataset: { shortEdit: '1' }, onclick: () => io.edit(r) }, 'Open in the Clip editor'), h('button', { class: 'btn sm', dataset: { shortQueue: '1' }, onclick: () => io.queue(r) }, 'Put in the Post queue'), io.dub ? h('button', { class: 'btn sm', dataset: { shortDub: '1' }, title: 'The same short, translated and read in another language', onclick: () => io.dub() }, 'Second language…') : null, io.share ? h('button', { class: 'btn sm', dataset: { share: '1' }, onclick: (e) => io.share(r, e.currentTarget) }, 'Share') : null)) : null,
      St.scenes.length ? h('div', { class: 'cliprow' }, h('button', { class: 'btn primary', dataset: { shortMake: '1' }, onclick: () => start(() => io.make()) }, r ? 'Make it again' : 'Make the short'),
        need ? h('button', { class: 'btn', dataset: { shortDraw: '1' }, title: 'See the pictures first', onclick: () => start(() => io.draw()) }, need === St.scenes.length ? 'Only make the pictures' : `Make ${need} missing picture${need === 1 ? '' : 's'}`) : null,
        h('button', { class: 'btn', dataset: { shortNew: '1' }, onclick: async () => { if (!(await confirmBox('Start a new short?', 'The script here is cleared. Finished videos and pictures stay in the Gallery.', 'Start a new one', false))) return; waiting = {}; Sound.stop(); try { take(await io.fresh()); } catch (e) { fail(e); } } }, 'Start a new one'), h('span', { class: 'muted', dataset: { shortAbout: '1' } }, `About ${long} long`)) : null));
  }

  shortLive = (e) => {
    if (!box.isConnected) return; take(e.state);
    if (!e.busy && e.kind === 'speak' && e.result?.ok && wantPlay) { hearIt(wantPlay, e.result.voice); } if (!e.busy) wantPlay = '';
  };
  box.append(h('div', { class: 'clipedit shortmaker', dataset: { shortMaker: '1' } }, h('div', { class: 'shortleft' }, idea, list), h('div', { class: 'clipside' }, opts, end)));
  io.state().then(take).catch(fail);
  io.voices().then((v) => { voices = v; if (St) drawOpts(); }).catch(() => { voices = []; if (St) drawOpts(); });
}
