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
const characters = require('./characters');

const LENGTHS = { 30: [6, 78], 45: [9, 116], 60: [11, 154] }, MOST = 20, SIZE = { width: 768, height: 1344 };
const LOOKS = {
  photo: ['Photo', 'Realistic photograph, natural light, sharp detail.'],
  old: ['Old photograph', 'Old black and white press photograph, film grain, slightly faded.'],
  film: ['Film', 'Cinematic film still, dramatic light, shallow depth of field, rich color.'],
  paint: ['Painting', 'Oil painting with visible brush strokes and warm color.'],
  comic: ['Comic', 'Comic book drawing, bold ink outlines, flat color.'],
  cartoon: ['3D cartoon', 'Friendly 3D animated film style, soft light, rounded shapes.'],
};
const FRESH = { topic: '', own: false, cast: [], secs: 45, look: 'photo', model: 'auto', voice: '', rate: 1.05, motion: 'still', caps: { on: true, look: 'outline', place: 'bottom', size: 'm' }, music: null, title: '', scenes: [], result: null };
const FILE = () => store.p('short.json');
let S = null, job = null, last = null, deps = { tell: () => {} };
const init = (d) => { deps = { ...deps, ...d }; };
const load = () => (S = S || { ...FRESH, ...store.readJSON(FILE(), {}) });
const put = () => store.writeJSON(FILE(), load());
const flat = (v) => (v && typeof v === 'object' ? Object.values(v).map(flat).filter((x) => x || x === 0).join(', ') : v), // clothes as { shirt: …, trousers: … }: some models answer in groups
  text = (v, n) => String(flat(v) || '').replace(/\s+/g, ' ').trim().slice(0, n);
const there = (f) => !!f && fs.existsSync(path.join(gallery.dir(), gallery.plain(f)));
const count = (t) => (String(t).match(/\S+/g) || []).length;
// your own characters who play in it, the main one first. A picture that names one of them is drawn with theirs
const players = () => { const all = characters.list(); return (load().cast || []).map((id) => all.find((c) => c.id === id)).filter(Boolean); };
const meant = (show) => characters.linked(show, players()); // in a short with Pepper “her dog” is Pepper
const drawnFor = (s) => [s.show, load().look, ...(load().cast?.length ? characters.inside(meant(s.show), load().cast).map((c) => c.id) : [])].join('|'), saidFor = (s) => `${s.say}|${load().voice}|${load().rate}`;
const hasPic = (s) => there(s.pic) && (s.own || s.picFor === drawnFor(s)), hasClip = (s) => there(s.clip) && s.clipFor === s.pic + '|' + s.show;
const hasVoice = (s) => { if (!s.voice || s.voice.for !== saidFor(s)) return false; try { say.get(s.voice.id); return true; } catch { return false; } };

function state() {
  const s = load(), scenes = s.scenes.map((x) => ({ id: x.id, say: x.say, show: x.show, pic: there(x.pic) ? x.pic : '', own: !!x.own, old: !!there(x.pic) && !hasPic(x), moves: hasClip(x), added: x.added?.for === x.say ? x.added.what : '', secs: hasVoice(x) ? x.voice.secs : 0 }));
  return { topic: s.topic, own: s.own, cast: players().map((c) => c.id), secs: s.secs, look: s.look, model: s.model, voice: s.voice, rate: s.rate, motion: s.motion, caps: s.caps, title: s.title, scenes, music: s.music ? { name: s.music.name, volume: s.music.volume, made: !!s.music.song } : null,
    result: s.result && there(s.result.file) ? s.result : null, about: Math.round(scenes.reduce((n, x) => n + (x.secs || count(x.say) / 2.8) + 0.4, 0)), looks: Object.entries(LOOKS).map(([id, [name]]) => ({ id, name })), lengths: Object.keys(LENGTHS).map(Number), job: job && { kind: job.kind, pct: job.pct, stage: job.stage, id: job.id || '' }, last };
}
const changed = (extra) => { try { deps.tell({ ...extra, state: state() }); } catch {} };

