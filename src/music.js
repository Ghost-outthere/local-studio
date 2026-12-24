// Your own music: a few words become a piece without singing, made on this PC by a music model in ComfyUI (ACE-Step 1.5).
// Every piece has a number. The pages only ever name that number, never a file on the PC.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const store = require('./store');
const clips = require('./clips');

const LENGTHS = [30, 60, 120, 180], SHORTEST = 10, LONGEST = 240, LOUD = -16;
const SPARE = 7; // a piece usually ends some seconds before the time it was given, so it gets more, and the quiet at both ends is cut off
const dir = () => store.p('music');
const text = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const num = (v, lo, hi, def) => { const n = Number(v); return v === '' || v === null || v === undefined || !Number.isFinite(n) ? def : Math.max(lo, Math.min(hi, n)); };

// ---- what the words say about speed and key. The model is given both, and does not work them out by itself ----
const SPEEDS = [
  [/\b(drum ?(and|&|n) ?bass|dnb|jungle|breakcore)\b/i, 172], [/\b(techno|trance|edm|rave|eurodance)\b/i, 130], [/\b(house|disco|dance|club)\b/i, 122], [/\b(punk|thrash|speed metal)\b/i, 165], [/\b(trap|drill)\b/i, 140],
  [/\b(lo-?fi|chill ?hop|trip ?hop|downtempo|chill)\b/i, 80], [/\b(ambient|drone|meditat\w*|sleep\w*|spa|yoga)\b/i, 60], [/\b(ballad|lullaby|slow|sad|melanchol\w*|calm\w*|peaceful|gentle|quiet|soft|relax\w*|mournful|tender)\b/i, 72],
  [/\b(fast|frantic|chase|frenetic|urgent|energetic|hyper\w*|race|racing|upbeat|happy|cheerful|joyful|fun|playful|bouncy|funk\w*|rock|ska|swing)\b/i, 124], [/\b(epic|cinematic|heroic|trailer|orchestral|dramatic|tense|suspense\w*|dark|mysterious|spooky|horror)\b/i, 95], [/\b(blues|reggae|soul|r ?& ?b|country|folk|bossa|jazz)\b/i, 96],
];
const MINOR = /\b(sad|dark|tense|suspense\w*|mysterious|spooky|horror|melanchol\w*|mournful|dramatic|sinister|eerie|haunting|angry|gloomy|lonely|noir|villain|techno|trap|drill|minor)\b/i;
const KEYS = new Set(['C', 'C#', 'Db', 'D', 'D#', 'Eb', 'E', 'F', 'F#', 'Gb', 'G', 'G#', 'Ab', 'A', 'A#', 'Bb', 'B']);
function taste(words) {
  const t = String(words || ''), said = /\b(\d{2,3})\s?bpm\b/i.exec(t), key = /\b([A-G])(?:\s?(#|♯|♭|sharp|flat)|(b))?\s?(major|minor)\b/i.exec(t), note = key && key[1].toUpperCase() + (/#|♯|sharp/i.test(key[2] || '') ? '#' : key[2] || key[3] ? 'b' : '');
  return { bpm: said ? num(said[1], 40, 200, 100) : (SPEEDS.find(([re]) => re.test(t)) || [0, 100])[1], key: `${KEYS.has(note) ? note : /minor/i.test(key?.[4] || '') || (!key && MINOR.test(t)) ? 'A' : 'C'} ${key ? key[4].toLowerCase() : MINOR.test(t) ? 'minor' : 'major'}` };
}

// ---- what is kept: the sound, and beside it what was asked for ----
const info = (id) => path.join(dir(), id + '.json'), sound = (id) => path.join(dir(), id + '.m4a');
const LOST = 'That music is not on the PC any more. Choose another.';
function get(id) {
  if (!/^[0-9a-f-]{36}$/.test(String(id || '')) || !fs.existsSync(sound(id))) throw new Error(LOST);
  const m = store.readJSON(info(id), null); if (!m) throw new Error(LOST);
  return { ...m, id, file: sound(id) };
}
function list() {
  let ids = []; try { ids = fs.readdirSync(dir()).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)); } catch {}
  return ids.map((id) => { try { const { id: i, name, about, secs, at } = get(id); return { id: i, name, about, secs, at }; } catch { return null; } }).filter(Boolean).sort((a, b) => b.at - a.at);
}
function rename(id, name) { const { file, id: i, ...m } = get(id); m.name = text(name, 80) || m.name; store.writeJSON(info(i), m); changed(); return list(); }
async function remove(id, trash) { const { file, id: i } = get(id); await trash(file); fs.rmSync(info(i), { force: true }); changed(); return list(); }

