// "Find the best moments": listens to a long video, writes down what is said, marks where it gets loud, and lets a model
// choose the parts worth a clip of their own. The answer is kept, so asking again for the same video takes no time.
'use strict';
const fs = require('fs');
const store = require('./store');
const clips = require('./clips');

const RATE = 16000, CHUNK = 600, MAX_HEARD = 60 * 60, SHORT = 45, MIN = 12, MAX = 75, BEST = 10;
const FILE = () => store.p('moments.json');
const keyOf = (file) => { const s = fs.statSync(file); return `${file}|${s.size}|${Math.round(s.mtimeMs)}`; };
const known = (p) => store.readJSON(FILE(), {})[keyOf(clips.source(p))] || null;
function keep(file, r) { const all = Object.entries({ ...store.readJSON(FILE(), {}), [keyOf(file)]: r }).sort((a, b) => b[1].at - a[1].at).slice(0, 20); store.writeJSON(FILE(), Object.fromEntries(all)); }
const clock = (s) => { const t = Math.round(s), h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(t % 60).padStart(2, '0'); };

async function sound(file, i, from, secs, signal) {
  const b = await clips.tool('ffmpeg', ['-v', 'error', '-ss', from.toFixed(3), '-t', secs.toFixed(3), '-i', file, '-map', `0:${i.sound}`, '-ac', '1', '-ar', String(RATE), '-f', 's16le', 'pipe:1'], { binary: true, signal });
  return new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + (b.length & ~1)));
}
// how much louder each half second is than the minute around it, in decibels
function lively(db) {
  const all = db.filter((x) => x > -70).sort((a, b) => a - b), floor = (all[Math.floor(all.length * 0.7)] ?? -70) - 18; // pauses do not count: after one, ordinary talk would look loud
  return db.map((v, i) => { const near = db.slice(Math.max(0, i - 60), i + 61).filter((x) => x > floor).sort((a, b) => a - b); return near.length ? v - near[near.length >> 1] : 0; });
}
const levels = (pcm) => { const F = RATE / 2, out = []; for (let i = 0; i + F / 2 < pcm.length; i += F) { let s = 0; const end = Math.min(pcm.length, i + F); for (let k = i; k < end; k++) s += pcm[k] * pcm[k]; out.push(20 * Math.log10(Math.sqrt(s / (end - i)) / 32768 + 1e-6)); } return out; };

