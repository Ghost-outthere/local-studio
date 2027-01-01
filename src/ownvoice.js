// The user's own narrator: a free model on this PC (Qwen3-TTS) speaks in the voice of a short recording. Everything stays here: the recording,
// the model and the sound. The model runs in its own Python, which the user has set up; the app only finds it and starts it. While it speaks it
// has the graphics card to itself, so it is loaded once for all sentences of a video and closed again.
'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto'), { spawn, execFile } = require('child_process');
const store = require('./store');
const LANGS = ['English', 'German', 'French', 'Spanish', 'Italian', 'Portuguese', 'Russian', 'Chinese', 'Japanese', 'Korean'], SHORT = 3, LONG = 30;
const dir = (...a) => store.p('voices', ...a), there = (f) => fs.promises.access(f).then(() => true, () => false), stopped = () => Object.assign(new Error('Stopped'), { name: 'AbortError' });

// ---------- the program that speaks ----------
const WORKER = `import json, os, sys
os.environ["HF_HUB_OFFLINE"] = "1"; os.environ["TRANSFORMERS_OFFLINE"] = "1"
sys.stdin.reconfigure(encoding="utf-8"); sys.stdout.reconfigure(encoding="utf-8")
def tell(**k): print("LSV " + json.dumps(k), flush=True)
try:
    job = json.loads(sys.stdin.readline())
    import soundfile as sf, torch
    from qwen_tts import Qwen3TTSModel
    card = job.get("device") != "cpu" and torch.cuda.is_available()
    if job.get("device") != "cpu" and not card: raise RuntimeError("no graphics card for it")
    model = Qwen3TTSModel.from_pretrained(job["model"], device_map="cuda:0" if card else "cpu", dtype=torch.bfloat16, attn_implementation="sdpa")
    prompt = model.create_voice_clone_prompt(ref_audio=job["ref_audio"], ref_text=job["ref_text"])
    tell(ready=1)
    for line in sys.stdin:
        it = json.loads(line); text = it["text"]
        n = len(text) + 2 * sum(c.isdigit() or ord(c) > 0x1100 and c.isalpha() for c in text)   # "1905" takes as long as a long word, and a Chinese, Japanese or Korean sign as a syllable
        least, most, best = n / 32, n / 6 + 2.5, None        # what a person needs for it; more is babble, less is words left out
        for take in range(3):
            torch.manual_seed(job.get("seed", 7) + take * 101)
            wavs, sr = model.generate_voice_clone(text=text, language=job["language"], voice_clone_prompt=prompt, max_new_tokens=int(12.5 * (most + 4)))
            secs = len(wavs[0]) / sr; off = max(least - secs, secs - most, 0)
            if best is None or off < best[0]: best = (off, wavs[0], sr, secs)
            if off == 0: break
        sf.write(it["file"], best[1], best[2], subtype="PCM_16"); tell(done=it["file"], secs=round(best[3], 2), takes=take + 1)
except Exception as e:
    tell(error=type(e).__name__ + ": " + str(e)[:300]); sys.exit(1)
`;
const plain = (e) => (/out of memory|CUDA error|OutOfMemory/i.test(e) ? 'The graphics card has no room for the narrator’s voice. Close other programs that use it, then try again.' : /No module named/i.test(e) ? `The voice program is not complete (${e.match(/No module named '?([\w.]+)/)?.[1] || 'a part is missing'}). Choose its folder again.` : /no graphics card/.test(e) ? 'The narrator’s voice needs an NVIDIA graphics card, and none was found.' : 'The narrator’s voice did not work: ' + e.replace(/^\w+: /, '').split('\n')[0].slice(0, 200));

