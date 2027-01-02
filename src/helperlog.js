// What the helpers do, step by step, while they do it: for the panel at the side of the window and the drop-down on the phone. A helper works
// in a chat of its own that is never written to the disk (helpers.js), so this keeps the last ones in memory, and they are gone when the
// app closes. What stays is the short list that goes into the chat with its report. Nothing here is ever given to a model.
'use strict';
const RUNS = 30, STEPS = 160, TEXT = 4000, OUT = 2500, TAIL = 900, GAP = 350;
let runs = [], tell = () => {};
const init = (o) => { if (o.changed) tell = o.changed; };
const uid = () => require('./store').uid();
const one = (s, n) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s; };
const clip = (s, n) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n).trimEnd() + '\n…(cut)' : s; };
// what a call is about, in a few words: the address, the file, the words that are looked for
const brief = (args) => one(Object.entries(args || {}).filter(([k]) => !/content|text|body/i.test(k)).map(([, x]) => (typeof x === 'string' ? x : '')).find(Boolean), 90);
const whole = (args) => Object.fromEntries(Object.entries(args && typeof args === 'object' ? args : {}).slice(0, 20).map(([k, v]) => [one(k, 60), typeof v === 'string' ? clip(v, 700) : (() => { const t = JSON.stringify(v) ?? ''; return t.length > 700 ? t.slice(0, 700) + '…' : v; })()]));

// One helper at work. The caller passes on what its chat says (agent.js) and ends it; the rest is done here
function begin({ chatId, title = '', callId = '', name, model = '', task = '', kind = 'helper' }) {
  const r = { id: uid(), chatId, title: one(title, 80), callId, name, model, task: clip(task, 3000), kind, began: Date.now(), ended: 0, state: 'work', error: '', report: '', steps: [] };
  const live = { think: '', say: '', status: '', pct: null, since: Date.now() }; let timer = 0, n = 0;
  Object.defineProperty(r, 'live', { value: live }); // not enumerable: what is passed on is put together in full()
  const now = () => { clearTimeout(timer); timer = 0; tell(ping(r)); }, soon = () => { if (!timer) { timer = setTimeout(now, GAP); timer.unref?.(); } };
  const add = (s) => { r.steps.push({ n: ++n, at: Date.now(), ...s }); if (r.steps.length > STEPS) { r.steps.splice(0, r.steps.length - STEPS); r.cut = true; } soon(); return r.steps.at(-1); };
  const call = (id) => r.steps.findLast((s) => s.k === 'do' && s.id === id), quiet = () => Object.assign(live, { think: '', say: '', status: '', pct: null, since: Date.now() });
  const set = (id, state) => { const s = call(id); if (!s) return; if (state === 'run' && !s.t0) s.t0 = Date.now(); s.state = state; soon(); };
  runs.unshift(r); runs = [...runs.filter((x) => x.state === 'work'), ...runs.filter((x) => x.state !== 'work').slice(0, RUNS)].sort((a, b) => b.began - a.began); now();
  return {
    id: r.id, run: r,
    on(e) {
      if (r.state !== 'work') return;
      if (e.type === 'delta') { if (e.fresh) { live.think = live.say = ''; live.since = Date.now(); } if (e.thinking) live.think = (live.think + e.thinking).slice(-TEXT); if (e.content) live.say = (live.say + e.content).slice(-TEXT); soon(); }
      else if (e.type === 'status') { live.status = one(e.text, 200); soon(); }
      else if (e.type === 'progress') { live.pct = Number.isFinite(e.pct) ? Math.round(e.pct) : null; live.status = one(e.stage, 120) || live.status; soon(); }
      else if (e.type === 'notice') add({ k: 'note', text: one(e.text, 500) });
      else if (e.type === 'assistant') {
        const m = e.message, calls = m.tool_calls || []; if (m.thinking) add({ k: 'think', text: clip(m.thinking, TEXT), ms: m.stats?.thinkMs || 0 });
        if (calls.length && String(m.content || '').trim()) add({ k: 'say', text: clip(m.content.trim(), TEXT) }); // without a call it is the report
        for (const c of calls) add({ k: 'do', id: c.id, name: String(c.name || ''), what: brief(c.args), args: whole(c.args), state: 'wait' }); quiet();
      } else if (e.type === 'toolRunning') { live.status = ''; set(e.callId, 'run'); }
      else if (e.type === 'tool') {
        const m = e.message, s = call(m.callId); quiet(); if (!s) return;
        Object.assign(s, { state: ['done', 'error', 'denied'].includes(m.status) ? m.status : 'done', ms: s.t0 ? Date.now() - s.t0 : 0, out: clip(m.content, OUT) }); if (m.did) s.what = one(m.did, 90); if (m.gen?.length) s.made = m.gen.length; soon();
      } else if (e.type === 'error') r.error = one(e.message, 300);
    },
    // while the user is asked whether it may do something
    asking: async (callId, fn) => { set(callId, 'ask'); try { return await fn(); } finally { if (call(callId)?.state === 'ask') set(callId, 'wait'); } },
    end(state, { report = '', error = '' } = {}) {
      if (r.state !== 'work') return; r.state = state; r.ended = Date.now(); r.report = clip(report, TEXT); if (error) r.error = one(error, 300);
      for (const s of r.steps) if (s.k === 'do' && ['wait', 'run', 'ask'].includes(s.state)) s.state = 'left'; quiet(); now();
    },
    // what goes into the chat with the report and is still there after a restart: the calls, and what it said before each
    short: () => { let said = ''; const out = []; for (const s of r.steps) { if (s.k === 'say') said = one(s.text, 240); else if (s.k === 'do') { out.push({ name: s.name, what: s.what, status: s.state, ...(s.ms > 500 ? { ms: s.ms } : {}), ...(said ? { say: said } : {}), ...(s.out ? { out: one(s.out, 200) } : {}) }); said = ''; } } return out.slice(0, 60); },
  };
}

