// Check before posting: a finished video is watched and listened to by ffmpeg, and what looks wrong is listed with its time in the video.
// It only reads: the video, the captions beside it and the script. Nothing is changed, and nothing is stopped by it: you decide.
'use strict';
const fs = require('fs'), os = require('os'), path = require('path');
const clips = require('./clips'), store = require('./store');
const STILL = 6, QUIET = 2, KEEP = 300; // seconds without movement, seconds without a sound, results that are kept
const r1 = (n) => Math.round(n * 10) / 10, stopped = () => Object.assign(new Error('Stopped'), { name: 'AbortError' });
const clock = (s) => `${Math.floor(Math.round(s) / 60)}:${String(Math.round(s) % 60).padStart(2, '0')}`, span = (n) => (n < 10 ? String(r1(n)) : String(Math.round(n))) + (r1(n) === 1 ? ' second' : ' seconds');

// ---------- captions: from .srt, .vtt or .ass to lines with their times ----------
const secs = (t) => { const p = t.replace(',', '.').split(':').map(Number); return p.reduce((n, x) => n * 60 + x, 0); };
function cues(text) {
  const out = [], tidy = (t) => t.replace(/\{[^}]*\}|<[^>]*>/g, '').replace(/\\[Nnh]/g, ' ').replace(/\s+/g, ' ').trim(); text = String(text || '').replace(/^\uFEFF/, '').replace(/\r/g, '');
  if (/^\s*\[Script Info\]|^Dialogue:/mi.test(text)) { // the order of its columns stands in the Format line
    const cols = (/\[Events\][\s\S]*?^Format:(.*)$/mi.exec(text)?.[1] || 'Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text').split(',').map((c) => c.trim().toLowerCase()), a = cols.indexOf('start'), b = cols.indexOf('end');
    for (const m of text.matchAll(/^Dialogue:(.*)$/gmi)) { const p = m[1].split(','), t = tidy(p.slice(cols.length - 1).join(',')); if (t && !/\{[^}]*\\p[1-9]/.test(m[1])) out.push({ from: secs(p[a].trim()), to: secs(p[b].trim()), text: t }); }
  } else for (const b of text.split(/\n{2,}/)) { const m = /(\d+:\d\d(?::\d\d)?[.,]\d+)\s*-->\s*(\d+:\d\d(?::\d\d)?[.,]\d+)[^\n]*\n([\s\S]*)/.exec(b); if (m && tidy(m[3])) out.push({ from: secs(m[1]), to: secs(m[2]), text: tidy(m[3]) }); }
  return out.filter((c) => Number.isFinite(c.from) && Number.isFinite(c.to)).sort((x, y) => x.from - y.from);
}
const plain = (w) => w.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ''), split = (t) => String(t || '').replace(/[-–—/]/g, ' ').split(/\s+/).map((w) => ({ w, k: plain(w) })).filter((x) => x.k);
// the words of a caption, each with about the moment it is there. Word by word captions repeat the line for every word, or let it grow: what was there already is left out
function timed(list) {
  const out = []; let was = [];
  for (const c of list) { const l = split(c.text), more = was.length && l.length >= was.length && was.every((k, i) => l[i].k === k) ? was.length : 0; if (!l.length) continue; was = l.map((x) => x.k); l.slice(more).forEach((x, i, a) => out.push({ ...x, at: c.from + ((c.to - c.from) * i) / l.length, to: i === a.length - 1 ? c.to : c.from + ((c.to - c.from) * (i + 1)) / l.length })); }
  return out;
}
// Where two texts differ. It walks along both; where they part it looks for the nearest place at which three words agree again
function differ(a, b) {
  const out = [], W = 60, meet = (i, j) => [0, 1, 2].every((n) => (a[i + n]?.k === b[j + n]?.k)) && (a[i] || b[j]); let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (a[i] && b[j] && a[i].k === b[j].k) { i++; j++; continue; }
    let x = a.length, y = b.length; find: for (let d = 1; d <= W * 2; d++) for (let p = Math.max(0, d - W); p <= Math.min(d, W); p++) if (i + p <= a.length && j + d - p <= b.length && meet(i + p, j + d - p)) { x = i + p; y = j + d - p; break find; }
    out.push({ a: a.slice(i, x), b: b.slice(j, y), i }); i = x; j = y;
  }
  return out;
}
const NUMBER = /\d|^(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\w+teen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion|oh|first|second|third|\w+th|percent|dollars?|cents?)$/;
const near = (x, y) => { x = x.map((w) => w.k).join(''); y = y.map((w) => w.k).join(''); if (x === y) return true; const n = Math.max(x.length, y.length); if (n < 4 || Math.abs(x.length - y.length) > n * 0.34) return false; let p = [...Array(y.length + 1).keys()]; for (let i = 1; i <= x.length; i++) { const q = [i]; for (let j = 1; j <= y.length; j++) q[j] = Math.min(p[j] + 1, q[j - 1] + 1, p[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1)); p = q; } return p[y.length] <= n * 0.34; }; // “OK” and “okay”, a name that was respelled for the voice
const said = (l) => l.map((x) => x.w).join(' ').slice(0, 90);
function compare(list, script, total) {
  const out = [], c = timed(list), s = split(script); if (!list.length) return out;
  const end = list.at(-1); if (end.to > total + 0.6) out.push({ key: 'capend', level: end.from > total ? 'bad' : 'look', at: Math.min(end.from, total - 0.1), text: end.from > total ? 'The captions go on after the video has ended' : 'The last caption is cut off by the end of the video', hint: 'They were made for another length. Make the captions again.' });
  if (s.length < 8 || c.length < 4) return out;
  const d = differ(c, s), off = d.reduce((n, x) => n + Math.max(x.a.length, x.b.length), 0);
  if (off > s.length * 0.45) { out.push({ key: 'capother', level: 'bad', at: list[0].from, text: 'The captions do not belong to this script', hint: 'Most of their words are different ones. Was the script changed after the captions were made?' }); return out; }
  let k = 0; for (const x of d) {
    if (x.a.some((w) => NUMBER.test(w.k)) && x.b.some((w) => NUMBER.test(w.k)) || x.a.length && x.b.length && near(x.a, x.b)) continue; // “1905” and “nineteen oh five”
    if (++k > 8) continue; const at = c[Math.min(c.length - 1, x.a.length ? x.i : Math.max(0, x.i - 1))].at; // where words are missing: at the one before them
    out.push({ key: 'cap' + k, level: 'look', at: r1(Math.min(total, at)), text: !x.b.length ? `The captions say “${said(x.a)}”, which is not in the script` : !x.a.length ? `The captions leave out “${said(x.b)}”` : `The captions say “${said(x.a)}”, the script says “${said(x.b)}”`, hint: '' });
  }
  if (k > 8) out.push({ key: 'capmore', level: 'look', at: null, text: `${k - 8} more places where the captions and the script differ`, hint: '' }); return out;
}

