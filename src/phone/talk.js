// Hands-free: you talk, the model answers aloud, then it listens again. Also "read aloud" for one reply.
'use strict';

const canSpeak = 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;
const SRec = () => window.SpeechRecognition || window.webkitSpeechRecognition;
const speechRate = () => { const n = Number(localStorage.getItem('ls-rate')); return n >= 0.5 && n <= 2 ? n : 1; };
// a reply as words worth hearing: no code, links, tables or symbols
function plainSpeech(t) {
  return String(t || '').replace(/```[\s\S]*?(```|$)/g, ' There is some code, shown in the chat. ').replace(/`([^`]*)`/g, '$1').replace(/!\[[^\]]*\]\([^)]*\)/g, ' ').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/https?:\/\/\S+/g, 'a link')
    .replace(/^\s*\|?[\s:|-]+\|[\s:|-]*$/gm, ' ').replace(/\|/g, ', ').replace(/^#{1,6}\s*/gm, '').replace(/^\s*[-*+•]\s+/gm, '').replace(/[*_~>]{1,3}/g, '').replace(/[\p{Extended_Pictographic}\u200d\ufe0f]/gu, '').replace(/[ \t]+/g, ' ').trim();
}
// phones cut long speech short, so it is said in pieces of a sentence or two
function pieces(text) {
  const out = []; let cur = '';
  for (const s of text.split(/(?<=[.!?…:;])\s+|\n+/)) { if (!s.trim()) continue; for (const p of s.match(/[\s\S]{1,220}(?=\s|$)|[\s\S]{1,220}/g) || []) { if ((cur + ' ' + p).length > 220) { if (cur) out.push(cur); cur = p.trim(); } else cur = (cur + ' ' + p).trim(); } }
  if (cur) out.push(cur);
  return out;
}
function sayAll(text, done) {
  const list = pieces(text); let left = list.length;
  if (!left) return done?.();
  for (const p of list) { const u = new SpeechSynthesisUtterance(p); u.lang = navigator.language || 'en-US'; u.rate = speechRate(); u.onend = u.onerror = () => { if (--left === 0) done?.(); }; speechSynthesis.speak(u); }
}
let reading = null;
function readAloud(text, btn) {
  const was = reading; speechSynthesis.cancel(); reading?.classList.remove('listening'); reading = null;
  if (was === btn) return;
  reading = btn; btn.classList.add('listening');
  sayAll(plainSpeech(text) || 'There is nothing to read here.', () => { btn.classList.remove('listening'); if (reading === btn) reading = null; });
}

const Talk = {
  on: null, // { id, phase, el, ... } while the screen is open
  start(id) {
    if (Talk.on || !SRec() || !canSpeak) return;
    endEar(); speechSynthesis.cancel(); speechSynthesis.speak(new SpeechSynthesisUtterance(' ')); // a phone only allows sound that began with a tap
    const orb = h('button', { class: 'orb', dataset: { orb: '1' }, onclick: () => Talk.tap() }), state = h('div', { class: 'state', 'aria-live': 'polite' }), said = h('div', { class: 'said' }), asks = h('div');
    const el = h('div', { class: 'talk', role: 'dialog', dataset: { talk: '1' } }, h('div', { class: 'row' }, h('b', { class: 'grow one' }, P.chat?.title || 'Talk'), h('button', { class: 'btn sm', dataset: { talkEnd: '1' }, onclick: () => Talk.stop() }, 'End')),
      orb, state, said, asks, h('div', { class: 'muted', style: { textAlign: 'center' } }, 'Tap the circle to interrupt or to speak. Say “stop listening” to end. Your phone turns speech into text, and on many phones Google or Apple does that online. The model itself runs on your PC.'));
    el._close = () => Talk.stop();
    Talk.on = { id, el, orb, state, said, asks, phase: '', at: 0, text: '', queued: 0, over: false, quiet: 0, spoke: false, rec: null, run: 0 };
    document.body.append(el); guard();
    navigator.wakeLock?.request('screen').then((l) => { if (Talk.on) Talk.on.lock = l; else l.release(); }).catch(() => {});
    Talk.watch = setInterval(() => Talk.check(), 3000);
    Talk.listen();
  },
  stop() {
    const t = Talk.on; if (!t) return;
    Talk.on = null; clearInterval(Talk.watch); t.run++;
    try { t.rec?.abort(); } catch {} speechSynthesis.cancel(); t.lock?.release?.().catch?.(() => {}); t.el.remove();
    if (P.chatId === t.id) openChat(t.id, true);
  },
  show(phase, text) { const t = Talk.on; t.phase = phase; t.orb.dataset.phase = phase; clear(t.orb).append(icon(phase === 'speak' ? 'speaker' : phase === 'wait' ? 'dots' : 'mic', 56)); t.orb.setAttribute('aria-label', phase === 'speak' ? 'Interrupt' : phase === 'listen' ? 'Send now' : 'Speak'); t.state.textContent = text; },
  tap() {
    const t = Talk.on; if (!t) return;
    if (t.phase === 'listen') { try { t.rec?.stop(); } catch {} return; }
    if (t.phase === 'speak') { t.run++; speechSynthesis.cancel(); t.queued = 0; t.text = ''; t.muted = !t.over; if (t.over) Talk.listen(); else Talk.show('wait', 'Finishing the reply quietly…'); return; }
    if (t.phase === 'rest') { t.quiet = 0; Talk.listen(); }
  },
  listen() {
    const t = Talk.on; if (!t) return;
    const rec = (t.rec = new (SRec())()), run = ++t.run; let words = '', failed = '';
    rec.lang = navigator.language || 'en-US'; rec.interimResults = true; rec.continuous = false;
    rec.onresult = (e) => { words = [...e.results].map((r) => r[0].transcript).join(''); t.said.textContent = words; };
    rec.onerror = (e) => { failed = e.error; };
    rec.onend = () => {
      if (Talk.on !== t || t.run !== run) return;
      t.rec = null;
      if (failed === 'not-allowed' || failed === 'service-not-allowed') return Talk.show('rest', 'The microphone is blocked for this page. Allow it in your browser’s site settings, then tap the circle.');
      if (failed === 'network' && !words.trim()) return Talk.show('rest', 'Speech recognition needs the internet and could not reach it. Tap the circle to try again.');
      if (words.trim()) return Talk.send(words.trim());
      if (++t.quiet >= 3) return Talk.show('rest', 'Still here. Tap the circle to speak.');
      Talk.listen();
    };
    t.said.textContent = ''; Talk.show('listen', 'Listening…');
    try { rec.start(); } catch { Talk.show('rest', 'Tap the circle to speak.'); }
  },
  async send(words) {
    const t = Talk.on; t.quiet = 0;
    if (/^(stop listening|stop talking|goodbye|good bye|end (the )?conversation)[.!]?$/i.test(words)) return Talk.stop();
    Object.assign(t, { text: '', queued: 0, over: false, spoke: false, muted: false, sentAt: Date.now() });
    Talk.show('wait', 'Thinking…');
    try { // without the PC it waits like a written message, and the answer is read out when it comes
      const c = P.chat?.id === t.id ? P.chat : null, went = await sendOrHold({ id: newId(), at: Date.now(), chatId: t.id, fresh: c?.fresh, text: words, images: [], fileIds: [], model: c?.fresh ? P.models[0]?.name : c?.auto ? 'auto' : c?.model });
      if (went) { if (!P.state.running.includes(t.id) && !t.over) P.state.running.push(t.id); }
      else if (Talk.on === t) { Talk.show('rest', 'Your PC can’t be reached. What you said is sent when it is back. Tap the circle to say more.'); sayAll('Your PC can’t be reached. I will send it later.'); }
    } catch (e) { if (Talk.on === t) { Talk.show('rest', e.message + ' Tap the circle to try again.'); } }
  },
  // say whatever is complete so far; at the end, say the rest
  speak(all) {
    const t = Talk.on, raw = t.text;
    if (t.muted) { t.text = ''; return; }
    const open = (raw.match(/```/g) || []).length % 2; // never stop inside code
    let cut = raw.length;
    if (!all) { if (open) return; const m = [...raw.matchAll(/[.!?…]["”’)]?\s+(?=\S)|\n+/g)].pop(); if (!m || m.index < 24) return; cut = m.index + m[0].length; }
    const part = plainSpeech(raw.slice(0, cut)); t.text = raw.slice(cut);
    if (!part) return;
    if (t.phase === 'listen') { t.run++; try { t.rec?.abort(); } catch {} t.rec = null; } // the answer to something that waited: do not listen to it
    t.spoke = true; t.queued++; const run = t.run;
    t.said.textContent = part.slice(-400); Talk.show('speak', 'Speaking. Tap to interrupt.');
    sayAll(part, () => { if (Talk.on !== t || t.run !== run) return; t.queued--; Talk.next(); });
  },
  next() { const t = Talk.on; if (!t || t.queued > 0) return; if (t.over) Talk.listen(); else if (t.phase === 'speak') Talk.show('wait', 'Thinking…'); },
  event(e, l) {
    const t = Talk.on; if (!t || e.chatId !== t.id) return;
    if (e.kind === 'delta' && e.content) { t.text += e.content; Talk.speak(false); }
    else if (e.kind === 'assistant' || e.kind === 'tool') Talk.speak(true);
    else if (e.kind === 'progress' && t.phase === 'wait') t.state.textContent = [l?.progress?.stage, l?.progress?.pct ? l.progress.pct + '%' : ''].filter(Boolean).join(' ') || 'Working…';
    else if (e.kind === 'error') t.failed = e.message;
    else if (e.kind === 'done' || e.kind === 'stopped') { if (e.paused) t.text += ' I have paused. Say continue, and I go on.'; Talk.finish(); }
  },
  async finish() {
    const t = Talk.on; if (!t || t.over) return;
    Talk.speak(true); t.over = true; t.asks.replaceChildren();
    if (!t.spoke && !t.muted) { // the words went by while the phone was away, or there were none
      const c = await call('chat', { id: t.id }).catch(() => null); if (Talk.on !== t) return;
      const last = c?.messages.at(-1);
      t.text = last?.role === 'assistant' ? last.content || (last.media?.length ? 'It is ready. You can see it in the chat.' : '') : t.failed ? 'Something went wrong. The details are in the chat.' : '';
      t.failed = ''; Talk.speak(true);
    }
    t.muted = false; Talk.next();
  },
  // a missed "done": ask whether it still runs
  async check() { const t = Talk.on; if (!t || t.over || !['wait', 'speak'].includes(t.phase) || Date.now() - (t.sentAt || 0) < 8000) return; try { const s = await call('state'); if (Talk.on === t && !s.running.includes(t.id)) Talk.finish(); } catch {} },
  approvals() {
    const t = Talk.on; if (!t) return;
    const mine = P.state.approvals.filter((a) => a.chatId === t.id); t.asks.replaceChildren(...mine.map((a) => askCard(a)));
    if (mine.length && t.asked !== mine[0].id) { t.asked = mine[0].id; t.state.textContent = 'This needs your OK'; sayAll('This needs your OK. Look at your phone.'); }
  },
};
const talkButton = (id) => h('button', { class: 'btn', dataset: { talkOpen: '1' }, 'aria-label': 'Talk hands-free', title: 'Talk hands-free', onclick: () => (!SRec() || !canSpeak ? toast('This browser cannot listen and speak. Use Chrome on Android or Safari on iPhone.', 'err') : Talk.start(id)) }, icon('speaker', 18));
function voiceCard() {
  const row = h('div', { class: 'row wrap' }), draw = () => clear(row).append(...[['0.85', 'Slower'], ['1', 'Normal'], ['1.2', 'Faster'], ['1.45', 'Fastest']].map(([v, l]) => h('button', { class: 'btn sm' + (String(speechRate()) === v ? ' primary' : ''), dataset: { rate: v }, onclick: () => { localStorage.setItem('ls-rate', v); draw(); speechSynthesis.cancel(); sayAll('This is how fast I speak.'); } }, l)));
  draw();
  return h('div', { class: 'card stack' }, h('b', {}, 'Speaking speed'), h('div', { class: 'muted' }, canSpeak ? 'Used when a reply is read aloud, and when you talk hands-free inside a chat.' : 'This browser cannot read aloud.'), canSpeak ? row : null);
}
