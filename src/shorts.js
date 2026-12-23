// "Make a short": a topic becomes scenes (words and a picture each), then one upright video with a narrator, captions and music.
// There is one short at a time. Everything made for it is kept, so changing one scene does not make the others again.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./store');
const gallery = require('./gallery');
const clips = require('./clips');
const say = require('./say');

const LENGTHS = { 30: [6, 78], 45: [9, 116], 60: [11, 154] }, MOST = 20, SIZE = { width: 768, height: 1344 };
const LOOKS = {
  photo: ['Photo', 'Realistic photograph, natural light, sharp detail.'],
  old: ['Old photograph', 'Old black and white press photograph, film grain, slightly faded.'],
  film: ['Film', 'Cinematic film still, dramatic light, shallow depth of field, rich color.'],
  paint: ['Painting', 'Oil painting with visible brush strokes and warm color.'],
  comic: ['Comic', 'Comic book drawing, bold ink outlines, flat color.'],
  cartoon: ['3D cartoon', 'Friendly 3D animated film style, soft light, rounded shapes.'],
};
const FRESH = { topic: '', own: false, secs: 45, look: 'photo', model: 'auto', voice: '', rate: 1.05, motion: 'still', caps: { on: true, look: 'outline', place: 'bottom', size: 'm' }, music: null, title: '', scenes: [], result: null };
const FILE = () => store.p('short.json');
let S = null, job = null, last = null, deps = { tell: () => {} };
const init = (d) => { deps = { ...deps, ...d }; };
const load = () => (S = S || { ...FRESH, ...store.readJSON(FILE(), {}) });
const put = () => store.writeJSON(FILE(), load());
const text = (v, n) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, n);
const there = (f) => !!f && fs.existsSync(path.join(gallery.dir(), gallery.plain(f)));
const count = (t) => (String(t).match(/\S+/g) || []).length;
const drawnFor = (s) => `${s.show}|${load().look}`, saidFor = (s) => `${s.say}|${load().voice}|${load().rate}`;
const hasPic = (s) => there(s.pic) && (s.own || s.picFor === drawnFor(s)), hasClip = (s) => there(s.clip) && s.clipFor === s.pic + '|' + s.show;
const hasVoice = (s) => { if (!s.voice || s.voice.for !== saidFor(s)) return false; try { say.get(s.voice.id); return true; } catch { return false; } };

function state() {
  const s = load(), scenes = s.scenes.map((x) => ({ id: x.id, say: x.say, show: x.show, pic: there(x.pic) ? x.pic : '', own: !!x.own, old: !!there(x.pic) && !hasPic(x), moves: hasClip(x), added: x.added?.for === x.say ? x.added.what : '', secs: hasVoice(x) ? x.voice.secs : 0 }));
  return { topic: s.topic, own: s.own, secs: s.secs, look: s.look, model: s.model, voice: s.voice, rate: s.rate, motion: s.motion, caps: s.caps, title: s.title, scenes, music: s.music ? { name: s.music.name, volume: s.music.volume } : null,
    result: s.result && there(s.result.file) ? s.result : null, about: Math.round(scenes.reduce((n, x) => n + (x.secs || count(x.say) / 2.8) + 0.4, 0)), looks: Object.entries(LOOKS).map(([id, [name]]) => ({ id, name })), lengths: Object.keys(LENGTHS).map(Number), job: job && { kind: job.kind, pct: job.pct, stage: job.stage, id: job.id || '' }, last };
}
const changed = (extra) => { try { deps.tell({ ...extra, state: state() }); } catch {} };