// ---- making ----
let deps = null, job = null, last = null;
const init = (d) => { deps = d; };
const state = () => ({ job: job && { pct: job.pct, stage: job.stage, eta: job.eta, name: job.name }, last, list: list(), lengths: LENGTHS });
const changed = (r) => { try { deps?.tell(state(), r); } catch {} };
const title = (s) => { const t = text(s, 60); return t.charAt(0).toUpperCase() + t.slice(1); };
// how loud it is over its whole length, as people hear it
async function heard(file, signal) { const out = await clips.tool('ffmpeg', ['-v', 'error', '-i', file, '-af', 'ebur128=metadata=1,ametadata=mode=print:key=lavfi.r128.I:file=-', '-f', 'null', '-'], { signal }), m = [...out.matchAll(/lavfi\.r128\.I=(-?[\d.]+)/g)].pop(); return m ? Number(m[1]) : -70; }
// all pieces are equally loud, so a volume that suits one suits the next
async function store_(raw, m, signal) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ls-music-')), from = path.join(tmp, 'song' + raw.ext), id = crypto.randomUUID();
  try {
    fs.writeFileSync(from, raw.sound); const now = await heard(from, signal); if (now < -55) throw new Error('What came out is silent. Try again, or describe it in other words.');
    fs.mkdirSync(dir(), { recursive: true }); const to = path.join(tmp, 'song.m4a');
    const trim = (rest) => `silenceremove=start_periods=1:start_threshold=${Math.max(-60, now - 38).toFixed(1)}dB:start_silence=${rest}`;
    await clips.tool('ffmpeg', ['-v', 'error', '-y', '-i', from, '-vn', '-af', `${trim(0.02)},areverse,${trim(0.6)},areverse,volume=${num(LOUD - now, -20, 20, 0).toFixed(1)}dB,alimiter=limit=0.9:level=disabled`, '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-movflags', '+faststart', '-map_metadata', '-1', to], { signal });
    const secs = Math.round(Number(await clips.tool('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', to])) * 10) / 10; if (!(secs > 2)) throw new Error('What came out is almost silent. Try again, or describe it in other words.');
    fs.copyFileSync(to, sound(id) + '.part'); fs.renameSync(sound(id) + '.part', sound(id)); store.writeJSON(info(id), { ...m, secs }); return { id, secs };
  } finally { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
}
// about: what it should be like. Without it, a model reads `words` (what is said in the short or clip) and chooses
async function make({ about, words, secs, name } = {}) {
  if (job) throw new Error('Music is being made already. Let it finish, or press Stop.');
  about = text(about, 400); words = text(words, 6000); name = text(name, 60); secs = Math.round(num(secs, SHORTEST, LONGEST, 60));
  if (!about && words.length < 20) throw new Error('Say what the music should be like. For example: calm piano.');
  const me = (job = { pct: 0, eta: 0, stage: 'Getting ready', name: about ? title(about) : name ? `Music for “${name}”` : 'Music that fits', ac: new AbortController() }), signal = me.ac.signal, ready = await clips.ready();
  if (!ready.ok) { job = null; throw new Error(ready.why.replace('The clip editor', 'Making music')); }
  let told = 0; const step = (p) => { Object.assign(me, { pct: Math.max(me.pct, Math.min(99, Math.round(p.pct ?? me.pct))), eta: p.eta ?? me.eta, stage: p.stage || me.stage }); if (Date.now() - told > 250) { told = Date.now(); changed(); } };
  last = null; changed();
  const done = (async () => {
    const t0 = Date.now(), fits = !about;
    if (fits) { step({ stage: 'Choosing music that fits' }); about = text(await deps.mood(words, { signal, notice: (stage) => step({ stage }) }), 400); if (!about) throw new Error('The model could not say what would fit. Describe the music yourself.'); }
    const k = taste(about), seed = crypto.randomInt(0, 2 ** 31), raw = await deps.play({ style: about, secs: secs + SPARE, ...k, seed, title: me.name }, { signal, notice: (stage) => step({ stage }), onProgress: step });
    step({ pct: 97, eta: 0, stage: 'Finishing' });
    const r = await store_(raw, { name: me.name, about, asked: secs, at: Date.now(), ...k, seed, model: 'ACE-Step 1.5', ms: Date.now() - t0 }, signal);
    return { ...r, name: me.name, about };
  })();
  done.then((r) => { last = { ok: true, ...r }; }, (e) => { last = { ok: false, stopped: signal.aborted, error: signal.aborted ? 'Stopped.' : e.message }; }).then(() => { job = null; changed(last); });
  return { started: true, done };
}
// the same words, another piece
const again = (id) => { const m = get(id); return make({ about: m.about, secs: m.asked || m.secs, name: '' }); };
const stop = () => { job?.ac.abort(); return !!job; };

module.exports = { init, state, make, again, stop, get, list, rename, remove, taste, LENGTHS };
