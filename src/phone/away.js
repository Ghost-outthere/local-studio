// The page while the PC is off or out of reach: a note says so, chats are read from this phone's copies (kept.js), and what you write
// waits here until the PC is back. P.away is '' while the PC answers, 'pc' when nothing does, 'app' when the PC does but A. I. Studio is
// not running there. listen() in app.js keeps trying and is the only one that ends it.
'use strict';

const EDITION = document.querySelector('meta[name=edition]')?.content || '';
const keeping = () => Kept.can && !!P.token && localStorage.getItem('ls-keep') !== '0';
const AWAY = { pc: 'Your PC can’t be reached.', app: 'Your PC is on, but A. I. Studio is not running there.' };
const unreachable = () => Object.assign(new Error(P.away === 'app' ? AWAY.app : 'Can’t reach your PC. Check that it is awake and Tailscale is on.'), { away: true });
const newId = () => crypto.randomUUID?.() || '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) => (+c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (+c / 4)))).toString(16));
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
let awayT = 0;
function lost(why) {
  if (P.away) { if (P.away !== why) { P.away = why; drawAway(); } return; }
  P.away = why; P.state = { ...P.state, running: [], approvals: [], live: {} }; // what goes on there is asked for again when it is back
  listen(); // most breaks are over before anybody notices
  clearTimeout(awayT); awayT = setTimeout(() => { if (P.away) showAway(); }, 900);
}
function found() { P.away = ''; clearTimeout(awayT); drawAway(); }
async function showAway() {
  drawAway(); drawTabs(); if (Talk.on?.phase === 'wait') Talk.on.state.textContent = 'Your PC can’t be reached. Waiting for it…';
  if (P.chatId) await openChat(P.chatId, true); else if (P.tab === 'chats') await freshList(); else if (P.tab === 'phone') viewPhone(); else if (P.tab === 'jots') jotSoon();
}
function drawAway() {
  const box = clear($('#away')); box.hidden = !P.token || !(P.away || P.newer); if (box.hidden) return;
  const act = (label, fn) => h('button', { class: 'btn sm', dataset: { awayAct: '1' }, onclick: (e) => { const b = e.currentTarget; b.disabled = true; fn(b); } }, label);
  if (!P.away) return put(box, h('div', { class: 'grow' }, 'A. I. Studio was updated on your PC.'), act('Reload', () => location.reload()));
  put(box, h('div', { class: 'grow' }, h('b', {}, AWAY[P.away]), Kept.can ? ' What you write or say is sent later.' : ''),
    act('Try again', async (b) => { b.textContent = 'Trying…'; if (await tryNow()) return; b.disabled = false; b.textContent = 'Try again'; }));
}
async function tryNow() { // one attempt now instead of at the next turn; at most as long as listen() waits for an answer
  const n = P.tried; listen(); for (let i = 0; i < 44 && P.away && P.tried === n; i++) await pause(250);
  if (P.away) toast(P.away === 'app' ? 'Still not there. Open A. I. Studio on your PC.' : 'Still no answer. Is the PC awake, and is Tailscale on, here and there?', 'err'); return !P.away;
}
// a page that needs the PC; it opens by itself when the PC is back
function needsPc(title) { P.needsPc = true; frame(title).append(h('div', { class: 'stack', dataset: { needsPc: '1' } }, h('p', {}, 'This page needs your PC.'), h('div', { class: 'muted' }, 'It opens by itself as soon as the PC can be reached. Your chats are under Chats.'))); }
// The PC was updated while this page was open, or this page came from the phone's own copy: load the new one, but never while you are at something
function checkEdition() {
  const e = P.state.edition; if (!e || !EDITION || e === EDITION || P.newer) return;
  const calm = performance.now() < 20000 && !document.querySelector('[role=dialog], .backdrop') && !$('#say')?.value && !going.size && !Object.values(P.bags).some((b) => b.pics.length || b.docs.length) && sessionStorage.getItem('ls-edition') !== e;
  sessionStorage.setItem('ls-edition', e); if (calm) return location.reload(); P.newer = true; drawAway();
}

