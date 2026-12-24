// Where the speaker is. Faces are found by the face finder that is built into Windows; each person is followed through a shot,
// and who is talking is worked out from how much a mouth moves while there is sound. The answer is where an upright cut should
// sit at every moment. Nothing is downloaded, and no picture leaves the PC.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const RATE = 8, SIDE = 640, CHUNK = 24, LONGEST = 15 * 60;
const stopped = () => Object.assign(new Error('Stopped'), { name: 'AbortError' });
const even = (n) => Math.max(2, Math.round(n / 2) * 2);
const mid = (l) => { const s = [...l].sort((a, b) => a - b); return s.length ? s[s.length >> 1] : 0; };

// ---- finding faces: small grey pictures in one file go in, one list of boxes per picture comes out ----
const FIND = `$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[void][Windows.Media.FaceAnalysis.FaceDetector,Windows.Media.FaceAnalysis,ContentType=WindowsRuntime]
[void][Windows.Graphics.Imaging.SoftwareBitmap,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
if (-not [Windows.Media.FaceAnalysis.FaceDetector]::IsSupported) { throw 'not supported' }
$as = ([System.WindowsRuntimeSystemExtensions].GetMethods() | ? { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
$j = Get-Content -LiteralPath $env:LS_JOB -Raw -Encoding UTF8 | ConvertFrom-Json
$det = $as.MakeGenericMethod([Windows.Media.FaceAnalysis.FaceDetector]).Invoke($null, @([Windows.Media.FaceAnalysis.FaceDetector]::CreateAsync())).GetAwaiter().GetResult()
$list = $as.MakeGenericMethod([System.Collections.Generic.IList[Windows.Media.FaceAnalysis.DetectedFace]])
$in = [IO.File]::OpenRead($j.file); $size = $j.w * $j.h; $buf = New-Object byte[] $size; $o = New-Object Text.StringBuilder; [void]$o.Append('['); $n = 0
while ($true) {
  $got = 0; while ($got -lt $size) { $k = $in.Read($buf, $got, $size - $got); if ($k -le 0) { break }; $got += $k }
  if ($got -lt $size) { break }
  $bmp = [Windows.Graphics.Imaging.SoftwareBitmap]::CreateCopyFromBuffer([System.Runtime.InteropServices.WindowsRuntime.WindowsRuntimeBufferExtensions]::AsBuffer($buf), [Windows.Graphics.Imaging.BitmapPixelFormat]::Gray8, $j.w, $j.h)
  $r = $list.Invoke($null, @($det.DetectFacesAsync($bmp))).GetAwaiter().GetResult()
  if ($n++) { [void]$o.Append(',') }; [void]$o.Append('['); $m = 0
  foreach ($f in $r) { $b = $f.FaceBox; if ($m++) { [void]$o.Append(',') }; [void]$o.Append("[$($b.X),$($b.Y),$($b.Width),$($b.Height)]") }
  [void]$o.Append(']'); $bmp.Dispose()
}
$in.Close(); [void]$o.Append(']'); [Console]::Out.Write($o.ToString())`;
function detect(file, w, h, signal) {
  return new Promise((resolve, reject) => {
    const job = file + '.json'; fs.writeFileSync(job, JSON.stringify({ file, w, h }));
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', FIND], { env: { ...process.env, LS_JOB: job }, windowsHide: true, signal });
    let out = '';
    p.stdout.setEncoding('utf8'); p.stdout.on('data', (d) => (out += d)); p.stderr.resume();
    const no = () => reject(new Error('The face finder of Windows did not work on this PC.'));
    p.on('error', () => { if (!signal?.aborted) no(); });
    p.on('close', (code) => { if (signal?.aborted) return reject(stopped()); if (code) return no(); try { resolve(JSON.parse(out)); } catch { no(); } });
  });
}

