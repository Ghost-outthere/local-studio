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
  const b = await clips.tool('ffmpeg', ['-v', 'error', ...clips.skip(from), '-t', secs.toFixed(3), '-i', file, '-map', `0:${i.sound}`, '-af', clips.placed(RATE, secs), '-ac', '1', '-f', 's16le', 'pipe:1'], { binary: true, signal });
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
// a model with nothing but a form in front of it now and then names lines that do not exist (“402 to 453” of 85), and the best story of all was lost: the form allows only those there are
const within = (form, list) => { const n = { type: 'integer', minimum: list[0].n, maximum: list.at(-1).n }, p = form.properties, it = p.moments?.items; return it ? { ...form, properties: { moments: { ...p.moments, items: { ...it, properties: { ...it.properties, first: n, last: n } } } } } : { ...form, properties: { ...p, first: n, last: n } }; };
const question = (part) => `Below is what is said in part of a video, in numbered lines with their times. (LOUD) marks a line where it suddenly gets loud: laughter, shouting, excitement.

Choose the moments that would work as a short clip by themselves, for people who have not seen the rest. Good ones: a story with an ending, a joke, a surprise, a strong opinion, a useful tip, a tense or emotional moment. Begin at the line that makes somebody curious and end when the point is made. When it answers a question, or something another person says, begin there. Each should last 15 to 60 seconds. Leave out greetings, sponsors, chatter and anything that needs explaining. Choose at most 3, or none if nothing stands out.

For each give: first and last (line numbers), title (3 to 9 words in the language of the video, like a headline: what it is about, nothing that is not said, and no line copied word for word), why (one short sentence on why people would watch it), score (1 to 10, and be strict: 5 is ordinary).

${part.map((x) => `${x.n}. [${clock(x.from)}]${x.loud ? ' (LOUD)' : ''} ${x.text}`).join('\n')}

Answer with JSON only: {"moments":[{"first":1,"last":4,"title":"…","why":"…","score":7}]}`;
// a closer look at one moment: small models find the right place but are a line or two off, and a story without its last line is worth nothing
const EDGES = { type: 'object', required: ['first', 'last'], properties: { first: { type: 'integer' }, last: { type: 'integer' } } };
const closer = (m, part) => `These numbered lines are from a video. Somebody wants to cut out one moment: “${m.title}”.

${part.map((x) => `${x.n}. ${x.text}`).join('\n')}

The clip will be watched by people who see nothing else of the video. At which line does this story or thought begin? Take the line that introduces who or what it is about, not the small talk before it, and not the middle of the story. If that line is an answer, begin with the question, or with what the other person says before it: an answer alone makes no sense. And with which line is it complete? The punchline, the ending or the conclusion must be in it, but nothing about another subject, and no new question that is answered only later.

Answer with JSON only: {"first":${m.first},"last":${m.last}}`;
// and once more about the beginning alone: in a conversation an answer needs the question before it. A small model finds that only when it is asked for nothing else
const OPENS = { type: 'object', required: ['answers_line', 'begin'], properties: { answers_line: { type: 'integer' }, begin: { type: 'integer' } } };
const opener = (f, part) => `A clip is cut out of a video. It begins with line ${f.n}:
“${f.text}”

These are the lines before it and after it:
${part.map((x) => `${x.n}. ${x.text}`).join('\n')}

Somebody sees only the clip. Is line ${f.n} an answer, a reaction or a solution to something that is said just before it, a question or a problem? Then the clip has to begin there. If line ${f.n} opens the subject itself, it stays. Do not go back to another subject or to small talk.

Answer with JSON only: {"answers_line": 0, "begin": ${f.n}} where answers_line is the number of the line it answers, or 0.`;
// a small model now and then writes a Spanish title for an English talk. Then hardly any word of the title was spoken, and it is asked again
const bits = (t) => String(t || '').toLowerCase().match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]|[\p{L}\p{N}]+/gu) || [];
const spokenShare = (title, list) => { const own = new Set(list.flatMap((x) => bits(x.text))), w = bits(title); return w.length ? w.filter((x) => own.has(x)).length / w.length : 1; };
const foreign = (title, list) => bits(title).length > 2 && spokenShare(title, list) < 0.35;
const one = (k) => ({ type: 'object', required: [k], properties: { [k]: { type: 'string' } } });
const which = (said) => `People say this in a video:\n“${said.slice(0, 400)}”\n\nIn which language do they speak? Answer with JSON only: {"language":"…"}`;
const retitle = (title, lang, said) => `This is the title of a short clip: “${title}”\n\nThis is what people say in the clip${lang ? `, in ${lang}` : ''}: “${said.slice(0, 300)}”\n\nThe title must be in ${lang || 'the language that they speak there'}, 3 to 9 words, like a headline. Translate it if it is in another one, or give it back as it is.\n\nAnswer with JSON only: {"title":"…"}`;
async function titled(m, list, choose, signal) {
  const title = String(m.title || '').trim(); if (!foreign(title, list)) return title;
  const said = list.filter((x) => x.n >= m.first && x.n <= m.last).map((x) => x.text).join(' ');
  const ask = async (q, k) => String((await choose(q, one(k), signal).catch((e) => { if (signal.aborted) throw e; return null; }))?.[k] || '').trim();
  const lang = await ask(which(said), 'language'), t = await ask(retitle(title, /^\p{L}{3,}(?:[ -]\p{L}+)?$/u.test(lang) ? lang : '', said), 'title');
  return t && spokenShare(t, list) >= spokenShare(title, list) ? t : title;
}
// the line where the clip begins after that answer: only a few lines further back, and never so far that its ending would no longer fit
function earlier(list, m, o) {
  const last = list.find((x) => x.n === m.last);
  return Math.min(m.first, ...[o?.answers_line, o?.begin].filter((n) => n >= m.first - 5 && list.some((x) => x.n === n && last && last.to - x.from <= MAX)));
}
const joined = (l, max = 6) => l.reduce((out, s) => { const p = out.at(-1); if (p && s.from - p.to < 0.6 && s.to - p.from <= max) p.to = s.to; else out.push({ ...s }); return out; }, []);
function windows(list, most = 7000) {
  const all = list.reduce((k, x) => k + x.text.length + 16, 0), line = all / Math.max(1, list.length), shared = Math.min(8 * line, most / 2), parts = Math.ceil(all / (most - shared));
  const size = (all + (parts - 1) * shared) / parts + line; // parts of about the same length: a short rest at the end would hardly be looked at
  const out = []; let cur = [], n = 0;
  for (const x of list) { if (n + x.text.length > size && cur.length > 8) { out.push(cur); cur = cur.slice(-8); n = cur.reduce((k, y) => k + y.text.length, 0); } cur.push(x); n += x.text.length + 16; }
  if (cur.length) out.push(cur); return out;
}
// A long sentence is written down in pieces, so a line may begin in the middle of one. A clip does not: it goes back to where the sentence
// begins and on to where it ends, and a question right before it comes along. Told by small letters, so nothing changes where a text has only those, or none
const ASKS = /[?？؟]["”’»)]*$/, TAG = /(?:\b(?:you know|right|ok|okay|huh|yeah|eh|see|oder|ne|gell|hein|verdad|vale|no)|n['’]t (?:it|he|she|they|you|we|i))\W*$/i; // “…, right?” asks nothing
const MIDDLE = /^["“‘«(]*(?:\p{Ll}|(?:Because|Weil|Denn|Car|Parce|Porque|Perché)(?![\p{L}’']))/u, MORE = /^["“‘«(]*(?:And|But|Or|Und|Aber|Oder|Et|Mais|Ou|Y|Pero|O|E|Ma|Mas)(?![\p{L}’'])/u, FULL = /[.!?…]["”’»)]*$/;
function whole(list, a, b) {
  if (list.filter((x) => /^["“‘«(]*\p{Lu}/u.test(x.text)).length < list.length * 0.3) return [a, b];
  const near = (i, most = 1) => list[i + 1].from - list[i].to < most, fits = (i, j) => list[j].to - list[i].from <= MAX;
  const inside = () => MIDDLE.test(list[a].text) || (MORE.test(list[a].text) && !FULL.test(list[a - 1].text)); // after a full stop “And the crust?” is a beginning
  const back = () => { for (let k = 0; k < 4 && a > 0 && inside() && near(a - 1) && fits(a - 1, b); k++) a--; };
  back(); if (a > 0 && ASKS.test(list[a - 1].text) && !TAG.test(list[a - 1].text) && near(a - 1, 2) && fits(a - 1, b)) { a--; back(); }
  for (let k = 0; k < 2 && b < list.length - 1 && /^\p{Ll}/u.test(list[b + 1].text) && !FULL.test(list[b].text) && near(b) && fits(a, b + 1); k++) b++;
  return [a, b];
}
// from line numbers to a stretch of video of a sensible length, that begins and ends between two lines
function stretch(list, m, secs) {
  let a = list.findIndex((x) => x.n === Number(m.first)), b = list.findIndex((x) => x.n === Number(m.last)); if (a < 0 || b < 0) return null;
  if (b < a) [a, b] = [b, a];
  const len = () => list[b].to - list[a].from, near = (i, j) => list[j] && list[i] && Math.abs(list[j].from - list[i].to) < 6;
  while (len() < MIN && near(b, b + 1)) b++;
  while (len() < MIN && a && Math.abs(list[a].from - list[a - 1].to) < 6) a--;
  [a, b] = whole(list, a, b); while (len() > MAX && b > a) b--;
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
      try { for (const m of ((await choose(question(part), within(SCHEMA, part), signal))?.moments || []).slice(0, 3)) {
        const there = part.some((w) => w.n === m.first) && part.some((w) => w.n === m.last); if (!there) Object.assign(m, { first: part[0].n, last: part.at(-1).n }); // no such lines: then it is looked for by its title
        const a = Math.min(m.first, m.last), b = Math.max(m.first, m.last), near = there ? words.filter((w) => w.n >= a - 8 && w.n <= b + 5) : part;
        if (near.length && (b - a < 40 || !there)) { const e = await choose(closer({ ...m, first: a, last: b }, near), within(EDGES, near), signal).catch((x) => { if (signal.aborted) throw x; return null; }); if (e && near.some((w) => w.n === e.first) && near.some((w) => w.n === e.last) && e.last >= e.first && e.first <= b && e.last >= a) Object.assign(m, e); else if (!there) continue;
          Object.assign(m, { first: Math.min(m.first, m.last), last: Math.max(m.first, m.last) }); const f = words.find((w) => w.n === m.first);
          if (f) m.first = earlier(words, m, await choose(opener(f, words.filter((w) => w.n >= f.n - 6 && w.n <= f.n + 3)), OPENS, signal).catch((x) => { if (signal.aborted) throw x; return null; })); }
        const s = stretch(words, m, i.secs), title = s && (await titled(m, part, choose, signal)); if (title) got.push({ ...s, title: title.replace(/^\p{Ll}/u, (c) => c.toUpperCase()).slice(0, 90), why: String(m.why || '').trim().slice(0, 220), score: Math.max(1, Math.min(10, Number(m.score) || 5)) + (s.loud ? 0.5 : 0) });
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
    const t = k / 2, a = words.find((w) => w.from >= t - 14 && w.from < t - 3), b = words.findLast((w) => w.to <= t + 11 && w.to > t + 1); // whole sentences, where somebody speaks
    const m = { from: a ? Math.max(0, a.from - 0.15) : Math.max(0, t - 12), to: b ? Math.min(i.secs, b.to + 0.3) : Math.min(i.secs, t + 8), title: `Loud moment at ${clock(t)}`, why: 'The sound suddenly gets much louder here.', score: 0, loud: true, text: '' };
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
module.exports = { SHORT, keep, joined, closer, EDGES, opener, OPENS, earlier, foreign, titled, find, known, look, lively, windows, within, stretch, whole, question, SCHEMA, clock };
