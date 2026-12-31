// Voice notes on the phone: press, talk, put it away. The sound is kept on this phone first (kept.js) and goes to the PC when that
// answers, also when this happens an hour later and with the page closed. The PC writes it out (jots.js there). Locking the phone or
// leaving the page ends a note and keeps it, and every few seconds what was said so far is put aside, so a crash costs little.
'use strict';
const JOT_MOST = 600, JOT_BYTES = 13 * 1048576; // ten minutes, and what the PC takes at once
const Jot = { on: null, asking: false, kind: () => (['idea', 'todo', 'chat'].includes(localStorage.getItem('ls-jot-kind')) ? localStorage.getItem('ls-jot-kind') : 'idea'), chat: () => localStorage.getItem('ls-jot-chat') || 'new' };
const jotMs = (b) => 20000 + (b.sound || '').length / 50, canJot = () => Kept.can && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined';
const jotSoon = () => { if (P.tab === 'jots' && !P.chatId) Jot.fresh?.(); };

async function jotStart() {
  if (Jot.on || Jot.asking) return;
  if (!canJot()) throw new Error('Open this page from its https address (on the PC: Settings, Phone access) to record.');
  Jot.asking = true; let stream;
  try { speechSynthesis?.cancel?.(); stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } }); }
  catch (e) { throw new Error(/NotAllowed|Permission/i.test(e.name + e.message) ? 'This page may not use the microphone. Allow it in your browser’s settings for this page.' : 'The microphone could not be used. Is another app using it?'); }
  finally { Jot.asking = false; }
  if (P.tab !== 'jots' || document.hidden) return stream.getTracks().forEach((t) => t.stop()); // somebody went away while the phone was asking
  const kind = Jot.kind(), to = Jot.chat(), type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find((t) => MediaRecorder.isTypeSupported(t)) || '';
  const rec = new MediaRecorder(stream, { ...(type ? { mimeType: type } : {}), audioBitsPerSecond: 32000 });
  const on = (Jot.on = { id: newId(), at: Date.now(), kind, ...(kind === 'chat' ? { fresh: to === 'new', chatId: to === 'new' ? newId() : to } : {}), stream, rec, parts: [], size: 0, type: (rec.mimeType || type || 'audio/webm').split(';')[0], aside: Promise.resolve() });
  on.ended = new Promise((ok) => { on.end = ok; }); navigator.locks?.request('ls-jot-rec', () => on.ended).catch(() => {}); // another tab does not take what is put aside for something left over
  rec.ondataavailable = (e) => {
    if (e.data.size) { on.parts.push(e.data); on.size += e.data.size; }
    if (Jot.on !== on) return; if (on.size > JOT_BYTES) return void jotStop();
    if (on.parts.length % 3 === 1) on.aside = on.aside.then(() => (Jot.on === on ? Kept.put('now/sound', new Blob(on.parts, { type: on.type })).then(() => Kept.put('now/what', jotWhat(on))) : 0)).catch(() => {});
  };
  rec.onstop = () => jotKeep(on).catch((e) => toast(e.message, 'err')); rec.onerror = () => jotStop(); for (const t of stream.getTracks()) t.onended = () => { if (Jot.on === on) jotStop(); }; // a call came in, or the phone took the microphone away
  try { const ctx = (on.ctx = new AudioContext()), an = ctx.createAnalyser(); an.fftSize = 512; ctx.createMediaStreamSource(stream).connect(an); const b = new Uint8Array(an.fftSize); on.level = () => { an.getByteTimeDomainData(b); let m = 0; for (const v of b) m = Math.max(m, Math.abs(v - 128)); return Math.min(1, m / 70); }; } catch {}
  rec.start(2000); navigator.wakeLock?.request('screen').then((l) => { if (Jot.on === on) on.lock = l; else l.release(); }).catch(() => {});
  on.tick = setInterval(() => { if ((Date.now() - on.at) / 1000 >= JOT_MOST) { toast('Ten minutes are the most for one note. It is kept; press again to go on.'); jotStop(); } else Jot.beat?.(on); }, 120); Jot.draw?.();
}
const jotWhat = (on) => ({ id: on.id, at: on.at, kind: on.kind, ...(on.kind === 'chat' ? { chatId: on.chatId, fresh: on.fresh } : {}), secs: Math.max(1, Math.round((Date.now() - on.at) / 1000)), sound: true, type: on.type });
function jotStop(keep = true) {
  const on = Jot.on; if (!on) return; Jot.on = null; on.keep = keep; on.what = jotWhat(on); clearInterval(on.tick); on.lock?.release?.().catch?.(() => {}); on.ctx?.close?.().catch?.(() => {});
  try { if (on.rec.state !== 'inactive') on.rec.stop(); else jotKeep(on).catch((e) => toast(e.message, 'err')); } catch { jotKeep(on).catch(() => {}); }
  Jot.draw?.();
}
async function jotKeep(on) {
  if (on.saved) return; on.saved = true; for (const t of on.stream.getTracks()) t.stop();
  if (Jot.on === on) { on.what = jotWhat(on); Jot.on = null; clearInterval(on.tick); on.lock?.release?.().catch?.(() => {}); on.keep = true; Jot.draw?.(); } // it ended by itself
  try {
    await on.aside; const b = new Blob(on.parts, { type: on.type });
    if (on.keep && b.size) {
      if (!(await Kept.keepJot(on.what, b))) { if (P.away) throw new Error('This phone has no room left to keep the note.'); const r = new FileReader(); await new Promise((ok, no) => { r.onload = ok; r.onerror = no; r.readAsDataURL(b); }); const { sound, ...w } = on.what; await call('jotAdd', { ...w, sound: String(r.result).split(',')[1], type: on.type }); }
      navigator.serviceWorker?.ready.then((r) => r.sync?.register('out')).catch(() => {}); // Chrome on Android also sends it with the page closed
    }
    await Kept.drop('now/sound', 'now/what');
  } finally { on.end(); }
  jotSoon(); if (on.keep) await flushJots(true);
}
// what a crash or an empty battery left behind becomes a note
const jotRescue = () => { const go = async () => { const w = await Kept.get('now/what'), b = await Kept.blob('now/sound'); if (w?.id && b?.size && !(await Kept.keepJot({ ...w, type: w.type || b.type }, b))) return; if (w || b) await Kept.drop('now/sound', 'now/what'); }; return navigator.locks ? navigator.locks.request('ls-jot-rec', { ifAvailable: true }, (l) => (l && !Jot.on ? go() : null)) : go(); };
async function flushJots(mine) {
  if (P.away || !P.token || !(await Kept.jots()).some((n) => !n.problem)) return;
  const r = await Kept.sendJots((name, body) => call(name, body, jotMs(body)));
  if (r.bad.length) toast('A voice note could not be sent. It says why under Voice notes.', 'err'); else if (r.sent.length && !mine) toast(r.sent.length === 1 ? 'Your voice note is on your PC now.' : `${r.sent.length} voice notes are on your PC now.`);
  jotSoon();
}
document.addEventListener('visibilitychange', () => { if (document.hidden && Jot.on) jotStop(); }); addEventListener('pagehide', () => { if (Jot.on) jotStop(); });