// ---------- where it is ----------
const isPython = (p) => there(path.join(p, 'Scripts', 'python.exe')).then(async (a) => a && there(path.join(p, 'Lib', 'site-packages', 'qwen_tts')));
async function isModel(p) { try { const c = JSON.parse(await fs.promises.readFile(path.join(p, 'config.json'), 'utf8')); return c.tts_model_type === 'base' && /qwen3_?tts/i.test(c.model_type || c.architectures?.join() || 'qwen3_tts'); } catch { return false; } }
const kids = async (p) => { try { return (await fs.promises.readdir(p, { withFileTypes: true })).filter((e) => e.isDirectory() && !/^(windows|program files.*|programdata|\$.*|node_modules|\.git|appdata)$/i.test(e.name)).map((e) => path.join(p, e.name)).slice(0, 200); } catch { return []; } };
let looking = null, known = 0;
async function find(roots) {
  const comfy = store.getSettings().comfyDir, near = comfy ? [path.dirname(comfy), comfy] : [], home = os.homedir(), out = { python: '', model: '' };
  const list = roots || [...near, ...(await kids('D:\\')), ...(await kids('E:\\')), ...(await kids('C:\\')), home, ...(await kids(home))];
  for (const r of [...new Set(list)]) {
    if (out.python && out.model) break;
    for (const k of [r, ...(await kids(r))]) { if (!out.python && await isPython(k)) out.python = path.join(k, 'Scripts', 'python.exe'); if (!out.model && await isModel(k)) out.model = k; if (!out.model && /^(models?|checkpoints|weights)$/i.test(path.basename(k))) for (const m of await kids(k)) if (await isModel(m)) { out.model = m; break; } }
  }
  return out;
}
// what is ready: { ok, python, model }. It looks once; after that it only checks that both are still there
async function engine({ again = false, roots } = {}) {
  const s = store.getSettings().ownVoice || {}; if (!again && s.python && s.model && await there(s.python) && await isModel(s.model)) return { ok: true, python: s.python, model: s.model };
  if (!again && Date.now() - known < 600000 && !looking) return { ok: false, python: '', model: '' };
  looking ||= find(roots).finally(() => { looking = null; known = Date.now(); }); const f = await looking; if (f.python && f.model) store.setSettings({ ownVoice: f }); return { ok: !!(f.python && f.model), ...f };
}
async function choose(folder) { // the user shows where it is: a folder that holds both, or one of the two
  const f = await find([folder, path.dirname(folder)]), s = store.getSettings().ownVoice || {}, all = { python: f.python || s.python || '', model: f.model || s.model || '' }; store.setSettings({ ownVoice: all }); known = 0; return { ok: !!(all.python && all.model), ...all };
}