// ---------------- copies to read ----------------
const NEWEST = 30, MOST = 60, PICS = 4; // how many chats are fetched ahead, how many are kept at all, and the pictures of each
const marksOf = () => (P.marks ||= Kept.get('marks').then((m) => m || {})); // chat id -> { u: as of when, pics: its small pictures, t: its title, p: how its last reply begins }
async function forgetCopy(id) { const m = await marksOf(); await Kept.drop('chat/' + id, ...(m[id]?.pics || []).map((f) => 'pic/' + f)); delete m[id]; }
const lineOf = (c) => String(c.messages.findLast((m) => m.role === 'assistant' && m.content)?.content || '').replace(/```[\s\S]*?(```|$)/g, ' ').replace(/^\s*(#{1,6}|>|[-*])\s+/gm, '').replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ').trim().slice(0, 110); // as store.js does it
async function keepChat(c) {
  if (!keeping() || c.fresh || c.later) return;
  const m = await marksOf(), was = m[c.id]?.pics || [], want = [...new Set(c.messages.flatMap((x) => (x.media || []).map((g) => g.file)))].slice(-PICS), pics = was.filter((f) => want.includes(f));
  if (!(await Kept.put('chat/' + c.id, { ...c, messages: c.messages.map(({ thinking, ...x }) => x) }))) return; // no room left: what is there stays
  await Kept.drop(...was.filter((f) => !want.includes(f)).map((f) => 'pic/' + f));
  if (!navigator.connection?.saveData) for (const f of want) if (!pics.includes(f) && !P.away) {
    const r = await fetch('/api/media', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + P.token }, body: JSON.stringify({ file: f, thumb: 'kept' }) }).catch(() => null);
    if (r?.ok && /^image\//.test(r.headers.get('content-type')) && (await Kept.put('pic/' + f, await r.blob()))) pics.push(f);
  }
  if (!keeping()) return forgetCopy(c.id);
  m[c.id] = { u: c.updated, pics, t: c.title, p: lineOf(c) }; await Kept.put('marks', m);
}
// The list came: fetch the newest chats that changed, one after the other, and drop what is gone on the PC
async function keepChats(list) {
  P.toKeep = list; if (!keeping() || P.keepingNow) return; P.keepingNow = true;
  try {
    while (P.toKeep) {
      const l = P.toKeep; P.toKeep = null; if (!keeping()) break; await Kept.put('chats', { at: Date.now(), list: l });
      const m = await marksOf(), there = new Map(l.map((c) => [c.id, c.updated]));
      for (const id of [...(await Kept.names('chat/')).map((k) => k.slice(5)), ...Object.keys(m)]) if (!there.has(id)) await forgetCopy(id);
      for (const id of Object.keys(m).sort((a, b) => there.get(b) - there.get(a)).slice(MOST)) await forgetCopy(id);
      for (const c of l.slice(0, NEWEST)) {
        if (P.away || P.toKeep || document.hidden || !keeping() || navigator.connection?.saveData) break; // the rest when this page is looked at again
        if (m[c.id]?.u === c.updated || P.state.running.includes(c.id)) continue;
        const full = await call('chat', { id: c.id }, 15000).catch(() => null); if (full) await keepChat(full); await pause(40);
      }
      if (keeping()) await Kept.put('marks', m);
    }
  } finally { P.keepingNow = false; }
}
async function dropCopies() { P.marks = null; await Kept.drop('chats', 'models', 'marks', 'jots', ...(await Kept.names('chat/')), ...(await Kept.names('pic/'))); }
const keepSoon = (list) => { clearTimeout(P.keepT); P.keepT = setTimeout(() => keepChats(list).catch(() => {}), 1200); };

// the chats on the PC, or while it is away those on this phone, with the ones begun here on top
async function chatList() {
  if (!P.away) try { const l = await call('chats', {}, 9000); keepSoon(l); return l; } catch (e) { if (!P.away) throw e; }
  const kept = keeping() ? await Kept.get('chats') : null, l = kept?.list || [], here = new Set((await Kept.names('chat/')).map((k) => k.slice(5))), begun = new Map();
  for (const m of P.out) if (m.fresh && !l.some((c) => c.id === m.chatId) && !begun.has(m.chatId)) begun.set(m.chatId, { id: m.chatId, title: 'New chat', preview: m.text, updated: m.at, begun: true });
  // a chat can have gone on after the list came: its own copy knows better
  const m = keeping() ? await marksOf() : {}, fresher = (c) => { const k = m[c.id]; return k?.t && k.u > c.updated ? { ...c, title: k.t, preview: k.p, updated: k.u } : c; };
  const newer = Object.keys(m).filter((id) => m[id].t && here.has(id) && !l.some((c) => c.id === id)).map((id) => ({ id, title: m[id].t, preview: m[id].p, updated: m[id].u }));
  P.asOf = kept?.at; return [...begun.values(), ...[...l.map(fresher), ...newer].sort((a, b) => !!b.pinned - !!a.pinned || b.updated - a.updated).map((c) => ({ ...c, far: !here.has(c.id) }))];
}
const local = (id) => ({ id, title: 'New chat', model: '', auto: false, messages: [], earlier: 0, later: 0, taskId: '', fresh: true });
async function chatFor(id, find) {
  const mine = P.fresh === id || P.out.some((m) => m.fresh && m.chatId === id);
  if (!P.away) try { const c = await call('chat', { id, find }, 15000); if (!find) keepChat(c).catch(() => {}); return c; } catch (e) { if (!P.away) { if (mine && e.status === 404) return local(id); throw e; } }
  if (P.chat?.id === id && !P.chat.later) return P.chat; // it is on the screen
  const c = keeping() ? await Kept.get('chat/' + id) : null; if (c) return c;
  if (mine) return local(id);
  throw new Error('This chat is not on this phone. It opens when your PC is back.');
}
const smallUrls = new Map(); // file name -> its small copy, for as long as the page is open
async function smallCopy(file) { if (!smallUrls.has(file)) { const b = await Kept.blob('pic/' + file); if (!b) return ''; smallUrls.set(file, URL.createObjectURL(b)); } return smallUrls.get(file); }
async function searchKept(term) {
  const t = term.toLowerCase(), items = [];
  for (const k of await Kept.names('chat/')) {
    const c = await Kept.get(k), hits = c?.messages.filter((m) => /^(user|assistant)$/.test(m.role) && String(m.content || '').toLowerCase().includes(t)) || []; if (!hits.length && !c?.title.toLowerCase().includes(t)) continue;
    const s = String(hits[0]?.content || ''), i = s.toLowerCase().indexOf(t); items.push({ id: c.id, title: c.title, updated: c.updated, count: hits.length, snippet: s && (i > 40 ? '…' : '') + s.slice(Math.max(0, i - 40), i + 80) });
  }
  return { items: items.sort((a, b) => b.updated - a.updated) };
}

// ---------------- messages that wait ----------------
const loadOut = async () => { P.out = await Kept.waiting().catch(() => []); return P.out; };
// Sends a message; without the PC, or when the connection breaks on the way, it waits. It keeps its id, so it arrives once even if only the answer was lost.
const sendMs = (b) => 15000 + (b.images || []).join('').length / 50; // pictures may take a while on a slow connection
async function sendOrHold(m) {
  const b = { chatId: m.chatId, fresh: m.fresh, msgId: m.id, text: m.text, images: m.images, fileIds: m.fileIds, model: m.model };
  if (!P.away) try { await call('send', b, sendMs(b)); return true; } catch (e) { if (!P.away) throw e; }
  if (!(await Kept.hold(m))) throw new Error(Kept.can ? 'This phone has no room left to keep the message.' : unreachable().message);
  await loadOut(); navigator.serviceWorker?.ready.then((r) => r.sync?.register('out')).catch(() => {}); // Chrome on Android also sends it with the page closed, once the phone is online
  return false;
}
async function flush() {
  if (P.away || !P.token || !(await loadOut()).some((m) => !m.problem)) return;
  const r = await Kept.sendAll((name, body) => call(name, body, sendMs(body)), P.state.running); await loadOut();
  if (r.bad.length) toast('A message could not be sent. It says why where you wrote it.', 'err'); else if (r.sent.length) toast(r.sent.length === 1 ? 'Your waiting message was sent.' : `${r.sent.length} waiting messages were sent.`);
  if (r.sent.length && !P.away) await askState(15000);
}
// takes a waiting message out again; nothing when it has just been sent
const takeOut = (m) => Kept.alone(async () => { const still = (await Kept.waiting()).some((x) => x.id === m.id); if (still) await Kept.release(m); else toast('It was just sent.'); return still; });
const waitsIn = (id) => P.out.filter((m) => m.chatId === id);
const picsOf = (m) => (m.images || []).map((b) => `data:image/${b.startsWith('iVBOR') ? 'png' : 'jpeg'};base64,${b}`);
const waitBubble = (m) => h('div', { class: 'msg user waits' }, m.images?.length ? h('div', { class: 'thumbs' }, picsOf(m).map((u) => h('img', { alt: 'Your picture', src: u }))) : null, m.text, m.files?.length ? h('div', { class: 'muted' }, m.files.join(', ')) : null);
const goingRow = (m) => h('div', { dataset: { going: m.id } }, waitBubble(m), h('div', { class: 'row waitline' }, h('span', { class: 'muted grow' }, 'Sending…')));
function waitRow(m, alone) {
  const act = (label, key, fn) => h('button', { class: 'btn sm', dataset: { [key]: '1' }, onclick: () => attempt(fn) }, label), again = async () => { await loadOut(); if (alone) await viewChats(); else if (P.chatId === m.chatId) await openChat(m.chatId, true); };
  const gone = /no longer exists|was deleted/.test(m.problem || '');
  const back = async () => {
    const from = P.moves; if (!(await takeOut(m))) return again();
    await loadOut(); if (m.fresh) P.fresh = m.chatId;
    giveBack(m.chatId, { text: m.text, pics: picsOf(m), docs: (m.fileIds || []).map((fileId, i) => ({ fileId, name: m.files?.[i] || 'file' })) }); await openMade(from, m.chatId); boxOf(m.chatId)?.focus();
  };
  return h('div', { class: alone ? 'card ask' : '', dataset: { waits: m.id } }, alone ? h('b', {}, 'A message was not sent') : null,
    waitBubble(m),
    h('div', { class: 'row waitline' }, h('span', { class: m.problem ? 'err why' : 'muted grow' }, m.problem ? 'Not sent: ' + m.problem : P.away ? 'Waits for your PC' : 'Waits for the reply above'),
      gone ? act('Send in a new chat', 'waitNew', async () => { const from = P.moves; if (!(await takeOut(m))) return again(); const id = P.fresh = newId(); await sendOrHold({ ...m, id: newId(), chatId: id, fresh: true, problem: undefined, model: P.models[0]?.name }); await loadOut(); await openMade(from, id); })
        : m.problem ? act('Try again', 'waitAgain', async () => { await Kept.hold({ ...m, problem: undefined }); await flush(); await again(); }) : null,
      gone ? act('Throw away', 'waitDrop', async () => { if (await confirmBox('Throw this message away?', 'It was not sent.', 'Throw away', true)) { await takeOut(m); await again(); } }) : act('Take back', 'waitBack', back)));
}

// ---------------- the card under “This phone” ----------------
function awayCard() {
  const box = h('div', { class: 'card stack', dataset: { awayCard: '1' } });
  const draw = async () => {
    const n = (await Kept.names('chat/').catch(() => [])).length, mb = (await Kept.size().catch(() => 0)) / 1048576, at = (await Kept.get('chats'))?.at, wait = (await loadOut()).length, says = (await Kept.jots().catch(() => [])).length;
    clear(box); put(box, h('b', {}, 'Without your PC'));
    if (!Kept.can) return put(box, h('div', { class: 'muted' }, 'Open this page from its https address (on the PC: Settings, Phone access). Then it also opens while the PC is off, with your chats to read.'));
    put(box, h('label', { class: 'row' }, h('span', { class: 'grow' }, 'Keep my chats on this phone'), h('input', { type: 'checkbox', checked: keeping(), dataset: { keep: '1' }, onchange: (e) => { const on = e.currentTarget.checked; attempt(async () => { localStorage.setItem('ls-keep', on ? '1' : '0'); if (on) { if (!P.away) { const l = await call('chats'); toast('Fetching your newest chats…'); await keepChats(l); } } else await dropCopies(); await draw(); }); } })),
      h('div', { class: 'muted', dataset: { keepNote: '1' } }, keeping() ? `So you can read them while the PC is off or out of reach: the ${NEWEST} newest, and those you open here. ${n ? `Here now: ${n} chat${n === 1 ? '' : 's'}, ${mb < 0.95 ? 'less than 1' : Math.round(mb)} MB${at ? ', as of ' + ago(at) : ''}. ` : ''}Whoever can unlock this phone can read them too. Unpairing removes them.` : 'Off: no chats stay on this phone. This page still opens without the PC, and what you write then waits here until it is back.'),
      wait ? h('div', { dataset: { waitCount: String(wait) } }, `${wait} message${wait === 1 ? ' waits' : 's wait'} to be sent.`) : null, says ? h('div', { dataset: { jotCount: String(says) } }, `${says} voice note${says === 1 ? ' waits' : 's wait'} for your PC.`) : null,
      /iphone|ipad/i.test(navigator.userAgent) && !standalone() ? h('div', { class: 'muted' }, 'On an iPhone, add this page to the Home Screen. Otherwise Safari may empty its storage after a week without a visit.') : null);
  };
  draw(); return box;
}