const did = (r) => r.steps.filter((s) => s.k === 'do'), last = (r) => did(r).findLast((s) => ['run', 'ask'].includes(s.state)) || null;
// what it does at this moment. The words for it stand in renderer/helpersteps.js
function nowOf(r) {
  if (r.state !== 'work') return null; const l = r.live, s = last(r);
  if (s) return { what: s.state === 'ask' ? 'ask' : 'do', name: s.name, on: s.what, since: s.t0 || s.at, ...(l.status ? { text: l.status } : {}), ...(l.pct !== null ? { pct: l.pct } : {}) };
  if (l.say) return { what: 'say', since: l.since, text: l.say.slice(-TAIL) };
  if (l.think) return { what: 'think', since: l.since, text: l.think.slice(-TAIL) };
  return { what: 'wait', since: l.since, ...(l.status ? { text: l.status } : {}) };
}
const head = (r) => ({ id: r.id, chatId: r.chatId, title: r.title, name: r.name, model: r.model, kind: r.kind, state: r.state, began: r.began, ended: r.ended, n: did(r).length, error: r.error, old: !!r.old, t: Date.now() }); // t: a phone may have another time
const ping = (r) => { const w = nowOf(r); return { ...head(r), now: w && { what: w.what, name: w.name, on: w.on, since: w.since } }; }; // small: it goes out often
const full = (r) => ({ ...head(r), task: r.task, report: r.report, cut: !!r.cut, steps: r.steps, now: nowOf(r) });

// One from the messages of a chat, when the app was closed since. Older chats only have the calls
function fromMessage(chat, m) {
  const ask = chat.messages.flatMap((x) => x.tool_calls || []).find((c) => c.id === m.callId), h = m.helper, steps = []; let n = 0;
  for (const c of h.calls || []) { if (c.say) steps.push({ n: ++n, k: 'say', text: c.say }); steps.push({ n: ++n, k: 'do', id: 'o' + n, name: c.name, what: c.what, state: c.status, ms: c.ms || 0, out: c.out || '' }); }
  return { id: h.id || m.id, chatId: chat.id, title: one(chat.title, 80), callId: m.callId, name: h.name, model: h.model || '', task: clip(ask?.args?.task, 3000), kind: h.kind || 'helper', began: m.ts - (h.ms || 0), ended: m.ts, state: h.state || (m.status === 'error' || h.error ? 'failed' : 'done'), error: h.error || '', report: clip(String(m.content || '').replace(/^Report from [^\n]*\n\n/, '').replace(/^Answer from [^\n]*\n\n/, ''), TEXT), steps, old: true };
}
const inChat = (chat) => (chat?.messages || []).filter((m) => m.role === 'tool' && m.helper && !runs.some((r) => r.id === m.helper.id)).map((m) => fromMessage(chat, m));
// the newest first, those at work with all their steps. chat: its older ones are there too; only: no others
function list({ chat = null, only = false } = {}) {
  const all = [...runs.filter((r) => !only || r.chatId === chat?.id), ...inChat(chat).reverse().slice(0, 12)].sort((a, b) => b.began - a.began);
  return all.map((r) => (r.state === 'work' ? full(r) : { ...head(r), task: one(r.task, 300) }));
}
function get(id, chat) { const r = runs.find((x) => x.id === id && (!chat || x.chatId === chat.id)) || inChat(chat).find((x) => x.id === id); return r ? full(r) : null; }
const working = (chatId) => runs.filter((r) => r.state === 'work' && (!chatId || r.chatId === chatId)).map(ping);
const forget = (chatId) => { const had = runs.length; runs = runs.filter((r) => r.chatId !== chatId); return had !== runs.length; };
module.exports = { init, begin, list, get, working, forget, brief };