// ---------- what ffmpeg found, in plain words ----------
function read(log, total) {
  const num = (re) => [...log.matchAll(re)].map((m) => m.slice(1).map(Number)), black = num(/black_start:([\d.]+) black_end:([\d.]+)/g);
  const pair = (a, b) => { const e = [...log.matchAll(new RegExp(`${a}: (-?[\\d.]+)|${b}: (-?[\\d.]+)`, 'g'))], out = []; let from = null; for (const m of e) { if (m[1] !== undefined) from = Math.max(0, +m[1]); else if (from !== null) { out.push([from, +m[2]]); from = null; } } if (from !== null) out.push([from, total]); return out; };
  return { black, still: pair('freeze_start', 'freeze_end'), quiet: pair('silence_start', 'silence_end'), loud: Number(/Integrated loudness:\s+I:\s+(-?[\d.]+|-inf)/.exec(log)?.[1] ?? NaN), peak: Number(/True peak:\s+Peak:\s+(-?[\d.]+|-inf|inf)/.exec(log)?.[1] ?? NaN) };
}
const several = (l, n, one, many) => (l.length > n ? [many(l)] : l.map(one));
function pictures({ black, still }, total) {
  const out = []; for (const [a, b] of black) {
    const len = b - a, start = a < 0.2, end = b > total - 0.2;
    if (start && end) { out.push({ key: 'black', level: 'bad', at: 0, text: 'The picture is black from beginning to end', hint: '' }); continue; }
    if (start && len >= 0.6) out.push({ key: 'black0', level: len > 1.5 ? 'bad' : 'look', at: 0, to: b, text: `It begins with ${span(len)} of black`, hint: 'The first moment decides whether somebody keeps watching.' });
    else if (end && len >= 1.5) out.push({ key: 'blackend', level: 'look', at: a, to: b, text: `The last ${span(len)} are black`, hint: '' });
    else if (!start && !end && len >= 0.5) out.push({ key: 'black' + r1(a), level: 'bad', at: a, to: b, text: `The picture is black for ${span(len)}`, hint: 'Is a picture missing here?' });
  }
  const s = still.filter(([a, b]) => b - a >= STILL && !black.some(([x, y]) => x < b && y > a && Math.min(b, y) - Math.max(a, x) > (b - a) * 0.6)).map(([a, b]) => ({ a, b }));
  return [...out, ...several(s, 5, ({ a, b }) => ({ key: 'still' + r1(a), level: b - a > 15 ? 'bad' : 'look', at: a, to: b, text: `The picture stands still for ${span(b - a)}`, hint: '' }), (l) => ({ key: 'still', level: 'look', at: l[0].a, to: l[0].b, text: `The picture stands still in ${l.length} places, for up to ${span(Math.max(...l.map((x) => x.b - x.a)))}`, hint: `The first ones: ${l.slice(0, 6).map((x) => clock(x.a)).join(', ')}.` }))];
}
// s: the loudness ten times a second. Parts that are much quieter or louder than the rest
function uneven(s, total) {
  const B = 5, blocks = []; for (let t = 3; t + B <= total + 2; t += B) { const l = s.filter((x) => x.t >= t && x.t < t + B && x.v > -50); if (l.length > 25) blocks.push({ t, v: l.reduce((n, x) => n + x.v, 0) / l.length }); } if (blocks.length < 4) return [];
  const mid = [...blocks].sort((a, b) => a.v - b.v)[blocks.length >> 1].v, out = []; let run = null;
  for (const b of [...blocks, { t: Infinity, v: mid }]) { const d = b.v - mid, side = Math.abs(d) >= 7 ? Math.sign(d) : 0; if (run && (side !== run.side || b.t - run.to > 0.1)) { out.push(run); run = null; } if (side) { run = run || { side, from: b.t, most: 0 }; run.to = b.t + B; run.most = Math.max(run.most, Math.abs(d)); } }
  return several(out, 4, (x) => ({ key: 'even' + x.from, level: x.most >= 12 ? 'bad' : 'look', at: Math.max(0, x.from - 1), to: Math.min(total, x.to), text: `From ${clock(x.from)} to ${clock(Math.min(total, x.to))} it is much ${x.side < 0 ? 'quieter' : 'louder'} than the rest`, hint: '' }), (l) => ({ key: 'even', level: 'look', at: l[0].from, text: `The volume goes up and down: ${l.length} parts are much quieter or louder than the rest`, hint: `The first ones: ${l.slice(0, 6).map((x) => clock(x.from)).join(', ')}.` }));
}
function sounds({ quiet, loud, peak }, total, tail) {
  const out = []; if (!Number.isFinite(loud) || loud <= -60) return [{ key: 'mute', level: 'bad', at: 0, text: 'Nothing can be heard in this video', hint: '' }];
  for (const [a, b] of quiet) { const len = b - a; if (a < 0.2 && len >= 1) out.push({ key: 'quiet0', level: 'look', at: 0, to: b, text: `The first ${span(len)} are silent`, hint: '' }); else if (b > total - 0.3 && len >= 2.5) out.push({ key: 'quietend', level: 'look', at: a, to: b, text: `The last ${span(len)} are silent`, hint: '' }); else if (a >= 0.2 && b <= total - 0.3 && len >= QUIET) out.push({ key: 'quiet' + r1(a), level: len >= 4 ? 'bad' : 'look', at: a, to: b, text: `There is no sound for ${span(len)}`, hint: '' }); }
  const mid = out.filter((x) => /^quiet\d+\./.test(x.key) || /^quiet[1-9]/.test(x.key)); if (mid.length > 6) { for (const x of mid) out.splice(out.indexOf(x), 1); out.push({ key: 'quiets', level: 'look', at: mid[0].at, text: `There are ${mid.length} silent gaps of ${QUIET} seconds or more`, hint: `The first ones: ${mid.slice(0, 6).map((x) => clock(x.at)).join(', ')}.` }); }
  if (loud < -20) out.push({ key: 'low', level: loud < -26 ? 'bad' : 'look', at: null, text: `The whole video is ${loud < -26 ? 'very ' : ''}quiet (${Math.round(loud)} LUFS)`, hint: 'YouTube and TikTok play most videos at about −14. Viewers would have to turn this one up.' });
  else if (loud > -8.5) out.push({ key: 'high', level: 'look', at: null, text: `The whole video is very loud (${Math.round(loud)} LUFS)`, hint: 'YouTube turns it down to about −14, and what was pressed together then sounds flat.' });
  if (peak > 1.5) out.push({ key: 'crack', level: 'look', at: null, text: 'The loudest places may crackle', hint: `They go ${r1(peak)} dB over what a file can hold.` });
  if (tail) out.push({ key: 'cut', level: 'look', at: Math.max(0, total - 2), to: total, text: 'It stops while there is still sound', hint: 'The last word or the music may be cut off. Listen to the last two seconds.' }); return out;
}
function form(i, file) {
  const out = [], add = (key, level, text, hint = '') => out.push({ key, level, at: null, text, hint }), r = i.w / i.h, tall = r < 0.7, wide = r > 1.6, small = Math.min(i.w, i.h), at = `${i.w} × ${i.h}`;
  if (!tall && !wide && Math.abs(r - 1) > 0.1) add('shape', 'look', `The picture is ${at}: neither upright nor wide`, 'YouTube Shorts and TikTok fill the screen with 9:16 (1080 × 1920), YouTube with 16:9 (1920 × 1080). Anything else gets bars.');
  if (small < 700) add('small', small < 470 ? 'bad' : 'look', `The picture is small (${at})`, 'It looks soft on a phone. 1080 × 1920 or 1920 × 1080 is sharp.');
  if (!wide && i.secs > 180.5) add('long', 'look', `It is ${clock(i.secs)} long: too long for a YouTube Short`, 'Shorts may be up to 3 minutes. YouTube would show it as a normal video with bars beside it.');
  if (i.secs < 3) add('brief', 'look', `It is only ${span(i.secs)} long`);
  if (i.fps < 22) add('jerky', 'look', `It shows only ${Math.round(i.fps)} pictures a second`, 'Movement looks jerky.');
  if (!/\.(mp4|mov|webm)$/i.test(file) || (i.vcodec && !/^(h264|hevc|vp9|av1|vp8)$/.test(i.vcodec))) add('kind', 'bad', `This kind of file may be refused (${path.extname(file).slice(1) || '?'}${i.vcodec ? ', ' + i.vcodec : ''})`, 'MP4 with H.264 is taken everywhere.');
  else if (i.pix && !/^yuvj?420p(10le)?$/.test(i.pix)) add('pix', 'bad', `Many phones cannot show it (${i.pix})`, 'Save it with the pixel format yuv420p.');
  if (i.hdr) add('hdr', 'look', 'It is an HDR video', 'On screens without HDR the colors can look pale or wrong.'); return out;
}