// ---- changes from the screen. Nothing here is taken over that is not in this list ----
function save(p = {}) {
  const s = load();
  if (p.topic !== undefined) s.topic = String(p.topic || '').slice(0, 6000);
  if (p.own !== undefined) s.own = !!p.own;
  if (LENGTHS[p.secs]) s.secs = Number(p.secs);
  if (LOOKS[p.look]) s.look = p.look;
  if (p.model !== undefined) s.model = text(p.model, 200) || 'auto';
  if (p.voice !== undefined) s.voice = text(p.voice, 100);
  if (p.rate !== undefined) s.rate = Math.max(0.7, Math.min(1.5, Number(p.rate) || 1));
  if (['still', 'moving'].includes(p.motion)) s.motion = p.motion;
  if (p.title !== undefined) s.title = text(p.title, 120);
  if (p.caps) { const c = p.caps; s.caps = { on: c.on !== false, look: ['outline', 'yellow', 'box'].includes(c.look) ? c.look : 'outline', place: ['bottom', 'middle', 'top'].includes(c.place) ? c.place : 'bottom', size: ['s', 'm', 'l'].includes(c.size) ? c.size : 'm' }; }
  if (p.music === null) s.music = null;
  else if (p.music?.path) s.music = { path: String(p.music.path), name: text(p.music.name, 120) || path.basename(String(p.music.path)), volume: 25 };
  if (s.music && p.musicVolume !== undefined) s.music.volume = Math.max(0, Math.min(150, Number(p.musicVolume) || 0));
  if (Array.isArray(p.scenes)) {
    const was = new Map(s.scenes.map((x) => [x.id, x]));
    // changed in place: a job that is at work on a scene keeps hold of it, also when you type meanwhile
    s.scenes = p.scenes.slice(0, MOST).map((x) => Object.assign(was.get(x?.id) || { id: crypto.randomUUID().slice(0, 8) }, { say: text(x?.say, 600), show: text(x?.show, 800) }));
  }
  put();
  return state();
}
// a picture of your own for one scene
function setPic(id, file) {
  const x = load().scenes.find((q) => q.id === id), n = gallery.plain(file); if (!x) throw new Error('That scene is no longer there.');
  if (gallery.KIND(n) !== 'image' || !there(n)) throw new Error('That picture is no longer on the PC.');
  Object.assign(x, { pic: n, own: true, clip: '', clipFor: '' }); put(); return state();
}
function fresh() { free(); const s = load(); S = { ...FRESH, look: s.look, secs: s.secs, model: s.model, voice: s.voice, rate: s.rate, caps: s.caps }; last = null; put(); say.tidy(); return state(); }

// ---- one job at a time ----
const free = () => { if (job) throw new Error('The short is still being worked on. Let it finish, or press Stop.'); };
function run(kind, stage, fn) {
  free(); last = null;
  const ac = new AbortController(), mine = (job = { kind, pct: 0, stage, ac, id: '' });
  const step = (pct, s, id) => { const p = Math.max(0, Math.min(99, Math.round(pct))); if (p === mine.pct && (s || mine.stage) === mine.stage && (id ?? mine.id) === mine.id) return; mine.pct = p; if (s) mine.stage = s; if (id !== undefined) mine.id = id; changed({ busy: true }); };
  changed({ busy: true });
  const done = (async () => fn(step, ac.signal))().then((r) => { last = { ok: true, kind, ...r }; }, (e) => { const st = e.name === 'AbortError' || ac.signal.aborted; last = { ok: false, kind, stopped: st, error: st ? 'Stopped. What was finished is kept.' : String(e.message || e) }; }).then(() => { job = null; put(); changed({ busy: false, kind, result: last }); return last; });
  return { started: true, done };
}
const stop = () => { const j = job; j?.ac.abort(); return !!j; };

