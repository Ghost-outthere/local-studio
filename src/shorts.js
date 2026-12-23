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
// ---- who a story is about ----
// Drawing programs know nothing about the other pictures, so the main person has to be described in every one of them, in the same words.
// A model that must remember this while it writes forgets it, or writes “a small figure”, and then somebody else is drawn. So it is asked first
// who the story is about, then once for how they look, and for each scene only for what they do. The app puts that together.
const str = { type: 'string' }, form = (o) => ({ type: 'object', required: Object.keys(o), properties: o }), many = (items) => ({ type: 'array', items }), pick = (...l) => ({ type: 'string', enum: l });
const EMPTY = /^[^\p{L}\p{N}]*(?:nobody|no ?one|none|nothing|n\/?a|null|empty|un(?:known|specified|clear)|normal|not (?:specified|given|known|stated|mentioned|applicable))?[^\p{L}\p{N}]*$/iu;
const FOLLOWS = form({ follows: pick('one person', 'one animal', 'something else'), who: str });
const whose = (topic) => `Read this text:\n<text>\n${topic.trim().slice(0, 3000)}\n</text>\n\nA short film is made from it. Is there one person or one animal in the text whom the film can follow? As soon as the text names or mentions one person or one animal that does something, or to whom something happened, the film follows them, also if it was at an event and if others are named. Only if there is no such person or animal, the film is about something else: an event, a place, a thing, a team or people in general.\n\nAnswer with JSON only: {"follows":"one person" or "one animal" or "something else","who":"the name, or a few words, or empty"}`;
function hero(f, topic = '') {
  const who = EMPTY.test(String(f?.who ?? '')) ? '' : text(f.who, 80), low = who.toLowerCase(); // “Honey Bee” is not a name when the text says honey bee
  return { kind: /one person/i.test(f?.follows) ? 'person' : /one animal/i.test(f?.follows) ? 'animal' : '', who: topic.includes(low) ? low : who };
}
// what is asked for each picture, and in which form
const SEEN = 'Only things that can be seen.', OTHERS = 'by age, clothing and what they do, not by name, and in the same words each time they come back. If it is set in the past, name the time in every description and what clothes, vehicles and places looked like then, such as “around 1900, a steam fire engine pulled by horses”. No text, signs, letters or numbers in the picture.', ALONE = 'The pictures are drawn one by one, by a program that knows nothing about the script or the other pictures.';
const SAMPLE = 'paints a green door with a long brush'; // no story is about this: where it comes back, a small model has only copied it
const PICTURE = (h) => (h.kind ? `- character_does: what the main character does in the picture for that scene, in 6 to 15 words that could follow “he” or “she”: first what they do, then with what and where, such as “${SAMPLE}”. Not how they look, and no name. The main character is in every picture: when the sentence is about something else, they are close to it and do something with it.
- rest_of_picture: what is seen around the main character, in one or two sentences: the place, other people and things, and from how near it is seen. Do not mention the main character here. ${SEEN} Describe other people ${OTHERS}

${ALONE}

The main character is ${h.who || 'the one this is about'}${h.kind === 'animal' ? ', an animal' : ''}. Before the scenes, give main_character: how they are drawn in every picture. The text will not tell all of it. This is only for the drawings, so here you do make up what is missing, in a way that fits: never “unknown”.
- is: ${h.kind === 'animal' ? 'which kind of animal it is, with its size and color' : '“a man”, “a woman”, “a young man”, “a young woman”, “a boy” or “a girl”'}.
- age: ${h.kind === 'animal' ? '“young”, “grown” or “old”' : 'how old they are in this story, such as “about 30”'}.
- build_and_hair: ${h.kind === 'animal' ? 'its build and its fur, feathers or skin' : 'their build, hair and face'}.
- clothes: ${h.kind === 'animal' ? 'empty. Only if it wears something from the beginning of the story to the end, such as a collar, name that' : 'what they wore for what they do in this story, in their time, with the color of each piece and nothing written on them'}.
- height: “normal” for nearly everyone. Only if the text itself tells of an unusual height: “very small adult” or “very tall”.` : `- show: the picture for that scene, in one or two sentences: who or what is seen, where, and from how near. ${SEEN} Describe people ${OTHERS}

${ALONE}`);
const LOOK = form({ is: str, age: str, build_and_hair: str, clothes: str, height: pick('normal', 'very small adult', 'very tall') });
const shape = (h, name, more = {}) => form({ title: str, ...(h.kind ? { main_character: LOOK } : {}), [name]: many(form({ ...more, ...(h.kind ? { character_does: str, rest_of_picture: str } : { show: str }) })) });
const sample = (h, name, more = '') => `Answer with JSON only: {"title":"…",${h.kind ? '"main_character":{"is":"…","age":"…","build_and_hair":"…","clothes":"…","height":"…"},' : ''}"${name}":[{${more}${h.kind ? '"character_does":"…","rest_of_picture":"…"' : '"show":"…"'}}]}`;
function question(s, h) {
  const [n, words] = LENGTHS[s.secs];
  return `Write the script for a short upright video of ${s.secs} seconds about:\n${s.topic.trim()}\n\nA narrator speaks while pictures are shown. Write exactly ${n} scenes and about ${words} spoken words in all, so ${Math.round(words / n) - 2} to ${Math.round(words / n) + 3} words for each scene.\n\nFor each scene give:\n- say: what the narrator says, as people talk, in one or two short sentences.\n${PICTURE(h)}\n\nThe first sentence must make people curious at once: no greeting, no question to the viewer, no title. In the first or second scene, say by name who or what this is about, as the topic names it, and where or when it was if you know. Tell one story in order. Every sentence says something that happened or was so: no empty lines about legends, legacies, spirits or shadows. End with the most surprising fact, not with a summary.\n\nFacts written in the topic come first. Add only what you know to be true, and make nothing up: no event, number, score, quote or feeling. When you are not sure of a name, a date or a number, leave it out. Write “say” in the language of the topic, and everything about the pictures in English. No emoji, hashtags or stage directions.\n\nAlso give a title of at most 60 characters.\n\n${sample(h, 'scenes', '"say":"…",')}`;
}
// how the main character looks, in one phrase that is the same in every picture
const CHILD = /\b(?:boy|girl|child|kid|baby|teenager)\b/i, HUMAN = /\b(?:man|woman|lady|gentleman|boy|girl|child|kid|baby|teenager)\b/i;
const an = (v) => (/^[aeiou]/i.test(v) ? 'an ' : 'a ') + v, species = (who) => { const k = text(who, 60).split(/[,(]/)[0].replace(/^(?:an?|the) /i, ''); return /^\p{Ll}+(?: \p{Ll}+)?$/u.test(k) ? an(k) : ''; }; // “honey bee”, but not “Old Yeller”
function looks(c, h = {}) {
  if (!c || typeof c !== 'object') c = { is: c };
  const bit = (v) => { const t = text(v, 200).replace(/[.,;:\s]+$/, ''); return EMPTY.test(t) ? '' : t; }, kind = species(h.who); let is = bit(c.is).replace(/^(?:an? )?(?:animal|person|human)\s*[,:]\s*(?=\S)/i, '');
  if (!is) return kind;
  const human = h.kind === 'person' || HUMAN.test(is), years = Number(/\d+/.exec(c.age)?.[0]);
  if (kind && !human && !kind.split(' ').slice(1).some((w) => is.toLowerCase().includes(w))) is = /^(?:an? )?(?:animal|insect|bird|creature)$/i.test(is) ? kind : `${is}, ${kind}`; // “a small insect” for a bee
  if (years >= 18 && years < 120) is = is.replace(/^a (boy|girl)$/i, (m, x) => (years < 30 ? 'a young ' : 'a ') + (/boy/i.test(x) ? 'man' : 'woman'));
  if (!/^(?:an?|the|one|two|three|some|\d+)\s/i.test(is)) is = an(is); // “small dog”
  const adult = human && !CHILD.test(is), him = /\b(?:woman|lady)\b/i.test(is) ? 'her' : 'him', small = adult && /small|short/i.test(c.height), tall = adult && /tall/i.test(c.height);
  // “about 30” only says something about people; writing on clothes comes out as scribble
  const age = human || !/\d/.test(c.age) ? bit(c.age) : '', wears = bit(bit(c.clothes).replace(/^(?:wearing|wears|dressed in|in)\s+/i, '').replace(/,?\s*\b(?:with|and|bearing|showing|marked)\s+(?:(?:the|an?|his|her)\s+)?(?:(?:number|name|words?|letters?|logo|text|title)\b|['"‘“])[^,;]*/gi, '')), body = bit(small ? String(c.build_and_hair ?? '').replace(/(?:^|,)[^,]*\b(?:youthful|young|child\w*|boyish|girlish|baby|small|tiny)\b[^,]*/gi, '').replace(/^\s*,\s*/, '') : c.build_and_hair), build = wears ? bit(body.replace(/,?\s*(?:and\s+)?\b(?:wearing|dressed in)\b.*$/i, '')) : body;
  // a drawing program leaves “very short” out, or draws a child; these words work
  return text([small ? an(is.replace(/^(?:an?|the) /i, '').replace(/\b(?:very |extremely )?(?:short|small|tiny|little)\s+/i, '')) + (/dwarf/i.test(is) ? '' : ' with dwarfism') : tall && !/tall/i.test(is) ? is.replace(/^(?:an? )?/i, 'a very tall ') : is, /^\d+$/.test(age) ? age + ' years old' : age,
    small ? `with a serious adult face, who reaches only to the waist of the people beside ${him}` : tall ? `a full head above everyone around ${him}` : '', build, wears && 'wearing ' + wears].filter(Boolean).join(', '), 500);
}
// one description for a picture: who it is about, what they do, and the rest. The name says nothing to a drawing program, or it writes it into the picture
const big = (v) => v && v[0].toUpperCase() + v.slice(1), stop1 = (v) => v && v.replace(/[.,;:\s]*$/, '.');
function picture(main, does, rest, who) {
  const names = (String(who || '').split(/[,(]| (?:who|of|from|for|in|with|at|and) /)[0].match(/\p{Lu}[\p{L}'’-]+/gu) || []).filter((n) => !/^(?:the|an?|old|young|saint|captain|doctor|king|queen|sir|mrs?|ms|dr|st)$/i.test(n)), kind = main.split(',')[0].replace(/^an? /i, '').replace(/ with dwarfism$/, '');
  const plain = (v) => (main && names.length ? v.replace(new RegExp(`(?<!\\p{L})(?:\\p{Lu}\\.\\s?)*(?:(?:${names.join('|')})(?!\\p{L})\\s*)+`, 'gu'), (m) => 'the ' + kind + (/\s$/.test(m) ? ' ' : '')) : v);
  does = text(does, 300); if (does.toLowerCase().includes(SAMPLE.slice(0, 20))) does = '';
  does = plain(does).replace(new RegExp(`^(?:[[(<]?(?:the |our )?main (?:character|person)[\\])>]?|the (?:${kind.replace(/[^\p{L} ]/gu, '.')}|man|woman|boy|girl|animal)|he|she|it|they)\\s+(?=\\p{L})`, 'iu'), ''); rest = plain(text(rest, 500)); if (main) rest = text(rest.replace(/(^|[.!?]\s+)(?:there (?:is|are) )?no (?:people|persons?|one|humans?|human figures|figures)\b[^.!?]*[.!?]?/gi, '$1'), 500); // “No people are visible”, while somebody stands in front
  if (!main) return text(stop1(big(rest || does)), 800);
  return text([stop1(big(main) + (main.includes(',') ? ', ' : ' ') + (does ? does[0].toLowerCase() + does.slice(1) : 'is in the front of the picture')), stop1(big(rest))].filter(Boolean).join(' '), 800);
}
// the descriptions for a whole script
function described(j, list, h) {
  const main = h.kind ? looks(j.main_character, h) : '';
  return list.map((x) => (h.kind ? picture(main, x?.character_does, x?.rest_of_picture ?? x?.show, h.who) : text(x?.show ?? x?.rest_of_picture, 800)));
}
// which sentences say more than you wrote: a model fills gaps with things that never happened, and in a story from history that matters
const ADDED = { type: 'object', required: ['lines'], properties: { lines: { type: 'array', items: { type: 'object', required: ['line', 'added'], properties: { line: { type: 'integer' }, added: { type: 'string' } } } } } };
const compare = (topic, list) => `Someone wrote these facts:\n<facts>\n${topic.trim()}\n</facts>\n\nA script was made from them:\n${list.map((x, i) => `${i + 1}. ${x.say}`).join('\n')}\n\nCompare every line with the facts, one after the other. For each line write what it says that the facts do not say: an added event, date, name, number, reason, place, action or opinion, in two to six words, such as “the date August 19” or “that the pitcher was angry”. If the line only says the facts in other words, write an empty text.\n\nAnswer with JSON only, one entry for each of the ${list.length} lines, in order: {"lines":[{"line":1,"added":"…"}]}`;
const NOTHING = /^[^\p{L}\p{N}]*(?:none|nothing|no|empty|n\/?a|null)?[^\p{L}\p{N}]*$/iu;
// your own text: the words stay exactly as they are, only the pictures are thought up
function divide(t) {
  const out = []; for (const x of say.sentences(say.clean(t))) { const p = out.at(-1); if (p && count(p) + count(x) <= 16) out[out.length - 1] = p + ' ' + x; else out.push(x); }
  return out;
}
const pictures = (parts, h) => `Below is the text of a short video, in numbered scenes. A narrator reads it while pictures are shown. For every scene give:\n${PICTURE(h)}\n\nThe text:\n${parts.map((x, i) => `${i + 1}. ${x}`).join('\n')}\n\nAlso give the video a title of at most 60 characters, in the language of the text. Write everything else in English, one entry in “pictures” for each of the ${parts.length} scenes, in order: in “scene” its number, and in “begins” the first four words of its text, copied. Leave none out, and never put two scenes into one picture.\n\n${sample(h, 'pictures', '"scene":1,"begins":"…",')}`;
// Which picture belongs to which sentence: in a long text a small model leaves one out or puts two together, and all that follow would be off by one.
// So it copies the first words of each scene before it describes the picture. That keeps it at the right line, and shows where the picture belongs
function placed(list, parts) {
  const l = Array.isArray(list) ? list : [], key = (v) => String(v ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ''), starts = parts.map(key), at = new Map(), from = l.some((p) => /^0$/.test(p?.scene)) ? 0 : 1;
  const put1 = (i, p) => { if (starts[i] !== undefined && !at.has(i)) { at.set(i, p); return true; } }, left = l.filter((p) => { const k = key(p?.begins).slice(0, 40), i = k.length > 3 ? starts.findIndex((s, n) => !at.has(n) && (s.startsWith(k) || (s.length > 8 && k.startsWith(s)))) : -1; return !(i >= 0 && put1(i, p)); });
  for (const p of left) put1(/^\d+$/.test(p?.scene) ? p.scene - from : l.indexOf(p), p);
  return parts.map((x, i) => { const p = at.get(i); return p?.show || p?.character_does || p?.rest_of_picture ? p : { rest_of_picture: x }; }); // where one is missing, the sentence itself says what to draw
}
function write() {
  const s = load(); if (!s.topic.trim()) throw new Error(s.own ? 'Paste your text first.' : 'Say what the short should be about first.');
  const parts = s.own ? divide(s.topic) : null; if (parts && parts.length > MOST) throw new Error(`This text is too long for a short: it would need ${parts.length} scenes, and ${MOST} is the most. Shorten it, or make two.`);
  if (parts && !parts.length) throw new Error('Paste your text first.');
  return run('write', s.own ? 'Dividing your text' : 'Writing the script', async (step, signal) => {
    let n = 5; const t = setInterval(() => step((n = Math.min(92, n + (95 - n) * 0.04))), 1500), ask = (q, schema) => deps.ask(q, { model: s.model, schema, signal, notice: (m) => step(n, m) });
    try {
      let title, scenes; const h = hero(await ask(whose(s.topic), FOLLOWS).catch((e) => { if (e.code !== 'FORM') throw e; }), s.topic);
      if (parts) { const j = await ask(pictures(parts, h), shape(h, 'pictures', { scene: { type: 'integer' }, begins: str })), shows = described(j, placed(j.pictures, parts), h); title = j.title; scenes = parts.map((x, i) => ({ say: x, show: shows[i] || text(x, 300) })); }
      else {
        const [, words] = LENGTHS[s.secs], SCRIPT = shape(h, 'scenes', { say: str }), read = (j) => { const l = Array.isArray(j.scenes) ? j.scenes : [], shows = described(j, l, h); return l.map((x, i) => ({ say: text(say.clean(x?.say), 600), show: shows[i] })).filter((x) => x.say && x.show).slice(0, MOST); }, size = (l) => l.reduce((k, x) => k + count(x.say), 0), off = (l) => Math.abs(size(l) - words) / words;
        const j = await ask(question(s, h), SCRIPT); scenes = read(j); title = j.title;
        // small models often write far too little or too much: they get one more try, and the better one stays
        if (off(scenes) > 0.35) { step(n, 'Trying again, for a better length'); const k = await ask(question(s, h) + `\n\nYour first try had ${size(scenes)} spoken words. It must have about ${words}.`, SCRIPT).catch((e) => { if (signal.aborted) throw e; return {}; }), again = read(k); if (again.length && off(again) < off(scenes)) { scenes = again; title = k.title; } }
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
module.exports = { hero, looks, picture, described, placed, compare, init, state, save, setPic, fresh, write, draw, listen, make, stop, used, question, pictures, divide, LOOKS, LENGTHS };
