// Voice notes: what you said into your phone while you were out, or while this PC was off. The phone keeps the sound until this PC has it
// (phone/kept.js). Here a model on this PC writes it out, and it becomes an idea for a video, a to-do, or a message to one of your chats.
// The sound stays next to the words for 30 days, so that you can listen when a word came out wrong. Nothing of it leaves this PC.
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const KINDS = ['idea', 'todo', 'chat'], TYPES = { webm: '.webm', mp4: '.m4a', ogg: '.ogg', wav: '.wav' }, MOST = 500, MAX = 14 * 1048576, KEEP = 30 * 86400e3, TRIES = 3, LATER = 15000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const no = (m) => { throw new Error(m); }, tidy = (t, most = 20000) => String(t ?? '').replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').trim().slice(0, most);

// d: dir, tell(), log(text), write(file, { signal, step }) -> what was said, post({ chatId, fresh, text, msgId }) puts it into a chat and throws with .status 409 while that is busy,
//    chat(id) -> its title or '', now(), later: how long to wait before a busy chat is asked again
module.exports = (d) => {
  const file = () => path.join(d.dir, 'jots.json'), folder = () => path.join(d.dir, 'jots'), now = () => (d.now ? d.now() : Date.now());
  let list = null, job = null, timer = null, over = false;
  const load = () => { if (!list) { try { list = JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { list = []; } if (!Array.isArray(list)) list = []; list = list.filter((n) => UUID.test(n?.id) && KINDS.includes(n.kind)); } return list; };
  const save = () => { fs.writeFileSync(file() + '.tmp', JSON.stringify(list)); fs.renameSync(file() + '.tmp', file()); };
  const find = (id) => load().find((n) => n.id === id) || no('That note is no longer there.');
  const soundOf = (n) => (n.sound && /^[\w-]+\.\w+$/.test(n.sound) ? path.join(folder(), n.sound) : ''), has = (n) => { const f = soundOf(n); return !!f && fs.existsSync(f); };
  const unsound = (n) => { const f = soundOf(n); if (f) fs.rmSync(f, { force: true }); n.sound = ''; };
  const change = () => { save(); d.tell?.(); };
  // waits: nobody has listened yet, writes: a model does now, failed: it did not work, sends: the words wait until their chat is free, unsent: the chat did not take them
  const stateOf = (n) => (job?.id === n.id ? 'writes' : !n.text ? (n.error ? 'failed' : 'waits') : n.kind === 'chat' && !n.sent ? (n.error ? 'unsent' : 'sends') : 'ok');
  const view = (n) => ({ id: n.id, at: n.at, kind: n.kind, text: n.text, secs: n.secs, state: stateOf(n), ...(n.error ? { error: n.error } : {}), done: n.done || 0, ...(n.kind === 'chat' ? { chatId: n.chatId, chat: d.chat?.(n.chatId) || '' } : {}), sound: has(n), ...(job?.id === n.id ? { pct: job.pct } : {}) });

  // What arrives a second time is what was there: only the answer to the phone had been lost
  function take({ id, at, secs, kind, chatId, fresh, text, sound, type } = {}) {
    if (!UUID.test(id)) no('This note has no number.'); const was = load().find((n) => n.id === id); if (was) return view(was);
    if (!KINDS.includes(kind)) no('Say whether it is an idea, a to-do or a message.'); if (kind === 'chat' && !UUID.test(chatId)) no('Choose the chat it goes to.');
    const t = tidy(text), b = sound ? Buffer.from(String(sound), 'base64') : null, ext = TYPES[/^(?:audio|video)\/(\w+)/.exec(String(type || ''))?.[1]];
    if (!t && !b?.length) no('There is nothing in this note.'); if (b && b.length > MAX) no('This note is too long.'); if (b?.length && !ext) no('This kind of sound cannot be read.');
    if (list.length >= MOST) { const old = list.filter((n) => n.sent || n.done).sort((x, y) => x.at - y.at)[0]; if (!old) no(`There are ${MOST} notes already. Delete some first.`); unsound(old); list = list.filter((n) => n !== old); }
    const n = { id, at: Math.min(Number(at) || now(), now()), got: now(), kind, text: t, secs: Math.max(0, Math.min(3600, Math.round(Number(secs) || 0))), sound: '', ...(kind === 'chat' ? { chatId, fresh: !!fresh } : {}) };
    if (b?.length) { fs.mkdirSync(folder(), { recursive: true }); fs.writeFileSync(path.join(folder(), id + ext), b); n.sound = id + ext; }
    list.push(n); change(); d.log?.(b?.length ? `A voice note of ${n.secs} s came from the phone` : 'A note was added'); kick(); return view(n);
  }
  const add = ({ text, kind }) => take({ id: crypto.randomUUID(), kind: kind === 'todo' ? 'todo' : 'idea', text });

  // one after the other: first everything that has to be written out, then the messages. One that breaks the app each time is not tried for ever
  function kick() { if (over) return; clearTimeout(timer); timer = setTimeout(() => work().catch((e) => d.log?.('Voice notes: ' + e.message)), 30); timer.unref?.(); }
  async function work() {
    if (job || over) return;
    for (let n; (n = load().find((x) => stateOf(x) === 'waits'));) {
      if ((n.tries || 0) >= TRIES || !has(n)) { n.error = has(n) ? 'It could not be written out. Listen to it, or try again.' : 'The sound is gone.'; change(); continue; }
      n.tries = (n.tries || 0) + 1; const own = (job = { id: n.id, pct: 0, stop: new AbortController() }); change();
      let text = '', error = '';
      try { text = tidy(await d.write(soundOf(n), { signal: own.stop.signal, step: (p) => { const v = Math.round(p); if (v !== own.pct) { own.pct = v; d.tell?.(); } } })); if (!text) error = 'No words could be heard in it.'; } catch (e) { error = own.stop.signal.aborted ? '' : String(e.message || e); }
      job = null; if (over) return; if (!list.includes(n)) continue; // it was deleted meanwhile
      if (text) { n.text = text; n.wrote = now(); delete n.error; delete n.tries; } else if (error) { n.error = error; delete n.tries; } else break;
      change();
    }
    await deliver();
  }
  async function deliver() {
    const busy = new Set(); let wait = false;
    for (const n of load().filter((x) => stateOf(x) === 'sends').sort((a, b) => a.at - b.at)) { // in one chat they go in the order they were said
      if (busy.has(n.chatId)) { wait = true; continue; } busy.add(n.chatId);
      try { await d.post({ chatId: n.chatId, fresh: n.fresh, text: n.text, msgId: n.id }); n.sent = now(); } catch (e) { if (e.status === 409) { wait = true; continue; } n.error = String(e.message || e); }
      if (list.includes(n)) change();
    }
    if (wait && !over) { clearTimeout(timer); timer = setTimeout(() => work().catch(() => {}), d.later || LATER); timer.unref?.(); }
  }

  function edit(id, { text, kind, done } = {}) {
    const n = find(id); if (stateOf(n) === 'writes') no('It is being written out right now.');
    if (text !== undefined && !(n.kind === 'chat' && n.sent)) { const t = tidy(text); if (!t) no('Write something, or delete the note.'); n.text = t; if (n.kind !== 'chat') delete n.error; }
    if (kind !== undefined && kind !== n.kind) { if (!['idea', 'todo'].includes(kind)) no('It can be an idea or a to-do.'); n.kind = kind; delete n.chatId; delete n.fresh; delete n.sent; if (n.text) delete n.error; delete n.done; }
    if (done !== undefined) n.done = done ? now() : 0;
    change(); return view(n);
  }
  const again = (id) => { const n = find(id); if (stateOf(n) === 'unsent' || stateOf(n) === 'failed') { if (!n.text && !has(n)) no('The sound is gone.'); delete n.error; delete n.tries; change(); kick(); } return view(n); };
  // the words once more from the sound, when they came out badly
  const anew = (id) => { const n = find(id); if (!has(n)) no('The sound is gone.'); if (n.sent) no('It has been sent already.'); n.text = ''; return (delete n.error, delete n.tries, change(), kick(), view(n)); };
  function drop(id) { const n = load().find((x) => x.id === id); if (!n) return; list = list.filter((x) => x !== n); if (job?.id === id) job.stop.abort(); unsound(n); change(); }
  const clearDone = () => { const l = load().filter((n) => n.kind === 'todo' && n.done); for (const n of l) unsound(n); list = list.filter((n) => !l.includes(n)); change(); return l.length; };
  const sound = (id) => { const n = find(id); return has(n) ? soundOf(n) : no('The sound is gone.'); };

  // at the start of the app: old sounds go, what nobody knows goes, and what was left over goes on
  function start() {
    const l = load(); let any = false;
    for (const n of l) if (n.sound && n.text && now() - (n.wrote || n.got || n.at) > KEEP) { unsound(n); any = true; }
    const known = new Set(l.map((n) => n.sound).filter(Boolean)); try { for (const f of fs.readdirSync(folder())) if (UUID.test(f.slice(0, 36)) && !known.has(f)) fs.rmSync(path.join(folder(), f), { force: true }); } catch {}
    if (any) save(); if (l.some((n) => ['waits', 'sends'].includes(stateOf(n)))) kick();
  }
  const end = () => { over = true; clearTimeout(timer); job?.stop.abort(); };
  const all = () => load().map(view).sort((a, b) => b.at - a.at);
  // for the backup: the words, not the sound
  const pack = () => load().filter((n) => n.text).map(({ id, at, kind, text, done, sent, chatId }) => ({ id, at, kind, text, done, sent, chatId }));
  function unpack(l) {
    let n = 0; for (const x of Array.isArray(l) ? l : []) if (UUID.test(x?.id) && KINDS.includes(x.kind) && tidy(x.text) && load().length < MOST && !list.some((y) => y.id === x.id)) { const sent = x.kind === 'chat'; list.push({ id: x.id, at: Number(x.at) || now(), got: now(), kind: x.kind, text: tidy(x.text), secs: 0, sound: '', done: Number(x.done) || 0, ...(sent ? { chatId: String(x.chatId || ''), sent: Number(x.sent) || now() } : {}) }); n++; } // a message is never sent out of a backup
    if (n) change(); return n;
  }
  return { list: all, take, add, edit, again, anew, drop, clearDone, sound, start, end, pack, unpack, state: () => (job ? { id: job.id, pct: job.pct, secs: find(job.id).secs, left: load().filter((n) => stateOf(n) === 'waits').length } : null) };
};
module.exports.KINDS = KINDS;