// How much a mouth moved since the picture before. The head is lined up first by its upper half, so nodding or walking does not
// count as talking. b is [x, y, width, height] in points; the answer is a share of the contrast in the face
function mouth(prev, cur, W, H, b) {
  const [x, y, w, h] = b, at = (x0, y0, x1, y1, nx, ny) => { const l = []; for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) l.push([Math.round(x + w * (x0 + ((x1 - x0) * (i + 0.5)) / nx)), Math.round(y + h * (y0 + ((y1 - y0) * (j + 0.5)) / ny))]); return l; };
  const R = Math.max(2, Math.min(8, Math.round(w * 0.08))), inside = ([px, py]) => px >= R && py >= R && px < W - R && py < H - R;
  const upper = at(0.2, 0.12, 0.8, 0.52, 14, 10).filter(inside), lower = at(0.28, 0.62, 0.72, 0.92, 18, 12).filter(inside);
  if (upper.length < 60 || lower.length < 80) return 0;
  const off = (l, dx, dy) => { let s = 0; for (const [px, py] of l) s += Math.abs(cur[py * W + px] - prev[(py + dy) * W + px + dx]); return s / l.length; };
  let best = [Infinity, 0, 0]; for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) { const s = off(upper, dx, dy) + (Math.abs(dx) + Math.abs(dy)) * 0.01; if (s < best[0]) best = [s, dx, dy]; }
  const v = upper.concat(lower).map(([px, py]) => cur[py * W + px]), m = v.reduce((a, c) => a + c, 0) / v.length, dev = Math.sqrt(v.reduce((a, c) => a + (c - m) ** 2, 0) / v.length) || 1;
  return Math.max(0, off(lower, best[1], best[2]) - off(upper, best[1], best[2])) / Math.max(8, dev);
}

// ---- one piece of video: when the shots change, where the faces are, when there is sound ----
const cutsOf = (text) => {
  const all = [...String(text).matchAll(/pts_time:([\d.]+)[\s\S]*?scene_score=([\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]), out = [];
  all.forEach(([t, s], i) => {
    if (!i || s < 0.1) return;
    const near = mid(all.slice(Math.max(1, i - 12), i + 13).filter((x, k, l) => x[0] !== t).map((x) => x[1]));
    if ((s >= 0.4 || s >= 6 * (near + 0.004)) && t - (out.at(-1) ?? -1) > 0.2) out.push(t);
  });
  return out;
};
async function scan(p, step, signal) {
  const { tool, skip, placed } = require('./clips'), secs = p.to - p.from, k = Math.min(1, SIDE / Math.max(p.w, p.h)), W = even(p.w * k), H = even(p.h * k);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ls-face-')), ac = new AbortController(), end = () => ac.abort(); signal?.addEventListener('abort', end, { once: true });
  const read = (from, len, ...rest) => tool('ffmpeg', ['-v', 'error', '-y', ...skip(from), '-t', len.toFixed(3), '-i', p.path, ...rest], { cwd: tmp, signal: ac.signal });
  try {
    const cuts = read(p.from, secs, '-map', `0:${p.video}`, '-vf', "scale=320:-2,select='gte(scene,0)',metadata=print:file=-", '-f', 'null', '-').then(cutsOf);
    const sound = !p.audio ? Promise.resolve(null) : tool('ffmpeg', ['-v', 'error', ...skip(p.from), '-t', secs.toFixed(3), '-i', p.path, '-map', `0:${p.sound}`, '-af', placed(8000, secs), '-ac', '1', '-f', 's16le', 'pipe:1'], { binary: true, signal: ac.signal });
    const n = Math.max(1, Math.ceil((secs - 0.5) / CHUNK)), frames = []; let next = 0, done = 0;
    const some = async () => {
      while (next < n) {
        const c = next++, from = c * CHUNK, len = Math.min(CHUNK + 1 / RATE, secs - from), file = path.join(tmp, c + '.gray');
        await read(p.from + from, len, '-map', `0:${p.video}`, '-vf', `fps=${RATE}:start_time=0,scale=${W}:${H},setsar=1,format=gray`, '-f', 'rawvideo', file);
        const boxes = await detect(file, W, H, ac.signal), pic = fs.readFileSync(file), one = W * H; fs.rmSync(file, { force: true });
        // the first picture of the next piece is read here too, so that every mouth has a picture before it
        boxes.forEach((l, i) => { const t = from + i / RATE; if (t >= secs || (i >= CHUNK * RATE && c < n - 1)) return; const cur = pic.subarray(i * one, (i + 1) * one), prev = i && pic.subarray((i - 1) * one, i * one); frames.push({ t, f: l.map((b) => [b[0] / W, b[1] / W, b[2] / W, b[3] / W, prev ? mouth(prev, cur, W, H, b) : 0]) }); });
        step?.((++done / n) * 100);
      }
    };
    const [cut, pcm] = await Promise.all([cuts, sound, ...Array.from({ length: Math.min(3, n) }, some)]);
    frames.sort((a, b) => a.t - b.t);
    return { secs, frames, cuts: cut.filter((t) => t > 0.05 && t < secs - 0.05), loud: pcm ? heard(new Int16Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + (pcm.length & ~1))), secs) : null };
  } catch (e) { ac.abort(); throw signal?.aborted ? stopped() : e; }
  finally { signal?.removeEventListener('abort', end); fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }); }
}
// is there a voice, or at least sound, at each step
function heard(pcm, secs, rate = 8000) {
  const F = rate / RATE, e = Array.from({ length: Math.ceil(secs * RATE) }, (_, i) => { let s = 0; const a = Math.round(i * F), b = Math.min(pcm.length, a + F); for (let k = a; k < b; k++) s += pcm[k] * pcm[k]; return b > a ? Math.sqrt(s / (b - a)) / 32768 : 0; });
  const s = [...e].sort((a, b) => a - b), gate = Math.max(0.006, Math.min((s[Math.floor(s.length * 0.1)] || 0) * 2.5, (s[Math.floor(s.length * 0.9)] || 0) * 0.5));
  return e.map((x) => x > gate);
}

