// The clip editor's work: cut, join, reshape, caption and add music with ffmpeg on this PC. The finished clip lands in the
// Gallery; the videos it was made from are only read. It runs on the processor, so the graphics card stays free.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const store = require('./store');
const gallery = require('./gallery');

const VIDEO = /\.(mp4|mov|webm|mkv|m4v|avi)$/i, SOUND = /\.(mp3|wav|m4a|aac|flac|ogg|opus|wma)$/i;
const SHAPES = { tall: [1080, 1920], square: [1080, 1080], wide: [1920, 1080] };
const MAX_PARTS = 30, MAX_HEAR = 5 * 60, MAX_LINES = 400;
const even = (n) => Math.max(2, Math.round(n / 2) * 2);
const num = (v, lo, hi, def) => { const n = Number(v); return v === '' || v === null || v === undefined || !Number.isFinite(n) ? def : Math.max(lo, Math.min(hi, n)); };

// one run of ffmpeg or ffprobe; onTime hears how many seconds are done
// where to begin reading. Not from the beginning: jumping to it can lose sound that comes before the first picture
const skip = (from) => (from > 0.0005 ? ['-ss', from.toFixed(3)] : []);
// the sound at its true times: where a recording has none, or begins later, there is silence. Otherwise all that follows would come too early
const placed = (rate, secs) => `aresample=${rate}:async=1:first_pts=0${secs ? `,atrim=end=${secs.toFixed(3)}` : ''}`;
function tool(cmd, args, { signal, cwd, onTime, onErr, binary } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd, windowsHide: true, signal }), out = [];
    let err = '';
    p.stdout.on('data', (d) => { if (!onTime) return out.push(d); const m = [...String(d).matchAll(/out_time_us=(\d+)/g)].pop(); if (m) onTime(Number(m[1]) / 1e6); });
    p.stderr.on('data', (d) => { err = (err + d).slice(-4000); onErr?.(String(d)); });
    p.on('error', (e) => { if (!signal?.aborted) reject(e.code === 'ENOENT' ? new Error('The clip editor needs ffmpeg, a free video program. Run "winget install Gyan.FFmpeg" in PowerShell, then restart A. I. Studio.') : e); }); // when stopped, wait for it to have really ended
    p.on('close', (code) => {
      if (signal?.aborted) return reject(Object.assign(new Error('Stopped'), { name: 'AbortError' }));
      if (code === 0) return resolve(binary ? Buffer.concat(out) : Buffer.concat(out).toString('utf8'));
      const lines = err.trim().split('\n').filter((l) => l.trim());
      reject(new Error('ffmpeg could not do this: ' + (lines.filter((l) => /error|invalid|no such|unable|not found|failed/i.test(l)).pop() || lines.pop() || 'it stopped with code ' + code).replace(/^\[[^\]]*\]\s*/, '').slice(0, 300)));
    });
  });
}
let found = null;
async function ready() { if (!found) { try { await tool('ffmpeg', ['-version']); await tool('ffprobe', ['-version']); found = { ok: true }; } catch (e) { return { ok: false, why: e.message }; } } return found; }

