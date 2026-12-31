/* Voice notes, written out: ideas for videos, to-dos, and messages that went to a chat. On the PC and on the phone.
   io: list() add({ text, kind }) edit(id, { text, kind, done }) again(id, anew) drop(id) clear() sound(id) -> an address to play
   short(text) opens “Make a short” with it   chat(text) puts it into the box of a new chat   open(chatId)   copy(text)   read(): only to be read, because the PC is away */
'use strict';
let jotsLive = null;
const JOT = { idea: 'Idea', todo: 'To-do', chat: 'Message' }, jotTime = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
// an idea becomes the topic of a new short
async function ideaToShort(text, io, open) {
  const s = await io.state(); if ((s.scenes.length || s.topic.trim()) && !(await confirmBox('Start a new short with this idea?', 'The topic and script you have there now are cleared. Finished videos and pictures stay in the Gallery.', 'Start a new one', false))) return;
  await io.fresh(); await io.save({ topic: text, own: false }); open();
}
function jotList(box, io) {
  let all = [], show = 'all', edit = null, stale = false, asked = 0, playing = null; const off = () => !!io.read?.();
  const fail = (e) => toast(typeof cleanErr === 'function' ? cleanErr(e) : String(e.message || e), 'err'), act = async (fn, after) => { try { const r = await fn(); after?.(r); return r; } catch (e) { fail(e); } };
  const btn = (label, key, fn, cls = '') => h('button', { class: 'btn sm ' + cls, dataset: key, onclick: fn }, label), put = (el, ...kids) => el.append(...kids.flat().filter(Boolean));
  const tabs = h('div', { class: 'row', style: { gap: '6px', flexWrap: 'wrap' } }), body = h('div', { style: { display: 'grid', gap: '10px' } }), line = h('input', { type: 'text', placeholder: 'Write one yourself', maxLength: 5000, 'aria-label': 'Write a note', dataset: { jotText: '1' }, onkeydown: (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); write(show === 'todo' ? 'todo' : 'idea'); } } });
  const write = (kind) => { const text = line.value.trim(); if (!text) return line.focus(); act(() => io.add({ text, kind }), () => { line.value = ''; load(); }); };
  const adding = h('div', { class: 'jotadd' }, line, btn('Add idea', { jotAdd: 'idea' }, () => write('idea')), btn('Add to-do', { jotAdd: 'todo' }, () => write('todo')));
  clear(box).append(h('div', { dataset: { jots: '1' }, style: { display: 'grid', gap: '12px' } }, adding, tabs, body));

  async function load() { const no = ++asked; try { const l = await io.list(); if (no !== asked) return; all = l; if (edit) stale = true; else draw(); } catch (e) { if (no === asked && !all.length) { clear(body); put(body, h('div', { class: 'muted' }, typeof cleanErr === 'function' ? cleanErr(e) : String(e.message || e))); } } }
  const listen = (n, b) => act(async () => { if (playing) { const was = playing; playing.stop(); if (was.id === n.id) return; } b.disabled = true; try { const a = new Audio(await io.sound(n.id)); playing = { id: n.id, stop: () => { a.pause(); b.textContent = 'Listen'; playing = null; } }; a.onended = () => playing?.stop(); await a.play(); b.textContent = 'Stop'; } finally { b.disabled = false; } });
  function form(n) {
    let kind = n.kind; const ta = h('textarea', { rows: Math.min(10, 2 + Math.ceil(n.text.length / 60)), maxLength: 20000, 'aria-label': 'The note', dataset: { jotEdit: '1' } }); ta.value = n.text; const done = () => { edit = null; if (stale) { stale = false; } load(); };
    const kinds = h('div', { class: 'row', style: { gap: '6px' } }), pick = () => { clear(kinds); put(kinds, n.kind === 'chat' ? null : ['idea', 'todo'].map((k) => h('button', { class: 'btn sm' + (k === kind ? ' primary' : ''), 'aria-pressed': String(k === kind), dataset: { jotKind: k }, onclick: () => { kind = k; pick(); } }, JOT[k]))); }; pick(); setTimeout(() => ta.focus(), 0);
    return [ta, kinds, h('div', { class: 'row', style: { gap: '6px', flexWrap: 'wrap' } }, btn('Save', { jotSave: '1' }, () => act(() => io.edit(n.id, { text: ta.value, ...(kind !== n.kind ? { kind } : {}) }), done), 'primary'), btn('Cancel', { jotCancel: '1' }, done), n.sound && !(n.kind === 'chat' && n.state === 'ok') ? btn('Write it out again', { jotAnew: '1' }, () => act(() => io.again(n.id, true), done)) : null)];
  }
  function card(n) {
    const el = h('div', { class: 'card jot' + (n.done ? ' over' : ''), dataset: { jot: n.id, jotState: n.state, jotIs: n.kind } }), no = off(), say = (t, cls = 'muted') => h('div', { class: cls, style: { fontSize: '13px' } }, t);
    const tick = n.kind === 'todo' && n.text ? h('input', { type: 'checkbox', checked: !!n.done, disabled: no, 'aria-label': 'Done', dataset: { jotDone: n.id }, onchange: (e) => act(() => io.edit(n.id, { done: e.currentTarget.checked }), load) }) : null;
    put(el, h('div', { class: 'row jothead' }, tick, h('span', { class: 'pill' }, JOT[n.kind]), h('span', { class: 'muted', style: { fontSize: '12.5px' } }, [ago(n.at), n.secs ? jotTime(n.secs) : ''].filter(Boolean).join(' · '))));
    if (edit === n.id) { put(el, form(n)); return el; }
    if (n.text) put(el, h('div', { class: 'jottext' }, n.text));
    if (n.state === 'waits') put(el, say('Waits to be written out')); else if (n.state === 'writes') put(el, say(`Being written out…${n.pct ? ` ${n.pct} %` : ''}`), h('div', { class: 'vbar' }, h('i', { style: { width: Math.max(4, n.pct || 0) + '%' } })));
    else if (n.state === 'failed') put(el, say(n.error, 'jotbad')); else if (n.state === 'sends') put(el, say(n.chat ? `Goes into “${n.chat}” as soon as that chat is free` : 'Goes into a new chat')); else if (n.state === 'unsent') put(el, say('Not sent: ' + n.error, 'jotbad'));
    else if (n.kind === 'chat') put(el, say(n.chat ? `Sent to “${n.chat}”` : 'Sent. That chat is no longer there'));
    if (no) return el;
    put(el, h('div', { class: 'row', style: { gap: '6px', flexWrap: 'wrap' } }, ['failed', 'unsent'].includes(n.state) ? btn('Try again', { jotAgain: n.id }, () => act(() => io.again(n.id), load), 'primary') : null,
      n.kind === 'idea' && n.text ? btn('Make a short', { jotShort: n.id }, () => act(() => io.short(n.text)), 'primary') : null, n.text && (n.kind !== 'chat' || n.state === 'unsent') ? btn(n.kind === 'chat' ? 'Use in a new chat' : 'Use in a chat', { jotChat: n.id }, () => act(() => io.chat(n.text))) : null,
      n.kind === 'chat' && n.state === 'ok' && n.chat ? btn('Open the chat', { jotOpen: n.id }, () => io.open(n.chatId)) : null, n.sound ? btn('Listen', { jotPlay: n.id }, (e) => listen(n, e.currentTarget)) : null, n.text && !(n.kind === 'chat' && n.state === 'ok') ? btn('Edit', { jotOpenEdit: n.id }, () => { edit = n.id; draw(); }) : null,
      n.text ? btn('Copy', { jotCopy: n.id }, () => act(async () => { await io.copy(n.text); toast('Copied'); })) : null, btn('Delete', { jotDrop: n.id }, async () => { if (n.done || (await confirmBox('Delete this note?', n.kind === 'chat' && n.state === 'ok' ? 'The message stays in its chat.' : 'The words and the sound are gone then.', 'Delete'))) act(() => io.drop(n.id), load); }, 'ghost')));
    return el;
  }
  function draw() {
    playing?.stop(); if (edit && !all.some((n) => n.id === edit)) edit = null; const no = off(); adding.hidden = no; line.disabled = no;
    const n = (k) => all.filter((x) => x.kind === k).length; clear(tabs); if (all.length) put(tabs, [['all', `All ${all.length}`], ['idea', `Ideas ${n('idea')}`], ['todo', `To-dos ${n('todo')}`], ['chat', `Messages ${n('chat')}`]].filter(([k]) => k === 'all' || n(k)).map(([k, t]) => h('button', { class: 'btn sm' + (show === k ? ' primary' : ''), 'aria-pressed': String(show === k), dataset: { jotShow: k }, onclick: () => { show = k; edit = null; draw(); } }, t)));
    if (show !== 'all' && !n(show)) show = 'all'; const l = all.filter((x) => show === 'all' || x.kind === show), open = l.filter((x) => !x.done), over = l.filter((x) => x.done); clear(body);
    put(body, open.map(card), over.length ? [h('div', { class: 'row', style: { gap: '10px' } }, h('span', { class: 'muted' }, `Done ${over.length}`), no ? null : btn('Clear the done ones', { jotClear: '1' }, async () => { if (await confirmBox(`Delete ${over.length} finished to-do${over.length === 1 ? '' : 's'}?`, 'They cannot be brought back.', 'Delete')) act(() => io.clear(), load); }, 'ghost')), over.map(card)] : null);
    if (!all.length) put(body, h('div', { class: 'muted', dataset: { jotsEmpty: '1' } }, io.empty || 'Nothing here yet.'));
  }
  const mine = () => { if (box.isConnected) load(); else if (jotsLive === mine) { jotsLive = null; playing?.stop(); } }; jotsLive = mine; load(); return { load };
}