// ---- from boxes to people. Everything is measured in widths of the picture ----
const cx = (b) => b[0] + b[2] / 2, cy = (b) => b[1] + b[3] / 2;
function people(frames) {
  const all = [];
  for (const fr of frames) {
    const pairs = [], used = new Set(), had = new Set();
    fr.f.forEach((b, i) => all.forEach((p, j) => { const l = p.at(-1), gap = fr.t - l.t, cost = Math.hypot(cx(b) - cx(l.b), cy(b) - cy(l.b)) / Math.max(b[2], l.b[2]) + Math.abs(Math.log(b[2] / l.b[2])); if (gap < 3 && cost < 0.7 + Math.min(0.8, gap * 0.8)) pairs.push([cost, i, j]); }));
    for (const [, i, j] of pairs.sort((a, b) => a[0] - b[0])) if (!used.has(i) && !had.has(j)) { used.add(i); had.add(j); all[j].push({ t: fr.t, b: fr.f[i] }); }
    fr.f.forEach((b, i) => { if (!used.has(i)) all.push([{ t: fr.t, b }]); });
  }
  // somebody who looked away for a while is still the same person when a face comes back in the same place
  const where = (p) => [0, 1, 2, 3].map((k) => mid(p.map((x) => x.b[k])));
  all.sort((a, b) => a[0].t - b[0].t);
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) { const a = where(all[i].slice(-8)), b = where(all[j].slice(0, 8)); if (all[j][0].t > all[i].at(-1).t && Math.hypot(cx(a) - cx(b), cy(a) - cy(b)) < Math.max(a[2], b[2]) * 0.8 && Math.abs(Math.log(a[2] / b[2])) < 0.5) { all[i].push(...all[j]); all.splice(j--, 1); } }
  const list = all.map((p) => ({ p, size: mid(p.map((x) => x.b[2])) })), most = Math.max(0, ...list.map((x) => x.p.length)), big = Math.max(0, ...list.filter((x) => x.p.length >= most * 0.25).map((x) => x.size));
  // what is seen only for a moment, or is tiny next to the others, is a mistake or somebody in the crowd
  return list.filter((x) => x.p.length >= Math.max(2, Math.min(6, frames.length * 0.15)) && x.p.length >= most * 0.08 && x.size >= big * 0.45).sort((a, b) => b.p.length * b.size - a.p.length * a.size).slice(0, 6).map((x) => x.p);
}
// one person's place and mouth at every step of the shot, also where the face was not seen
function steady(p, times) {
  let k = 0;
  return times.map((t) => {
    while (k < p.length - 1 && p[k + 1].t <= t + 1e-6) k++;
    const a = p[k], b = p[k + 1], here = Math.abs(a.t - t) < 0.5 / RATE;
    if (here || !b || t < a.t) return { b: a.b, a: here ? a.b[4] : 0, away: here ? 0 : Math.abs(t - a.t) };
    const f = (t - a.t) / (b.t - a.t);
    return { b: a.b.map((v, i) => v + (b.b[i] - v) * f), a: 0, away: Math.min(t - a.t, b.t - t) };
  });
}
const smooth = (l, s) => { const n = Math.ceil(s * 2.5), w = Array.from({ length: 2 * n + 1 }, (_, i) => Math.exp(-((i - n) ** 2) / (2 * s * s))); return l.map((_, i) => { let a = 0, b = 0; for (let k = -n; k <= n; k++) { const v = l[Math.max(0, Math.min(l.length - 1, i + k))]; a += v * w[k + n]; b += w[k + n]; } return a / b; }); };

