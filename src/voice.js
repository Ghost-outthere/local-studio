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

function windowsEngine(wavPath) {
  return new Promise((resolve, reject) => {
    const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PS], { env: { ...process.env, LS_WAV: wavPath }, windowsHide: true });
    let out = '', err = '';
    ps.stdout.on('data', (d) => (out += d));
    ps.stderr.on('data', (d) => (err += d));
    const t = setTimeout(() => { ps.kill(); reject(new Error('Speech recognition timed out')); }, 90000);
    ps.on('close', () => { clearTimeout(t); err.trim() && !out.trim() ? reject(new Error(err.trim().split('\n')[0])) : resolve(out.trim()); });
    ps.on('error', (e) => { clearTimeout(t); reject(e); });
  });
}

async function modelEngine(model, b64) {
  let text = '';
  for await (const part of ollama.chat({
    model, stream: true, options: { temperature: 0 }, keep_alive: store.getSettings().keepAlive || '10m',
    messages: [{ role: 'user', content: 'Transcribe this audio verbatim. Output only the spoken words, with normal punctuation and no commentary.', images: [b64] }],
  }, AbortSignal.timeout(420000))) text += part.message?.content || '';
  return text.trim().replace(/^["“]|["”]$/g, '');
}

// A model given music, noise or one short word may answer about the audio instead of writing it down. That is not what was
// said. Only sentences about the audio itself are left out: “I can't believe it” is something people say.
const ABOUT = /\b(the|this|any|an|your|no|provided|attached) ((provided|attached|clear|discernible|audible|intelligible|spoken|actual) )*(audio|speech|recording|sound file|words|dialogue)\b|\btranscri(be|bing|pt|ption)\b/i;
const START = /^(there (is|are|was|were)( no|n['’]t)|(i['’]m|i am)( sorry| unable| ready|,)|sorry|unfortunately|i (can['’]?t|cannot|could(n['’]t| not)|do(n['’]t| not)|need|would need)|(please|could you|can you)( please)? (provide|share|upload|send|attach|give)|(sure|okay|ok|certainly|of course)\b.*(provide|share|upload|send|attach)|as an ai|(the|this) (provided )?(audio|recording|sound)( clip| file)? (is|contains|appears|seems|does|has|only))/i;
function spoken(t) {
  const s = String(t || '').replace(/\s+/g, ' ').trim().replace(/^[[(*♪].*[\])*♪]$/, '');
  if (!/[\p{L}\p{N}]/u.test(s) || /^(silence|inaudible|no (audible |spoken |clear )?(speech|sound|audio|words)( detected| found)?|blank audio)\W*$/i.test(s)) return '';
  return START.test(s) && ABOUT.test(s) && s.length < 300 ? '' : s;
}

async function transcribe({ wav, engine }) {
  const buf = Buffer.from(wav, 'base64');
  if (buf.length < 2000) throw new Error('Recording was too short.');
  if (!engine || engine === 'windows') {
    const f = path.join(os.tmpdir(), `ls-voice-${Date.now()}.wav`);
    fs.writeFileSync(f, buf);
    try { return await windowsEngine(f); } finally { fs.rmSync(f, { force: true }); }
  }
  return spoken(await modelEngine(engine, wav));
}

module.exports = { transcribe, spoken };