// ---------- the whole check ----------
async function look(file, { script = '', captions = '', signal, step = () => {} } = {}) {
  const t0 = Date.now(), i = await clips.probe(file), st = fs.statSync(file), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ls-check-')); let log = '';
  try {
    step(1, 'Watching the video'); const v = `[0:${i.video}]scale=360:-2,blackdetect=d=0.4:pix_th=0.10:pic_th=0.98,freezedetect=n=-60dB:d=3[v]`, a = i.audio ? `;[0:${i.sound}]silencedetect=n=-45dB:d=1,ebur128=peak=true:metadata=1:framelog=quiet,ametadata=mode=print:key=lavfi.r128.S:file=loud.txt[a]` : '';
    await clips.tool('ffmpeg', ['-hide_banner', '-nostats', '-v', 'info', '-i', file, '-filter_complex', v + a, '-map', '[v]', ...(a ? ['-map', '[a]'] : []), '-progress', 'pipe:1', '-f', 'null', '-'], { cwd: tmp, signal, onErr: (d) => { log += d; }, onTime: (t) => step(1 + (t / i.secs) * 90) });
    let tail = false, loud = []; if (a) {
      step(93, 'Listening to the end'); try { const l = fs.readFileSync(path.join(tmp, 'loud.txt'), 'latin1'); loud = [...l.matchAll(/pts_time:([\d.]+)\s+lavfi\.r128\.S=(-?[\d.]+)/g)].map((m) => ({ t: +m[1], v: +m[2] })); } catch {}
      const from = Math.max(0, i.secs - 20), raw = await clips.tool('ffmpeg', ['-v', 'error', '-ss', from.toFixed(3), '-i', file, '-map', `0:${i.sound}`, '-ac', '1', '-ar', '16000', '-f', 's16le', 'pipe:1'], { binary: true, signal }), pcm = new Int16Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + (raw.length & ~1)));
      tail = cutOff(pcm, 16000);
    }
    const found = read(log, i.secs), list = [...pictures(found, i.secs), ...(i.audio ? [...sounds(found, i.secs, tail), ...uneven(loud, i.secs)] : [{ key: 'mute', level: 'bad', at: 0, text: 'This video has no sound', hint: '' }]), ...compare(cues(captions), script, i.secs), ...form(i, file)];
    const first = { bad: 0, look: 1 }; list.sort((x, y) => first[x.level] - first[y.level] || (x.at ?? 1e9) - (y.at ?? 1e9)); for (const x of list) { if (x.at !== null) x.at = r1(x.at); if (x.to) x.to = r1(x.to); }
    return { at: Date.now(), file: { size: st.size, mtime: st.mtimeMs }, secs: r1(i.secs), w: i.w, h: i.h, loud: Number.isFinite(found.loud) ? r1(found.loud) : null, captions: !!captions, script: !!script, list, took: Math.round((Date.now() - t0) / 1000) };
  } finally { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
}
// Is there still a loud sound in the very last moment? A voice that ended, or music that was faded out, has become quiet by then
function cutOff(pcm, rate) {
  const F = Math.round(rate * 0.03), e = []; for (let i = 0; i + F <= pcm.length; i += F) { let s = 0; for (let k = i; k < i + F; k++) s += pcm[k] * pcm[k]; e.push(Math.sqrt(s / F) / 32768); } if (e.length < 30) return false;
  const loud = e.filter((x) => x > 0.006).sort((a, b) => a - b), mid = loud[Math.floor(loud.length * 0.5)] || 0, end = Math.max(...e.slice(-5)); return mid > 0.006 && end > Math.max(0.008, mid * 0.6);
}