const probes = new Map(); // file, size and time -> what is in it
async function probe(file) {
  const st = fs.statSync(file), key = `${file}|${st.size}|${st.mtimeMs}`;
  if (probes.has(key)) return probes.get(key);
  let j; try { j = JSON.parse(await tool('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file])); }
  catch (e) { if (/needs ffmpeg/.test(e.message)) throw e; throw new Error(`“${path.basename(file)}” could not be read as a video.`); }
  const v = (j.streams || []).find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic), a = (j.streams || []).find((s) => s.codec_type === 'audio');
  if (!v) throw new Error(`“${path.basename(file)}” has no picture in it.`);
  const rate = (s) => { const [x, y] = String(s || '').split('/').map(Number); return x && y ? x / y : 0; };
  const turn = Math.abs(Number(v.side_data_list?.find((s) => s.rotation !== undefined)?.rotation ?? v.tags?.rotate ?? 0)) % 180 === 90;
  const par = rate(String(v.sample_aspect_ratio || '1:1').replace(':', '/')) || 1, w = Math.round(v.width * par);
  const r = { par, secs: Number(j.format?.duration) || Number(v.duration) || 0, w: turn ? v.height : w, h: turn ? w : v.height, fps: rate(v.avg_frame_rate) || rate(v.r_frame_rate) || 30, audio: !!a, video: v.index, sound: a?.index, hdr: /^(arib-std-b67|smpte2084)$/.test(v.color_transfer || ''), vcodec: v.codec_name || '', pix: v.pix_fmt || '' };
  if (!(r.secs > 0)) throw new Error(`“${path.basename(file)}” does not say how long it is, so it cannot be cut.`);
  if (probes.size > 200) probes.clear();
  probes.set(key, r);
  return r;
}

// ---- captions: drawn by libass, so they are set out like subtitles ----
const stamp = (s) => { const c = Math.max(0, Math.round(s * 100)); return `${Math.floor(c / 360000)}:${String(Math.floor(c / 6000) % 60).padStart(2, '0')}:${String(Math.floor(c / 100) % 60).padStart(2, '0')}.${String(c % 100).padStart(2, '0')}`; };
const assText = (t) => String(t).replace(/\\/g, '\\\u2060').replace(/\{/g, '\\{').replace(/\}/g, '\\}').replace(/\r?\n/g, '\\N');
// two captions that overlap for a moment are set above each other, and the later one stays up there: so one ends where the next begins
const apart = (lines) => { const l = [...lines].sort((a, b) => a.from - b.from); return l.map((x, i) => { const n = l[i + 1]; return n && n.from > x.from && x.to > n.from && x.to - n.from < 0.4 ? { ...x, to: n.from } : x; }); };
// low: where the lowest line ends, as a share of the height (on a covered strip)
function ass(lines, W, H, { look = 'outline', place = 'bottom', size = 'm', low } = {}) {
  const px = Math.round(Math.min(W, H) * ({ s: 0.05, m: 0.066, l: 0.088 }[size] || 0.066)), edge = Math.max(2, Math.round(px * 0.09));
  const colour = look === 'yellow' ? '&H0000D7FF' : '&H00FFFFFF', box = look === 'box';
  const up = Math.round(H * (place === 'top' ? 0.08 : H > W ? 0.16 : 0.07)); // on an upright video the app's own buttons cover the lowest part
  return `[Script Info]\nScriptType: v4.00+\nPlayResX: ${W}\nPlayResY: ${H}\nWrapStyle: 0\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n`
    + `Style: S,Segoe UI,${px},${colour},${colour},${box ? '&H50000000' : '&H00000000'},&H50000000,-1,0,0,0,100,100,0,0,${box ? 3 : 1},${box ? Math.round(px * 0.22) : edge},0,${low ? 2 : { top: 8, middle: 5 }[place] || 2},${Math.round(W * 0.07)},${Math.round(W * 0.07)},${low ? Math.round(H * (1 - low) + px * 0.35) : place === 'middle' ? 0 : up},1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n`
    + apart(lines).map((l) => `Dialogue: 0,${stamp(l.from)},${stamp(l.to)},S,,0,0,0,,${assText(l.text)}`).join('\n') + '\n';
}

// ---- the plan: what ffmpeg is asked for. parts carry their source path, range and what probe() found ----
// a picture that moves a little: closer, back, sideways, upwards. It is drawn at twice the size, so it glides instead of trembling
const MOVES = ['in', 'right', 'out', 'up'];
function glide(move, n) {
  const f = `min(1,on/${Math.max(1, n - 1)})`, z = { in: `1+0.12*${f}`, out: `1.12-0.12*${f}` }[move] || '1.12';
  return `zoompan=z='${z}':x='(iw-iw/zoom)*${move === 'right' ? f : '0.5'}':y='(ih-ih/zoom)*${move === 'up' ? `(1-${f})` : '0.5'}':d=${n}`;
}
function plan(parts, spec = {}) {
  let size = SHAPES[spec.shape];
  if (!size) { const k = Math.min(1, 1920 / Math.max(parts[0].w, parts[0].h)); size = [even(parts[0].w * k), even(parts[0].h * k)]; }
  const [W, H] = size, blur = spec.fit === 'blur';
  let fps = Math.min(60, Math.max(...parts.map((p) => p.fps || 30)));
  while (fps < 23) fps *= 2; // a 16-a-second clip plays the same at 32, and every site takes that
  fps = [24, 25, 30, 50, 60].find((f) => Math.abs(f - fps) / f < 0.02) || Math.round(fps * 1000) / 1000;
  const inputs = [], graph = [], lines = [], sound = num(spec.sound, 0, 200, 100) / 100;
  let at = 0;
  parts.forEach((p, i) => {
    const len = p.len || p.to - p.from, pos = p.moves?.length ? `clip(${require('./faces').formula(p.moves, fps)},0,1)` : num(p.pos, 0, 1, 0.5);
    if (p.still) {
      inputs.push('-i', p.path);
      graph.push(`[${i}:v]scale=${W * 2}:${H * 2}:force_original_aspect_ratio=increase:flags=lanczos,crop=${W * 2}:${H * 2},setsar=1,${glide(p.move || MOVES[i % MOVES.length], Math.ceil(len * fps))}:s=${W}x${H}:fps=${fps},trim=0:${len.toFixed(3)},setpts=PTS-STARTPTS,setsar=1,format=yuv420p[v${i}]`, `anullsrc=r=48000:cl=stereo,aformat=sample_fmts=fltp,atrim=0:${len.toFixed(3)}[s${i}]`);
      at += len; return;
    }
    // a part that must last longer than it is plays slower, and what is still missing is its last picture
    const slow = p.len ? Math.min(1.7, Math.max(1, p.len / (p.to - p.from))) : 1, hold = p.len ? `tpad=stop_mode=clone:stop_duration=${len.toFixed(3)},trim=0:${len.toFixed(3)},setpts=PTS-STARTPTS,` : `trim=end=${len.toFixed(3)},`;
    inputs.push(...skip(p.from), '-t', (p.to - p.from).toFixed(3), '-i', p.path);
    const hdr = p.hdr ? 'zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable,zscale=t=bt709:m=bt709:r=tv,' : '';
    const square = p.par && Math.abs(p.par - 1) > 0.01 ? `scale=${even(p.w)}:${even(p.h)},setsar=1,` : ''; // points that are not square, as on DVDs
    const start = `[${i}:${p.video}]${slow === 1 ? '' : `setpts=${slow.toFixed(4)}*PTS,`}${hdr}fps=${fps}:start_time=0,${square}${hold}`, end = `,setsar=1,format=yuv420p[v${i}]`;
    const fill = `scale=${W}:${H}:force_original_aspect_ratio=increase:flags=lanczos,crop=${W}:${H}:'(iw-${W})*${pos}':'(ih-${H})*${pos}'`;
    const whole = `scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=lanczos:force_divisible_by=2`;
    if (blur) graph.push(`${start}split[a${i}][b${i}]`, `[a${i}]${fill},scale=${even(W / 8)}:${even(H / 8)},gblur=sigma=6,scale=${W}:${H},eq=brightness=-0.08[c${i}]`, `[b${i}]${whole}[d${i}]`, `[c${i}][d${i}]overlay=(W-w)/2:(H-h)/2${end}`);
    else graph.push(`${start}${fill}${end}`);
    graph.push(p.audio && sound > 0 ? `[${i}:${p.sound}]${placed(48000)},aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${sound},apad,atrim=0:${len.toFixed(3)}[s${i}]` : `anullsrc=r=48000:cl=stereo,aformat=sample_fmts=fltp,atrim=0:${len.toFixed(3)}[s${i}]`);
    // captions are kept with the part they belong to, so cutting or moving a part takes them along
    for (const c of p.caps || []) { const a = Math.max(c.from, p.from), b = Math.min(c.to, p.to); if (b - a > 0.05 && String(c.text || '').trim()) lines.push({ from: at + a - p.from, to: at + b - p.from, text: String(c.text).trim() }); }
    at += len;
  });
  graph.push(`${parts.map((p, i) => `[v${i}][s${i}]`).join('')}concat=n=${parts.length}:v=1:a=1[v][s]`);
  let v = 'v', s = 's';
  // voices over the whole clip. One that ends later than the clip keeps the last picture up until it is done
  const voices = (spec.voices || []).map((x) => ({ ...x, at: num(x.at, 0, 36000, 0) })), done = Math.max(0, ...voices.map((x) => x.at + x.secs + 0.3)), extra = voices.length && done > at + 0.05 ? done - at : 0;
  if (extra) { graph.push(`[v]tpad=stop_mode=clone:stop_duration=${extra.toFixed(3)}[vh]`, `[s]apad,atrim=0:${(at + extra).toFixed(3)}[sh]`); v = 'vh'; s = 'sh'; at += extra; }
  for (const l of spec.lines || []) if (l.to - l.from > 0.05 && String(l.text || '').trim()) lines.push({ from: l.from, to: Math.min(at, l.to), text: String(l.text).trim() });
  if (spec.cover) { const cell = Math.max(12, Math.min(W, H) * 0.05), y = even(H * spec.cover.from), n = Math.max(16, Math.min(H - y, even(H * (spec.cover.to - spec.cover.from)))); graph.push(`[${v}]split[w0][w1]`, `[w1]crop=${W}:${n}:0:${y},scale=${Math.max(8, even(W / cell))}:${Math.max(4, even(n / cell))}:flags=area,scale=${W}:${n}:flags=bicubic,eq=brightness=-0.16,setsar=1,format=yuv420p[w2]`, `[w0][w2]overlay=0:${y},format=yuv420p[w3]`); v = 'w3'; } // old captions in the picture, out of focus (made tiny and large again: gblur gets the colors of so low a strip wrong)
  if (lines.length) { graph.push(`[${v}]ass=captions.ass[vc]`); v = 'vc'; }
  if (spec.music?.path) {
    const vol = num(spec.music.volume, 0, 200, 40) / 100, skip = num(spec.music.from, 0, 36000, 0);
    inputs.push('-stream_loop', '-1', ...(skip ? ['-ss', String(skip)] : []), '-i', spec.music.path);
    graph.push(`[${parts.length}:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${vol},atrim=0:${at.toFixed(3)},asetpts=PTS-STARTPTS,afade=t=out:st=${Math.max(0, at - 1.5).toFixed(3)}:d=1.5[m]`, `[${s}][m]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95[sm]`);
    s = 'sm';
  }
  if (voices.length) {
    const from = parts.length + (spec.music?.path ? 1 : 0), vol = num(spec.voiceVolume, 0, 200, 100) / 100;
    voices.forEach((x, i) => { inputs.push('-i', x.path); graph.push(`[${from + i}:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${vol},adelay=${Math.round(x.at * 1000)}:all=1[n${i}]`); });
    // while somebody speaks, everything else steps back
    graph.push(`${voices.map((x, i) => `[n${i}]`).join('')}${voices.length > 1 ? `amix=inputs=${voices.length}:duration=longest:normalize=0,` : ''}apad,atrim=0:${at.toFixed(3)},asplit=2[na][nb]`,
      `[${s}][nb]sidechaincompress=threshold=0.02:ratio=9:attack=60:release=500[low]`, '[low][na]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95[sn]');
    s = 'sn';
  }
  return { W, H, fps, total: at, lines, captions: lines.length ? ass(lines, W, H, spec.caps) : '',
    args: [...inputs, '-filter_complex', graph.join(';'), '-map', `[${v}]`, '-map', `[${s}]`, '-t', at.toFixed(3), '-c:v', 'libx264', '-preset', spec.fine ? 'medium' : 'veryfast', '-crf', spec.fine ? '14' : '20', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-movflags', '+faststart', '-map_metadata', '-1'] };
}

// what was asked for, checked: every part exists and its range lies inside the video
async function check(spec) {
  const asked = Array.isArray(spec?.parts) ? spec.parts : [];
  if (!asked.length) throw new Error('Add a video first.');
  if (asked.length > MAX_PARTS) throw new Error(`At most ${MAX_PARTS} pieces can be joined at once.`);
  const parts = [];
  for (const p of asked) {
    const file = source(p), i = await probe(file), from = num(p.from, 0, i.secs, 0), to = num(p.to, 0, i.secs, i.secs);
    if (to - from < 0.1) throw new Error(`The piece of “${p.name || path.basename(file)}” is too short.`);
    parts.push({ ...i, path: file, from, to, pos: p.pos, follow: !!p.follow, caps: (Array.isArray(p.caps) ? p.caps : []).slice(0, MAX_LINES).map((c) => ({ from: num(c.from, 0, i.secs, 0), to: num(c.to, 0, i.secs, 0), text: String(c.text || '').slice(0, 300) })) });
  }
  let music = null; if (spec.music?.song) spec = { ...spec, music: { ...spec.music, path: require('./music').get(spec.music.song).file } }; // one made here
  if (spec.music?.path) { if (!SOUND.test(spec.music.path) || !fs.existsSync(spec.music.path)) throw new Error('That music file is no longer there. Choose it again.'); music = { path: spec.music.path, volume: spec.music.volume, from: spec.music.from }; }
  let said = {};
  if (spec.voice?.id) {
    const say = require('./say'), v = say.get(spec.voice.id), at = num(spec.voice.at, 0, 3600, 0);
    said = { voices: [{ path: v.file, secs: v.secs, at }], voiceVolume: spec.voice.volume, lines: spec.voice.captions === false ? [] : say.lines(v.words, v.secs, spec.shape === 'tall' ? 28 : 38).map((l) => ({ ...l, from: l.from + at, to: l.to + at })) };
  }
  return { parts, spec: { shape: spec.shape, fit: spec.fit, caps: spec.caps || {}, sound: spec.sound, music, ...said } };
}
// a part names a video in the Gallery, or a file on this PC
function source(p) {
  if (p?.file) { const n = gallery.plain(p.file); if (gallery.KIND(n) !== 'video') throw new Error('That is not a video.'); const f = path.join(gallery.dir(), n); if (!fs.existsSync(f)) throw new Error('That video is no longer in the Gallery.'); return f; }
  const f = path.resolve(String(p?.path || ''));
  if (!VIDEO.test(f) || !fs.existsSync(f)) throw new Error('That video is no longer there. Choose it again.');
  return f;
}

// ---- one job at a time ----
let job = null, last = null, tell = () => {};
const init = (o) => { tell = o.tell || tell; };
const state = () => ({ busy: !!job, kind: job?.kind || '', pct: job?.pct || 0, stage: job?.stage || '', last });
const stop = () => { if (!job) return false; job.ac.abort(); return true; };
const BUSY = { hear: 'The app is still writing captions.', moments: 'The app is still looking for the best moments.', follow: 'The app is still looking for the speaker.', batch: 'The app is still making your clips.', speak: 'The narrator is still speaking.', write: 'A model is still writing the text.' };
const free = () => { if (job) throw new Error((BUSY[job.kind] || 'A clip is being made already.') + ' Let it finish, or press Stop.'); };
async function work(kind, stage, fn) {
  free();
  const me = (job = { kind, stage, pct: 0, ac: new AbortController() });
  let told = 0;
  const step = (pct, st) => { me.pct = Math.max(me.pct, Math.min(99, Math.round(pct))); if (st) me.stage = st; if (Date.now() - told > 250) { told = Date.now(); tell({ busy: true, kind, pct: me.pct, stage: me.stage }); } };
  tell({ busy: true, kind, pct: 0, stage });
  try { return await fn(step, me.ac.signal); } finally { job = null; if (['speak', 'write'].includes(kind)) tell({ busy: false, kind, pct: 0 }); }
}

// a long plan does not fit on a command line: then ffmpeg reads it from a file. The option for that has two names, the new one since ffmpeg 7
async function asFile(args, tmp) {
  const i = args.indexOf('-filter_complex'); if (i < 0 || args[i + 1].length < 9000) return args;
  fs.writeFileSync(path.join(tmp, 'plan.txt'), args[i + 1]);
  const v = String(await tool('ffmpeg', ['-version'])).match(/version n?(\d+)\./), old = v && Number(v[1]) < 7;
  return [...args.slice(0, i), old ? '-filter_complex_script' : '-/filter_complex', 'plan.txt', ...args.slice(i + 2)];
}
// run a plan; the finished video lands in the Gallery's folder
async function render(pl, { signal, onTime } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ls-clip-')), file = crypto.randomUUID() + '.mp4', dest = path.join(gallery.dir(), file);
  try {
    if (pl.captions) fs.writeFileSync(path.join(tmp, 'captions.ass'), pl.captions);
    await tool('ffmpeg', ['-v', 'error', '-y', ...(await asFile(pl.args, tmp)), ...(onTime ? ['-progress', 'pipe:1', '-nostats'] : []), 'clip.mp4'], { cwd: tmp, signal, onTime });
    fs.mkdirSync(gallery.dir(), { recursive: true });
    fs.copyFileSync(path.join(tmp, 'clip.mp4'), dest + '.part'); fs.renameSync(dest + '.part', dest);
    return file;
  } finally { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
}
// the answer is not waited for: the screen follows along and the result is announced
function announce(kind, done) {
  last = null;
  done.then((r) => { last = { ok: true, kind, ...r }; }, (e) => { last = { ok: false, kind, stopped: e.name === 'AbortError', error: e.name === 'AbortError' ? 'Stopped.' : e.message, ...(e.made ? { made: e.made } : {}) }; }).then(() => tell({ busy: false, kind, pct: last.ok ? 100 : 0, result: last }));
}
function background(kind, stage, fn) { free(); const done = work(kind, stage, fn); announce(kind, done); return { started: true, done }; }
async function make(spec) {
  const c = await check(spec), first = plan(c.parts, c.spec), name = String(spec.name || '').trim().slice(0, 200);
  free();
  const done = work('make', 'Making the clip', async (step, signal) => {
    const f = await aim(c.parts, c.spec, (x) => step(x * 0.3, 'Looking for the speaker'), signal), pl = f.asked ? plan(c.parts, c.spec) : first, share = f.asked ? 0.3 : 0;
    const file = await render(pl, { signal, onTime: (s) => step((share + (s / pl.total) * (1 - share)) * 100, 'Making the clip') });
    gallery.note(file, { prompt: name || 'Edited clip', w: pl.W, h: pl.H, secs: Math.round(pl.total * 10) / 10, op: 'clip', label: 'Clip editor' });
    return { file, w: pl.W, h: pl.H, secs: Math.round(pl.total * 10) / 10, name: name || 'Edited clip', note: f.note };
  });
  announce('make', done);
  return { started: true, secs: first.total, w: first.W, h: first.H, done };
}
// the pieces that follow the speaker get their path. Where that is not possible the cut stays where it is, and that is said
async function aim(parts, spec, onPct, signal) {
  const list = spec.fit === 'blur' || !SHAPES[spec.shape] ? [] : parts.filter((p) => p.follow); let note = '', none = 0;
  for (const [k, p] of list.entries()) {
    try { const r = await require('./faces').track(p, SHAPES[spec.shape], (x) => onPct?.(((k + x / 100) / list.length) * 100), signal); p.moves = r.moves; if (!r.none && !r.faces) none++; }
    catch (e) { if (signal?.aborted) throw e; note = e.message + ' The cut stays in one place.'; }
  }
  return { asked: list.length > 0, note: note || (none ? (none === list.length ? 'No face was found, so the cut stays in one place.' : 'In some pieces no face was found, so there the cut stays in one place.') : '') };
}
// where the speaker is in one piece, for the preview
async function follow(p, shape) {
  if (!SHAPES[shape]) throw new Error('Choose Upright, Square or Wide first.');
  const { parts: [part] } = await check({ parts: [p] });
  return work('follow', 'Looking for the speaker', async (step, signal) => { const r = await require('./faces').track(part, SHAPES[shape], (x) => step(x), signal); return { from: part.from, to: part.to, shape, moves: r.moves, faces: r.faces, people: r.people, none: !!r.none }; }).finally(() => tell({ busy: false, kind: 'follow', pct: 0 }));
}

// ---- stills ----
const still = (file, at, width, signal) => tool('ffmpeg', ['-v', 'error', '-ss', Math.max(0, at).toFixed(3), '-i', file, '-frames:v', '1', '-vf', `scale=${width}:-2`, '-q:v', '5', '-f', 'mjpeg', 'pipe:1'], { binary: true, signal });
async function strip(p, count = 12) {
  const file = source(p), i = await probe(file), n = num(count, 2, 24, 12), out = new Array(n).fill('');
  let next = 0;
  await Promise.all(Array.from({ length: 4 }, async () => { while (next < n) { const k = next++; try { const b = await still(file, Math.min(i.secs - 0.05, ((k + 0.5) * i.secs) / n), 120); if (b.length) out[k] = 'data:image/jpeg;base64,' + b.toString('base64'); } catch {} } }));
  return out;
}
// the picture a video in the Gallery shows before it is opened
async function poster(file, width = 240) {
  const n = gallery.plain(file), src = source({ file: n }), out = path.join(store.p('thumbs'), `${width}-${n}.jpg`);
  try { if (fs.statSync(out).mtimeMs >= fs.statSync(src).mtimeMs) return fs.readFileSync(out); } catch {}
  const i = await probe(src), b = await still(src, Math.min(1, i.secs / 3), width);
  if (!b.length) return null;
  fs.mkdirSync(store.p('thumbs'), { recursive: true }); fs.writeFileSync(out, b);
  return b;
}
// the very last picture of a video, for a clip that goes on from there
async function lastFrame(file, dest) {
  const i = await probe(file);
  // -update keeps overwriting, so what remains is the last one, whatever the exact length
  await tool('ffmpeg', ['-v', 'error', '-y', '-ss', Math.max(0, i.secs - 1).toFixed(3), '-i', file, '-map', `0:${i.video}`, '-update', '1', '-q:v', '1', dest]);
  if (!fs.existsSync(dest)) throw new Error('The last picture of that video could not be read.');
  return i;
}

// a clip and the part that was made to follow it, as one new file. The follower starts with the picture the first one ended on, so that is left out.
const MAX_LONG = 120;
async function canGoOn(file) {
  const r = await ready(); if (!r.ok) throw new Error(r.why);
  const src = source({ file }), i = await probe(src);
  if (i.secs > MAX_LONG) throw new Error('Only clips of up to 2 minutes can be continued. Cut it shorter in the Clip editor first.');
  return { ...i, src };
}
async function goOn(file, added, signal) {
  const a = await probe(source({ file })), src = source({ file: added }), b = await probe(src);
  const pl = plan([{ ...a, path: source({ file }), from: 0, to: a.secs }, { ...b, path: src, from: Math.min(1 / b.fps, b.secs / 2), to: b.secs }], { fine: true });
  const out = await render(pl, { signal });
  return { file: out, width: pl.W, height: pl.H, secs: Math.round(pl.total * 10) / 10 };
}
// the picture a clip ends on, small, to show what comes next starts from
async function ending(file) { const src = source({ file }), i = await probe(src); for (const back of [0.05, 0.2, 0.6]) { const b = await still(src, i.secs - back, 480).catch(() => null); if (b?.length) return b; } return null; }

// ---- captions from what is said ----
// where somebody speaks, in pieces short enough for one line. Long stretches are cut at their quietest moment.
// how loud it is every 0.03 seconds, and from where on somebody speaks
function loudness(pcm, rate = 16000) {
  const F = Math.round(rate * 0.03), n = Math.floor(pcm.length / F), e = new Float32Array(n);
  for (let i = 0; i < n; i++) { let s = 0; for (let k = i * F; k < (i + 1) * F; k++) s += pcm[k] * pcm[k]; e[i] = Math.sqrt(s / F) / 32768; }
  const sorted = Float32Array.from(e).sort(), floor = sorted[Math.floor(n * 0.1)] || 0;
  return { e, gate: Math.max(0.006, Math.min(floor * 2.5, (sorted[Math.floor(n * 0.9)] || 0) * 0.5)) };
}
// A passage without a pause is heard in one go, so no word is cut in half. Its text then becomes captions of a readable length: cut between words,
// best where a sentence ends, at the time the voice has got to by then (counted over what is loud, so pauses do not matter), at the quietest place near it
function captions(text, from, to, { e, gate }, longest = 4.2) {
  const bits = (text.match(/\S+\s*/gu) || []).flatMap((w) => (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u.test(w) ? [...w] : [w])), len = to - from;
  if (len <= longest + 0.6 || bits.length < 2) return [{ from, to, text }];
  const x = Math.max(0, Math.round(from / 0.03)), y = Math.min(e.length, Math.round(to / 0.03)), said = [0]; for (let i = x; i < y; i++) said.push(said.at(-1) + (e[i] > gate ? 1 : 0.05));
  const sum = [0]; for (const b of bits) sum.push(sum.at(-1) + b.trim().length + 1); // letters up to each word
  let i = 0; const at = sum.map((s) => { const w = (s / sum.at(-1)) * said.at(-1); while (i < said.length - 1 && said[i] < w) i++; return (x + i) * 0.03; }); at[0] = from; at[bits.length] = to;
  const go = (a, b, begin) => {
    const parts = Math.ceil((to - begin - 0.6) / longest); if (parts < 2 || b - a < 2) return [{ from: begin, to, text: bits.slice(a, b).join('').trim() }];
    const want = begin + (to - begin) / parts; let k = 0, low = Infinity;
    for (let j = a + 1; j < b; j++) { const w = bits[j - 1].trim(), off = Math.abs(at[j] - want) - (/[.!?…。！？]["”’»)]*$/u.test(w) ? 1.4 : /[,;:，、；：–—]["”’»)]*$/u.test(w) ? 0.7 : 0); if (at[j] - begin <= longest + 0.6 && off < low) { low = off; k = j; } }
    if (!k) k = a + 1;
    let cut = Math.round(at[k] / 0.03), q = Infinity; const mid = cut; for (let j = Math.max(1, mid - 9, Math.ceil((begin + 0.5) / 0.03)); j <= Math.min(e.length - 2, mid + 9, Math.floor((to - 0.5) / 0.03)); j++) { const v = e[j - 1] + e[j] + e[j + 1] + Math.abs(j - mid) * 0.0004; if (v < q) { q = v; cut = j; } }
    const t = Math.max(begin + 0.3, Math.min(to - 0.3, cut * 0.03 + 0.015)); return [{ from: begin, to: t, text: bits.slice(a, k).join('').trim() }, ...go(k, b, t)];
  };
  return go(0, bits.length, from);
}
// Lines of speech with their times. What lasts longer than `longest` is cut where the voice takes a breath; without one it stays whole up to `most`
function spans(pcm, rate = 16000, longest = 4.2, most = longest) {
  const { e, gate } = loudness(pcm, rate), n = e.length;
  const out = [], gap = 11; // about a third of a second of quiet ends a line
  let a = -1, quiet = 0;
  for (let i = 0; i <= n; i++) {
    if (i < n && e[i] > gate) { if (a < 0) a = i; quiet = 0; continue; }
    if (a >= 0 && (++quiet >= gap || i === n)) { out.push([a, i - quiet + 1]); a = -1; quiet = 0; }
  }
  const breath = (x, y) => { let best = null, low = 0.12, a = -1; for (let i = x + 25; i < y - 24; i++) { if (e[i] <= gate) { if (a < 0) a = i; continue; } if (a >= 0) { const l = (i - a) * 0.03, v = l - Math.abs((a + i - x - y) / (y - x)) * 0.05; if (l > 0.11 && v > low - 0.05) { low = v + 0.05; best = [a, i]; } a = -1; } } return best; };
  const cut = ([x, y]) => {
    const len = (y - x) * 0.03; if (len <= longest) return [[x, y]];
    const b = breath(x, y); if (b) return [...cut([x, b[0]]), ...cut([b[1], y])];
    if (len <= most) return [[x, y]];
    const parts = Math.ceil(len / (longest * 0.85)), want = x + (y - x) / parts, r = 20;
    let best = Math.round(want), low = Infinity;
    for (let i = Math.max(x + 10, Math.round(want) - r); i < Math.min(y - 10, want + r); i++) { const q = e[i - 1] + e[i] + (e[i + 1] || 0); if (q < low) { low = q; best = i; } }
    return [[x, best], ...cut([best, y])];
  };
  // a single word is hard to make out by itself, and a poor caption: it goes with the line next to it
  const list = out.filter(([x, y]) => (y - x) * 0.03 >= 0.2).flatMap(cut), near = (p, q) => p && q && (q[0] - p[1]) * 0.03 < 0.9 && (q[1] - p[0]) * 0.03 <= longest + 0.6;
  for (let i = 0; i < list.length; i++) {
    if ((list[i][1] - list[i][0]) * 0.03 >= 1.2) continue;
    if (near(list[i], list[i + 1])) list.splice(i, 2, [list[i][0], list[i + 1][1]]);
    else if (near(list[i - 1], list[i])) list.splice(i - 1, 2, [list[i - 1][0], list[i][1]]);
    else continue;
    i = Math.max(-1, i - 2);
  }
  return list.map(([x, y]) => ({ from: Math.max(0, x * 0.03 - 0.06), to: Math.min(pcm.length / rate, y * 0.03 + 0.12) }));
}
const wav = (pcm, rate = 16000) => { const b = Buffer.alloc(44 + pcm.length * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + pcm.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(pcm.length * 2, 40); Buffer.from(pcm.buffer, pcm.byteOffset, pcm.length * 2).copy(b, 44); return b; };
const { spoken } = require('./voice');
async function hear(p, listen) {
  const file = source(p), i = await probe(file), from = num(p.from, 0, i.secs, 0), to = num(p.to, 0, i.secs, i.secs);
  if (!i.audio) throw new Error('This video has no sound.');
  if (to - from > MAX_HEAR + 0.5) throw new Error('Captions can be written for up to 5 minutes at a time. Choose a shorter piece first.');
  return work('hear', 'Listening', (step, signal) => written(file, i, from, to, listen, step, signal)).finally(() => tell({ busy: false, kind: 'hear', pct: 0 }));
}
// what is said between two moments, in lines with their times
async function written(file, i, from, to, listen, step, signal) {
  const raw = await tool('ffmpeg', ['-v', 'error', ...skip(from), '-t', (to - from).toFixed(3), '-i', file, '-map', `0:${i.sound}`, '-af', placed(16000, to - from), '-ac', '1', '-f', 's16le', 'pipe:1'], { binary: true, signal });
  const pcm = new Int16Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + (raw.length & ~1))), list = spans(pcm, 16000, 4.2, 10), out = [], loud = loudness(pcm), r2 = (s) => Math.round((from + s) * 100) / 100;
  let failed = null;
  for (const [k, s] of list.entries()) {
    if (signal.aborted) throw Object.assign(new Error('Stopped'), { name: 'AbortError' });
    step((k / list.length) * 100, `Writing line ${k + 1} of ${list.length}`);
    // a little silence on both sides: very short sounds are otherwise refused
    const cut = pcm.subarray(Math.round(s.from * 16000), Math.round(s.to * 16000)), room = new Int16Array(cut.length + 9600); room.set(cut, 4800);
    try { const t = spoken(await listen(wav(room).toString('base64'), signal)); if (t) out.push(...captions(t, s.from, list[k + 1] ? Math.min(s.to, list[k + 1].from) : s.to, loud).map((c) => ({ from: r2(c.from), to: r2(c.to), text: c.text }))); } catch (e) { if (signal.aborted) throw e; failed = e; if (!out.length && k >= 2) throw e; }
  }
  if (!out.length && failed) throw failed;
  return out;
}

// A recording without a picture, written down as one text. A model understands half a minute at a time best, so the pieces between
// the pauses are put together until they are about that long; long silences are left out
const APART = 6400; // samples of quiet between two pieces: 0.4 s
function bundles(pcm, most = 26, rate = 16000) {
  const out = []; let now = [], secs = 0; const close = () => { if (now.length) out.push(now); now = []; secs = 0; };
  for (const s of spans(pcm, rate, most - 4, most)) { const l = s.to - s.from; if (now.length && secs + l + APART / rate > most) close(); now.push(s); secs += l + APART / rate; }
  close(); return out;
}
async function words(file, listen, { signal, step = () => {} } = {}) {
  let raw; try { raw = await tool('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:a:0', '-ac', '1', '-ar', '16000', '-f', 's16le', 'pipe:1'], { binary: true, signal }); } catch (e) { throw signal?.aborted || !/needs ffmpeg/.test(e.message) ? e : new Error(e.message.replace('The clip editor needs', 'Writing out a voice note needs')); }
  const pcm = new Int16Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + (raw.length & ~1))), out = []; let peak = 0; for (const v of pcm) { const a = v < 0 ? -v : v; if (a > peak) peak = a; }
  let list = bundles(pcm); if (!list.length && peak > 600) for (let t = 0; t < pcm.length / 16000; t += 26) list.push([{ from: t, to: Math.min(pcm.length / 16000, t + 26) }]); // a noisy place without any pause
  for (const [k, l] of list.entries()) {
    if (signal?.aborted) throw Object.assign(new Error('Stopped'), { name: 'AbortError' }); step((k / list.length) * 100);
    const cuts = l.map((s) => pcm.subarray(Math.round(s.from * 16000), Math.round(s.to * 16000))), room = new Int16Array(cuts.reduce((n, c) => n + c.length + APART, 9600)); let at = 4800; for (const c of cuts) { room.set(c, at); at += c.length + APART; }
    const t = spoken(await listen(wav(room).toString('base64'), signal)); if (t) out.push(t);
  }
  return out.join(' ');
}

module.exports = { words, bundles, skip, placed, aim, follow, written, captions, loudness, apart, work, background, tool, wav, render, MOVES, VIDEO, SOUND, SHAPES, ready, probe, plan, check, source, make, hear, spans, spoken, strip, poster, lastFrame, canGoOn, goOn, ending, still, state, stop, init, ass };
