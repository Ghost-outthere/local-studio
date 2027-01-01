// The narrator: turns a text into speech on this PC, with the time of every word so captions can follow it.
// Natural voices come from a model in Ollama that can speak (lfm3-audio); the voices built into Windows always work.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const store = require('./store');
const ollama = require('./ollama');
const own = require('./ownvoice'); // the user's own narrator

const MAX_TEXT = 5000, KEEP = 7 * 86400000;
const dir = () => store.p('narration');
const NATURAL = [['female', 'Natural, woman'], ['male', 'Natural, man'], ['female-british-english', 'Natural, British woman'], ['male-british-english', 'Natural, British man']];
const stopped = () => Object.assign(new Error('Stopped'), { name: 'AbortError' });

// ---- Windows voices, through PowerShell. Several texts go in one call, because starting it is what takes time ----
const WINRT = `$ErrorActionPreference='Stop'
[void][Windows.Media.SpeechSynthesis.SpeechSynthesizer,Windows.Media.SpeechSynthesis,ContentType=WindowsRuntime]
[Console]::OutputEncoding = [Text.Encoding]::UTF8
`;
const LIST = WINRT + `ConvertTo-Json -Compress @([Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices | % { @{ name=$_.DisplayName; lang=$_.Language; sex=$_.Gender.ToString() } })`;
const SPEAK = WINRT + `$j = Get-Content -LiteralPath $env:LS_JOB -Raw -Encoding UTF8 | ConvertFrom-Json
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$as = ([System.WindowsRuntimeSystemExtensions].GetMethods() | ? { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0].MakeGenericMethod([Windows.Media.SpeechSynthesis.SpeechSynthesisStream])
$s = New-Object Windows.Media.SpeechSynthesis.SpeechSynthesizer
$v = [Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices | ? { $_.DisplayName -eq $j.voice } | select -First 1
if ($v) { $s.Voice = $v }
$s.Options.SpeakingRate = $j.rate; $s.Options.IncludeWordBoundaryMetadata = $true
$out = @()
foreach ($t in $j.items) {
  $st = $as.Invoke($null, @($s.SynthesizeTextToStreamAsync($t.text))).GetAwaiter().GetResult()
  $in = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($st); $f = [IO.File]::Create($t.file); $in.CopyTo($f); $f.Close()
  $w = @(); foreach ($tr in $st.TimedMetadataTracks) { foreach ($c in $tr.Cues) { $w += ,@([math]::Round($c.StartTime.TotalSeconds,3), $c.StartPositionInInput) } }
  $out += @{ words = $w }
}
ConvertTo-Json -InputObject @($out) -Depth 5 -Compress`;
function powershell(script, env, signal) {
  return new Promise((resolve, reject) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { env: { ...process.env, ...env }, windowsHide: true, signal });
    let out = '', err = '';
    p.stdout.setEncoding('utf8'); p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (err += d));
    p.on('error', (e) => { if (!signal?.aborted) reject(e); });
    p.on('close', (code) => { if (signal?.aborted) return reject(stopped()); if (code) return reject(new Error('Windows could not speak this: ' + (err.trim().split('\n')[0] || 'code ' + code).slice(0, 200))); try { resolve(JSON.parse(out.trim())); } catch { reject(new Error('Windows could not speak this.')); } });
  });
}

let windows = null; // asked once: the list does not change while the app is open
const speaker = async () => { const able = (await ollama.listModels().catch(() => [])).filter((m) => (m.caps || []).includes('speech') && /^lfm3/i.test(m.name)); return (able.find((m) => /audio/i.test(m.name)) || able[0])?.name || ''; };
async function voices() { // lang: what it speaks, * for a voice of the user, which speaks them all
  const [model, win] = await Promise.all([speaker(), windows || powershell(LIST).then((l) => (windows = [].concat(l))).catch(() => [])]);
  const mine = own.list(), can = mine.length && (await own.engine().catch(() => ({}))).ok;
  return [...(can ? mine.map((v) => ({ id: 'q:' + v.id, name: `${v.name} (your voice)`, lang: '*' })) : []), ...(model ? NATURAL.map(([id, name]) => ({ id: 'n:' + id, name, lang: 'en' })) : []),
    ...win.map((v) => ({ id: 'w:' + v.name, name: `${v.name.replace(/^Microsoft /, '')} (Windows${/^en/i.test(v.lang) ? '' : ', ' + v.lang})`, lang: String(v.lang || '').slice(0, 2).toLowerCase() }))];
}

