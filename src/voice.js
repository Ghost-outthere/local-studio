// Speech-to-text. Two engines: Windows offline recognizer, or any audio-capable Ollama model.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const store = require('./store');
const ollama = require('./ollama');

const PS = `
Add-Type -AssemblyName System.Speech
$e = New-Object System.Speech.Recognition.SpeechRecognitionEngine
$e.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))
$e.SetInputToWaveFile($env:LS_WAV)
$parts = @()
$n = 0
while ($n -lt 40) { $n++; $r = $e.Recognize([TimeSpan]::FromSeconds(3)); if ($null -eq $r) { break }; if ($parts.Count -gt 0 -and $parts[-1] -eq $r.Text) { break }; $parts += $r.Text }
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Write-Output ($parts -join ' ')
`;

const stopped = () => Object.assign(new Error('Stopped'), { name: 'AbortError' });
function windowsEngine(wavPath, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(stopped());
    const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PS], { env: { ...process.env, LS_WAV: wavPath }, windowsHide: true });
    let out = '', err = '';
    ps.stdout.on('data', (d) => (out += d));
    ps.stderr.on('data', (d) => (err += d));
    const t = setTimeout(() => { ps.kill(); reject(new Error('Speech recognition timed out')); }, 90000);
    const off = () => { clearTimeout(t); ps.kill(); reject(stopped()); }; signal?.addEventListener('abort', off, { once: true });
    ps.on('close', () => { clearTimeout(t); signal?.removeEventListener('abort', off); err.trim() && !out.trim() ? reject(new Error(err.trim().split('\n')[0])) : resolve(out.trim()); });
    ps.on('error', (e) => { clearTimeout(t); reject(e); });
  });
}

// How long an answer may get: nobody says more in the time the sound lasts. A model that starts to repeat itself would go on for
// minutes otherwise. With another context size than the question before or after it, Ollama would load the whole model again
const most = (secs) => Math.ceil(60 + secs * 15);
async function modelEngine(model, b64, { secs = 60, signal, ctx } = {}) {
  let text = ''; const thinks = (await ollama.modelInfo(model).catch(() => null))?.thinking; // one that thinks about what it hears can go on for minutes and then has nothing to say
  const seat = ollama.seat(model); // its turn beside Colibri comes first: the time limit is for the listening
  try {
    await seat.wait({ signal });
    for await (const part of ollama.chat({
      model, stream: true, ...(thinks ? { think: false } : {}), options: { temperature: 0, num_predict: most(secs), num_ctx: ctx || store.getSettings().numCtx || 8192 }, keep_alive: store.getSettings().keepAlive || '10m',
      messages: [{ role: 'user', content: 'Transcribe this audio verbatim. Output only the spoken words, with normal punctuation and no commentary.', images: [b64] }],
    }, AbortSignal.any([signal, AbortSignal.timeout(420000)].filter(Boolean)), { seat })) text += part.message?.content || '';
  } finally { seat.rest(); }
  return text.trim().replace(/^["“]|["”]$/g, '');
}

// A model given music, noise or one short word may answer about the audio instead of writing it down. That is not what was
// said. Only sentences about the audio itself are left out: “I can't believe it” is something people say.
const ABOUT = /\b(the|this|any|an|your|no|provided|attached) ((provided|attached|clear|discernible|audible|intelligible|spoken|actual) )*(audio|speech|recording|sound file|words|dialogue)\b|\btranscri(be|bing|pt|ption)\b/i;
const START = /^(there (is|are|was|were)( no|n['’]t)|(i['’]m|i am)( sorry| unable| ready|,)|sorry|unfortunately|i (can['’]?t|cannot|could(n['’]t| not)|do(n['’]t| not)|need|would need)|(please|could you|can you)( please)? (provide|share|upload|send|attach|give)|(sure|okay|ok|certainly|of course)\b.*(provide|share|upload|send|attach)|as an ai|(the|this) (provided )?(audio|recording|sound)( clip| file)? (is|contains|appears|seems|does|has|only))/i;
// “and i fell asleep when i woke up”: in English the single i is a capital one. In Italian, Polish or Danish it is a word of its own
const ENGLISH = /\b(the|and|you|your|that|this|they|them|then|there|had|when|with|what|were|are|because|would|could|never|from|she|how|who|which|about|it|of|not)\b/gi;
const bigI = (s) => {
  if (!/(^|[\s“"(])i(?=[\s'’,.?!]|$)/.test(s)) return s;
  const sure = !/[^\x00-\x7f‘’“”–—…]/.test(s) && new Set((s.match(ENGLISH) || []).map((w) => w.toLowerCase())).size + (/\bi (am|was|think|know|want|will|would|could|never|just|got|said|went|love|need|feel|saw|thought|remember|really|still)\b/.test(s) ? 1 : 0) > 1;
  return s.replace(sure ? /(^|[\s“"(])i(?=[\s'’,.?!]|$)/g : /(^|[\s“"(])i(?=['’](?:m|ve|ll|d)\b)/g, '$1I');
};
function spoken(t) {
  const s = bigI(String(t || '').replace(/\s+/g, ' ').trim().replace(/^[[(*♪].*[\])*♪]$/, ''));
  if (!/[\p{L}\p{N}]/u.test(s) || /^(silence|inaudible|no (audible |spoken |clear )?(speech|sound|audio|words)( detected| found)?|blank audio)\W*$/i.test(s)) return '';
  return START.test(s) && ABOUT.test(s) && s.length < 300 ? '' : s;
}

async function transcribe({ wav, engine, signal, ctx }) {
  const buf = Buffer.from(wav, 'base64'), secs = (buf.length - 44) / (buf.length > 44 && buf.readUInt32LE(28) || 32000);
  if (buf.length < 2000) throw new Error('Recording was too short.');
  if (!engine || engine === 'windows') {
    const f = path.join(os.tmpdir(), `ls-voice-${Date.now()}.wav`);
    fs.writeFileSync(f, buf);
    try { return await windowsEngine(f, signal); } finally { fs.rmSync(f, { force: true }); }
  }
  return spoken(await modelEngine(engine, wav, { secs, signal, ctx }));
}

module.exports = { transcribe, spoken };