// ---- the script ----
const SCHEMA = { type: 'object', required: ['title', 'main', 'scenes'], properties: { title: { type: 'string' }, main: { type: 'string' }, scenes: { type: 'array', items: { type: 'object', required: ['say', 'show'], properties: { say: { type: 'string' }, show: { type: 'string' } } } } } };
const SHOWS = { type: 'object', required: ['title', 'show'], properties: { title: { type: 'string' }, show: { type: 'array', items: { type: 'string' } } } };
const PICTURE = 'the picture for that scene, drawn by a program that knows nothing about the script or the other scenes. Say in one or two sentences who or what is seen, where, and from how near. Only things that can be seen. Describe people by age, clothing and what they do, not by name, and in the same words each time they come back. If it is set in the past, name the time in every description and what clothes, vehicles and places looked like then, such as “around 1900, a steam fire engine pulled by horses”. No text, signs, letters or numbers in the picture';
function question(s) {
  const [n, words] = LENGTHS[s.secs];
  return `Write the script for a short upright video of ${s.secs} seconds about:\n${s.topic.trim()}\n\nA narrator speaks while pictures are shown. Write exactly ${n} scenes and about ${words} spoken words in all, so ${Math.round(words / n) - 2} to ${Math.round(words / n) + 3} words for each scene.\n\nFor each scene give:\n- say: what the narrator says, as people talk, in one or two short sentences.\n- show: ${PICTURE}.\n\nThe main person must look the same in every picture. So give “main” once: one line that says whether it is a man, a woman or an animal, then their age, build and hair, and the clothes with their colors that they wore for what they do in this story, in their time. Only if their size matters to the story, say it in plain words, because the program ignores “very short”: “a man with dwarfism, about 30, with a serious adult face, who reaches only to the waist of the men beside him” or “a very tall man, a full head above everyone around him”, and show other people beside them. In “show”, write [MAIN] every time that person can be seen, also from behind or far away, never “a man” or “a player”, and nothing about how they look. In “say”, never write [MAIN]: use the name, or he, she or it. If the story has no main person, leave “main” empty.\n\nThe first sentence must make people curious at once: no greeting, no question to the viewer, no title. In the first or second scene, say by name who or what this is about, as the topic names it, and where or when it was if you know. Tell one story in order. Every sentence says something that happened or was so: no empty lines about legends, legacies, spirits or shadows. End with the most surprising fact, not with a summary.\n\nFacts written in the topic come first. Add only what you know to be true, and make nothing up: no event, number, score, quote or feeling. When you are not sure of a name, a date or a number, leave it out. Write what is said in the language of the topic, and “show” in English. No emoji, hashtags or stage directions.\n\nAlso give a title of at most 60 characters.\n\nAnswer with JSON only: {"title":"…","main":"…","scenes":[{"say":"…","show":"…"}]}`;
}
// the main person is described once and put into every picture, so it is the same person each time
function cast(show, main) {
  // small models start with “[MAIN] is a man…” or “animal, a red fox”, or go on with a second sentence
  main = text(say.sentences(text(main, 400).replace(/^[[(<]?\bMAIN\b(?: PERSON)?[\])>]?\s*(?:is|:|,|-|–)?\s*/, '').replace(/^(?:an? )?(?:animal|person|human)\s*[,:]\s*(?=\S)/i, ''))[0], 300).replace(/[.,;:\s]+$/, ''); let n = 0;
  return text(String(show || '').replace(/[[(<]?\bMAIN\b(?: PERSON)?[\])>]?/g, (m, at, all) => { const w = n++ || !main ? 'that person' : main; return /(?:^|[.!?])\s*$/.test(all.slice(0, at)) ? w[0].toUpperCase() + w.slice(1) : w.replace(/^(?:An?|The)\b/, (a) => a.toLowerCase()); }), 800);
}
// a small model now and then writes [MAIN] in the spoken words too, and the narrator would read that aloud
function spoken(words, main) {
  const [he, him, his] = /\b(?:wom[ae]n|girl|lady|mother|queen)\b/i.test(main || '') ? ['She', 'her', 'her'] : /\b(?:m[ae]n|boy|father|king)\b/i.test(main || '') ? ['He', 'him', 'his'] : ['It', 'it', 'its'];
  return String(words || '').replace(/[[(<]MAIN(?: PERSON)?[\])>](['’]s\b)?/g, (m, own, at, all) => { const first = /(?:^|[.!?])\s*$/.test(all.slice(0, at)); return own ? (first ? his[0].toUpperCase() + his.slice(1) : his) : first ? he : him; });
}
// which sentences say more than you wrote: a model fills gaps with things that never happened, and in a story from history that matters
const ADDED = { type: 'object', required: ['lines'], properties: { lines: { type: 'array', items: { type: 'object', required: ['line', 'added'], properties: { line: { type: 'integer' }, added: { type: 'string' } } } } } };
const compare = (topic, list) => `Someone wrote these facts:\n<facts>\n${topic.trim()}\n</facts>\n\nA script was made from them:\n${list.map((x, i) => `${i + 1}. ${x.say}`).join('\n')}\n\nCompare every line with the facts, one after the other. For each line write what it says that the facts do not say: an added event, date, name, number, reason, place, action or opinion, in two to six words, such as “the date August 19” or “that the pitcher was angry”. If the line only says the facts in other words, write an empty text.\n\nAnswer with JSON only, one entry for each of the ${list.length} lines, in order: {"lines":[{"line":1,"added":"…"}]}`;
const NOTHING = /^[\W_]*(?:none|nothing|no|empty|n\/?a|null)?[\W_]*$/i;
// your own text: the words stay exactly as they are, only the pictures are thought up
function divide(t) {
  const out = []; for (const x of say.sentences(say.clean(t))) { const p = out.at(-1); if (p && count(p) + count(x) <= 16) out[out.length - 1] = p + ' ' + x; else out.push(x); }
  return out;
}
const pictures = (parts) => `Below is the text of a short video, in numbered scenes. For every scene describe ${PICTURE}.\n\n${parts.map((x, i) => `${i + 1}. ${x}`).join('\n')}\n\nAlso give the video a title of at most 60 characters, in the language of the text. Write the descriptions in English, one for each of the ${parts.length} scenes, in order.\n\nAnswer with JSON only: {"title":"…","show":["…"]}`;
function write() {
  const s = load(); if (!s.topic.trim()) throw new Error(s.own ? 'Paste your text first.' : 'Say what the short should be about first.');
  const parts = s.own ? divide(s.topic) : null; if (parts && parts.length > MOST) throw new Error(`This text is too long for a short: it would need ${parts.length} scenes, and ${MOST} is the most. Shorten it, or make two.`);
  if (parts && !parts.length) throw new Error('Paste your text first.');
  return run('write', s.own ? 'Dividing your text' : 'Writing the script', async (step, signal) => {
    let n = 5; const t = setInterval(() => step((n = Math.min(92, n + (95 - n) * 0.04))), 1500), ask = (q, schema) => deps.ask(q, { model: s.model, schema, signal, notice: (m) => step(n, m) });
    try {
      let title, scenes;
      if (parts) { const j = await ask(pictures(parts), SHOWS); title = j.title; scenes = parts.map((x, i) => ({ say: x, show: text(j.show?.[i], 800) || text(x, 300) })); }
      else {
        const [, words] = LENGTHS[s.secs], read = (j) => (Array.isArray(j.scenes) ? j.scenes : []).map((x) => ({ say: text(say.clean(spoken(x?.say, j.main)), 600), show: cast(x?.show, j.main) })).filter((x) => x.say && x.show).slice(0, MOST), size = (l) => l.reduce((k, x) => k + count(x.say), 0), off = (l) => Math.abs(size(l) - words) / words;
        let j = await ask(question(s), SCHEMA); scenes = read(j); title = j.title;
        // small models often write far too little or too much: they get one more try, and the better one stays
        if (off(scenes) > 0.35) { step(n, 'Trying again, for a better length'); const k = await ask(question(s) + `\n\nYour first try had ${size(scenes)} spoken words. It must have about ${words}.`, SCHEMA).catch((e) => { if (signal.aborted) throw e; return {}; }), again = read(k); if (again.length && off(again) < off(scenes)) { scenes = again; title = k.title; } }
      }
      if (!scenes.length) throw new Error('The model wrote no scenes. Try again, or choose another model.');
      s.title = text(title, 120) || text(s.topic, 60); s.scenes = scenes.map((x) => ({ id: crypto.randomUUID().slice(0, 8), ...x })); s.result = null; put();
      // with only a few words from you there is nothing to compare with, and the note above the scenes says enough
      if (!parts && count(s.topic) >= 12) {
        const list = s.scenes.slice(), topic = s.topic; step(n, 'Comparing it with what you wrote');
        const j = await ask(compare(topic, list), ADDED).catch((e) => { if (signal.aborted) throw e; return {}; });
        for (const l of Array.isArray(j.lines) ? j.lines : []) { const x = list[Number(l?.line) - 1], w = text(l?.added, 90).replace(/[.\s]+$/, ''); if (x && !NOTHING.test(w)) x.added = { for: x.say, what: /^no(?:t|thing)?\b/i.test(w) ? '?' : w }; } // “no year mentioned” is not something to show
        put();
      }
      return { scenes: scenes.length };
    } finally { clearInterval(t); }
  });
}

// ---- pictures ----
const MOVE = 'Clear, natural movement: people walk, turn, gesture and look around, clothes and leaves move in the wind, and the camera slowly moves closer.';
const prompt = (s) => `${s.show.replace(/[.\s]*$/, '.')} ${LOOKS[load().look][1]}`;
// list of scenes that get a picture (or start to move); from and to are its share of the progress bar
async function shoot(list, moving, step, signal, from, to) {
  if (!list.length) return;
  let i = 0, asked; const at = (p) => from + ((i + p / 100) / list.length) * (to - from), word = moving ? 'Scene' : 'Picture';
  await deps.draw({ about: `${moving ? 'Moving scenes' : 'Pictures'} for a short: ${load().title}`, kind: moving ? 'video' : 'image', signal, notice: (m) => step(at(0), m),
    asks: list.map((x) => () => ((asked = { show: x.show, pic: x.pic, look: load().look }), moving ? { op: 'animate', source: x.pic, prompt: `${x.own ? x.show.replace(/[.\s]*$/, '.') : prompt(x)} ${MOVE}`, secs: Math.max(2, Math.min(5, ((x.voice?.secs || 4) + 0.4) / 1.6)) } : { kind: 'image', prompt: prompt(x), negative: 'text, letters, watermark, logo, frame', ...SIZE })),
    onProgress: (k, p) => { i = k; step(at(p.pct || 0), `${word} ${k + 1} of ${list.length}: ${String(p.stage || 'Drawing').replace(/^\d+ of \d+: /, '').replace(/^Loading the model.*/, (m) => (k ? 'Getting ready' : m))}`, list[k].id); },
    onEach: (k, img, ask) => {
      gallery.note(img.file, { prompt: ask.prompt, w: img.width, h: img.height, secs: img.secs, label: img.label, preset: img.preset, op: ask.op, source: ask.source });
      if (moving) Object.assign(list[k], { clip: img.file, clipFor: asked.pic + '|' + asked.show }); else Object.assign(list[k], { pic: img.file, picFor: `${asked.show}|${asked.look}`, own: false }); put();
      i = k + 1; step(at(0), undefined, '');
    } });
}
// new pictures: for one scene, or for every scene that has none or whose description was changed
function draw(id) {
  const s = load(), one = id && s.scenes.find((x) => x.id === id); if (id && !one) throw new Error('That scene is no longer there.');
  const list = (one ? [one] : s.scenes.filter((x) => !hasPic(x))).filter((x) => x.show); if (!list.length) throw new Error(s.scenes.length && !one ? 'Every scene has its picture already.' : 'Describe the picture first.');
  return run('draw', 'Getting the graphics card ready', async (step, signal) => { await shoot(list, false, step, signal, 0, 100); return { pictures: list.length }; });
}

// ---- the narrator and the finished video ----
async function speak(list, step, signal, from, to) {
  const s = load();
  for (const [i, x] of list.entries()) {
    step(from + (i / list.length) * (to - from), `Narrator, scene ${i + 1} of ${list.length}`, x.id);
    const key = saidFor(x), v = await say.speak({ text: x.say, voice: s.voice, rate: s.rate }, { signal });
    x.voice = { id: v.id, secs: v.secs, for: key }; put();
  }
}
function listen(id) {
  const x = load().scenes.find((q) => q.id === id); if (!x || !x.say) throw new Error('Write what the narrator says first.');
  if (hasVoice(x)) return { voice: x.voice.id };
  return run('speak', 'The narrator is getting ready', async (step, signal) => { await speak([x], step, signal, 10, 100); return { voice: x.voice.id }; });
}
function make() {
  const s = load(), list = s.scenes.filter((x) => x.say && (x.show || x.own)); if (!list.length) throw new Error('Write the script first.');
  return run('make', 'The narrator is getting ready', async (step, signal) => {
    const pics = list.filter((x) => !hasPic(x)), P = pics.length ? 60 : 8; // the pictures take nearly all of the time
    await speak(list.filter((x) => !hasVoice(x)), step, signal, 0, 7);
    const moving = s.motion === 'moving'; await shoot(pics, false, step, signal, 7, moving ? 7 + P * 0.2 : 7 + P);
    if (moving) await shoot(list.filter((x) => !hasClip(x)), true, step, signal, 7 + P * 0.2, 88);
    step(moving ? 88 : 7 + P, 'Putting it together', '');
    const parts = [], voices = [], lines = []; let at = 0;
    for (const [i, x] of list.entries()) {
      const v = say.get(x.voice.id), len = v.secs + (i === list.length - 1 ? 0.9 : 0.35);
      if (moving && hasClip(x)) { const f = path.join(gallery.dir(), x.clip), p = await clips.probe(f); parts.push({ ...p, path: f, from: 0, to: p.secs, len }); } // probed again: it has the length the file really has
      else parts.push({ still: true, path: path.join(gallery.dir(), gallery.plain(x.pic)), w: SIZE.width, h: SIZE.height, len });
      voices.push({ path: v.file, secs: v.secs, at: at + 0.12 });
      if (s.caps.on) lines.push(...say.lines(v.words, v.secs, 26).map((l) => ({ ...l, from: l.from + at + 0.12, to: l.to + at + 0.12 })));
      at += len;
    }
    const music = s.music && fs.existsSync(s.music.path) ? s.music : null, begin = job.pct;
    const pl = clips.plan(parts, { shape: 'tall', fit: 'fill', sound: 0, caps: s.caps, lines, voices, music }), file = await clips.render(pl, { signal, onTime: (t) => step(begin + (t / pl.total) * (99 - begin)) });
    const r = { file, w: pl.W, h: pl.H, secs: Math.round(pl.total * 10) / 10, name: s.title || 'Short' };
    gallery.note(file, { prompt: r.name, w: r.w, h: r.h, secs: r.secs, op: 'clip', label: 'Short' });
    s.result = r; put(); say.tidy(s.scenes.map((x) => x.voice?.id).filter(Boolean));
    return { ...r, ...(s.music && !music ? { note: 'The music file is no longer there, so the short has no music.' } : {}) };
  });
}
const used = () => load().scenes.map((x) => x.voice?.id).filter(Boolean);
module.exports = { cast, spoken, compare, init, state, save, setPic, fresh, write, draw, listen, make, stop, used, question, pictures, divide, LOOKS, LENGTHS };