// who is shown at every step: the one whose mouth moves while there is sound. Going to somebody else has a price, so a short
// “yes” from the other side does not pull the picture over, but a question of three seconds does
const SWITCH = 3, GLANCE = 2 * RATE;
function speaker(tracks, loud) {
  const n = tracks[0].length, many = tracks.length; if (many === 1) return new Array(n).fill(0);
  const act = tracks.map((tr) => smooth(tr.map((x) => x.a), 3)), floor = Math.max(0.01, mid(act.flat()) * 0.6), big = Math.max(...tracks.map((tr) => mid(tr.map((x) => x.b[2])))), voice = smooth(Array.from({ length: n }, (_, i) => (!loud || loud[i] ? 1 : 0)), 2);
  const gain = (j, i) => { if (tracks[j][i].away > 1.2) return -0.6; const sum = act.reduce((s, a, q) => s + (tracks[q][i].away > 1.2 ? 0 : (a[i] + floor) ** 2), 0); return ((act[j][i] + floor) ** 2 / sum) * voice[i] + 0.12 * (tracks[j][i].b[2] / big); }; // squared: twice the movement is clear enough
  let best = tracks.map((_, j) => gain(j, 0)); const back = [];
  for (let i = 1; i < n; i++) { const top = best.indexOf(Math.max(...best)), from = [], now = tracks.map((_, j) => { const go = best[top] - SWITCH > best[j]; from[j] = go ? top : j; return (go ? best[top] - SWITCH : best[j]) + gain(j, i); }); back.push(from); best = now; }
  const out = new Array(n); let j = best.indexOf(Math.max(...best)); for (let i = n - 1; i >= 0; i--) { out[i] = j; if (i) j = back[i - 1][j]; }
  // away and back within two seconds only makes people dizzy
  for (let i = 1, e; i < n; i = e) { e = i; while (e < n && out[e] === out[i]) e++; if (out[i] !== out[i - 1] && e < n && e - i < GLANCE && out[e] === out[i - 1]) out.fill(out[e], i, e); }
  // nobody speaks in a pause: the picture goes over when the next one begins, not when the last one stops
  for (let i = 1; i < n; i++) if (out[i] !== out[i - 1]) { let k = i; while (k < n - 2 && voice[k + 1] < 0.35 && out[k + 1] === out[i]) k++; for (let q = i; q < k; q++) out[q] = out[i - 1]; i = Math.max(i, k); }
  return out;
}

