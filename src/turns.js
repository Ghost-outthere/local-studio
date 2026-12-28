// Colibri and an Ollama model take turns.
// Together they fit neither on the graphics card nor, with a large model, in the memory. When both worked at once, Windows pushed
// Colibri out of both, and it did not come back before its question was finished: one step took over an hour and a half
// instead of a minute and a half, long after the other model had gone. So whoever asks one of them takes a seat first.
// - A Colibri reply can have fifty steps, so an Ollama reply does not wait for all of it, only for the step Colibri is on. Then
//   Colibri makes room, and loads again when that reply is finished. That costs it about as long as loading takes.
// - An Ollama reply is not interrupted: a Colibri question waits until it is finished. Between two of its steps, while a tool is at
//   work, its seat stays taken for a short time (linger), so that the two do not load in turn for every single step.
'use strict';
const seats = new Set(); // everyone who is at work, waits, or will ask again soon
let on = () => true, makeRoom = async () => {}; // the switch in Settings; unloads Colibri (gpu.js)
const setup = (o) => { on = o.on || on; makeRoom = o.makeRoom || makeRoom; };

const stopped = () => Object.assign(new Error('Stopped'), { name: 'AbortError' });
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const took = (ms) => { const s = Math.floor(ms / 1000); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`; };
const inReply = () => [...seats].some((s) => s.side === 'colibri'); // also between two steps, while a tool is at work
// who has to be finished first. An Ollama reply that waits comes before the next Colibri question, or it would never get its turn
const before = (me) => (on() ? [...seats].find((s) => s !== me && s.side !== me.side && (me.side === 'ollama' ? s.state === 'on' : s.state !== 'off')) : undefined);

const named = (s) => (s.label && s.label !== 'New chat' ? `“${s.label}”` : '');
const WHY = {
  ollama: (s) => `Colibri is working${named(s) ? ` in ${named(s)}` : ''}, and both models don’t fit on the graphics card at once. It finishes the step it is on, then this gets its turn…`,
  colibri: (s) => `${named(s) || 'Another part of the app'} is using an Ollama model, and it doesn’t fit on the graphics card together with Colibri. This goes on by itself as soon as that is finished…`,
};
const LINE = {
  ollama: (s, ms) => `Waiting for its turn · Colibri is finishing a step${named(s) ? ` in ${named(s)}` : ''} · ${took(ms)}`,
  colibri: (s, ms) => `Waiting for its turn · ${named(s) ? `${named(s)} is being answered` : 'an Ollama model is at work'} · ${took(ms)}`,
};

// kept: a whole reply, which asks several times. It has to be ended; any other seat is given back after its question.
function seat(side, { label = '', kept = false, linger = side === 'ollama' ? 5000 : 0 } = {}) {
  let timer = null;
  const me = { side, label, state: 'off' }; // off, waits, on, rests
  const set = (state) => { clearTimeout(timer); timer = null; me.state = state; if (state !== 'off') seats.add(me); else if (!kept) seats.delete(me); };
  // waits for the turn. Says why ({ notice }), how long already ({ status }), and at the end that it had to wait ({ waited })
  me.turn = async function* (signal) {
    if (me.state === 'on') return;
    if (me.state === 'rests') return set('on');
    const began = Date.now(); let who, said = '';
    set('waits');
    try {
      while ((who = before(me))) {
        if (signal?.aborted) throw stopped();
        if (!said) yield { notice: WHY[side](who) };
        const line = LINE[side](who, Math.floor((Date.now() - began) / 2000) * 2000);
        if (line !== said) yield { status: (said = line) };
        await nap(200);
      }
      if (signal?.aborted) throw stopped();
      set('on');
    } finally { if (me.state === 'waits') set('off'); }
    if (side === 'ollama' && on() && inReply()) {
      if (said) yield { status: 'Colibri is making room…' };
      await makeRoom(signal);
      if (signal?.aborted) throw stopped();
    }
    if (said) { yield { status: '' }; yield { waited: true }; }
  };
  me.wait = async ({ signal, notice, status } = {}) => { for await (const p of me.turn(signal)) { if (p.notice) notice?.(p.notice); if (p.status !== undefined) status?.(p.status); } };
  me.rest = () => { if (me.state !== 'on') return; if (!linger) return set('off'); set('rests'); timer = setTimeout(() => set('off'), linger); timer.unref?.(); };
  me.pause = () => { if (me.state !== 'waits') set('off'); };
  me.end = () => { kept = false; set('off'); };
  if (kept) seats.add(me);
  return me;
}
// for a model in the cloud: it needs nothing here, so it waits for nobody
const FREE = { state: 'on', async *turn() {}, async wait() {}, rest() {}, pause() {}, end() {} };

module.exports = { seat, FREE, setup, inReply, _seats: seats };