// ---- pieces of text and sound ----
// “St. Louis”, “Mr. Smith”, “J. R. Jones”, “Aug. 19”, “No. 7”: a dot that is not the end. Without this the narrator stops in the middle of a name
const NAMES = /(?:^|[^\p{L}])(?:Mr|Mrs|Ms|Dr|Prof|Rev|Hon|Gen|Col|Maj|Capt|Lt|Sgt|Cpl|Pvt|Adm|Gov|Sen|Rep|Pres|Sra|Dra|Srta|vs)\.$/u, PLACES = /(?:^|[^\p{L}])(?:St|Ste|Mt|Ft|(?!I\.$)\p{Lu}|(?:\p{Lu}\.)+\p{Lu})\.$/u;
const NUMBERED = /(?:^|[^\p{L}])(?:Nos?|Nr|Vol|Fig|pp?|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec|ca|approx)\.$/iu, INSIDE = /(?:^|[^\p{L}])(?:Jr|Sr|Inc|Co|Corp|Ltd|Bros|Dept|Ave|Blvd|etc|ca|approx|a\.m|p\.m|e\.g|i\.e)\.$/iu;
const BEGINS = /^["“‘'(]*(?:He|She|It|We|You|They|The|An?|In|On|At|But|And|So|Then|When|While|This|That|There|These|Those|His|Her|Its|Our|My|Their|After|Before|By|For|From|With|No|Not|One|If|As|Now|Today|What|Who|How|Why|Every|All|Some)(?![\p{L}’'])/u;
const goesOn = (a, b) => (/^["“‘'(]*\p{Ll}/u.test(b) && (INSIDE.test(a) || NUMBERED.test(a) || /[!?]["”’)]+$/.test(a))) || NAMES.test(a) || (NUMBERED.test(a) && /^[#\d]/.test(b)) || (/(?:^|[^\p{L}])Sr\.$/u.test(a) && /^\p{Lu}/u.test(b) && !BEGINS.test(b)) || (PLACES.test(a) && !BEGINS.test(b));
const over = (a, b) => /[.!?…]["”’)]*$/.test(a) && !(b && goesOn(a, b)); // does the sentence end between these two?
// one sentence at a time, so the time of each is exact and a long text cannot trip a model up
function sentences(text) {
  const out = [], whole = []; let end = 0; text = String(text);
  for (const m of text.matchAll(/[^.!?…\n]+(?:[.!?…]+["”’)]*(?=\s|$)|[.!?…]+(?=\S)[^.!?…\n]*)*[.!?…]*["”’)]*/g)) {
    const s = m[0].trim(), same = whole.length && !text.slice(end, m.index).includes('\n'); end = m.index + m[0].length;
    if (!/[\p{L}\p{N}]/u.test(s)) continue;
    if (same && goesOn(whole.at(-1), s)) whole[whole.length - 1] += ' ' + s; else whole.push(s);
  }
  for (let s of whole) {
    while (s.length > 260) { const c = Math.max(s.lastIndexOf(', ', 240), s.lastIndexOf('; ', 240), s.lastIndexOf(' – ', 240)), k = c > 60 ? c + 1 : s.lastIndexOf(' ', 240); if (k < 1) break; out.push(s.slice(0, k).trim()); s = s.slice(k).trim(); }
    out.push(s);
  }
  return out;
}
// what a voice should not read out: Markdown, stage directions in brackets, emoji
const clean = (t) => String(t || '').replace(/\r/g, '').replace(/^#+\s*/gm, '').replace(/[*_`]+/g, '').replace(/\[[^\]\n]{0,60}\]/g, '').replace(/\p{Extended_Pictographic}|\uFE0F|\u200D/gu, '').replace(/[ \t]+/g, ' ').trim();
function readWav(b) {
  if (b.toString('latin1', 0, 4) !== 'RIFF') throw new Error('The voice sent something that is not sound.');
  let at = 12, rate = 24000, ch = 1;
  while (at + 8 <= b.length) {
    const id = b.toString('latin1', at, at + 4), n = b.readUInt32LE(at + 4);
    if (id === 'fmt ') { ch = b.readUInt16LE(at + 10); rate = b.readUInt32LE(at + 12); if (b.readUInt16LE(at + 22) !== 16) throw new Error('This voice uses a kind of sound the app cannot read.'); }
    if (id === 'data') { const end = Math.min(b.length, at + 8 + n), raw = Uint8Array.prototype.slice.call(b, at + 8, end - ((end - at - 8) % 2)), all = new Int16Array(raw.buffer, raw.byteOffset, raw.length >> 1); return { rate, pcm: ch === 1 ? all : all.filter((_, i) => i % ch === 0) }; } // a stream does not know its length and says 4 GB
    at += 8 + n + (n % 2);
  }
  throw new Error('The voice sent an empty sound.');
}
const loudness = (pcm, F) => { const n = Math.floor(pcm.length / F), e = new Float32Array(n); for (let i = 0; i < n; i++) { let s = 0; for (let k = i * F; k < (i + 1) * F; k++) s += pcm[k] * pcm[k]; e[i] = Math.sqrt(s / F) / 32768; } return e; };
// when each word is said. marks: what Windows reported; without them the words are spread over the time somebody speaks, by length
function timeWords(text, pcm, rate, marks) {
  const toks = [...text.matchAll(/\S+/g)].map((m) => ({ text: m[0], pos: m.index, end: m.index + m[0].length, at: NaN }));
  const F = Math.round(rate * 0.02), e = loudness(pcm, F), top = Math.max(...e, 0.01), on = [...e.keys()].filter((i) => e[i] > top * 0.06), secs = pcm.length / rate, first = (on[0] || 0) * 0.02, last = on.length ? (on.at(-1) + 1) * 0.02 : secs;
  if (marks?.length) for (const t of toks) { const m = marks.find(([, p]) => p >= t.pos && p < t.end); if (m) t.at = m[0]; }
  if (toks.length && Number.isNaN(toks[0].at)) toks[0].at = first;
  const weight = (t) => t.text.replace(/\d/g, '000').length + 1.5; // “1905” takes as long as a long word
  if (!marks?.length && on.length) { const sum = toks.reduce((n, t) => n + weight(t), 0); let w = 0; for (const t of toks) { t.at = on[Math.min(on.length - 1, Math.floor((w / sum) * on.length))] * 0.02; w += weight(t); } }
  for (let i = 1; i < toks.length; i++) {
    if (!Number.isNaN(toks[i].at)) continue;
    let k = i; while (k < toks.length && Number.isNaN(toks[k].at)) k++;
    const from = toks[i - 1].at, to = k < toks.length ? toks[k].at : last, all = toks.slice(i - 1, k).reduce((n, t) => n + weight(t), 0); let w = 0;
    for (let j = i; j < k; j++) { w += weight(toks[j - 1]); toks[j].at = from + ((to - from) * w) / all; }
  }
  return { words: toks.map(({ text: t, at }) => ({ at, text: t })), last };
}
// words put together into captions: a few at a time, never across the end of a sentence
function lines(words, secs, max = 34) {
  const out = []; let cur = null;
  words.forEach((w, i) => {
    const next = words[i + 1]?.at ?? secs;
    if (cur && (cur.text.length + 1 + w.text.length > max || w.at - cur.from > 3.6)) { out.push(cur); cur = null; }
    if (cur) cur.text += ' ' + w.text; else cur = { from: w.at, text: w.text };
    cur.to = w.to ?? next;
    if (over(w.text, words[i + 1]?.text) || w.stop || (/[,;:]$/.test(w.text) && cur.text.length > max * 0.55)) { out.push(cur); cur = null; }
  });
  if (cur) out.push(cur);
  // a last word by itself flashes by: it joins the line before it when they belong together
  for (let i = out.length - 1; i > 0; i--) { const a = out[i - 1], b = out[i]; if (b.to - b.from < 0.5 && b.from - a.to < 0.15 && !over(a.text, b.text) && a.text.length + b.text.length < max * 1.5) { a.text += ' ' + b.text; a.to = b.to; out.splice(i, 1); } }
  return out.map((l) => ({ from: Math.round(l.from * 100) / 100, to: Math.round(Math.min(secs, l.to) * 100) / 100, text: l.text }));
}

// ---- speaking ----
async function natural(list, voice, rate, step, signal) {
  const model = await speaker(); if (!model) throw new Error('The natural voice needs the model lfm3-audio in Ollama. Choose a Windows voice, or download that model on the Models screen.');
  const out = [];
  for (const [i, s] of list.entries()) { step(i / list.length); out.push({ ...readWav(await ollama.speak({ model, input: s, voice }, signal)) }); }
  return faster(out, rate, signal);
}
async function faster(out, rate, signal) { // or slower, at the same pitch
  if (Math.abs(rate - 1) < 0.02) return out;
  const { tool } = require('./clips'), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ls-voice-'));
  try {
    for (const p of out) { const f = path.join(tmp, 'a.wav'); fs.writeFileSync(f, require('./clips').wav(p.pcm, p.rate)); const b = await tool('ffmpeg', ['-v', 'error', '-i', f, '-af', `atempo=${rate}`, '-f', 's16le', 'pipe:1'], { binary: true, signal }); p.pcm = new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + (b.length & ~1))); }
  } finally { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
  return out;
}
// the user's own voice. loaded: it is open already, for all scenes of a video
async function cloned(list, id, rate, step, signal, loaded) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ls-voice-')), items = list.map((text, i) => ({ text, file: path.join(tmp, i + '.wav') }));
  try { const go = (s) => s.say(items, step); await (loaded?.id === id ? go(loaded) : own.during(id, { signal }, go)); return await faster(items.map((it) => readWav(fs.readFileSync(it.file))), rate, signal); } finally { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
}
// several texts in a row with one voice. The user's own is loaded once for all of them; the others need nothing
const during = (voice, o, fn) => (String(voice).startsWith('q:') ? own.during(String(voice).slice(2), o, fn) : fn(null));
async function builtin(list, voice, rate, step, signal) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ls-voice-'));
  try {
    const job = path.join(tmp, 'job.json'), items = list.map((text, i) => ({ text, file: path.join(tmp, i + '.wav') }));
    fs.writeFileSync(job, JSON.stringify({ voice, rate, items }));
    const got = [].concat(await powershell(SPEAK, { LS_JOB: job }, signal));
    return items.map((it, i) => ({ ...readWav(fs.readFileSync(it.file)), marks: [].concat(got[i]?.words || []).length ? got[i].words : null }));
  } finally { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
}
// text -> a sound file with the time of every word. The answer names it by a number, never by a path.
async function speak({ text, voice, rate }, { signal, step = () => {}, loaded } = {}) {
  text = clean(text).slice(0, MAX_TEXT); const list = sentences(text);
  if (!list.length) throw new Error('Write what the narrator should say first.');
  rate = Math.max(0.7, Math.min(1.5, Number(rate) || 1));
  const all = await voices(), v = all.find((x) => x.id === voice) || (voice ? null : all[0]); if (!all.length) throw new Error('No voice was found on this PC.');
  if (!v) throw new Error(String(voice).startsWith('n:') ? 'The natural voice is not available right now, because Ollama does not answer or its voice model was removed. Try again, or choose a Windows voice.' : String(voice).startsWith('q:') ? 'Your own voice is not available right now: it was deleted, or its program (Qwen3-TTS) was not found. Look under “Your voices”, or choose another one.' : 'The voice you chose is no longer on this PC. Choose another one.'); // never another voice without saying so
  const parts = await (v.id.startsWith('n:') ? natural : v.id.startsWith('q:') ? cloned : builtin)(list, v.id.slice(2), rate, step, signal, loaded), sr = parts[0].rate, gap = 0.22 / Math.sqrt(rate);
  const words = [], sound = []; let at = 0;
  parts.forEach((p, i) => {
    const t = timeWords(list[i], p.pcm, sr, p.marks), a = Math.max(0, Math.round((t.words[0].at - 0.05) * sr)), b = Math.min(p.pcm.length, Math.round((t.last + 0.08) * sr)); // without the silence a voice puts around a sentence
    t.words.forEach((w, k) => words.push({ at: at + Math.max(0, w.at - a / sr), text: w.text, ...(k === t.words.length - 1 ? { to: at + (b - a) / sr, stop: true } : {}) }));
    sound.push(p.pcm.subarray(a, b)); at += (b - a) / sr;
    if (i < parts.length - 1) { const quiet = new Int16Array(Math.round(gap * sr)); sound.push(quiet); at += quiet.length / sr; }
  });
  const pcm = new Int16Array(sound.reduce((n, x) => n + x.length, 0)); let k = 0; for (const x of sound) { pcm.set(x, k); k += x.length; }
  // every voice comes out equally loud
  const e = loudness(pcm, Math.round(sr * 0.05)).filter((x) => x > 0.005).sort(), mid = e[Math.floor(e.length * 0.6)] || 0.1; let peak = 1; for (const x of pcm) if (Math.abs(x) > peak) peak = Math.abs(x);
  const gain = Math.min(0.12 / mid, 30000 / peak, 8); for (let i = 0; i < pcm.length; i++) pcm[i] = Math.round(pcm[i] * gain);
  const id = crypto.randomUUID(), secs = Math.round((pcm.length / sr) * 100) / 100;
  fs.mkdirSync(dir(), { recursive: true });
  fs.writeFileSync(path.join(dir(), id + '.wav'), require('./clips').wav(pcm, sr));
  const info = { id, secs, text, voice: v.id, name: v.name, rate, words: words.map((w) => ({ ...w, at: Math.round(w.at * 1000) / 1000 })) };
  fs.writeFileSync(path.join(dir(), id + '.json'), JSON.stringify(info));
  return info;
}
function get(id) {
  id = String(id || ''); if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error('That voice is no longer there. Make it again.');
  const file = path.join(dir(), id + '.wav'), info = store.readJSON(path.join(dir(), id + '.json'), null);
  if (!info || !fs.existsSync(file)) throw new Error('That voice is no longer there. Make it again.');
  return { ...info, file };
}
// voices nobody used for a week
function tidy(used = []) {
  let names = []; try { names = fs.readdirSync(dir()); } catch {}
  for (const n of names) { const f = path.join(dir(), n); try { if (!used.includes(n.slice(0, 36)) && Date.now() - fs.statSync(f).mtimeMs > KEEP) fs.unlinkSync(f); } catch {} }
}
module.exports = { during, voices, speak, get, tidy, lines, sentences, clean, timeWords, readWav };