// ---- the camera: it stays still while the face stays near the middle, and glides after it when it goes further ----
function camera(want, room) {
  const c = smooth(want, 3); let at = mid(c.slice(0, RATE));
  const lazy = c.map((x) => (at = Math.max(x - room, Math.min(x + room, at))));
  return smooth(lazy, 2.5);
}
// a line through the points that is nowhere further off than allowed
function fewer(pts, off) {
  if (pts.length < 3) return pts;
  const [a, b] = [pts[0], pts.at(-1)]; let far = 0, at = 0;
  for (let i = 1; i < pts.length - 1; i++) { const d = Math.abs(pts[i][1] - (a[1] + ((b[1] - a[1]) * (pts[i][0] - a[0])) / (b[0] - a[0]))); if (d > far) { far = d; at = i; } }
  return far <= off ? [a, b] : [...fewer(pts.slice(0, at + 1), off).slice(0, -1), ...fewer(pts.slice(at), off)];
}
// moves: [from, to, place at the beginning, place at the end]; a place is 0 (left or top) to 1, as with “Part to keep”
function follow(seen, { w, h }, [W, H], rest = 0.5) {
  const wide = w / h > W / H, share = wide ? (W / H) / (w / h) : (w / h) / (W / H), long = wide ? 1 : h / w, win = share * long; if (share > 0.985) return null;
  const place = (left) => Math.max(0, Math.min(1, left / (long - win))), anchor = wide ? 0.5 : 0.42, mids = (b) => (wide ? cx(b) : cy(b)), parts = [], bounds = [0, ...seen.cuts, seen.secs]; let faces = 0, last = null; const known = new Set();
  for (let s = 0; s < bounds.length - 1; s++) {
    const [a, b] = [bounds[s], bounds[s + 1]], frames = seen.frames.filter((f) => f.t >= a - 0.01 && f.t < b - 0.01), who = frames.length ? people(frames) : [];
    if (!who.length) { parts.push({ a, b, pts: [[a, rest], [b, rest]] }); last = null; continue; }
    const times = frames.map((f) => f.t), tracks = who.map((p) => steady(p, times)), loud = seen.loud && times.map((t) => seen.loud[Math.min(seen.loud.length - 1, Math.round(t * RATE))]); faces += b - a; who.forEach((_, i) => known.add(i));
    const edge = (x, i) => [Math.min(...tracks.map((tr) => (wide ? tr[i].b[0] : tr[i].b[1]))), Math.max(...tracks.map((tr) => (wide ? tr[i].b[0] + tr[i].b[2] : tr[i].b[1] + tr[i].b[3])))][x];
    const spread = times.map((_, i) => edge(1, i) - edge(0, i)).sort((x, y) => x - y)[Math.floor(times.length * 0.9)], all = tracks.length > 1 && spread < win * 0.84; // everybody fits: nobody is left out
    const turn = all ? times.map(() => 0) : speaker(tracks, loud), room = win * 0.1;
    for (let i = 0; i < times.length;) {
      let e = i; while (e < times.length && turn[e] === turn[i]) e++;
      const one = times.slice(i, e).map((_, k) => (all ? (edge(0, i + k) + edge(1, i + k)) / 2 : mids(tracks[turn[i]][i + k].b))), from = i ? times[i] - 0.5 / RATE : a, to = e < times.length ? times[e] - 0.5 / RATE : b;
      let cam = camera(one.map((x) => Math.max(0, Math.min(long - win, x - win * anchor))), room);
      if (last !== null && !i && Math.abs(cam[0] - last) < room * 1.5) { const d = last - cam[0]; cam = cam.map((x, k) => x + d * Math.max(0, 1 - k / (2 * RATE))); } // hardly another place: a flash, or the same view again
      const pts = cam.map((x, k) => [times[i + k], place(x)]); pts[0][0] = from; pts.push([to, pts.at(-1)[1]]); parts.push({ a: from, b: to, pts: pts.filter((q, k, l) => !k || q[0] > l[k - 1][0] + 1e-6) }); last = cam.at(-1); i = e;
    }
  }
  let off = 0.0015, moves; const most = Math.max(24, Math.min(400, Math.round(seen.secs * 2)));
  do { moves = []; for (const p of parts) { const l = fewer(p.pts, off); for (let i = 1; i < l.length; i++) { const m = [l[i - 1][0], l[i][0], l[i - 1][1], l[i][1]], q = moves.at(-1), still = Math.abs(m[2] - m[3]) < 0.0015; if (still) m[2] = m[3] = (m[2] + m[3]) / 2; if (q && still && q[2] === q[3] && Math.abs(q[2] - m[2]) < 0.002) q[1] = m[1]; else moves.push(m); } } off *= 1.6; } while (moves.length > most && off < 0.2);
  const r = (v) => Math.round(v * 10000) / 10000;
  return { secs: r(seen.secs), faces: r(faces / seen.secs), people: known.size, cuts: seen.cuts.length, moves: moves.map(([a, b, p, q]) => [Math.round(a * 1000) / 1000, Math.round(b * 1000) / 1000, r(p), r(q)]) };
}