// ---- changes from the screen. Nothing here is taken over that is not in this list ----
function save(p = {}) {
  const s = load();
  if (p.topic !== undefined) s.topic = String(p.topic || '').slice(0, 6000);
  if (p.own !== undefined) s.own = !!p.own;
  if (Array.isArray(p.cast)) { s.cast = [...new Set(p.cast.map(String))].slice(0, characters.MOST); s.cast = players().map((c) => c.id); }
  if (LENGTHS[p.secs]) s.secs = Number(p.secs);
  if (LOOKS[p.look]) s.look = p.look;
  if (p.model !== undefined) s.model = text(p.model, 200) || 'auto';
  if (p.voice !== undefined) s.voice = text(p.voice, 100);
  if (p.rate !== undefined) s.rate = Math.max(0.7, Math.min(1.5, Number(p.rate) || 1));
  if (['still', 'moving'].includes(p.motion)) s.motion = p.motion;
  if (p.title !== undefined) s.title = text(p.title, 120);
  if (p.caps) { const c = p.caps; s.caps = { on: c.on !== false, look: ['outline', 'yellow', 'box'].includes(c.look) ? c.look : 'outline', place: ['bottom', 'middle', 'top'].includes(c.place) ? c.place : 'bottom', size: ['s', 'm', 'l'].includes(c.size) ? c.size : 'm' }; }
  if (p.music === null) s.music = null;
  else if (p.music?.song) { const m = require('./music').get(p.music.song); s.music = { path: m.file, name: m.name, volume: 25, song: m.id }; }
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
// Some stories show them first as a child and then as a grown-up, or first in a uniform and then in a suit. Then each of these is described once,
// and every scene says which one it is.
const str = { type: 'string' }, form = (o) => ({ type: 'object', required: Object.keys(o), properties: o }), many = (items) => ({ type: 'array', items }), pick = (...l) => ({ type: 'string', enum: l });
const EMPTY = /^[^\p{L}\p{N}]*(?:nobody|no ?one|none|nothing|n\/?a|null|empty|un(?:known|specified|clear)|normal|not (?:specified|given|known|stated|mentioned|applicable))?[^\p{L}\p{N}]*$/iu;
const FOLLOWS = form({ follows: pick('one person', 'one animal', 'something else'), who: str, changes: pick('no', 'age', 'clothes'), shown_as: many(str), language: str });
const whose = (topic) => `Read this text:\n<text>\n${topic.trim().slice(0, 3000)}\n</text>\n\nA short film is made from it. Is there one person or one animal in the text whom the film can follow? As soon as the text names or mentions one person or one animal that does something, or to whom something happened, the film follows them, also if it was at an event and if others are named. Who tells the story as “I” is such a person too. Only if there is no such person or animal, the film is about something else: an event, a place, a thing, a team or people in general.\n\nIf the film follows a person or an animal, look also at whether they change, only they and not others in the story. “changes” is “no” in nearly every story, and always with “something else”. It is “age” only if the story shows them first young and later clearly older, and “clothes” only if they change their work and need quite different clothes for it. Then go through the story from its first sentence to its last, and write in “shown_as” who they are at each of these times, in this order, two or three in all, in two to six English words, such as ["a girl of seven","a young teacher","an old woman"] or ["a soldier","a cook"]. With “no” it stays empty.\n\n“language” is the language the text is written in, not the one spoken where it takes place. If the text is only a name, it is “English”.\n\nAnswer with JSON only: {"follows":"one person" or "one animal" or "something else","who":"the name, or a few words, or empty","changes":"no" or "age" or "clothes","shown_as":["…","…"],"language":"…"}`;
const inText = (t, w) => new RegExp('(?<!\\p{L})' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?!\\p{L})', 'u').test(t);
// two people together are not one main person; “the leader of a band” or “a farmer and inventor” is one
const head = (v) => String(v ?? '').split(/[,(]| (?:of|in|with|from|at|on|for|who|that|whose) /)[0].trim(); // “a father with a daughter” is a father
const pair = (who) => { const w = head(who); return /\b(?:brothers|sisters|twins|siblings|couple|friends|family|team|crew|band)$/i.test(w) || /^(?:(?:the|both|these) )?(?:two|three|four|\d+) \p{L}+s$/iu.test(w) || / (?:&|and) (?:\p{Lu}|(?:an?|the) )/u.test(w); };
const ENGLISH = /(?<!\p{L})(?:the|and|with|from|that|how|why|what|who|his|about|were|which|when|where)(?!\p{L})/iu; // then it is not Spanish, whatever the model says
function hero(f, topic = '') {
  let who = text(f?.who, 80); const two = / (?:&|and) (?:his|her|their|its) (.+)$/i.exec(who); if (two) who = /animal/i.test(f.follows) ? 'the ' + two[1] : who.slice(0, two.index); // “a boy and his dog” is about the boy, or about the dog
  if (EMPTY.test(who)) who = ''; const low = who.toLowerCase();
  if (/^[“"']?(?:i|me|(?:the )?(?:narrator|storyteller|speaker|author|writer)(?: \W?i\W?)?)[”"']?$/i.test(who)) who = 'the one who tells this as “I”';
  else if (!topic.includes(who) && inText(topic, low)) who = low; // “Honey Bee” is not a name when the text says honey bee
  const kind = pair(who) ? '' : /one person/i.test(f?.follows) ? 'person' : /one animal/i.test(f?.follows) ? 'animal' : '';
  let as = [...new Set((kind && !/^no/i.test(f.changes) && Array.isArray(f.shown_as) ? f.shown_as : []).map((v) => text(v, 80).replace(/[.\s]+$/, '')).filter((v) => !EMPTY.test(v) && !/^(?:his|her|their|its|my) /i.test(v)))].slice(0, 3); // “his daughter” is somebody else
  if (as.length === 1 && /^age/i.test(f.changes)) as.push(`${as[0]}, but many years older`);
  // “the language of the topic” is not enough for a small model: it told every second Spanish story in English. A name says nothing about it: “Hachiko”, “Día de los Muertos”. Those end with a capital letter
  const lang = text(f?.language, 30).replace(/^\p{Ll}/u, (c) => c.toUpperCase()), known = /^\p{L}{3,}(?:[ -]\p{L}+)?$/u.test(lang) && !EMPTY.test(lang) && (count(topic) > 4 || /\s\S+\s+\p{Ll}\S*$/u.test(topic.trim()) || /[^\p{Script=Latin}\P{L}]/u.test(topic)) && (/^English/.test(lang) || !ENGLISH.test(topic));
  return { kind, who, as: as.length > 1 ? as : [], ...(known ? { lang } : {}) };
}
// what is asked for each picture, and in which form
const SEEN = 'Only things that can be seen.', OTHERS = 'by age, clothing and what they do, not by name, and in the same words each time they come back. If it is set in the past, name the time in every description and what clothes, vehicles and places looked like then, such as “around 1900, a steam fire engine pulled by horses”. No text, signs, letters or numbers in the picture.', ALONE = 'The pictures are drawn one by one, by a program that knows nothing about the script or the other pictures.';
// Each picture is drawn without knowing the others: a story of “one rainy evening” began in bright daylight. One word for each scene, and the app says it where the description does not
const WHEN_IS = '- time_of_day: when that scene happens: “dawn”, “day”, “evening” or “night”. If the story names a time of day, it stays so in every scene until the story says that time has passed.';
const WHEN = { dawn: 'It is early morning, at sunrise.', evening: 'It is evening, and getting dark outside.', night: 'It is night, and dark outside.' }, TOLD = /\b(?:dawn|sunrise|daybreak|(?:early|first) light|mornings?|noon|midday|afternoon|daylight|sunny|evenings?|dusk|twilight|sunset|(?:mid)?nights?|nightfall|moonl\w*|moonrise|starlit|dark(?:ness)? outside)\b/i;
const timed = (t, x) => (t && WHEN[x?.time_of_day] && !TOLD.test(t) ? text(`${t.replace(/[.\s]*$/, '.')} ${WHEN[x.time_of_day]}`, 800) : t);
const SAMPLE = 'paints a green door with a long brush'; // no story is about this: where it comes back, a small model has only copied it
const HE = /\b(?:man|male|boy|schoolboy|father|dad|son|brother|husband|grandfather|grandpa|uncle|king|prince|gentleman)\b/i, SHE = /\b(?:woman|female|girl|schoolgirl|mother|mom|mum|daughter|sister|wife|grandmother|grandma|aunt|queen|princess|lady)\b/i;
// A small model decides anew for every age, and a boy was a woman later. So it is asked once, and the age says the rest. Not when the story itself names both
const once = (h) => h.kind === 'person' && !(h.as.some((v) => HE.test(head(v))) && h.as.some((v) => SHE.test(head(v))));
const times = (h) => (h.as?.length > 1 ? h.as : []), numbered = (h) => times(h).map((v, i) => `${i + 1} for “${v}”`).join(', ');
// what is asked for every picture, and once for the main character
const PICTURE = (h) => `${WHEN_IS}\n${pictureOf(h)}`, pictureOf = (h) => {
  if (h.cast) {
    const [a, ...more] = h.cast, is = (c) => `“${c.name}” (${characters.who(c)}${c.look ? ': ' + c.look : ''})`;
    return [
      `- character_does: what the main character does in the picture for that scene, in 6 to 15 words that could follow “he” or “she”: first what they do, then with what and where, such as “${SAMPLE}”. Not how they look, and no name. The main character is in every picture: when the sentence is about something else, they are close to it and do something with it.`,
      `- rest_of_picture: what is seen around the main character, in one or two sentences: the place, other people and things, and from how near it is seen. Do not mention the main character here. ${SEEN} Describe other people ${OTHERS}`,
      `\n${ALONE}\n`,
      `The main character, the one this is about, is ${is(a)}. That program has a picture of them, so never describe how they look.`,
      more.length ? `It has a picture of ${more.map(is).join(' and ')} too, who ${more.length > 1 ? 'belong' : 'belongs'} to the story. Where they fit into a picture, say in rest_of_picture what they do there, by their name and without how they look, such as “${more[0].name} sits beside the door”.` : null,
    ].filter((x) => x !== null).join('\n');
  }
  if (!h.kind) return `- show: the picture for that scene, in one or two sentences: who or what is seen, where, and from how near. ${SEEN} Describe people ${OTHERS}\n\n${ALONE}`;
  const n = times(h).length, beast = h.kind === 'animal', whole = n && once(h), to = n ? '  ' : '';
  return [
    n ? `- look: which of these the main character is in that scene: ${numbered(h)}.` : null,
    `- character_does: what the main character does in the picture for that scene, in 6 to 15 words that could follow “he” or “she”: first what they do, then with what and where, such as “${SAMPLE}”. Not how they look, and no name. The main character is in every picture: when the sentence is about something else, they are close to it and do something with it.`,
    `- rest_of_picture: what is seen around the main character, in one or two sentences: the place, other people and things, and from how near it is seen. Do not mention the main character here. ${SEEN} Describe other people ${OTHERS}`,
    `\n${ALONE}\n`,
    `The main character is ${h.who || 'the one this is about'}${beast ? ', an animal' : ''}. Before the scenes, give main_character: how they are drawn in every picture. The text will not tell all of it. This is only for the drawings, so here you do make up what is missing, in a way that fits: never “unknown”.`,
    whole ? '- is: “a man” or “a woman”, for their whole life. If the text does not say it, decide.' : null,
    n ? `- looks: a list with ${n} entries, ${numbered(h)}. It is the same ${beast ? 'animal' : 'person'} in all of them. In each entry, how they look at that time:` : null,
    whole ? null : `${to}- is: ${beast ? 'which kind of animal it is, with its size and color' : '“a man”, “a woman”, “a young man”, “a young woman”, “a boy” or “a girl”'}.`,
    `${to}- age: ${beast ? '“young”, “grown” or “old”' : n ? 'how old they are then, such as “about 9” or “about 30”' : 'how old they are in this story, such as “about 30”'}.`,
    `${to}- build_and_hair: ${beast ? 'its build and its fur, feathers or skin' : 'their build, hair and face'}${n ? '. The same in every entry, except for what has changed with their age' : ''}.`,
    `${to}- clothes: ${beast ? 'empty. Only if it wears something from the beginning of the story to the end, such as a collar, name that' : `what they wore for what they do ${n ? 'then' : 'in this story'}, in their time, with the color of each piece and nothing written on them. One set of clothes`}.`,
    '- height: “normal” for nearly everyone. Only if the text itself tells of an unusual height: “very small adult” or “very tall”.',
  ].filter((x) => x !== null).join('\n');
};
const THEN = { age: str, build_and_hair: str, clothes: str }, LOOK = { is: str, ...THEN }, HEIGHT = { height: pick('normal', 'very small adult', 'very tall') };
function shape(h, name, more = {}) {
  const n = times(h).length, whole = n && once(h), all = { ...many(form(whole ? THEN : LOOK)), minItems: n, maxItems: n };
  return form({
    title: str, ...(h.kind && !h.cast ? { main_character: form({ ...(whole ? { is: str } : {}), ...(n ? { looks: all } : LOOK), ...HEIGHT }) } : {}),
    [name]: many(form({ ...more, time_of_day: pick('dawn', 'day', 'evening', 'night'), ...(n ? { look: { type: 'integer', enum: h.as.map((x, i) => i + 1) } } : {}), ...(h.kind ? { character_does: str, rest_of_picture: str } : { show: str }) })),
  });
}
function sample(h, name, more = '') {
  const n = times(h).length, whole = n && once(h), is = '"is":"…",', one = `${whole ? '' : is}"age":"…","build_and_hair":"…","clothes":"…"`, who = `${whole ? is : ''}${n ? `"looks":[${h.as.map(() => `{${one}}`).join(',')}]` : one},"height":"…"`;
  return `Answer with JSON only: {"title":"…",${h.kind && !h.cast ? `"main_character":{${who}},` : ''}"${name}":[{${more}"time_of_day":"…",${n ? '"look":1,' : ''}${h.kind ? '"character_does":"…","rest_of_picture":"…"' : '"show":"…"'}}]}`;
}
function question(s, h) {
  const [n, words] = LENGTHS[s.secs];
  return `Write the script for a short upright video of ${s.secs} seconds about:\n${s.topic.trim()}\n\nA narrator speaks while pictures are shown. Write exactly ${n} scenes and about ${words} spoken words in all, so ${Math.round(words / n) - 2} to ${Math.round(words / n) + 3} words for each scene.\n\nFor each scene give:\n- say: what the narrator says${h.lang ? `, in ${h.lang}` : ''}, as people talk, in one or two short sentences.\n${PICTURE(h)}\n\nThe first sentence must make people curious at once: no greeting, no question to the viewer, no title. In the first or second scene, say by name who or what this is about, as the topic names it${h.cast ? ` (if it gives no name, the narrator says ${h.cast[0].name})` : ''}, and where or when it was if you know. Tell one story in order. Every sentence says something that happened or was so: no empty lines about legends, legacies, spirits or shadows. End with the most surprising fact, not with a summary.\n\nFacts written in the topic come first. Add only what you know to be true, and make nothing up: no event, number, score, quote or feeling. When you are not sure of a name, a date or a number, leave it out. Write “say” and the title in ${h.lang || 'the language of the topic'}, and everything about the pictures in English. No emoji, hashtags or stage directions.\n\nAlso give a title of at most 60 characters.\n\n${sample(h, 'scenes', '"say":"…",')}`;
}
// how the main character looks, in one phrase that is the same in every picture
const CHILD = /\b(?:(?:school)?(?:boy|girl)|child|kid|baby|toddler|teenager)\b/i, HUMAN = /\b(?:man|woman|lady|gentleman|boy|girl|child|kid|baby|teenager)\b/i;
const an = (v) => (/^[aeiou]/i.test(v) ? 'an ' : 'a ') + v, species = (who) => { const k = text(who, 60).split(/[,(]/)[0].replace(/^(?:an?|the) /i, ''); return /^\p{Ll}+(?: \p{Ll}+)?$/u.test(k) ? an(one(k)) : ''; }; // “honey bee”, but not “Old Yeller”
const one = (w) => { for (const [a, b] of [[/rhinoceros$/, '$&'], [/\bmice$/, 'mouse'], [/\bgeese$/, 'goose'], [/([lr])ves$/, '$1f'], [/([^aeiou])ies$/, '$1y'], [/(ch|sh|x|ss|zz|us)es$/, '$1'], [/([^sui])s$/, '$1']]) if (a.test(w)) return w.replace(a, b); return w; }; // “why cats purr” shows one cat
const cut = (v, n) => { const t = text(v, 4000); return t.length <= n ? t : t.slice(0, n).replace(/[\s,;:.(–-]+[^\s,;:.(–-]*$/, ''); }; // never in the middle of a word
// “Scene 1: a uniform. Scene 2: a suit.” is an answer to another question: the first one counts
const first = (v) => { const t = text(v, 4000); return /\bscenes?\s*\d/i.test(t) ? t.replace(/^.*?\bscenes?\s*\d+[^:]{0,20}:\s*/i, '').split(/[\s,;.(]*\bscenes?\s*\d/i)[0] : t.replace(/\s+(?:in|for|during|throughout) (?:most|all|every|each|the)(?: of)?(?: the)? (?:scenes?|pictures?)\b.*$/i, ''); };
// “wearing A grey coat”: a small letter, but not for “Norwegian sweater”
const small1 = (v) => v.replace(/^(?:An?|The)(?= )/, (w) => w.toLowerCase()).replace(/(?<=^(?:(?:an?|the) )?)\p{Lu}\p{Ll}*(?=$|[\s,-])/u, (w) => (/^(?:French|Dutch|Greek|Swiss|Swedish|Roman|German|Korean|European|Slavic|Nordic|Arab|\p{L}+(?:ian|[^d]ish|[nl]ese|ican))$/u.test(w) ? w : w.toLowerCase()));
// “about 9”, “about nine”, “in his forties”
const TENS = ['twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'], ONES = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
function yearsOf(v) {
  const t = text(v, 80).toLowerCase().replace(/ties\b/g, 'ty'), d = (t.match(/\d+/g) || []).map(Number).find((n) => n > 0 && n < 121); if (d) return d; // “born in 1902, about 40”
  if (/hundred/.test(t)) return 100;
  const w = t.match(/\p{L}+/gu) || [], i = w.findIndex((x) => TENS.includes(x)); if (i >= 0) { const o = ONES.indexOf(w[i + 1]) + 1; return (TENS.indexOf(w[i]) + 2) * 10 + (o < 10 ? o : 0); }
  return ONES.indexOf(w.find((x) => ONES.includes(x))) + 1;
}
function looks(c, h = {}) {
  if (!c || typeof c !== 'object') c = { is: c };
  const bit = (v) => { const t = cut(first(v), 200).replace(/[.,;:\s]+$/, ''); return EMPTY.test(t) ? '' : small1(t); }, kind = species(h.who); let is = bit(c.is).replace(/^(?:an? )?(?:animal|person|human)\s*[,:]\s*(?=\S)/i, '');
  if (!is) return kind;
  const human = h.kind === 'person' || HUMAN.test(is), years = yearsOf(c.age);
  if (kind && !human && /\b(?:animal|insect|bird|creature|mammal|pet|bug|beast|fish|reptile)$/i.test(is.split(',')[0]) && !kind.split(' ').slice(1).some((w) => is.toLowerCase().includes(w))) is = /^(?:an? )?(?:animal|insect|bird|creature)$/i.test(is) ? kind : `${is}, ${kind}`; // “a small insect” for a bee
  if (years >= 18 && years < 120) is = is.replace(/^a (boy|girl)$/i, (m, x) => (years < 30 ? 'a young ' : 'a ') + (/boy/i.test(x) ? 'man' : 'woman'));
  if (human && (years ? years < 13 : CHILD.test(head(c.at)))) is = is.replace(/^(?:an? )?(?:(?:young|small|little|grown|adult|old|elderly) )*(man|woman)$/i, (m, x) => (/^w/i.test(x) ? 'a girl' : 'a boy')); // the same person, at nine
  if (human && years > 12 && years < 18) is = is.replace(/^a (man|woman)$/i, (m, x) => (/^w/i.test(x) ? 'a teenage girl' : 'a teenage boy'));
  if (human && years > 0) is = is.replace(years < 45 ? /^an? (?:old|elderly|aged) (?=(?:man|woman|lady|gentleman)$)/i : /^an? young (?=(?:man|woman|lady|gentleman)$)/i, 'a ');
  if (human && (years > 64 || ((!years || years > 49) && /(?<!years?[ -])\b(?:old|elderly)\b/.test(c.at ?? h.who)))) is = is.replace(/^an? (?=(?:man|woman|lady|gentleman)$)/i, 'an old '); // “a woman, about 70” is drawn as fifty
  // the story says “a puppy”, and the model describes “a medium-sized dog, young”
  const little = !human && /\b(?:puppy|pup|kitten|foal|colt|filly|calf|lamb|cub|chick|piglet|duckling|gosling|cygnet|fawn|hatchling|fledgling)$/i.exec(head(c.at))?.[0].toLowerCase(), young = little && !inText(is.toLowerCase(), little) ? 'still a ' + little : '';
  if (young) is = an(is.replace(/^(?:an?|the) /i, '').replace(/\b(?:medium(?:[- ]sized)?|large|big|full-grown|fully grown|grown|adult)[, ]+/i, ''));
  if (!/^(?:an?|the|one|two|three|some|\d+)\s/i.test(is)) is = an(is); // “small dog”
  const adult = human && !CHILD.test(is), him = /\b(?:woman|lady)\b/i.test(is) ? 'her' : 'him', small = adult && /small|short/i.test(c.height), tall = adult && /tall/i.test(c.height);
  // “about 30” only says something about people; writing on clothes comes out as scribble
  const had = human || !/\d/.test(c.age) ? bit(c.age) : '', age = young || (had && inText(is.toLowerCase(), had.toLowerCase()) ? '' : had), bare = /^\d+$/.test(age) || (age && age.toLowerCase().split('-').every((w) => TENS.includes(w) || ONES.includes(w))), wears = bit(bit(c.clothes).replace(/^(?:wearing|wears|dressed in|in)\s+/i, '').replace(/,?\s*\b(?:with|and|bearing|showing|marked)\s+(?:(?:the|an?|his|her)\s+)?(?:(?:number|name|words?|letters?|logo|text|title)\b|['"‘“])[^,;]*/gi, '')), body = bit(small ? String(c.build_and_hair ?? '').replace(/(?:^|,)[^,]*\b(?:youthful|young|child\w*|boyish|girlish|baby|small|tiny)\b[^,]*/gi, '').replace(/^\s*,\s*/, '') : c.build_and_hair), build = wears ? bit(body.replace(/,?\s*(?:and\s+)?\b(?:wearing|dressed in)\b.*$/i, '')) : body;
  // a drawing program leaves “very short” out, or draws a child; these words work
  return cut([small ? an(is.replace(/^(?:an?|the) /i, '').replace(/\b(?:very |extremely )?(?:short|small|tiny|little)\s+/i, '')) + (/dwarf/i.test(is) ? '' : ' with dwarfism') : tall && !/tall/i.test(is) ? is.replace(/^(?:an? )?/i, 'a very tall ') : is, bare ? age + ' years old' : age,
    small ? `with a serious adult face, who reaches only to the waist of the people beside ${him}` : tall ? `a full head above everyone around ${him}` : '', build, wears && 'wearing ' + wears].filter(Boolean).join(', '), 500);
}
// one description for a picture: who it is about, what they do, and the rest. The name says nothing to a drawing program, or it writes it into the picture
const big = (v) => v && v[0].toUpperCase() + v.slice(1), stop1 = (v) => v && v.replace(/[.,;:\s]*$/, '.');
const peopled = (rest) => text(rest.replace(/(^|[.!?]\s+)(?:there (?:is|are) )?no (?:people|persons?|one|humans?|human figures|figures)\b[^.!?]*[.!?]?/gi, '$1'), 500); // “No people are visible”, while somebody stands in front
function picture(main, does, rest, who) {
  const names = (String(who || '').split(/[,(]| (?:who|of|from|for|in|with|at|and) /)[0].match(/\p{Lu}[\p{L}'’-]+/gu) || []).filter((n) => !/^(?:the|an?|old|young|saint|captain|doctor|king|queen|sir|mrs?|ms|dr|st)$/i.test(n)), kind = main.split(',')[0].replace(/^an? /i, '').replace(/ with dwarfism$/, '');
  const plain = (v) => (main && names.length ? v.replace(new RegExp(`(?<!\\p{L})(?:\\p{Lu}\\.\\s?)*(?:(?:${names.join('|')})(?!\\p{L})\\s*)+`, 'gu'), (m) => 'the ' + kind + (/\s$/.test(m) ? ' ' : '')) : v);
  does = text(does, 300); if (does.toLowerCase().includes(SAMPLE.slice(0, 20))) does = '';
  does = plain(does).replace(new RegExp(`^(?:[[(<]?(?:the |our )?main (?:character|person)[\\])>]?|the (?:${kind.replace(/[^\p{L} ]/gu, '.')}|man|woman|boy|girl|animal)|he|she|it|they)\\s+(?=\\p{L})`, 'iu'), ''); rest = plain(text(rest, 500)); if (main) rest = peopled(rest);
  if (!main) return text(stop1(big(rest || does)), 800);
  return text([stop1(big(main) + (main.includes(',') ? ', ' : ' ') + (does ? does[0].toLowerCase() + does.slice(1) : 'is in the front of the picture')), stop1(big(rest))].filter(Boolean).join(' '), 800);
}
// With your own characters. One sentence in six of a small model tells what somebody else does: “Biscuit sniffs at the shelf”, “The owner opens the door”.
// Then it stays theirs, and the main character is beside it. (It became “Nora biscuit sniffs at the shelf”, and Nora was drawn sniffing at it)
const SOMEBODY = /^(?:the|an?|her|his|their|another|two|three|some|one|someone|somebody|people)(?!\p{L})/iu, starts = (v, w) => v.toLowerCase().startsWith(w.toLowerCase()) && !/^\p{L}/u.test(v.slice(w.length));
function played(x, cast) {
  const [a, ...more] = cast, n = a.name, is = characters.who(a), rest = text(x?.rest_of_picture ?? x?.show, 500), own = (v) => (starts(v, n) && /^\s/.test(v.slice(n.length)) ? v.slice(n.length + 1) : v), pets = more.filter((c) => c.kind !== 'person');
  let does = own(characters.linked(text(x?.character_does, 300), cast, true)); if (/^(?:her|his|their)(?!\p{L})/iu.test(does)) does = characters.linked(`${n} and ${does}`, cast).slice(n.length + 5); // “Her dog sniffs …”
  if (more.length) does = does.replace(/^(?:they(?: both)?|both(?: of them)?(?! (?:hands|arms|eyes|feet|legs)(?!\p{L})))(?= \p{L})/iu, `${[n, ...more.map((c) => c.name)].join(', ').replace(/, ([^,]+)$/, ' and $1')}`); // “They walk home”
  if (a.kind === 'person' && pets.length === 1 && /^it(?= \p{L})/iu.test(does)) does = pets[0].name + does.slice(2);
  const sex = /^the (?:woman|girl|lady)(?!\p{L})/iu.test(does) ? !HE.test(is) : /^the (?:man|boy|gentleman)(?!\p{L})/iu.test(does) ? !SHE.test(is) : false, self = sex || starts(does, 'the ' + is) || /^the main (?:character|person)(?!\p{L})/iu.test(does);
  if (does && characters.named(does, [a]).list.length) return text([stop1(big(does)), stop1(big(peopled(rest)))].filter(Boolean).join(' '), 800); // “Biscuit looks up at Nora”
  return !self && (more.some((c) => starts(does, c.name)) || SOMEBODY.test(does)) ? picture(n, 'stands close by and watches', `${stop1(big(does))} ${rest}`, '') : picture(n, self ? does.replace(new RegExp(`^the (?:main (?:character|person)|${is.replace(/[^\p{L} ]/gu, '.')}|woman|girl|lady|man|boy|gentleman)\\s+`, 'iu'), '') : does, rest, '');
}
// the descriptions for a whole script
function described(j, list, h) {
  if (h.cast) return list.map((x) => timed(characters.brief(played(x, h.cast), h.cast), x));
  const c = j.main_character, l = Array.isArray(c?.looks) ? c.looks.filter((x) => x && typeof x === 'object') : [], years = (x) => yearsOf(x.age), whole = times(h).length > 0 && once(h);
  // hair and face stay the same where they are not much older: small models give a new head with every new suit
  const same = (x, i) => l.slice(0, i).find((y) => y.build_and_hair && years(x) && years(y) && Math.abs(years(x) - years(y)) < 12), her = (v) => (SHE.test(v) ? 'a woman' : HE.test(v) ? 'a man' : '');
  const said = whole ? her(h.as.map(head).join(', ')) : '', sex = said || her(c?.is) || l.map((x) => her(x.is)).find(Boolean); // “a parent” alone would be drawn as a man here and a woman there
  const all = !h.kind ? [] : l.length ? l.map((x, i) => looks({ ...c, ...x, at: times(h)[i], is: h.kind === 'person' && sex && (whole || !her(x.is)) ? sex : x.is || c.is, build_and_hair: same(x, i)?.build_and_hair || x.build_and_hair }, h)) : [looks(c, h)];
  // the number of the look, also counted from 0, or written out as “an old woman”
  const low = (v) => text(v, 80).toLowerCase(), from = list.some((x) => /^0$/.test(x?.look)) ? 0 : 1, look = (x) => { const k = times(h).findIndex((v) => low(v) === low(x?.look)); return all[k >= 0 ? k : Math.min(Math.round(x?.look) - from, all.length - 1)] || all.find(Boolean) || ''; };
  return list.map((x) => timed(h.kind ? picture(look(x), x?.character_does, x?.rest_of_picture ?? x?.show, h.who) : text(x?.show ?? x?.rest_of_picture, 800), x));
}
// which sentences say more than you wrote: a model fills gaps with things that never happened, and in a story from history that matters
const ADDED = { type: 'object', required: ['lines'], properties: { lines: { type: 'array', items: { type: 'object', required: ['line', 'added'], properties: { line: { type: 'integer' }, added: { type: 'string' } } } } } };
const compare = (topic, list) => `Someone wrote these facts:\n<facts>\n${topic.trim()}\n</facts>\n\nA script was made from them:\n${list.map((x, i) => `${i + 1}. ${x.say}`).join('\n')}\n\nCompare every line with the facts, one after the other. For each line write what it says that the facts do not say: an added event, date, name, number, reason, place, action or opinion, in two to six words, such as “the date August 19” or “that the pitcher was angry”. If the line only says the facts in other words, write an empty text.\n\nAnswer with JSON only, one entry for each of the ${list.length} lines, in order: {"lines":[{"line":1,"added":"…"}]}`;
const NOTHING = /^[^\p{L}\p{N}]*(?:none|nothing|no|empty|n\/?a|null)?[^\p{L}\p{N}]*$/iu;
// The mark reads “Not in your text: …”, and models also name things that are in it (“on a rainy evening”). Each part whose words all stand there is left out
const SMALL = /^(?:an?|the|and|or|but|that|this|these|those|there|then|when|while|who|which|of|on|in|at|to|by|for|from|with|into|as|it|its|he|she|they|we|you|his|her|him|their|them|our|your|is|are|was|were|be|been|being|has|have|had|do|does|did|will|would|can|could|also|very|just|so|than|date|year|name|number|place)$/;
const words = (t) => String(t ?? '').toLowerCase().normalize('NFC').match(/[\p{L}\p{N}]+/gu) || [];
function unsaid(what, topic) {
  const has = words(topic), near = (a, b) => a === b || (Math.min(a.length, b.length) > 3 && !/\d/.test(a + b) && a.slice(0, Math.max(4, a.length - 3)) === b.slice(0, Math.max(4, a.length - 3)) && Math.abs(a.length - b.length) < 4); // “waiting” is in it when you wrote “waited”
  return what.split(/\s*;\s*/).filter((part) => { const w = words(part).filter((x) => !SMALL.test(x)); return w.length ? !w.every((x) => has.some((y) => near(x, y))) : !!words(part).length && !words(part).every((x) => has.includes(x)); }).join('; ');
}
// your own text: the words stay exactly as they are, only the pictures are thought up
function divide(t) {
  const out = []; for (const x of say.sentences(say.clean(t))) { const p = out.at(-1); if (p && count(p) + count(x) <= 16) out[out.length - 1] = p + ' ' + x; else out.push(x); }
  return out;
}
const pictures = (parts, h) => `Below is the text of a short video, in numbered scenes. A narrator reads it while pictures are shown. For every scene give:\n${PICTURE(h)}\n\nThe text:\n${parts.map((x, i) => `${i + 1}. ${x}`).join('\n')}\n\nAlso give the video a title of at most 60 characters, in ${h.lang || 'the language of the text'}. Write everything else in English, one entry in “pictures” for each of the ${parts.length} scenes, in order: in “scene” its number, and in “begins” the first four words of its text, copied. Leave none out, and never put two scenes into one picture.\n\n${sample(h, 'pictures', '"scene":1,"begins":"…",')}`;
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
      let title, scenes; const who = players(), found = hero(await ask(whose(s.topic), FOLLOWS).catch((e) => { if (e.code !== 'FORM') throw e; }), s.topic), h = who.length ? { ...found, kind: who[0].kind === 'animal' ? 'animal' : 'person', who: who[0].name, as: [], cast: who } : found;
      if (parts) { const j = await ask(pictures(parts, h), shape(h, 'pictures', { scene: { type: 'integer' }, begins: str })), shows = described(j, placed(j.pictures, parts), h); title = j.title; scenes = parts.map((x, i) => ({ say: x, show: shows[i] || text(x, 300) })); }
      else {
        const [, words] = LENGTHS[s.secs], SCRIPT = shape(h, 'scenes', { say: str }), read = (j) => { const l = Array.isArray(j.scenes) ? j.scenes : [], shows = described(j, l, h); return l.map((x, i) => ({ say: text(say.clean(flat(x?.say)), 600), show: shows[i] })).filter((x) => x.say && x.show).slice(0, MOST); }, size = (l) => l.reduce((k, x) => k + count(x.say), 0), off = (l) => Math.abs(size(l) - words) / words;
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
        for (const l of Array.isArray(j.lines) ? j.lines : []) { const x = list[Number(l?.line) - 1], w = unsaid(text(l?.added, 90).replace(/[.\s]+$/, ''), topic); if (x && !NOTHING.test(w)) x.added = { for: x.say, what: /^no(?:t|thing)?\b/i.test(w) ? '?' : w }; } // “no year mentioned” is not something to show
        put();
      }
      return { scenes: scenes.length };
    } finally { clearInterval(t); }
  });
}

// ---- pictures ----
const MOVE = 'Clear, natural movement: people walk, turn, gesture and look around, clothes and leaves move in the wind, and the camera slowly moves closer.';
const prompt = (s) => `${meant(s.show).replace(/[.\s]*$/, '.')} ${LOOKS[load().look][1]}`;
// list of scenes that get a picture (or start to move); from and to are its share of the progress bar
async function shoot(list, moving, step, signal, from, to) {
  if (!list.length) return;
  if (!moving && load().cast?.length) { const with1 = new Set(list.filter((x) => characters.inside(meant(x.show), load().cast).length)); list = [...with1, ...list.filter((x) => !with1.has(x))]; } // another model draws the rest: it is loaded only once
  let i = 0, asked; const at = (p) => from + ((i + p / 100) / list.length) * (to - from), word = moving ? 'Scene' : 'Picture';
  await deps.draw({ about: `${moving ? 'Moving scenes' : 'Pictures'} for a short: ${load().title}`, kind: moving ? 'video' : 'image', signal, notice: (m) => step(at(0), m),
    asks: list.map((x) => () => ((asked = { show: x.show, pic: x.pic, key: drawnFor(x) }), moving ? { op: 'animate', cast: load().cast || [], source: x.pic, prompt: `${x.own ? meant(x.show).replace(/[.\s]*$/, '.') : prompt(x)} ${MOVE}`, secs: Math.max(2, Math.min(5, ((x.voice?.secs || 4) + 0.4) / 1.6)) } : { kind: 'image', prompt: prompt(x), cast: load().cast || [], negative: 'text, letters, watermark, logo, frame', ...SIZE })),
    onProgress: (k, p) => { i = k; step(at(p.pct || 0), `${word} ${k + 1} of ${list.length}: ${String(p.stage || 'Drawing').replace(/^\d+ of \d+: /, '').replace(/^Loading the model.*/, (m) => (k ? 'Getting ready' : m))}`, list[k].id); },
    onEach: (k, img, ask) => {
      gallery.note(img.file, { prompt: ask.prompt, w: img.width, h: img.height, secs: img.secs, label: img.label, preset: img.preset, op: ask.op, source: ask.source, cast: ask.cast });
      if (moving) Object.assign(list[k], { clip: img.file, clipFor: asked.pic + '|' + asked.show }); else Object.assign(list[k], { pic: img.file, picFor: asked.key, own: false }); put();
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
  const s = load(); if (!list.length) return;
  await say.during(s.voice, { signal, notice: (t) => step(from, t) }, async (loaded) => { for (const [i, x] of list.entries()) {
    step(from + (i / list.length) * (to - from), `Narrator, scene ${i + 1} of ${list.length}`, x.id);
    const key = saidFor(x), v = await say.speak({ text: x.say, voice: s.voice, rate: s.rate }, { signal, loaded });
    x.voice = { id: v.id, secs: v.secs, for: key }; put();
  } });
}
function listen(id) {
  const x = load().scenes.find((q) => q.id === id); if (!x || !x.say) throw new Error('Write what the narrator says first.');
  if (hasVoice(x)) return { voice: x.voice.id };
  return run('speak', 'The narrator is getting ready', async (step, signal) => { await speak([x], step, signal, 10, 100); return { voice: x.voice.id }; });
}
// scenes with a picture (or a moving scene) and a voice each -> one video in the Gallery's folder. The same short in another language is put together here too (dub.js)
async function assemble(list, { moving, caps, music, captions = (v) => say.lines(v.words, v.secs, 26) }, signal, onPart) {
  const parts = [], voices = [], lines = []; let at = 0;
  for (const [i, { pic, clip, voice: v }] of list.entries()) {
    const len = v.secs + (i === list.length - 1 ? 0.9 : 0.35);
    if (moving && clip) { const f = path.join(gallery.dir(), gallery.plain(clip)), p = await clips.probe(f); parts.push({ ...p, path: f, from: 0, to: p.secs, len }); } // probed again: it has the length the file really has
    else parts.push({ still: true, path: path.join(gallery.dir(), gallery.plain(pic)), w: SIZE.width, h: SIZE.height, len });
    voices.push({ path: v.file, secs: v.secs, at: at + 0.12 }); if (caps.on) lines.push(...captions(v).map((l) => ({ ...l, from: l.from + at + 0.12, to: l.to + at + 0.12 }))); at += len;
  }
  const pl = clips.plan(parts, { shape: 'tall', fit: 'fill', sound: 0, caps, lines, voices, music }); return { file: await clips.render(pl, { signal, onTime: (t) => onPart?.(t / pl.total) }), w: pl.W, h: pl.H, secs: pl.total };
}
// what another language needs of this short
const forDub = () => { const s = load(); return { title: s.title, caps: s.caps, music: s.music ? { name: s.music.name, path: s.music.path, volume: s.music.volume } : null, moving: s.motion === 'moving', scenes: s.scenes.filter((x) => x.say).map((x) => ({ text: x.say, pic: there(x.pic) ? x.pic : '', clip: hasClip(x) ? x.clip : '' })) }; };
function make() {
  const s = load(), list = s.scenes.filter((x) => x.say && (x.show || x.own)); if (!list.length) throw new Error('Write the script first.');
  return run('make', 'The narrator is getting ready', async (step, signal) => {
    const pics = list.filter((x) => !hasPic(x)), P = pics.length ? 60 : 8; // the pictures take nearly all of the time
    await speak(list.filter((x) => !hasVoice(x)), step, signal, 0, 7);
    const moving = s.motion === 'moving'; await shoot(pics, false, step, signal, 7, moving ? 7 + P * 0.2 : 7 + P);
    if (moving) await shoot(list.filter((x) => !hasClip(x)), true, step, signal, 7 + P * 0.2, 88);
    step(moving ? 88 : 7 + P, 'Putting it together', '');
    const music = s.music && fs.existsSync(s.music.path) ? s.music : null, begin = job.pct;
    const { file, ...pl } = await assemble(list.map((x) => ({ pic: x.pic, clip: hasClip(x) ? x.clip : '', voice: say.get(x.voice.id) })), { moving, caps: s.caps, music }, signal, (part) => step(begin + part * (99 - begin)));
    const r = { file, w: pl.w, h: pl.h, secs: Math.round(pl.secs * 10) / 10, name: s.title || 'Short' };
    gallery.note(file, { prompt: r.name, w: r.w, h: r.h, secs: r.secs, op: 'clip', label: 'Short' });
    s.result = r; put(); say.tidy(s.scenes.map((x) => x.voice?.id).filter(Boolean));
    return { ...r, ...(s.music && !music ? { note: 'The music file is no longer there, so the short has no music.' } : {}) };
  });
}
const used = () => load().scenes.map((x) => x.voice?.id).filter(Boolean);
module.exports = { hero, looks, picture, described, placed, compare, unsaid, init, state, save, setPic, fresh, write, draw, listen, make, assemble, forDub, stop, used, question, pictures, divide, LOOKS, LENGTHS };