const jotIO = {
  // the notes on the PC; without it, the copy of the last time
  list: async () => { if (!P.away) try { const l = await call('jots', {}, 15000); if (keeping()) Kept.put('jots', { at: Date.now(), list: l }); return l; } catch (e) { if (!P.away) throw e; } return (keeping() && (await Kept.get('jots'))?.list) || []; },
  read: () => !!P.away, add: (n) => call('jotAdd', { id: newId(), at: Date.now(), ...n }), edit: (id, p) => call('jotEdit', { id, ...p }), again: (id, anew) => call('jotAgain', { id, anew }), drop: (id) => call('jotDrop', { id }), clear: () => call('jotClear'), copy: (t) => copyText(t),
  sound: async (id) => { const r = await fetch('/api/media', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + P.token }, body: JSON.stringify({ jot: id }) }); if (!r.ok) throw new Error((await r.json().catch(() => null))?.error || 'Could not load it.'); return URL.createObjectURL(await r.blob()); },
  short: (t) => ideaToShort(t, shortIO, () => go('shorts')), open: (id) => { P.tab = 'chats'; drawTabs(); openChat(id); },
  chat: async (t) => { const from = P.moves; if (!P.models.length) await loadModels(); const c = await call('newChat', { model: P.models[0]?.name }); giveBack(c.id, { text: t }); P.tab = 'chats'; drawTabs(); await openMade(from, c.id); }, empty: 'Your notes stand here once your PC has written them out.',
};
async function viewJots() {
  const main = frame('Voice notes'), from = P.moves, rec = h('div', { class: 'card stack jotrec', dataset: { jotRec: '1' } }), wait = h('div', { class: 'stack' }), away = h('div'), box = h('div'); main.append(h('div', { class: 'stack' }, rec, wait, away, box));
  const chats = canJot() ? ((await chatList().catch(() => [])) || []).filter((c) => !c.begun).slice(0, 60) : []; if (P.moves !== from) return;
  const big = h('button', { class: 'orb', dataset: { jotGo: '1' }, onclick: () => (Jot.on ? jotStop() : attempt(jotStart)) }), time = h('div', { class: 'jottime', role: 'timer', dataset: { jotTime: '1' } }), more = h('div', { class: 'row', style: { justifyContent: 'center' } });
  Jot.beat = (on) => { time.textContent = jotTime((Date.now() - on.at) / 1000); big.style.setProperty('--lv', String(on.level?.() || 0)); };
  Jot.draw = () => {
    if (!rec.isConnected) return; const on = Jot.on, kind = on ? on.kind : Jot.kind(), to = Jot.chat(), there = chats.some((c) => c.id === to); clear(rec);
    if (!canJot()) return void rec.append(h('div', { class: 'muted' }, Kept.can ? 'This browser cannot record. You can still write a note below.' : 'To record, open this page from its https address (on the PC: Settings, Phone access).'));
    const set = (k) => { localStorage.setItem('ls-jot-kind', k); Jot.draw(); }, names = { idea: 'Idea for a video', todo: 'To-do', chat: 'Message to a chat' };
    put(rec, h('div', { class: 'row wrap', style: { gap: '6px', justifyContent: 'center' } }, ['idea', 'todo', 'chat'].map((k) => h('button', { class: 'btn sm' + (k === kind ? ' primary' : ''), disabled: !!on, 'aria-pressed': String(k === kind), dataset: { jotKindOf: k }, onclick: () => set(k) }, names[k]))),
      kind === 'chat' ? h('select', { disabled: !!on, 'aria-label': 'Which chat', dataset: { jotTo: '1' }, onchange: (e) => localStorage.setItem('ls-jot-chat', e.currentTarget.value) }, h('option', { value: 'new', selected: !there }, 'A new chat'), chats.map((c) => h('option', { value: c.id, selected: c.id === to }, String(c.title).slice(0, 60)))) : null, big, time, more);
    if (kind === 'chat' && !there && !on) localStorage.setItem('ls-jot-chat', 'new');
    clear(big).append(icon(on ? 'stop' : 'mic', 44)); big.classList.toggle('on', !!on); big.setAttribute('aria-label', on ? 'Stop and keep' : 'Record a note'); big.style.setProperty('--lv', '0'); time.textContent = on ? jotTime((Date.now() - on.at) / 1000) : 'Tap and talk'; clear(more);
    if (on) more.append(h('button', { class: 'btn sm ghost', dataset: { jotAway: '1' }, onclick: () => jotStop(false) }, 'Throw away'), h('button', { class: 'btn sm primary', dataset: { jotKeep: '1' }, onclick: () => jotStop() }, 'Done')); else more.append(h('span', { class: 'muted', style: { fontSize: '13px', textAlign: 'center' } }, 'Tap again when you are done, or just lock the phone. It works without your PC too.'));
  };
  const waits = async () => {
    const l = (await Kept.jots().catch(() => [])).reverse(); if (!wait.isConnected) return; clear(wait);
    put(wait, ...l.map((n) => { const b = h('button', { class: 'btn sm', dataset: { jotHear: n.id }, onclick: () => attempt(async () => { if (b._a) { b._a.pause(); b._a = null; b.textContent = 'Listen'; return; } const s = await Kept.blob('say/' + n.id); if (!s) throw new Error('The sound is no longer on this phone.'); const a = (b._a = new Audio(URL.createObjectURL(s))); a.onended = () => { b._a = null; b.textContent = 'Listen'; }; await a.play(); b.textContent = 'Stop'; }) }, 'Listen');
      return h('div', { class: 'card stack' + (n.problem ? ' ask' : ''), dataset: { jotWaits: n.id } }, h('div', { class: 'row' }, h('span', { class: 'pill warn' }, 'On this phone'), h('span', { class: 'muted grow' }, `${JOT[n.kind]} · ${ago(n.at)} · ${jotTime(n.secs || 0)}`)), h('div', { class: n.problem ? 'err why' : 'muted' }, n.problem ? 'Not sent: ' + n.problem : P.away ? 'Goes to your PC as soon as it can be reached' : 'On its way to your PC…'),
        h('div', { class: 'row wrap', style: { gap: '6px' } }, n.problem ? h('button', { class: 'btn sm primary', dataset: { jotRetry: '1' }, onclick: () => attempt(async () => { await Kept.jotAlone(() => Kept.keepJot({ ...n, problem: undefined })); await flushJots(true); await waits(); }) }, 'Try again') : null, b,
          h('button', { class: 'btn sm ghost', dataset: { jotLose: '1' }, onclick: () => attempt(async () => { if (!(await confirmBox('Delete this note?', 'Your PC does not have it yet, so it is gone then.', 'Delete', true))) return; await Kept.jotAlone(() => Kept.dropJot(n)); await waits(); }) }, 'Delete'))); }));
  };
  const asOf = async () => { const at = P.away && keeping() ? (await Kept.get('jots'))?.at : 0; clear(away); if (at) away.append(h('div', { class: 'muted', dataset: { asOf: '1' } }, `Your notes as they were ${ago(at)}.`)); };
  const l = jotList(box, jotIO); Jot.fresh = () => { waits(); asOf(); l.load(); }; Jot.draw(); await waits(); await asOf();
}