// ---- what the model is asked, a few minutes of talk at a time ----
const SCHEMA = { type: 'object', required: ['moments'], properties: { moments: { type: 'array', items: { type: 'object', required: ['first', 'last', 'title', 'why', 'score'], properties: { first: { type: 'integer' }, last: { type: 'integer' }, title: { type: 'string' }, why: { type: 'string' }, score: { type: 'integer' } } } } } };
const question = (part) => `Below is what is said in part of a video, in numbered lines with their times. (LOUD) marks a line where it suddenly gets loud: laughter, shouting, excitement.

Choose the moments that would work as a short clip by themselves, for people who have not seen the rest. Good ones: a story with an ending, a joke, a surprise, a strong opinion, a useful tip, a tense or emotional moment. Begin at the line that makes somebody curious and end when the point is made. Each should last 15 to 60 seconds. Leave out greetings, sponsors, chatter and anything that needs explaining. Choose at most 3, or none if nothing stands out.

For each give: first and last (line numbers), title (under 60 characters, in the language of the video, only what is really said), why (one short sentence on why people would watch it), score (1 to 10, and be strict: 5 is ordinary).

${part.map((x) => `${x.n}. [${clock(x.from)}]${x.loud ? ' (LOUD)' : ''} ${x.text}`).join('\n')}

Answer with JSON only: {"moments":[{"first":1,"last":4,"title":"…","why":"…","score":7}]}`;
// a closer look at one moment: small models find the right place but are a line or two off, and a story without its last line is worth nothing
const EDGES = { type: 'object', required: ['first', 'last'], properties: { first: { type: 'integer' }, last: { type: 'integer' } } };
const closer = (m, part) => `These numbered lines are from a video. Somebody wants to cut out one moment: “${m.title}”.

${part.map((x) => `${x.n}. ${x.text}`).join('\n')}

The clip will be watched by people who see nothing else of the video. At which line does this story or thought begin? Take the line that introduces who or what it is about, not the small talk before it, and not the middle of the story. And with which line is it complete? The punchline, the ending or the conclusion must be in it, but nothing about another subject.

Answer with JSON only: {"first":${m.first},"last":${m.last}}`;
const joined = (l, max = 6) => l.reduce((out, s) => { const p = out.at(-1); if (p && s.from - p.to < 0.6 && s.to - p.from <= max) p.to = s.to; else out.push({ ...s }); return out; }, []);
function windows(list, size = 7000) {
  const out = []; let cur = [], n = 0;
  for (const x of list) { if (n + x.text.length > size && cur.length > 4) { out.push(cur); cur = cur.slice(-4); n = cur.reduce((k, y) => k + y.text.length, 0); } cur.push(x); n += x.text.length + 16; }
  if (cur.length) out.push(cur);
  return out;
}
// from line numbers to a stretch of video of a sensible length, that begins and ends between two lines
function stretch(list, m, secs) {
  let a = list.findIndex((x) => x.n === Number(m.first)), b = list.findIndex((x) => x.n === Number(m.last)); if (a < 0 || b < 0) return null;
  if (b < a) [a, b] = [b, a];
  const len = () => list[b].to - list[a].from, near = (i, j) => list[j] && list[i] && Math.abs(list[j].from - list[i].to) < 6;
  while (len() < MIN && near(b, b + 1)) b++;
  while (len() < MIN && a && Math.abs(list[a].from - list[a - 1].to) < 6) a--;
  while (len() > MAX && b > a) b--;
  const r = { from: Math.max(0, list[a].from - 0.15), to: Math.min(secs, list[b].to + 0.3, list[a].from + MAX) };
  return r.to - r.from < 4 ? null : { ...r, text: list.slice(a, b + 1).map((x) => x.text).join(' ').slice(0, 400), loud: list.slice(a, b + 1).some((x) => x.loud) };
}
const overlaps = (a, b) => Math.min(a.to, b.to) - Math.max(a.from, b.from) > Math.min(a.to - a.from, b.to - b.from) * 0.3;