// ---------- the recordings ----------
const read = (id) => { id = String(id || ''); return /^[0-9a-f-]{36}$/.test(id) ? store.readJSON(dir(id, 'voice.json'), null) : null; };
function list() { let l = []; try { l = fs.readdirSync(dir()); } catch {} return l.map(read).filter((v) => v && v.mine).sort((a, b) => a.at - b.at); }
// a sound the user picked: how long it is, and its words when a voice.json lies beside it
async function look(file) {
  const { tool } = require('./clips'); let secs = 0; try { secs = Number(String(await tool('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file])).trim()) || 0; } catch { throw new Error('This is not a sound or video the app can read.'); }
  if (secs < SHORT) throw new Error(`The recording is ${Math.round(secs * 10) / 10} seconds long. It needs at least ${SHORT}, and 10 to 20 are best.`);
  const near = store.readJSON(path.join(path.dirname(file), 'voice.json'), null), text = near && typeof near.ref_text === 'string' && path.basename(String(near.ref_audio || '')) === path.basename(file) ? near.ref_text.slice(0, 1000) : '';
  return { name: path.basename(file, path.extname(file)), secs: Math.round(secs * 10) / 10, long: secs > LONG, most: LONG, text, language: LANGS.includes(near?.language) ? near.language : 'English' };
}
const cut = (file, out, rate) => require('./clips').tool('ffmpeg', ['-v', 'error', '-y', '-i', file, '-t', String(LONG), '-vn', '-ac', '1', '-ar', String(rate), '-c:a', 'pcm_s16le', out]);
async function hear(file, transcribe) { // the words of the recording, written down by a model on this PC
  const f = path.join(os.tmpdir(), `ls-own-${crypto.randomUUID()}.wav`); try { await cut(file, f, 16000); return String(await transcribe(fs.readFileSync(f).toString('base64')) || '').trim(); } finally { fs.rmSync(f, { force: true }); }
}
async function add({ file, name, text, language, mine }) {
  if (mine !== true) throw new Error('Only add a voice that is your own, or one you have the right to use.'); // whose voice it is, only the user can know
  name = String(name || '').trim().slice(0, 40); text = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 1000); if (!name) throw new Error('Give the voice a name.'); if (text.split(' ').length < 4) throw new Error('Write down what is said in the recording, word for word. The voice follows it.');
  if (list().length >= 20) throw new Error('There are 20 voices already. Delete one first.'); const l = await look(file), id = crypto.randomUUID(); fs.mkdirSync(dir(id), { recursive: true });
  try { await cut(file, dir(id, 'ref.wav'), 24000); const v = { id, name, text, language: LANGS.includes(language) ? language : 'English', secs: Math.min(LONG, l.secs), mine: true, at: Date.now() }; store.writeJSON(dir(id, 'voice.json'), v); return v; } catch (e) { fs.rmSync(dir(id), { recursive: true, force: true }); throw e; }
}
function drop(id) { if (!read(id)) return false; fs.rmSync(dir(id), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); return true; }

// ---------- speaking ----------
const kill = (pid) => { try { execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {}); } catch {} }; const alive = new Set();
// starts the program and waits until the voice is loaded. say(items) -> when every file is written
async function start(id, { signal, device, language } = {}) { // language: another one than that of the recording
  const v = read(id); if (!v) throw new Error('This voice is no longer there. Choose another one.'); const e = await engine(); if (!e.ok) throw new Error('The program for your narrator’s voice (Qwen3-TTS) was not found on this PC. Show where it is under “Your voices”.'); if (signal?.aborted) throw stopped();
  const p = spawn(e.python, ['-X', 'utf8', '-u', '-c', WORKER], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, PYTHONIOENCODING: 'utf-8' }, cwd: os.tmpdir() }); alive.add(p.pid);
  let err = '', buf = '', wait = null, over = null; const finish = (x) => { over = over || x || new Error('The narrator’s program closed.'); const w = wait; wait = null; w?.no(over); };
  p.stdout.setEncoding('utf8'); p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!l.startsWith('LSV ')) continue; let m; try { m = JSON.parse(l.slice(4)); } catch { continue; } if (m.error) finish(new Error(plain(m.error))); else { const w = wait; wait = null; w?.yes(m); } } });
  p.stderr.on('data', (d) => { err = (err + d).slice(-3000); }); p.stdin.on('error', () => {}); p.on('error', (x) => finish(new Error(plain(x.message)))); p.on('close', () => { alive.delete(p.pid); finish(signal?.aborted ? stopped() : new Error(plain(err.trim().split('\n').pop() || 'it closed by itself'))); });
  const next = () => new Promise((yes, no) => { if (over) return no(over); wait = { yes, no }; }), send = (o) => p.stdin.write(JSON.stringify(o) + '\n'), off = () => { kill(p.pid); finish(stopped()); }; signal?.addEventListener('abort', off, { once: true });
  const close = async () => { signal?.removeEventListener('abort', off); if (over) return; p.stdin.end(); await Promise.race([new Promise((r) => p.once('close', r)), new Promise((r) => setTimeout(r, 6000))]); if (alive.has(p.pid)) kill(p.pid); };
  try { const ready = next(); send({ model: e.model, ref_audio: dir(id, 'ref.wav'), ref_text: v.text, language: LANGS.includes(language) ? language : v.language, seed: 7, device }); await ready; } catch (x) { kill(p.pid); throw x; }
  return { id, close, say: async (items, step) => { for (const [i, it] of items.entries()) { step?.(i / items.length); const done = next(); send(it); await done; } } };
}
// fn gets the loaded voice; the graphics card is its own until fn is through
async function during(id, { signal, notice, device, language } = {}, fn) {
  const work = async () => { notice?.('Loading your narrator’s voice'); const s = await start(id, { signal, device, language }); try { return await fn(s); } finally { await s.close(); } };
  return device === 'cpu' ? work() : require('./gpu').withGpu({ needComfy: false, label: 'your narrator', signal, notice }, work);
}
const quit = () => { for (const pid of alive) kill(pid); };
module.exports = { LANGS, engine, choose, find, list, look, hear, add, drop, during, start, quit, plain, _set: (o) => { if (o.known !== undefined) known = o.known; } };