// the same as a formula that ffmpeg works out for every picture. A jump comes with the picture of the new shot, not one before or after it.
// It asks “before or after the middle?” again and again, because ffmpeg refuses a plain sum of more than about 60 moves
function formula(moves, fps) {
  const n = (v) => String(Math.round(v * 100000) / 100000), at = (t) => n((Math.round(t * fps + 1e-4) - 0.5) / fps);
  const one = ([a, b, p, q]) => (p === q || b - a < 1e-6 ? n(p) : `${n(p)}+${n((q - p) / (b - a))}*(t-${n(a)})`);
  const some = (i, k) => { if (k - i === 1) return one(moves[i]); const m = (i + k) >> 1; return `if(lt(t,${at(moves[m][0])}),${some(i, m)},${some(m, k)})`; };
  return some(0, moves.length);
}
// where the cut sits at a moment, for the preview
const placeAt = (moves, t) => { const m = moves.find((x) => t < x[1]) || moves.at(-1); return m[1] - m[0] < 1e-6 ? m[2] : m[2] + (m[3] - m[2]) * Math.max(0, Math.min(1, (t - m[0]) / (m[1] - m[0]))); };

// ---- asked for by the clip editor. What was worked out is remembered while the app is open ----
const kept = new Map();
const keyOf = (p, size) => { const s = fs.statSync(p.path); return [p.path, s.size, Math.round(s.mtimeMs), p.from.toFixed(2), p.to.toFixed(2), size.join('x'), p.pos ?? ''].join('|'); };
// p: a checked part of clips.js (path, from, to and what probe() found); size: the shape that is made
async function track(p, size, step, signal) {
  if (p.to - p.from > LONGEST + 0.5) throw new Error('Following the speaker works for pieces of up to 15 minutes. Choose a shorter piece first.');
  const key = keyOf(p, size); if (kept.has(key)) return kept.get(key);
  const seen = await scan(p, step, signal), r = follow(seen, p, size, p.pos === undefined ? 0.5 : Math.max(0, Math.min(1, Number(p.pos)))) || { secs: p.to - p.from, faces: 0, people: 0, cuts: 0, moves: [], none: true };
  if (kept.size > 60) kept.clear();
  kept.set(key, r); return r;
}
module.exports = { track, scan, follow, people, speaker, camera, fewer, formula, placeAt, mouth, cutsOf, heard, detect, LONGEST, RATE };
