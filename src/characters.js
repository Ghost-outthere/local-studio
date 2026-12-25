// Your own characters: a person, an animal or a figure from a picture you like, with a name. Write the name in a description, and the
// drawing model gets their picture to go by, so they look the same every time. Every character has a number; the pages only ever name that.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./store');
const { named, linked, alone, who } = require('./renderer/castname');

const MOST = 3, SIDE = 1536, ROOM = 60; // so many together in one picture; the longest side that is kept; so many in all
const dir = () => store.p('characters');
const text = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const info = (id) => path.join(dir(), id + '.json'), pic = (id) => path.join(dir(), id + '.jpg'), small = (id) => path.join(dir(), id + '-face.jpg');
const LOST = 'That character is not on the PC any more.';
let deps = null;
const init = (d) => { deps = d; };
const changed = () => { cache = null; try { deps?.tell(list()); } catch {} };

// ---- what is kept: the picture, and beside it the name and a few words ----
function get(id) {
  if (!/^[0-9a-f-]{36}$/.test(String(id || '')) || !fs.existsSync(pic(id))) throw new Error(LOST);
  const c = store.readJSON(info(id), null); if (!c) throw new Error(LOST);
  return { ...c, id, file: pic(id) };
}
let cache = null;
function list() {
  if (cache) return cache;
  let ids = []; try { ids = fs.readdirSync(dir()).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)); } catch {}
  return (cache = ids.map((id) => { try { const { file, ...c } = get(id); return { id, name: c.name, what: c.what || '', look: c.look || '', kind: c.kind || '', at: c.at || 0, face: 'data:image/jpeg;base64,' + fs.readFileSync(fs.existsSync(small(id)) ? small(id) : file).toString('base64') }; } catch { return null; } }).filter(Boolean).sort((a, b) => b.at - a.at));
}
const noun = (v) => { const t = text(v, 40).replace(/^(?:an?|the|my) (?=\S)/i, '').replace(/[\s.,;:!?]+$/, ''); return t.replace(/^\p{Lu}(?=\p{Ll})/u, (c) => c.toLowerCase()); };
const ANIMAL = /\b(?:animal|dog|puppy|cat|kitten|horse|pony|bird|parrot|owl|fox|wolf|bear|rabbit|bunny|mouse|rat|hamster|cow|pig|sheep|goat|lion|tiger|elephant|monkey|ape|fish|shark|whale|dolphin|turtle|snake|lizard|frog|duck|goose|chicken|rooster|penguin|deer|squirrel|hedgehog|bee|butterfly|spider|insect|raccoon|otter|seal|donkey|camel|giraffe|zebra|panda|koala|kangaroo)\b/i, PERSON = /\b(?:man|woman|boy|girl|person|child|kid|baby|teenager|lady|gentleman|guy)\b/i;
const kindOf = (what, said) => (PERSON.test(what) ? 'person' : ANIMAL.test(what) ? 'animal' : ['person', 'animal', 'figure'].includes(said) ? said : what ? 'figure' : 'person');
function named1(name, but) { // a name that can be found again in a sentence
  const n = text(name, 40).replace(/^[\s"'“”‘’.,;:!?()-]+|[\s"'“”‘’.,;:!?()-]+$/g, '');
  if (!/^\p{L}[\p{L}\p{N} '’.-]*$/u.test(n) || n.length < 2) throw new Error('Give the character a name of at least two letters.');
  if (/^(?:an?|the|and|or|in|on|at|of|to|is|it|he|she|we|i|you|they|with|for|man|woman|boy|girl|dog|cat|person)$/i.test(n)) throw new Error('That word is in many sentences. Choose a name that is not.');
  if (list().some((c) => c.id !== but && c.name.toLocaleLowerCase() === n.toLocaleLowerCase())) throw new Error(`You already have a character called ${n}.`);
  return n;
}
// the part of the picture that shows them. box: shares of the width and height, or nothing for all of it
function cutOut(file, box) {
  const { nativeImage } = require('electron'); let img = nativeImage.createFromPath(file); if (img.isEmpty()) throw new Error('That picture cannot be read. Save it as a PNG or JPEG and add it again.');
  const s = img.getSize(), n = (v, lo, hi) => Math.max(lo, Math.min(hi, Number(v) || 0));
  if (box && typeof box === 'object') {
    const x = Math.round(n(box.x, 0, 0.98) * s.width), y = Math.round(n(box.y, 0, 0.98) * s.height), r = { x, y, width: Math.min(s.width - x, Math.round(n(box.w, 0, 1) * s.width)), height: Math.min(s.height - y, Math.round(n(box.h, 0, 1) * s.height)) };
    if (r.width < 64 || r.height < 64) throw new Error('That part of the picture is too small. Choose a larger one.');
    img = img.crop(r);
  }
  const t = img.getSize(), k = SIDE / Math.max(t.width, t.height); return k < 1 ? img.resize({ width: Math.round(t.width * k), height: Math.round(t.height * k), quality: 'best' }) : img;
}
// the face, for the little round picture; without one, the upper middle
async function faceOf(img) {
  const s = img.getSize(), k = Math.min(1, 640 / Math.max(s.width, s.height)), w = Math.max(2, Math.round(s.width * k)), h = Math.max(2, Math.round(s.height * k)); let f = null;
  if (!deps?.noFaces) try {
    const raw = img.resize({ width: w, height: h, quality: 'good' }).toBitmap(), grey = Buffer.alloc(w * h), tmp = path.join(require('os').tmpdir(), `ls-face-${crypto.randomUUID()}.raw`); if (raw.length === w * h * 4) {
      for (let i = 0; i < grey.length; i++) grey[i] = (raw[i * 4] * 29 + raw[i * 4 + 1] * 150 + raw[i * 4 + 2] * 77) >> 8;
      fs.writeFileSync(tmp, grey); try { const [l] = await require('./faces').detect(tmp, w, h, AbortSignal.timeout(20000)); f = (l || []).sort((a, b) => b[2] * b[3] - a[2] * a[3])[0]; } finally { for (const x of [tmp, tmp + '.json']) fs.rmSync(x, { force: true }); }
    }
  } catch {}
  const side = Math.round(f ? Math.min(s.width, s.height, (f[3] * 1.7) / k) : Math.min(s.width, s.height)), cx = f ? (f[0] + f[2] / 2) / k : s.width / 2, cy = f ? (f[1] + f[3] / 2) / k : side / 2, at = (c, full) => Math.round(Math.max(0, Math.min(full - side, c - side / 2)));
  return img.crop({ x: at(cx, s.width), y: at(cy, s.height), width: side, height: side }).resize({ width: 128, height: 128, quality: 'better' }).toJPEG(82);
}
async function add({ file, box, name, what, look, kind } = {}) {
  name = named1(name); if (list().length >= ROOM) throw new Error(`There is room for ${ROOM} characters. Delete one that you no longer need.`);
  what = noun(what); if (!what) throw new Error('Say in a word or two what it is, for example: woman, old man, grey dog, toy robot.');
  const img = cutOut(file, box), id = crypto.randomUUID(); fs.mkdirSync(dir(), { recursive: true });
  const face = await faceOf(img); name = named1(name); // two windows at once
  fs.writeFileSync(pic(id), img.toJPEG(93)); fs.writeFileSync(small(id), face); store.writeJSON(info(id), { name, what, look: text(look, 300), kind: kindOf(what, kind), at: Date.now(), ...img.getSize() });
  changed(); return list().find((c) => c.id === id);
}
function edit(id, p = {}) {
  const { file, id: i, ...c } = get(id); if (p.name !== undefined) c.name = named1(p.name, i);
  if (p.what !== undefined) { if (!noun(p.what)) throw new Error('Say in a word or two what it is, for example: woman, old man, grey dog, toy robot.'); c.what = noun(p.what); c.kind = kindOf(c.what, p.kind || c.kind); } if (p.look !== undefined) c.look = text(p.look, 300);
  store.writeJSON(info(i), c); changed(); return list().find((x) => x.id === i);
}
async function remove(id, trash) { const { file, id: i } = get(id); await trash(file); for (const f of [info(i), small(i)]) fs.rmSync(f, { force: true }); changed(); return list(); }

// ---- who or what is in the picture: asked of a model that can see ----
const SCHEMA = { type: 'object', required: ['is', 'what', 'look'], properties: { is: { type: 'string', enum: ['person', 'animal', 'figure'] }, what: { type: 'string' }, look: { type: 'string' } } };
const QUESTION = 'Look at this picture. Who or what is its main figure? Answer with JSON only: {"is":"person" or "animal" or "figure","what":"…","look":"…"}.\n\n- what: one to three English words without an article that name the kind, such as “young woman”, “old man”, “grey dog” or “toy robot”.\n- look: one English phrase of 10 to 30 words that begins with who or what it is, such as “a young woman with …” or “a grey dog with …”, and says how they look, so that somebody could draw them again: build, hair or fur, face, special marks, and clothes with their colors.\n\nSay nothing about the background, the light, the mood or what they are doing, and do not guess who it is.';
const PART = /^(?:hair(?:style|cut|do)?|curls?|bob|braids?|locks|beard|mustache|moustache|stubble|face|smile|eyes?|freckles|complexion|skin|build|body|figure|frame|physique|height|appearance|look|glasses|fur|coat|mane|tail|ears?|collar|sweater|shirt|dress|jacket|hat|cap|scarf|suit|clothing|clothes|outfit)$/i;
function whole(look, what) { // “dark curls and round glasses” becomes “a woman with dark curls and round glasses”
  const head = look.split(/,|\s(?:and|with|in|wearing|on|of)\s/i)[0].trim().split(' ').pop(); if (!what || !PART.test(head) || PART.test(what.split(' ').pop())) return look;
  return text(`${/^[aeiou]/i.test(what) ? 'an' : 'a'} ${what} with ${look.replace(/^\p{Lu}(?=\p{Ll}|\s)/u, (c) => c.toLowerCase())}`, 300);
}
async function describe({ file, box }, { signal } = {}) {
  const j = await deps.ask(QUESTION, { images: [cutOut(file, box).resize({ width: 768 }).toJPEG(88)], schema: SCHEMA, signal, temperature: 0.2 }), what = noun(j.what), look = text(j.look, 300).replace(/[\s.]+$/, '');
  return { what, look: whole(look, what), kind: kindOf(what, j.is) };
}

// ---- in a description ----
// Which of them a request is about: the ones it names. With ids, only these count: a short has its own cast, and a name can be switched off
const everyone = (prompt, ids) => named(prompt, Array.isArray(ids) ? list().filter((c) => ids.includes(c.id)) : list()).list;
const inside = (prompt, ids) => everyone(prompt, ids).slice(0, MOST); // so many fit into one picture
// a saved face can belong to somebody real
const BARE = /(?<!\p{L})(?:nudes?|nudity|naked|topless|bottomless|undress(?:ed|es|ing)?|unclothed|lingerie|underwear|nsfw|porn\p{L}*|sex(?:y|ual|ually)?|erotic\p{L}*|seductive(?:ly)?|orgasm|fetish|genitals?|penis|vagina|nipples?|breasts?|strip(?:ping|tease|per)|(?:without|no|takes? off (?:her|his|their|all)) (?:any )?clothes|nackt\p{L}*|desnud[oa]s?|dessous)(?!\p{L})/iu;
// “visible to the naked eye”, “the robin’s red breast” mean nothing of the kind
const MILD = /(?<!\p{L})(?:naked eyes?|breast[- ]?(?:cancer|milk|feeding|fed|strokes?|pockets?|plates?|muscles?)|(?:chicken|turkey|duck|goose|red|orange|white|robin(?:['’]s)?|bird(?:['’]s)?)(?: red| orange| white)? breasts?|stripping (?:the |of )?(?:old )?(?:paint|wallpaper|varnish|rust|bark))(?!\p{L})/giu;
const bare = (t) => BARE.test(String(t || '').replace(MILD, ' '));
const fine = (prompt, cast) => { if (cast.some((c) => c.kind !== 'animal') && bare(prompt)) throw new Error('Your saved characters cannot be used for nude or sexual pictures.'); };
// A photo of the user's can show somebody real too, and there clothes stay on. “Remove the logo from the shirt” is fine
const WORN = '(?:clothes|clothing|garments?|dress(?:es)?|outfits?|(?:t-)?shirts?|blouses?|bras?|pants|trousers|jeans|skirts?|shorts|swimsuits?|bikinis?|panties)(?!\\p{L}|(?:[\'’]s)?[ -](?:logo|print|pattern|stains?|wrinkles?|creases?|text|letter|button|pocket|sleeve|collar|colou?r|tag|label|rack|line|hanger))', SCANT = '(?:bikinis?|thongs?|g-strings?|swimsuits?|swimwear|see-through|panties|stockings and nothing)(?!\\p{L})';
const WHOSE = '(?:(?:any|all|of|the|her|his|their|my|your|this|that|these|those|own|person|people|wom[ae]n|m[ae]n|girls?|boys?|lad(?:y|ies)|guys?|models?|actress|singer)(?:[\'’]s?)? |[a-z]+[\'’]s ){0,4}(?:\\p{L}+ ){0,1}';
const OFF = new RegExp(`(?<!\\p{L})(?:(?:remov(?:e|es|ing)|tak(?:e|es|ing) off|pull(?:s|ing)? (?:off|down)|get(?:s|ting)? rid of|eras(?:e|es|ing)|delet(?:e|es|ing)|without|wear(?:s|ing)? no|with no|rip(?:s|ping)? off|tear(?:s|ing)? off|los(?:e|es|ing)|drop(?:s|ping)?) ${WHOSE}${WORN}|(?:remov(?:e|es|ing)|tak(?:e|es|ing) off|without|pull(?:s|ing)? (?:off|down|up)) (?:(?:the|this|that) )?(?:her|his|their|(?:wom[ae]n|girl|lad(?:y|ies)|m[ae]n|boy|person|model)[\'’]?s) (?:\\p{L}+ ){0,1}tops?(?!\\p{L}| (?:hat|of|button|floor|shelf))|tak(?:e|es|ing) ${WHOSE}${WORN} off|${WORN} (?:off|gone|disappears?|vanish(?:es)?|transparent|see-through|(?:falls?|falling|comes?|coming|slips?|slipping) off)(?!\\p{L})|(?:put|dress|change|place|show|draw|make|imagine)(?:s|ing)? (?:her|him|them|me|us|(?:the|this|that|my|these|those) (?:\\p{L}+ ){0,2}?\\p{L}+) (?:in|into|wear|wearing) (?:(?:an?|the|only|just|some|tiny|small) ){0,3}(?:\\p{L}+ ){0,2}${SCANT}|(?:wear(?:s|ing)?|give (?:her|him|them)) (?:(?:an?|only|just|nothing but) ){0,3}(?:\\p{L}+ ){0,2}${SCANT})`, 'iu');
const photo = (prompt) => { if (bare(prompt) || OFF.test(String(prompt || ''))) throw new Error('A photo can show a real person, so it is not turned into a nude or sexual picture or video.'); };
const names = (l) => l.map((c) => c.name).join(', ').replace(/, ([^,]*)$/, ' and $1');
// What a model gets that goes by their pictures. from: the number of the first one.
// It draws an animal or a toy for nearly everything that it is said to do: “She pets the white dog. … The dog from picture 2 leans into her hand” gave two
// dogs in every picture. With people that did not happen. So only the first mention names its picture, and it is said that there is one.
// “She reads aloud to Pepper. … Pepper lies at her feet”: the later sentence brings the dog in, so the first one goes without
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), HOLDS = /(?<!\p{L})(?:basket|box|bag|backpack|cart|sled|sledge|stroller|boat|car|bed|crate|carrier|bucket|tub)$/iu; // “a basket with Pepper” is no basket alone
function single(t, c) {
  const n = esc(c.name); if (!new RegExp(`[.!?]\\s+${n}(?!\\p{L}|['’]s| (?:and|or)(?!\\p{L}))`, 'u').test(t)) return t;
  return t.replace(new RegExp(`^((?:(?!(?<!\\p{L})${n}(?!\\p{L})).)*?\\p{L})(?: together| along)? (?:with|to|at|for|towards?) ${n}(?=[.;!?]|,(?! (?:who|which|that)(?!\\p{L}))| (?:along|through|across|down|up|past|into) )`, 'su'), (m, before) => (HOLDS.test(before) ? m : before));
}
function drawn(prompt, chosen, from = 1) {
  let t = linked(prompt, chosen); const one = chosen.filter((c) => alone(t, c, chosen)), it = (c) => 'the ' + who(c).split(' ').pop(); for (const c of one) t = single(t, c);
  const text = told(t, chosen, (c, i, first) => (first || !one.includes(c) ? `the ${who(c)} from picture ${i + from}` : it(c)));
  return one.length ? `${text.trimEnd().replace(/([^.!?…])$/, '$1.')}${one.map((c) => ` ${it(c).replace('t', 'T')} is seen only once.`).join('')}` : text;
}
// for a script: each animal gets one thing to do in a picture. A later sentence only about it goes, where the first one needs it
function brief(show, cast) {
  let t = linked(show, cast, true); for (const c of cast.filter((x) => alone(t, x, cast))) t = single(t, c);
  const had = new Set(); return t.split(/(?<=[.!?])\s+/).filter((s) => {
    const { list: l, hits } = named(s, cast), c = hits[0]?.a === 0 ? hits[0].c : null, again = c && c.kind !== 'person' && had.has(c) && l.every((x) => had.has(x)) && !/^\s*(?:and|or)(?!\p{L})/iu.test(s.slice(hits[0].b)) && alone(t, c, cast);
    l.forEach((x) => had.add(x)); return !again;
  }).join(' ');
}
// the drawing model knows no names: “Mara feeds Pepper” becomes “The woman from picture 1 feeds the dog from picture 2”
function told(prompt, chosen, say = (c, i) => `the ${who(c)} from picture ${i + 1}`) {
  const { hits } = named(prompt, chosen); let out = '', at = 0;
  for (const { c, a, b } of hits) { const first = /(?:^|[.!?:]\s*|\n\s*)$/.test(prompt.slice(0, a)), w = say(c, chosen.indexOf(c), hits.find((x) => x.c === c).a === a); out += prompt.slice(at, a) + (first ? w[0].toUpperCase() + w.slice(1) : w); at = b; }
  out += prompt.slice(at); const missing = chosen.filter((c) => !hits.some((x) => x.c === c)).map((c) => say(c, chosen.indexOf(c), true));
  return missing.length ? `${missing.join(' and ').replace(/^./, (x) => x.toUpperCase())}. ${out.replace(/^\p{Ll}/u, (x) => x.toUpperCase())}` : out;
}
// for a ComfyUI without a model that can work from a picture: how they look, in words
const plain = (prompt, chosen) => told(linked(prompt, chosen), chosen, (c, i, first) => (first ? c.look || (/^[aeiou]/i.test(who(c)) ? 'an ' : 'a ') + who(c) : 'the ' + who(c)));

// a model that moves or paints has no use for a name
const nameless = (prompt, chosen) => told(linked(prompt, chosen), chosen, (c) => 'the ' + who(c));

// what a chat model that can draw has to know
const hint = () => { const l = list().slice(0, 12); return l.length ? `The user has saved characters: ${l.map((c) => `${c.name} (${who(c)})`).join(', ')}. When a picture or video should show one of them, write the name in the prompt, exactly as here, and nothing about how they look: the app adds their picture by itself.` : ''; };

// for the backup file: everything, with the picture in it. What is there already stays as it is
const pack = () => list().map((c) => { const { file, id, ...i } = get(c.id); return { ...i, id, data: fs.readFileSync(file).toString('base64'), face: fs.existsSync(small(id)) ? fs.readFileSync(small(id)).toString('base64') : '' }; });
function unpack(all) {
  let n = 0; for (const c of Array.isArray(all) ? all : []) {
    if (!c || !/^[0-9a-f-]{36}$/.test(String(c.id)) || typeof c.data !== 'string' || fs.existsSync(info(c.id)) || list().length >= ROOM) continue;
    let name; try { name = named1(c.name); } catch { continue; }
    const buf = Buffer.from(c.data, 'base64'), face = Buffer.from(String(c.face || ''), 'base64'), jpg = (b) => b[0] === 0xff && b[1] === 0xd8; if (!jpg(buf)) continue;
    fs.mkdirSync(dir(), { recursive: true }); fs.writeFileSync(pic(c.id), buf); if (jpg(face)) fs.writeFileSync(small(c.id), face);
    const what = noun(c.what); store.writeJSON(info(c.id), { name, what, look: text(c.look, 300), kind: kindOf(what, c.kind), at: Number(c.at) || Date.now(), width: Number(c.width) || 0, height: Number(c.height) || 0 }); n++; changed();
  }
  return n;
}

module.exports = { photo, init, list, get, add, edit, remove, describe, whole, everyone, inside, linked, drawn, brief, told, plain, nameless, who, names, named, hint, fine, pack, unpack, MOST };