// ---------- one after the other, with the results kept ----------
// d: tell(state, done) film(key) -> { file, name, script, captions }
module.exports = (d) => {
  const line = []; let now = null; const load = () => store.readJSON(store.p('filmchecks.json'), {}), KEY = /^(v:[0-9a-f]{16}|g:[\w .()-]{1,200}\.(?:mp4|webm))$/i;
  const good = (key) => { if (!KEY.test(String(key || ''))) throw new Error('That video is no longer there.'); return String(key); };
  const state = () => ({ now: now && { key: now.key, name: now.name, pct: now.pct, stage: now.stage }, wait: line.map((x) => x.key) }), tell = (r) => { try { d.tell(state(), r); } catch {} };
  const count = (r) => r.list.filter((x) => !(r.okay || []).includes(x.key)).length, bad = (r) => r.list.filter((x) => x.level === 'bad' && !(r.okay || []).includes(x.key)).length;
  // what is known about a video. old: the video is another one now
  function of(key, file) { const r = load()[key]; if (!r) return null; let old = true; try { const s = fs.statSync(file); old = s.size !== r.file.size || Math.abs(s.mtimeMs - r.file.mtime) > 1500; } catch {} return { ...r, old, left: count(r), bad: bad(r) }; }
  async function get(key) { good(key); const f = await d.film(key); return { key, name: f.name, result: of(key, f.file), doing: now?.key === key ? { pct: now.pct, stage: now.stage } : line.some((x) => x.key === key) ? { pct: 0, stage: 'Waiting for its turn' } : null }; }
  async function next() {
    if (now || !line.length) return; const me = now = line.shift(), ac = me.ac, step = (pct, stage) => { const p = Math.min(99, Math.round(pct)); if (p === me.pct && (!stage || stage === me.stage)) return; me.pct = p; if (stage) me.stage = stage; tell(); }; tell(); let r;
    try { const f = await d.film(me.key); me.name = f.name; if (ac.signal.aborted) throw stopped(); const res = await look(f.file, { script: f.script, captions: f.captions, signal: ac.signal, step }), all = load(); all[me.key] = { ...res, name: f.name, okay: (all[me.key]?.okay || []).filter((k) => res.list.some((x) => x.key === k)) }; const keep = Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, KEEP); store.writeJSON(store.p('filmchecks.json'), Object.fromEntries(keep)); r = { ok: true, key: me.key, name: f.name, found: count(all[me.key]), bad: bad(all[me.key]), auto: me.auto }; }
    catch (e) { const s = ac.signal.aborted || e.name === 'AbortError'; r = { ok: false, key: me.key, name: me.name, stopped: s, error: s ? 'Stopped.' : e.message }; }
    now = null; tell(r); me.end(r); next();
  }
  async function check(key, { auto = false } = {}) { good(key); const f = await d.film(key); if (now?.key === key || line.some((x) => x.key === key)) return { started: true, done: Promise.resolve(null) }; const can = await clips.ready(); if (!can.ok) throw new Error(can.why.replace('The clip editor needs', 'The check needs')); let end; const done = new Promise((r) => { end = r; }); line.push({ key, name: f.name, pct: 0, stage: 'Waiting for its turn', ac: new AbortController(), auto, end }); next(); tell(); return { started: true, done }; }
  function stop(key) { if (now && (!key || now.key === key)) { now.ac.abort(); return true; } const i = line.findIndex((x) => x.key === key); if (i >= 0) { const [x] = line.splice(i, 1); x.end({ ok: false, key, stopped: true }); tell(); return true; } return false; }
  async function okay(key, what, on) { good(key); const all = load(), r = all[key]; if (!r || !r.list.some((x) => x.key === what)) throw new Error('This is no longer in the list.'); r.okay = [...new Set([...(r.okay || []).filter((k) => k !== what), ...(on ? [what] : [])])]; store.writeJSON(store.p('filmchecks.json'), all); tell(); return get(key); }
  async function moment(key, at) { good(key); const f = await d.film(key), i = await clips.probe(f.file), b = await clips.still(f.file, Math.max(0, Math.min(i.secs - 0.1, Number(at) || 0)), 360); return b.length ? 'data:image/jpeg;base64,' + b.toString('base64') : ''; }
  return { state, of, get, check, stop, okay, moment };
};
Object.assign(module.exports, { cues, timed, differ, compare, read, pictures, sounds, uneven, form, look, cutOff, split });