async function look(file, i, { ready, listen, choose }, step, signal) {
  // first the sound alone, which is quick: where somebody speaks, and where it gets loud
  const db = [], said = []; let clipped = false;
  for (let at = 0; at < i.secs; at += CHUNK) {
    const pcm = await sound(file, i, at, Math.min(CHUNK, i.secs - at), signal); if (!pcm.length) break;
    while (db.length < Math.round(at * 2)) db.push(-120);
    db.push(...levels(pcm)); for (const s of joined(clips.spans(pcm, RATE, 6))) said.push({ from: at + s.from, to: at + s.to });
    step(Math.min(8, ((at + CHUNK) / i.secs) * 8), 'Looking for loud moments');
  }
  const up = lively(db), sorted = [...up].sort((a, b) => a - b), bar = Math.max(6, sorted[Math.floor(sorted.length * 0.985)] || 6);
  const heat = (from, to) => { const x = up.slice(Math.floor(from * 2), Math.max(Math.floor(from * 2) + 1, Math.ceil(to * 2))).sort((a, b) => b - a).slice(0, 2); return x.reduce((n, v) => n + v, 0) / Math.max(1, x.length); };
  for (const s of said) s.heat = heat(s.from, s.to);
  // a very long video: only its liveliest minutes are written down
  let list = said, heard = said.reduce((n, s) => n + s.to - s.from, 0);
  if (heard > MAX_HEARD) {
    const by = new Map(); for (const s of said) { const k = Math.floor(s.from / 60); if (!by.has(k)) by.set(k, []); by.get(k).push(s); }
    list = []; heard = 0; clipped = true;
    for (const [, l] of [...by].sort((a, b) => Math.max(...b[1].map((s) => s.heat)) - Math.max(...a[1].map((s) => s.heat)))) { const n = l.reduce((k, s) => k + s.to - s.from, 0); if (heard + n > MAX_HEARD) break; heard += n; list.push(...l); }
    list.sort((a, b) => a.from - b.from);
  }
  // then the words
  if (list.length) await ready?.(signal);
  const words = []; let failed = null, tries = 0, pcm = null, base = -1;
  for (const [k, s] of list.entries()) {
    if (signal.aborted) throw Object.assign(new Error('Stopped'), { name: 'AbortError' });
    step(8 + (k / list.length) * 77, `Listening, ${clock(s.from)} of ${clock(i.secs)}`);
    const c = Math.floor(s.from / CHUNK) * CHUNK; if (c !== base) { base = c; pcm = await sound(file, i, c, Math.min(CHUNK + 12, i.secs - c), signal); }
    const cut = pcm.subarray(Math.round((s.from - c) * RATE), Math.round((s.to - c) * RATE)), room = new Int16Array(cut.length + 9600); room.set(cut, 4800);
    try { const t = clips.spoken(await listen(clips.wav(room).toString('base64'), signal)); if (t) words.push({ ...s, text: t, n: words.length + 1, loud: s.heat >= bar }); }
    catch (e) { if (signal.aborted) throw e; failed = e; if (!words.length && ++tries >= 3) break; }
  }
  // and the choice
  const got = []; let unread = null;
  if (words.reduce((n, w) => n + w.text.length, 0) > 80) {
    const parts = windows(words);
    for (const [k, part] of parts.entries()) {
      step(85 + (k / parts.length) * 14, `Choosing, part ${k + 1} of ${parts.length}`);
      try { for (const m of ((await choose(question(part), SCHEMA, signal))?.moments || []).slice(0, 3)) {
        const a = Math.min(m.first, m.last), b = Math.max(m.first, m.last), near = words.filter((w) => w.n >= a - 4 && w.n <= b + 5);
        if (near.length && b - a < 40) { const e = await choose(closer({ ...m, first: a, last: b }, near), EDGES, signal).catch((x) => { if (signal.aborted) throw x; return null; }); if (e && near.some((w) => w.n === e.first) && near.some((w) => w.n === e.last) && e.last >= e.first && e.first <= b && e.last >= a) Object.assign(m, e); }
        const s = stretch(words, m, i.secs); if (s && String(m.title || '').trim()) got.push({ ...s, title: String(m.title).trim().slice(0, 90), why: String(m.why || '').trim().slice(0, 220), score: Math.max(1, Math.min(10, Number(m.score) || 5)) + (s.loud ? 0.5 : 0) });
      } }
      catch (e) { if (signal.aborted) throw e; unread = e; }
    }
    if (!got.length && unread) throw unread;
  }
  const top = [...db].sort((a, b) => a - b)[Math.floor(db.length * 0.95)] ?? 0, best = []; for (const m of got.sort((a, b) => b.score - a.score)) if (best.length < BEST && !best.some((x) => overlaps(x, m))) best.push(m);
  // places that are only loud: without words that is all there is to go by
  const peaks = [...up.keys()].filter((k) => up[k] >= Math.max(8, bar) && db[k] >= top).sort((a, b) => up[b] - up[a]); let loud = 0; const room = best.length ? 3 : 8;
  for (const k of peaks) {
    if (loud >= room || best.length >= BEST) break;
    const t = k / 2, m = { from: Math.max(0, t - 12), to: Math.min(i.secs, t + 8), title: `Loud moment at ${clock(t)}`, why: 'The sound suddenly gets much louder here.', score: 0, loud: true, text: '' };
    if (m.to - m.from >= 5 && !best.some((x) => Math.min(x.to, m.to) - Math.max(x.from, m.from) > 0)) { best.push(m); loud++; }
  }
  return { at: Date.now(), secs: i.secs, spoken: Math.round(heard), clipped, silent: !words.length, failed: !words.length && failed ? String(failed.message).slice(0, 200) : '', list: best.map((m) => ({ ...m, from: Math.round(m.from * 100) / 100, to: Math.round(m.to * 100) / 100 })) };
}
async function find(p, how) {
  const file = clips.source(p), i = await clips.probe(file);
  if (!i.audio) throw new Error('This video has no sound, so there is nothing to go by.');
  if (i.secs < SHORT) throw new Error('This video is short already. The best moments are for videos of a minute or more.');
  return clips.background('moments', 'Looking for loud moments', async (step, signal) => { const r = await look(file, i, how, step, signal); keep(file, r); return { found: r.list.length }; });
}
module.exports = { joined, closer, EDGES, find, known, look, lively, windows, stretch, question, SCHEMA, clock };
