// Thumbnails: three designs for one video, each with a few words and a title. A model makes the suggestions, the page draws them on top of one picture
// (from the video, from its pictures, a photo, or a newly made one), and what you save goes into the Gallery or into the video's folder.
// What is being worked on lies in thumbs.json, so it can be begun on the PC and finished on the phone. Nothing is sent to YouTube or TikTok from here.
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const facts = require('./facts'), KINDS = ['words', 'panel', 'bars'], COLOR = ['#ffd21f', '#ff5a36', '#ffffff'];
const one = (s, n) => { s = String(s ?? '').replace(/[\u0000-\u001f\s]+/g, ' ').trim(); return s.length > n ? s.slice(0, n).trimEnd() : s; }, unquote = (s) => s.replace(/^[“"'«„]+|[”"'»“]+$/g, '').trim();
const fresh = () => ({ key: '', name: '', text: '', wide: true, model: 'auto', scene: '', pic: null, designs: KINDS.map((kind, i) => ({ kind, words: '', title: '', color: COLOR[i], fx: 0.5, fy: 0.5, zoom: 1, flip: false })) });
// a few words from a name, for when no model answers: “The one-handed no-hitter” stays, a long one is cut after the fourth word
const short = (name) => { const w = one(name, 90).replace(/[.:!?…]+$/, '').split(' '); return w.length <= 4 ? w.join(' ') : w.filter((x) => !/^(the|a|an|of|and|to|in|on|for|with|that|was|is|who)$/i.test(x)).slice(0, 4).join(' '); };
// numbers and names that are not in what you gave: they may be right, but nobody has said so yet
function odd(said, text) {
  const has = ` ${String(text || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ')} `, out = facts.missing(said, text).filter((n) => !/^[1-5]$/.test(n));
  if (!/[a-z]/.test(said.replace(/\b[a-z]{1,3}\b/g, '')) || said.split(' ').filter((w) => /^\p{Lu}/u.test(w)).length > said.split(' ').length * 0.6) return out; // every word has a capital: names cannot be told from it
  for (const n of facts.names(said)) if (!n.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').split(' ').some((w) => w.length > 2 && has.includes(` ${w}`))) out.push(n); return out;
}
const SCHEMA = { type: 'object', properties: { ideas: { type: 'array', minItems: 3, maxItems: 3, items: { type: 'object', properties: { words: { type: 'string' }, title: { type: 'string' } }, required: ['words', 'title'] } }, picture: { type: 'string' } }, required: ['ideas', 'picture'] };
const question = (t) => `A video needs a thumbnail and a title. This is its name and its text:\n\nName: ${t.name || '(none)'}\nText: <<<\n${t.text.slice(0, 7000) || t.name}\n>>>\n\nThink of three different ideas:\n1. one that asks a question or leaves something open,\n2. one that says the most surprising thing in the text,\n3. one that says who or what it is about, and what is at stake.\n\nFor each idea give “words”: two to four short words that stand large on the picture, at most 24 letters, no full stop; and “title”: the title of the video, at most 60 characters. The words and the title of one idea must not say the same. Use only what is in the text: no number, no name and no claim that is not in it, and promise nothing that the video does not show. Write them in the language of the text.\n\nThen give “picture”: one sentence in English that describes one simple, strong picture for the video: one clear thing, place or animal in the front, little behind it. No writing in the picture, and nobody from the text and no famous person in it: show what the story is about instead.\n\nAnswer as JSON: {"ideas":[{"words":"…","title":"…"},{"words":"…","title":"…"},{"words":"…","title":"…"}],"picture":"…"}`;
// what came back, made usable
function sorted(j, t) {
  const l = (Array.isArray(j?.ideas) ? j.ideas : []).map((x) => ({ words: unquote(one(x?.words, 60)).replace(/[.…]+$/, '').split(' ').slice(0, 6).join(' ').slice(0, 40), title: unquote(one(x?.title, 100)).replace(/\.$/, '') })).filter((x) => x.words && x.title), seen = new Set(), ideas = l.filter((x) => { const k = x.words.toLowerCase(); return !seen.has(k) && seen.add(k); }).slice(0, 3);
  let scene = one(j?.picture, 400); const who = facts.names(`${t.name}. ${t.text}`).flatMap((n) => n.split(/\s+/)).filter((w) => w.length > 2); for (const w of new Set(who)) if (new RegExp(`(?<!\\p{L})${w.replace(/[^\p{L}\p{N}]/gu, '.')}(?!\\p{L})`, 'u').test(scene) && /\b(man|woman|boy|girl|person|player|he|she|portrait|face)\b/i.test(scene)) { scene = ''; break; } // a real person in a scene that never was: no
  return { ideas, scene };
}

// d: file, work (the picture that is being used), tell(state, done), ask(prompt, o), draw({ about, asks, signal, notice, onProgress, onEach }), video(key) -> { name, text, wide, film, pics }, gallery(file) -> { path, real }, still(film, at, width), size(path), shrink(from, to, most), dir(), note(file, info), toVideo(id, file, name)
module.exports = (d) => {
  let T = null, job = null, offers = new Map(); const load = () => { if (T) return T; let x = {}; try { x = JSON.parse(fs.readFileSync(d.file, 'utf8')); } catch {} T = { ...fresh(), ...x }; if (!Array.isArray(T.designs) || T.designs.length !== 3) T.designs = fresh().designs; if (T.pic && !fs.existsSync(d.work)) T.pic = null; return T; };
  const put = () => { fs.writeFileSync(d.file + '.tmp', JSON.stringify(T, null, 1)); fs.renameSync(d.file + '.tmp', d.file); };
  const open = () => { const t = load(); return { ...t, text: t.text, designs: t.designs.map((x) => ({ ...x, odd: t.text ? odd(`${x.words}. ${x.title}`, `${t.name} ${t.text}`) : [] })), job: job ? { kind: job.kind, pct: job.pct, stage: job.stage } : null }; };
  const tell = (done) => { try { d.tell(open(), done); } catch {} };
  function save(p = {}) {
    const t = load(); if ('name' in p) t.name = one(p.name, 120); if ('text' in p) t.text = String(p.text ?? '').slice(0, 40000); if ('wide' in p) t.wide = !!p.wide; if ('model' in p) t.model = one(p.model, 200) || 'auto'; if ('scene' in p) t.scene = one(p.scene, 600);
    if (Array.isArray(p.designs)) t.designs = t.designs.map((x, i) => { const y = p.designs[i] || {}, n = (v, lo, hi, was) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Math.min(hi, Math.max(lo, Number(v))) : was); return { ...x, words: 'words' in y ? one(y.words, 60) : x.words, title: 'title' in y ? one(y.title, 100) : x.title, color: /^#[0-9a-f]{6}$/i.test(y.color || '') ? y.color : x.color, fx: n(y.fx, 0, 1, x.fx), fy: n(y.fy, 0, 1, x.fy), zoom: n(y.zoom, 1, 4, x.zoom), flip: 'flip' in y ? !!y.flip : x.flip }; });
    put(); return open();
  }
  // one thing at a time; stopping is always possible
  function run(kind, stage, fn) {
    if (job) throw new Error('Something is being made for a thumbnail already. Wait for it, or stop it.'); const me = (job = { kind, stage, pct: 0, ac: new AbortController() }); let told = 0; const step = (pct, s) => { me.pct = Math.round(pct); if (s) me.stage = s; if (Date.now() - told > 400) { told = Date.now(); tell(); } };
    const done = (async () => { let r; try { await fn(me.ac.signal, step); r = { ok: true, kind }; } catch (e) { r = me.ac.signal.aborted || e.name === 'AbortError' ? { ok: false, stopped: true, kind } : { ok: false, kind, error: String(e.message || e) }; } if (job === me) job = null; tell(r); return r; })(); tell(); return { ...open(), done };
  }
  const stop = () => { job?.ac.abort(); return true; };
  // which video it is for. A new one begins with its own name, text and shape
  async function take(key) { const v = await d.video(key); if (job) throw new Error('Something is being made for a thumbnail already. Wait for it, or stop it.'); T = { ...fresh(), model: load().model, key, name: one(v.name, 120), text: String(v.text || '').slice(0, 40000), wide: v.wide !== false }; for (const x of T.designs) { x.words = short(T.name); x.title = one(v.name, 100); } offers = new Map(); put(); tell(); return open(); }
  const anew = () => { if (job) throw new Error('Something is being made for a thumbnail already. Wait for it, or stop it.'); T = { ...fresh(), model: load().model }; offers = new Map(); put(); tell(); return open(); };
  function ideas() {
    const t = load(); if (!t.text.trim() && !t.name.trim()) throw new Error('Say what the video is about first.');
    return run('ideas', 'A model is thinking of words and titles', async (signal, step) => { const a = sorted(await d.ask(question(t), { model: t.model, schema: SCHEMA, signal, notice: (m) => step(5, m), temperature: 0.8 }), t); if (!a.ideas.length) throw new Error('The model had no usable idea. Try again, or choose another model.'); const now = load(); now.designs = now.designs.map((x, i) => ({ ...x, ...(a.ideas[i] || a.ideas[0]) })); if (a.scene && !now.scene) now.scene = a.scene; put(); });
  }
  // pictures to choose from: moments of the finished video, and the pictures it was made of. They are named by a number that only holds here
  async function offer() {
    const t = load(); if (!t.key) return []; const v = await d.video(t.key), out = []; offers = new Map(); const add = (n, x) => { offers.set(n, x); return n; };
    if (v.film) { const n = 12; for (let i = 0; i < n; i++) { const at = Math.max(0.05, ((i + 0.5) * v.secs) / n); out.push({ n: add('f' + i, { film: v.film, at, real: v.real !== false }), at }); } } (v.pics || []).slice(0, 36).forEach((p, i) => out.push({ n: add('p' + i, { path: p, real: v.real !== false }) })); return out;
  }
  const seen = new Map();
  async function look(n) { const o = offers.get(String(n)); if (!o) throw new Error('Open the pictures again, please.'); const k = o.film ? `${o.film}@${o.at}` : o.path; if (seen.has(k)) return seen.get(k); const b = o.film ? await d.still(o.film, o.at, 320) : await d.glance(o.path, 320); if (!b?.length) throw new Error('No preview'); const u = 'data:image/jpeg;base64,' + b.toString('base64'); if (seen.size > 120) seen.delete(seen.keys().next().value); seen.set(k, u); return u; }
  async function use({ n, file } = {}) {
    let from, real, name = ''; const t = load(); if (file) { const g = d.gallery(file); from = g.path; real = g.real; name = path.basename(from); } else { const o = offers.get(String(n || '')); if (!o) throw new Error('Open the pictures again, please.'); real = o.real; if (o.film) { const b = await d.still(o.film, o.at, 2560); if (!b?.length) throw new Error('That moment could not be read.'); from = d.work + '.in.jpg'; await fs.promises.writeFile(from, b); } else from = o.path; }
    const tmp = d.work + '.new.jpg'; try { await d.shrink(from, tmp, 2560); await fs.promises.rename(tmp, d.work); } finally { if (from === d.work + '.in.jpg') fs.promises.rm(from, { force: true }).catch(() => {}); } const s = await d.size(d.work); t.pic = { v: crypto.randomUUID().slice(0, 8), file: name, real: !!real, w: s.w, h: s.h }; for (const x of t.designs) { x.fx = x.fy = 0.5; x.zoom = 1; } put(); tell(); return open();
  }
  const picture = () => { if (!load().pic) return ''; return 'data:image/jpeg;base64,' + fs.readFileSync(d.work).toString('base64'); };
  function draw() {
    const t = load(); if (!t.scene.trim()) throw new Error('Say what the new picture should show first.'); const size = t.wide ? { width: 1344, height: 768 } : { width: 768, height: 1344 }, scene = t.scene.trim();
    return run('draw', 'Waiting for the graphics card', async (signal, step) => { let file = ''; await d.draw({ about: `A picture for a thumbnail: ${t.name || scene.slice(0, 60)}`, signal, notice: (m) => step(job?.pct || 0, m), asks: [{ kind: 'image', prompt: `${scene.replace(/[.\s]*$/, '.')} One clear subject, strong light, rich color, plain background, room for a few words.`, negative: 'text, letters, watermark, logo, frame, caption', ...size }], onProgress: (p) => step(p.pct || 0, p.stage || 'Drawing'), onEach: (img) => { file = img.file; } }); if (file) await use({ file }); });
  }
  // a finished design, as the page drew it
  async function keep({ i, image } = {}) {
    const t = load(), x = t.designs[i]; if (!x) throw new Error('That design is not there.'); const b = Buffer.from(String(image || '').replace(/^data:image\/jpeg;base64,/, ''), 'base64'); if (b.length < 2000 || b[0] !== 0xff || b[1] !== 0xd8) throw new Error('The picture did not arrive whole. Try again.'); if (b.length > 8 * 1024 * 1024) throw new Error('That picture is too large.');
    const file = crypto.randomUUID() + '.jpg'; await fs.promises.mkdir(d.dir(), { recursive: true }); await fs.promises.writeFile(path.join(d.dir(), file), b); d.note(file, { prompt: x.title || x.words || t.name || 'Thumbnail', op: 'thumb', label: 'Thumbnail', w: t.wide ? 1280 : 1080, h: t.wide ? 720 : 1920, real: !!t.pic?.real, ...(t.pic?.file ? { source: t.pic.file } : {}) }); return { file, title: x.title };
  }
  async function toVideo({ i, image } = {}) { const t = load(); if (!/^v:[0-9a-f]{16}$/.test(t.key)) throw new Error('This thumbnail does not belong to a video on your board.'); const r = await keep({ i, image }); return { ...r, ...(await d.toVideo(t.key.slice(2), path.join(d.dir(), r.file))) }; }
  return { state: open, save, take, anew, ideas, offer, look, use, picture, draw, stop, keep, toVideo };
};
Object.assign(module.exports, { odd, sorted, short, question });
