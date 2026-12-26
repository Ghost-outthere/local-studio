// ComfyUI integration: talks to a ComfyUI server over its HTTP API (default http://127.0.0.1:8188),
// can start a local portable install, and turns a text prompt into an image with a standard
// text-to-image workflow built from whatever checkpoint is installed.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const store = require('./store');
const ollama = require('./ollama');
const edits = require('./edits'), mask = require('./mask'), characters = require('./characters'), motion = require('./motion');

const cfg = () => {
  const s = store.getSettings();
  return {
    enabled: s.comfyEnabled !== false,
    url: String(s.comfyUrl || 'http://127.0.0.1:8188').replace(/\/+$/, ''),
    dir: s.comfyDir || '', checkpoint: s.comfyCheckpoint || '', imagePreset: s.comfyImagePreset || '', videoPreset: s.comfyVideoPreset || '',
    free: s.comfyFree !== false, size: Number(s.comfySize) || 1024,
  };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(p, opts = {}, ms = 8000) {
  const c = cfg();
  const r = await fetch(c.url + p, { ...opts, signal: opts.signal || AbortSignal.timeout(ms) });
  return r;
}
// A ComfyUI that is closed refuses the connection; one that is only busy answers late. Each needs its own words.
const netCode = (e) => String(e?.cause?.code || e?.cause?.errors?.[0]?.code || '');
const refused = (e) => netCode(e) === 'ECONNREFUSED';
const gone = (kind) => Object.assign(new Error(`ComfyUI closed while it was making this ${{ video: 'video', music: 'music' }[kind] || 'picture'}. It may have run out of memory. ${launcherIn(cfg().dir) ? 'Try again: it starts by itself.' : 'Start it, then try again.'}`), { comfyGone: true });
const getJson = async (p, ms) => { const r = await api(p, {}, ms); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); };

// ---------- install detection & lifecycle ----------
function launcherIn(dir) {
  if (!dir || !fs.existsSync(dir)) return null;
  for (const f of ['run_nvidia_gpu.bat', 'run-comfyui.bat', 'run_cpu.bat']) if (fs.existsSync(path.join(dir, f))) return { kind: 'bat', file: path.join(dir, f), cwd: dir };
  const py = path.join(dir, 'python_embeded', 'python.exe'), main = path.join(dir, 'ComfyUI', 'main.py');
  if (fs.existsSync(py) && fs.existsSync(main)) return { kind: 'py', py, main, cwd: dir };
  return null;
}
// Look for a portable install near the usual places (bounded: shallow and quick).
function find() {
  const hits = [];
  const home = process.env.USERPROFILE || '';
  const roots = [home, 'C:\\', 'D:\\', 'E:\\'].filter((r) => r && fs.existsSync(r));
  const SKIP = /^(windows|program files|program files \(x86\)|programdata|appdata|node_modules|\.git|\$recycle\.bin|system volume information|python_embeded|site-packages)$/i;
  const t0 = Date.now();
  const walk = (dir, depth) => {
    if (depth > 4 || Date.now() - t0 > 6000 || hits.length >= 5) return;
    let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (!e.isDirectory() || SKIP.test(e.name)) continue;
      const p = path.join(dir, e.name);
      if (/^comfyui(_windows_portable)?$/i.test(e.name) && launcherIn(p)) { hits.push(p); continue; }
      if (/^comfyui_windows_portable$/i.test(e.name)) { hits.push(p); continue; }
      walk(p, depth + 1);
    }
  };
  for (const r of roots) walk(r, 1);
  return [...new Set(hits)].filter((p) => launcherIn(p));
}

let started = null; // child we launched
async function status() {
  const c = cfg(), out = { enabled: c.enabled, url: c.url, dir: c.dir, installed: !!launcherIn(c.dir), running: false, checkpoints: [], checkpoint: c.checkpoint };
  if (!c.enabled) return out;
  try {
    const st = await getJson('/system_stats', 2500);
    out.running = true; out.gpu = st.devices?.[0] ? { name: st.devices[0].name, vramFree: st.devices[0].vram_free, vramTotal: st.devices[0].vram_total } : null;
    out.version = st.system?.comfyui_version || '';
    out.checkpoints = await checkpoints().catch(() => []);
    out.presets = await presets().catch(() => ({ image: [], video: [] }));
  } catch (e) { out.error = String(e.message || e); }
  return out;
}
async function start(onStatus, signal) {
  if ((await status()).running) return { already: true };
  const c = cfg(), L = launcherIn(c.dir);
  if (!L) throw new Error('ComfyUI isn’t running and no ComfyUI folder is set. Choose its folder in Settings → ComfyUI.');
  onStatus?.('Starting ComfyUI… (the first start can take a minute or two)');
  const port = (() => { try { return new URL(c.url).port || '8188'; } catch { return '8188'; } })();
  if (L.kind === 'bat') started = spawn('cmd.exe', ['/c', L.file], { cwd: L.cwd, windowsHide: true, detached: true, stdio: 'ignore' });
  else started = spawn(L.py, ['-s', L.main, '--windows-standalone-build', '--port', port], { cwd: L.cwd, windowsHide: true, detached: true, stdio: 'ignore' });
  started.unref();
  const mine = started; mine.once?.('exit', () => { if (started === mine) started = null; }); // closed by itself: its number may soon belong to another program
  let up = false, asking = false; // asked on the side: a ComfyUI that is still opening can take seconds to say no
  for (let i = 1; i <= 1200; i++) {
    await sleep(250);
    if (signal?.aborted) { await stop(); throw Object.assign(new Error('Stopped'), { name: 'AbortError' }); } // Stop does not wait for ComfyUI to finish opening
    if (up) return { started: true };
    if (!asking && i % 8 === 0) { asking = true; status().then((s) => { up = !!s.running; }).catch(() => {}).finally(() => { asking = false; }); }
  }
  throw new Error('ComfyUI was started but did not answer within 5 minutes.');
}
// ask ComfyUI to drop the models it holds in memory
const freeModels = () => api('/free', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ unload_models: true, free_memory: true }) }, 5000);
function stop() {
  return new Promise((resolve) => {
    if (!started?.pid) return resolve({ note: 'A. I. Studio did not start this ComfyUI, so it is left running. Close it from its own window.' });
    execFile('taskkill', ['/PID', String(started.pid), '/T', '/F'], () => { started = null; resolve({ stopped: true }); });
  });
}

// ---------- what this ComfyUI can do: presets built from the models that are actually installed ----------
async function nodeInfo(name) {
  try { const r = await api('/object_info/' + name, {}, 6000); if (!r.ok) return null; const j = await r.json(); return j[name] || null; } catch { return null; }
}
// a list of choices is written two ways, depending on how new the node is
const listOf = (info, field) => { const f = info?.input?.required?.[field], v = f?.[0]; return Array.isArray(v) ? v : Array.isArray(f?.[1]?.options) ? f[1].options : []; };
async function inventory() {
  const [gguf, unet, vae, clip, ckpt, vhs, ltxLat, wan22Lat] = await Promise.all(['UnetLoaderGGUF', 'UNETLoader', 'VAELoader', 'CLIPLoader', 'CheckpointLoaderSimple', 'VHS_VideoCombine', 'EmptyLTXVLatentVideo', 'Wan22ImageToVideoLatent'].map(nodeInfo));
  return { gguf: listOf(gguf, 'unet_name'), unet: listOf(unet, 'unet_name'), vae: listOf(vae, 'vae_name'), clip: listOf(clip, 'clip_name'), ckpt: listOf(ckpt, 'ckpt_name'), vhs: !!vhs, ltxLat: !!ltxLat, wan22Lat: !!wan22Lat, hasGguf: !!gguf };
}
const NEG_VIDEO = 'blurry, distorted, deformed hands, extra fingers, jerky motion, static, low quality, text, watermark';
const vhsOut = (images, fps) => ({ class_type: 'VHS_VideoCombine', inputs: { images, frame_rate: fps, loop_count: 0, filename_prefix: 'LocalStudio', format: 'video/h264-mp4', pix_fmt: 'yuv420p', crf: 19, save_metadata: false, trim_to_audio: false, pingpong: false, save_output: false } });

const PRESETS = [
  { id: 'zimage', kind: 'image', label: 'Z-Image Turbo (fast, good quality)',
    ok: (v) => v.hasGguf && v.gguf.includes('z_image_turbo-Q5_K_M.gguf') && v.clip.includes('qwen_3_4b_fp8_mixed.safetensors') && v.vae.includes('ae.safetensors'),
    build: (p) => ({
      1: { class_type: 'UnetLoaderGGUF', inputs: { unet_name: 'z_image_turbo-Q5_K_M.gguf' } },
      2: { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen_3_4b_fp8_mixed.safetensors', type: 'lumina2', device: 'default' } },
      3: { class_type: 'VAELoader', inputs: { vae_name: 'ae.safetensors' } },
      4: { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['1', 0], shift: 3.0 } },
      5: { class_type: 'CLIPTextEncode', inputs: { text: p.prompt, clip: ['2', 0] } },
      6: { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['5', 0] } },
      7: { class_type: 'EmptySD3LatentImage', inputs: { width: p.width, height: p.height, batch_size: 1 } },
      8: { class_type: 'KSampler', inputs: { model: ['4', 0], positive: ['5', 0], negative: ['6', 0], latent_image: ['7', 0], seed: p.seed, steps: p.steps || 8, cfg: 1.0, sampler_name: 'res_multistep', scheduler: 'simple', denoise: 1 } },
      9: { class_type: 'VAEDecode', inputs: { samples: ['8', 0], vae: ['3', 0] } },
      10: { class_type: 'PreviewImage', inputs: { images: ['9', 0] } },
    }) },
  { id: 'wan22-5b', kind: 'video', label: 'Wan 2.2 5B (video)', size: [640, 640], frames: 49, fps: 24,
    ok: (v) => v.vhs && v.wan22Lat && v.unet.includes('wan2.2_ti2v_5B_fp16.safetensors') && v.clip.includes('umt5_xxl_fp8_e4m3fn_scaled.safetensors') && v.vae.includes('wan2.2_vae.safetensors'),
    build: (p) => ({
      1: { class_type: 'UNETLoader', inputs: { unet_name: 'wan2.2_ti2v_5B_fp16.safetensors', weight_dtype: 'default' } },
      2: { class_type: 'CLIPLoader', inputs: { clip_name: 'umt5_xxl_fp8_e4m3fn_scaled.safetensors', type: 'wan', device: 'default' } },
      3: { class_type: 'VAELoader', inputs: { vae_name: 'wan2.2_vae.safetensors' } },
      5: { class_type: 'CLIPTextEncode', inputs: { text: p.prompt, clip: ['2', 0] } },
      6: { class_type: 'CLIPTextEncode', inputs: { text: p.negative || NEG_VIDEO, clip: ['2', 0] } },
      7: { class_type: 'Wan22ImageToVideoLatent', inputs: { vae: ['3', 0], width: p.width, height: p.height, length: p.frames, batch_size: 1 } },
      8: { class_type: 'ModelSamplingSD3', inputs: { model: ['1', 0], shift: 8.0 } },
      9: { class_type: 'KSampler', inputs: { model: ['8', 0], seed: p.seed, steps: p.steps || 20, cfg: 5.0, sampler_name: 'uni_pc', scheduler: 'simple', positive: ['5', 0], negative: ['6', 0], latent_image: ['7', 0], denoise: 1.0 } },
      10: { class_type: 'VAEDecode', inputs: { samples: ['9', 0], vae: ['3', 0] } },
      11: vhsOut(['10', 0], 24),
    }) },
  { id: 'wan22-14b', kind: 'video', label: 'Wan 2.2 14B (video, slower, better)', size: [480, 480], frames: 33, fps: 16,
    ok: (v) => v.vhs && v.hasGguf && v.gguf.includes('Wan2.2-T2V-A14B-HighNoise-Q4_K_M.gguf') && v.gguf.includes('Wan2.2-T2V-A14B-LowNoise-Q4_K_M.gguf') && v.vae.includes('Wan2_1_VAE_bf16.safetensors') && v.clip.includes('umt5_xxl_fp8_e4m3fn_scaled.safetensors'),
    build: (p) => {
      const steps = p.steps || 8, split = Math.floor(steps / 2);
      return {
        1: { class_type: 'UnetLoaderGGUF', inputs: { unet_name: 'Wan2.2-T2V-A14B-HighNoise-Q4_K_M.gguf' } },
        2: { class_type: 'UnetLoaderGGUF', inputs: { unet_name: 'Wan2.2-T2V-A14B-LowNoise-Q4_K_M.gguf' } },
        3: { class_type: 'CLIPLoader', inputs: { clip_name: 'umt5_xxl_fp8_e4m3fn_scaled.safetensors', type: 'wan', device: 'default' } },
        4: { class_type: 'VAELoader', inputs: { vae_name: 'Wan2_1_VAE_bf16.safetensors' } },
        5: { class_type: 'ModelSamplingSD3', inputs: { model: ['1', 0], shift: 5.0 } },
        6: { class_type: 'ModelSamplingSD3', inputs: { model: ['2', 0], shift: 5.0 } },
        7: { class_type: 'CLIPTextEncode', inputs: { text: p.prompt, clip: ['3', 0] } },
        8: { class_type: 'CLIPTextEncode', inputs: { text: p.negative || NEG_VIDEO, clip: ['3', 0] } },
        10: { class_type: 'EmptyHunyuanLatentVideo', inputs: { width: p.width, height: p.height, length: p.frames, batch_size: 1 } },
        11: { class_type: 'KSamplerAdvanced', inputs: { model: ['5', 0], add_noise: 'enable', noise_seed: p.seed, steps, cfg: 3.5, sampler_name: 'euler', scheduler: 'simple', positive: ['7', 0], negative: ['8', 0], latent_image: ['10', 0], start_at_step: 0, end_at_step: split, return_with_leftover_noise: 'enable' } },
        12: { class_type: 'KSamplerAdvanced', inputs: { model: ['6', 0], add_noise: 'disable', noise_seed: 0, steps, cfg: 3.5, sampler_name: 'euler', scheduler: 'simple', positive: ['7', 0], negative: ['8', 0], latent_image: ['11', 0], start_at_step: split, end_at_step: 10000, return_with_leftover_noise: 'disable' } },
        13: { class_type: 'VAEDecodeTiled', inputs: { samples: ['12', 0], vae: ['4', 0], tile_size: 512, overlap: 64, temporal_size: 64, temporal_overlap: 8 } },
        14: vhsOut(['13', 0], 16),
      };
    } },
  { id: 'ltxv-13b', kind: 'video', label: 'LTX-Video 13B distilled (video, fast)', size: [512, 512], frames: 65, fps: 25,
    ok: (v) => v.vhs && v.ltxLat && v.hasGguf && v.gguf.includes('LTXV-13B-0.9.8-distilled-Q4_K_M.gguf') && v.vae.includes('LTXV-13B-0.9.8-distilled-VAE.safetensors') && v.clip.includes('t5xxl_fp8_e4m3fn_scaled.safetensors'),
    build: (p) => ({
      1: { class_type: 'UnetLoaderGGUF', inputs: { unet_name: 'LTXV-13B-0.9.8-distilled-Q4_K_M.gguf' } },
      2: { class_type: 'CLIPLoader', inputs: { clip_name: 't5xxl_fp8_e4m3fn_scaled.safetensors', type: 'ltxv', device: 'default' } },
      3: { class_type: 'VAELoader', inputs: { vae_name: 'LTXV-13B-0.9.8-distilled-VAE.safetensors' } },
      5: { class_type: 'CLIPTextEncode', inputs: { text: p.prompt, clip: ['2', 0] } },
      6: { class_type: 'CLIPTextEncode', inputs: { text: p.negative || 'low quality, worst quality, deformed, distorted, motion smear, blurry', clip: ['2', 0] } },
      7: { class_type: 'EmptyLTXVLatentVideo', inputs: { width: p.width, height: p.height, length: p.frames, batch_size: 1 } },
      8: { class_type: 'LTXVConditioning', inputs: { positive: ['5', 0], negative: ['6', 0], frame_rate: 25.0 } },
      9: { class_type: 'ManualSigmas', inputs: { sigmas: '1.0, 0.99375, 0.9875, 0.98125, 0.975, 0.909375, 0.725, 0.421875, 0.0' } },
      10: { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' } },
      11: { class_type: 'SamplerCustom', inputs: { model: ['1', 0], add_noise: true, noise_seed: p.seed, cfg: 1.0, positive: ['8', 0], negative: ['8', 1], sampler: ['10', 0], sigmas: ['9', 0], latent_image: ['7', 0] } },
      12: { class_type: 'VAEDecode', inputs: { samples: ['11', 0], vae: ['3', 0] } },
      13: vhsOut(['12', 0], 25),
    }) },
];
// plain "checkpoint" models (SD / SDXL / Flux checkpoints) become presets named ckpt:<file>
function ckptPreset(name) {
  const rc = recipe(name);
  return { id: 'ckpt:' + name, kind: 'image', label: name.replace(/\.(safetensors|ckpt)$/i, ''), ckpt: name,
    build: (p, v) => ({
      1: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: name } },
      2: { class_type: 'CLIPTextEncode', inputs: { text: p.prompt, clip: ['1', 1] } },
      3: { class_type: 'CLIPTextEncode', inputs: { text: p.negative || '', clip: ['1', 1] } },
      4: { class_type: rc.flux && v.sd3Latent ? 'EmptySD3LatentImage' : 'EmptyLatentImage', inputs: { width: p.width, height: p.height, batch_size: 1 } },
      5: { class_type: 'KSampler', inputs: { model: ['1', 0], positive: ['2', 0], negative: ['3', 0], latent_image: ['4', 0], seed: p.seed, steps: p.steps || rc.steps, cfg: rc.cfg, sampler_name: rc.sampler, scheduler: rc.scheduler, denoise: 1 } },
      6: { class_type: 'VAEDecode', inputs: { samples: ['5', 0], vae: ['1', 2] } },
      7: { class_type: 'PreviewImage', inputs: { images: ['6', 0] } },
    }) };
}
function recipe(name) {
  if (/flux/i.test(name)) return { steps: /schnell/i.test(name) ? 4 : 20, cfg: 1, sampler: 'euler', scheduler: 'simple', flux: true };
  if (/turbo|lightning|lcm|hyper/i.test(name)) return { steps: 6, cfg: 2, sampler: 'euler_ancestral', scheduler: 'normal' };
  return { steps: 25, cfg: 7, sampler: 'dpmpp_2m', scheduler: 'karras' };
}
let noList = false; // the node that keeps things out of a clip made one fail that worked without it: it is left alone until the app starts again
async function available() {
  const v = await inventory();
  const [sd3, up, ...known] = await Promise.all(['EmptySD3LatentImage', 'UpscaleModelLoader', ...edits.NODES].map(nodeInfo));
  v.sd3Latent = !!sd3; v.upscale = listOf(up, 'model_name'); v.has = Object.fromEntries(edits.NODES.map((n, i) => [n, !!known[i]])); if (noList) v.has.WanVideoNAG = false;
  const all = [...PRESETS.filter((x) => x.ok(v)), ...v.ckpt.filter((n) => !/3d|trellis|triposr|hunyuan3d/i.test(n)).map(ckptPreset)];
  return { v, all, ed: edits.EDITS.filter((x) => x.ok(v)) };
}
async function presets() {
  const { all, ed } = await available();
  const pub = (x) => ({ id: x.id, label: x.label });
  return { image: all.filter((x) => x.kind === 'image').map(pub), video: all.filter((x) => x.kind === 'video').map(pub), ...Object.fromEntries(edits.CHANGES.map((op) => [op, ed.filter((x) => x.op === (op === 'continue' ? 'animate' : op)).map(pub)])) };
}
// Video models for the model picker: live when ComfyUI is running, otherwise the last list we saw.
async function videoModels() {
  const c = cfg();
  if (!c.enabled) return [];
  try {
    await getJson('/system_stats', 800);
    const v = (await presets()).video;
    store.setSettings({ comfyVideoLast: v });
    return v;
  } catch { return store.getSettings().comfyVideoLast || []; }
}
async function checkpoints() { return (await inventory()).ckpt; }
const imgDir = () => { const d = store.p('images'); fs.mkdirSync(d, { recursive: true }); return d; };

async function freeLlmMemory(onStatus) {
  try {
    const loaded = (await ollama.ps()).models || [];
    if (!loaded.length) return;
    onStatus?.('Freeing GPU memory from loaded language models…');
    for (const m of loaded) await ollama.unload(m.name).catch(() => {});
    await sleep(1500);
  } catch {}
}

// ---------- how far along it is: ComfyUI reports each step over a socket ----------
const SAMPLER = /^(KSampler|KSamplerAdvanced|SamplerCustom|SamplerCustomAdvanced|ImageUpscaleWithModel)$/;
// Turns ComfyUI's messages into one 0-99 figure. Loading a model reports nothing, so the time left counts from the first step.
function progressOf(wf, now = Date.now) {
  const total = Math.max(1, Object.values(wf).filter((n) => SAMPLER.test(n.class_type)).length), done = new Set();
  let cur = '', t0 = null, p0 = 0, last = 0;
  return (type, d) => {
    if (type === 'executing') { if (cur && SAMPLER.test(wf[cur]?.class_type || '') && d.node !== cur) done.add(cur); cur = String(d.node ?? ''); const c = wf[cur]?.class_type || '';
      if (/Loader|TextEncode/.test(c) && !done.size) return { pct: last, eta: 0, stage: 'Loading the model (can take a few minutes)' };
      if (/VAEDecode|VideoCombine/.test(c)) { last = Math.max(last, 95); return { pct: last, eta: 0, stage: 'Finishing' }; }
      return null; }
    const node = String(d.node ?? cur);
    if (type === 'progress' && node !== cur) { if (SAMPLER.test(wf[cur]?.class_type || '')) done.add(cur); cur = node; }
    if (type !== 'progress' || !(d.max > 0) || !SAMPLER.test(wf[node]?.class_type || '')) return null;
    const f = Math.min(1, (done.size + Math.min(1, d.value / d.max)) / total);
    if (t0 === null) { t0 = now(); p0 = f; }
    last = Math.max(last, Math.round(f * 95));
    const gone = now() - t0;
    return { pct: last, eta: f > p0 && gone > 1500 ? Math.round(((gone / (f - p0)) * (1 - f)) / 1000) : 0, stage: 'Drawing' };
  };
}
let job = null; const asks = []; // what is being made right now, and everything asked for that is not finished, for the Home screen and the phone
const first = () => job || asks[0] || null;
const current = () => { const j = first(); return j ? { ...j } : null; };
const waiting = () => asks.filter((a) => a !== first()).map((a) => ({ ...a }));
function follow(wf, clientId, tell) {
  let ws = null; const read = progressOf(wf);
  try {
    ws = new WebSocket(cfg().url.replace(/^http/, 'ws') + '/ws?clientId=' + clientId);
    ws.onmessage = (m) => { if (typeof m.data !== 'string') return; try { const j = JSON.parse(m.data), r = read(j.type, j.data || {}); if (r) tell(r); } catch {} };
    ws.onerror = () => {};
  } catch {}
  return () => { try { ws?.close(); } catch {} };
}
// a picture from the images folder, put in ComfyUI's temporary folder so a workflow can read it
async function lend(file) {
  const p = path.isAbsolute(file) ? file : filePath(file);
  if (!/\.(png|jpe?g|webp)$/i.test(p) || !fs.existsSync(p)) throw new Error('That picture is no longer on the PC.');
  const { nativeImage } = require('electron'), size = nativeImage.createFromPath(p).getSize();
  return { image: await hand('aistudio-' + path.basename(p), fs.readFileSync(p)), ...size };
}
async function hand(name, buf) {
  const fd = new FormData();
  fd.append('image', new Blob([buf]), name); fd.append('type', 'temp'); fd.append('overwrite', 'true');
  const r = await api('/upload/image', { method: 'POST', body: fd }, 60000);
  if (!r.ok) throw new Error('ComfyUI would not take the picture (HTTP ' + r.status + ').');
  const j = await r.json();
  return `${j.subfolder ? j.subfolder + '/' : ''}${j.name} [${j.type || 'temp'}]`;
}

const jobFor = (ask, chatId) => {
  const kind = ['animate', 'continue'].includes(ask.op) ? 'video' : ask.kind || 'image', prompt = String(ask.prompt || '').slice(0, 200);
  const about = ask.op === 'upscale' ? 'Making a picture larger' : (ask.op === 'continue' ? 'Continuing a clip' : ask.op === 'edit' ? 'Changing a picture' : kind === 'video' ? 'Making a video' : kind === 'music' ? 'Making music' : 'Making a picture') + (prompt ? ': ' + prompt : '');
  return { kind, op: ask.op || '', prompt, about: ask.about || about, pct: 0, eta: 0, stage: 'Getting ready', since: Date.now(), chatId: chatId || '' };
};
// said before the graphics card is freed and ComfyUI is started, so the wait shows as work; call the result when it is over
function announce(ask, { chatId, onProgress } = {}) {
  const mine = jobFor(ask, chatId); if (asks.length) mine.stage = 'Waiting for its turn';
  asks.push(mine);
  try { onProgress?.({ pct: 0, eta: 0, stage: mine.stage, about: mine.about }); } catch {}
  return () => { const i = asks.indexOf(mine); if (i >= 0) asks.splice(i, 1); };
}
async function generate(ask, opts = {}) {
  const mine = (job = asks.find((a) => a.chatId && a.chatId === opts.chatId) || jobFor(ask, opts.chatId));
  // one of several: the bar counts all of them, and the time left goes by how long the last one took
  const { i = 0, n = 1, took = 0 } = opts.batch || {}, part = (p) => (n < 2 ? p : { ...p, ...(p.pct === undefined ? {} : { pct: Math.min(99, Math.round((i * 100 + p.pct) / n)) }), ...(p.eta === undefined ? {} : { eta: i && p.eta ? Math.round(p.eta + (n - i - 1) * took) : 0 }), ...(p.stage ? { stage: `${i + 1} of ${n}: ${p.stage}` } : {}) });
  const tell = (p) => { p = part(p); Object.assign(mine, p); try { opts.onProgress?.(p); } catch {} };
  if (mine.stage !== 'Getting ready') tell({ pct: 0, eta: 0, stage: 'Getting ready' }); // its turn has come
  try { return await make(ask, { ...opts, tell }); }
  catch (e) { throw refused(e) || /ECONNRESET|UND_ERR_SOCKET/.test(netCode(e)) ? gone(mine.kind) : e; }
  finally { if (job === mine) job = null; }
}
// only the part that was painted over: cut out, changed, and laid back
async function repaint(pr, v, { prompt, seed, src, paint }) {
  if (!src.width || !src.height) throw new Error('This kind of picture cannot be painted on. Save it as a PNG or JPEG and add it again.');
  const box = mask.area(paint, src.width, src.height), { width, height } = edits.fitCut(box, pr), remove = mask.removes(prompt);
  const field = await hand(`aistudio-paint-${crypto.randomUUID()}.png`, mask.png(mask.raster(paint, src.width, src.height, box, width, height, box.painted * mask.room(remove)), width, height));
  return pr.paint({ prompt: remove ? edits.REMOVE : prompt, seed, image: src.image, mask: field, box, width, height, remove, grow: 24 }, v);
}
// said before anything is loaded: not everything is done with a photo that somebody real can be on
const allowed = ({ op, source, prompt }) => { if (op && op !== 'upscale' && prompt && require('./gallery').isReal(source)) characters.photo(prompt); };
async function make({ kind = 'image', op = '', source = '', prompt, full = '', keepOut, negative = '', width, height, steps, seed, preset, frames, secs, still, paint, cast: only }, { signal, onStatus, keep, tell } = {}) {
  const c = cfg();
  if (!c.enabled) throw new Error('ComfyUI is turned off in Settings.');
  prompt = String(prompt || '').trim();
  const asked = op; if (op === 'continue') op = 'animate'; // the last picture of the clip comes along as `still`
  if (op && !edits.OPS.includes(op)) throw new Error('Unknown kind of change.');
  if (!prompt && op === 'animate') prompt = 'Subtle, natural movement. The camera moves slowly.';
  paint = op === 'edit' ? mask.check(paint) : null;
  if (!prompt && op !== 'upscale' && !paint) throw new Error('Describe what you want.');
  full = op === 'animate' ? String(full || '').trim() : ''; // the same wish, written out for the video model (motion.js)
  const avoid = full ? motion.unwanted(keepOut, full) : ''; // and what must not turn up
  for (const words of [prompt, full]) allowed({ op, source, prompt: words });
  const isVideo = op ? op === 'animate' : kind === 'video';
  const t0 = Date.now();
  if (!(await status()).running) await start(onStatus, signal);
  const { v, all, ed } = await available();
  // your own characters: named in the description, and drawn by a model that can go by their pictures
  const named = op === 'upscale' ? [] : characters.everyone(prompt, only), cast = named.slice(0, characters.MOST), more = named.slice(characters.MOST), text = more.length ? characters.plain(prompt, more) : prompt, spare = op === 'edit' ? 1 : 0, by = cast.length && !paint && op !== 'animate' ? ed.filter((x) => x.cast && x.most >= cast.length + spare).sort((a, b) => (b.id === preset) - (a.id === preset))[0] : null, who = characters.names(cast);
  characters.fine(prompt, named); if (more.length) onStatus?.(`At most ${characters.MOST} characters fit into one picture, so ${characters.names(more)} ${more.length > 1 ? 'are' : 'is'} drawn from the description.`); if (full) characters.fine(full, named); const bare = (t) => characters.nameless(t, cast);
  // for a video they are drawn first, and that picture starts to move
  if (isVideo && !op && by && ed.some((x) => x.op === 'animate')) {
    const share = (from, to, first) => (p) => tell?.({ ...p, ...(p.pct === undefined ? {} : { pct: Math.round(from + (p.pct / 100) * (to - from)) }), ...(first ? { eta: 0, ...(p.stage ? { stage: p.stage.replace(/^Drawing$/, `Drawing ${who} first`) } : {}) } : {}) });
    const [vw, vh] = [width || 1024, height || 1024], pic = await make({ prompt, width: vw, height: vh, seed, cast: only }, { signal, onStatus, keep: true, tell: share(0, 20, true) });
    require('./gallery').note(pic.file, { prompt, w: pic.width, h: pic.height, label: pic.label, preset: pic.preset });
    const clip = await make({ op: 'animate', source: pic.file, prompt: bare(text), seed, frames, secs, cast: [] }, { signal, onStatus, keep, tell: share(20, 100) });
    return { ...clip, prompt, label: `${clip.label}, with ${who}`, ms: Date.now() - t0, cast: undefined, ...(Array.isArray(only) ? { cast: only } : {}) };
  }
  const pool = by && !isVideo ? [by] : op ? ed.filter((x) => x.op === op) : all.filter((x) => x.kind === (isVideo ? 'video' : 'image'));
  if (!pool.length) throw new Error(op ? edits.MISSING[op] : isVideo
    ? 'This ComfyUI has no video model set up that A. I. Studio knows (Wan 2.2 5B or 14B, LTX-Video 13B), or the VideoHelperSuite node is missing.'
    : 'ComfyUI has no image models A. I. Studio can use. Put a checkpoint in models/checkpoints, or install Z-Image Turbo.');
  const want = op ? preset : [preset, isVideo ? c.videoPreset : c.imagePreset, !isVideo && c.checkpoint ? 'ckpt:' + c.checkpoint : ''].find((id) => id && pool.some((x) => x.id === id));
  const pr = pool.find((x) => x.id === want) || pool[0];
  const round8 = (n) => Math.max(256, Math.min(2048, Math.round(n / 8) * 8));
  let w = 0, h = 0;
  if (!op) { w = round8(width || (isVideo ? pr.size[0] : c.size)); h = round8(height || (isVideo ? pr.size[1] : c.size)); }
  const nFrames = isVideo ? (() => { const f = Math.max(9, Math.min(161, Math.round(((frames || (secs > 0 && secs * pr.fps) || pr.frames) - 1) / 4) * 4 + 1)); return f; })() : 1;
  seed = Number.isFinite(+seed) && seed !== undefined && seed !== null && seed !== '' ? Math.floor(+seed) : crypto.randomInt(0, 2 ** 31);
  if (by && !isVideo) { w = Math.round(w / 16) * 16; h = Math.round(h / 16) * 16; } else if (cast.length && !isVideo) onStatus?.(`${paint ? 'A painted part cannot go by a picture' : `This ComfyUI has no model that can go by ${cast.length + spare > 1 ? cast.length + spare + ' pictures' : 'a picture'}`}, so ${who} ${cast.length > 1 ? 'are' : 'is'} drawn from the description.`);
  if (c.free) await freeLlmMemory(onStatus);
  const src = op ? await lend(asked === 'continue' ? still : source) : null;
  if (op) ({ width: w, height: h } = edits.fit(op, src, pr));
  // with a character, a change is told like this: the picture to change comes first, theirs after it
  const shown = async () => [...(op ? [src.image] : []), ...(await Promise.all(cast.map(async (x) => (await lend(characters.get(x.id).file)).image)))], said = () => (op ? `${characters.drawn(text, cast, 2).replace(/[.\s]*$/, '.')} Everything else stays as it is in picture 1.` : characters.drawn(text, cast));
  const plan = (list) => pr.build({ prompt: full || (!cast.length ? prompt : isVideo ? bare(text) : characters.plain(text, cast)), negative, avoid: list, width: w, height: h, steps, seed, frames: nFrames, image: src?.image }, v);
  const held = (x) => !!avoid && Object.values(x).some((n) => String(n.inputs?.text || '').endsWith(avoid)); // whether the list got into it
  let wf = paint ? await repaint(pr, v, { prompt: cast.length ? characters.plain(text, cast) : prompt, seed, src, paint }) : pr === by ? by.cast({ prompt: said(), width: w, height: h, seed, images: await shown() }, v) : plan(avoid);
  onStatus?.(op === 'upscale' ? `Making it larger (${w}×${h})…` : op === 'edit' ? `Changing ${paint ? 'the painted part' : 'the picture'} with ${pr.label}${by ? ` and ${who}` : ''}…` : isVideo
    ? `Making a ${(nFrames / pr.fps).toFixed(1)}s video with ${pr.label} (${w}×${h})… this can take 10–30 minutes on a graphics card with limited memory. You can keep using A. I. Studio meanwhile.`
    : `${pr === by ? `Drawing ${who}` : 'Generating'} with ${pr.label} (${w}×${h})… the first image also loads the model, which can take a while.`);
  const go = () => carryOut(wf, { signal, tell, what: isVideo ? 'video' : 'image', minutes: isVideo ? 90 : 25, every: isVideo ? 2500 : 900 });
  const outs = await go().catch(async (e) => {
    if (signal?.aborted || !/^ComfyUI (?:failed|rejected)/.test(e.message) || !Object.values(wf).some((n) => n.class_type === 'WanVideoNAG')) throw e;
    onStatus?.('ComfyUI could not make it with the list of things that must not turn up. Making it without the list…');
    wf = plan(''); const made = await go(); noList = true; return made;
  });
  const im = isVideo ? outs.flatMap((o) => o.gifs || o.videos || [])[0] : outs.flatMap((o) => o.images || [])[0];
  if (!im) throw new Error('ComfyUI finished but returned no ' + (isVideo ? 'video' : 'image') + '.');
  const file = crypto.randomUUID() + (isVideo ? '.mp4' : '.png');
  fs.writeFileSync(path.join(imgDir(), file), await fetchOut(im));
  if (c.free && !keep) freeModels().catch(() => {}); // a warm session keeps the model for the next picture
  return { file, kind: isVideo ? 'video' : 'image', prompt, negative, width: w, height: h, seed, preset: pr.id, label: pr.label + (!cast.length || op === 'animate' ? '' : by || isVideo ? `, with ${who}` : `, ${who} only from the description`), checkpoint: pr.ckpt || pr.label, frames: isVideo ? nFrames : undefined, secs: isVideo ? +(nFrames / pr.fps).toFixed(1) : undefined, ms: Date.now() - t0, ...(op ? { op: asked, source: path.basename(source) } : {}), ...(full ? { full, ...(Array.isArray(keepOut) && held(wf) ? { keepOut: motion.barred(keepOut, full) } : {}) } : {}), ...(paint ? { paint, width: src.width, height: src.height } : {}), ...(Array.isArray(only) ? { cast: only } : {}) };
}
// hands a workflow to ComfyUI, follows it, and waits for what it made
async function carryOut(wf, { signal, tell, what = 'image', minutes = 25, every = 900 }) {
  const clientId = 'ai-studio-' + crypto.randomUUID(), unfollow = follow(wf, clientId, tell);
  try {
  const r = await api('/prompt', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: wf, client_id: clientId }), signal }, 30000);
  if (!r.ok) {
    let msg = await r.text(); try { const j = JSON.parse(msg); msg = Object.values(j.node_errors || {}).map((n) => (n.errors || []).map((e) => e.message + (e.details ? ' (' + e.details + ')' : '')).join('; ')).filter(Boolean).join(' | ') || j.error?.message || msg; } catch {}
    throw new Error('ComfyUI rejected the job: ' + String(msg).slice(0, 400));
  }
  const { prompt_id } = await r.json();
  let entry = null, no = 0, lost = 0, round = 0;
  const deadline = Date.now() + minutes * 60 * 1000;
  while (Date.now() < deadline) {
    if (signal?.aborted) { api('/interrupt', { method: 'POST' }, 3000).catch(() => {}); throw Object.assign(new Error('Stopped'), { name: 'AbortError' }); }
    await sleep(every);
    try {
      const hh = await getJson('/history/' + prompt_id, 8000); no = 0;
      if (hh[prompt_id]) {
        const st = hh[prompt_id].status;
        if (st?.status_str === 'error') {
          const m = (st.messages || []).find((x) => x[0] === 'execution_error');
          throw new Error('ComfyUI failed: ' + (m?.[1]?.exception_message || 'execution error').slice(0, 400) + (/out of memory|oom/i.test(JSON.stringify(m || '')) ? ' — not enough GPU memory. Stop Colibri on the Models screen or lower the size.' : ''));
        }
        if (hh[prompt_id].outputs && Object.keys(hh[prompt_id].outputs).length) { entry = hh[prompt_id]; break; }
      }
      // one that was closed and opened again no longer knows this job, and would be waited for in vain
      if (++round % 6 === 0) {
        const q = await getJson('/queue', 8000);
        if (Array.isArray(q.queue_running)) lost = [...q.queue_running, ...(q.queue_pending || [])].some((x) => x?.[1] === prompt_id) ? 0 : lost + 1;
        if (lost >= 2) throw Object.assign(new Error('ComfyUI no longer has this job. It may have been restarted in between. Try again.'), { lost: true });
      }
    } catch (e) { if (e.lost || /ComfyUI failed/.test(e.message)) throw e; if (refused(e) && ++no >= 3) throw gone(what); }
  }
  if (!entry) throw new Error('ComfyUI took too long to finish.');
  return Object.values(entry.outputs);
  } finally { unfollow(); }
}
async function fetchOut(o) {
  const r = await api(`/view?filename=${encodeURIComponent(o.filename)}&subfolder=${encodeURIComponent(o.subfolder || '')}&type=${encodeURIComponent(o.type || 'temp')}`, {}, 120000);
  if (!r.ok) throw new Error('Could not download the result from ComfyUI (HTTP ' + r.status + ').');
  return Buffer.from(await r.arrayBuffer());
}

// ---------- music: a few words become a song, with ACE-Step 1.5 ----------
const NO_MUSIC = 'This ComfyUI has no music model that A. I. Studio knows. It needs ACE-Step 1.5 (turbo): the model, its two text encoders and its VAE, or the one-file version in models/checkpoints.';
async function musicModel() {
  const [unet, vae, two, one, words, room, out] = await Promise.all(['UNETLoader', 'VAELoader', 'DualCLIPLoader', 'CheckpointLoaderSimple', 'TextEncodeAceStepAudio1.5', 'EmptyAceStep1.5LatentAudio', 'PreviewAudio'].map(nodeInfo));
  if (!words || !room || !out) return null;
  const find = (info, field, re) => listOf(info, field).find((n) => re.test(n)), small = find(two, 'clip_name1', /qwen_?0\.6b_ace15/i), big = find(two, 'clip_name2', /qwen_?1\.7b_ace15/i) || find(two, 'clip_name2', /qwen_?4b_ace15/i);
  const m = { unet: find(unet, 'unet_name', /ace.?step.*1\.5.*turbo/i), vae: find(vae, 'vae_name', /ace.*1\.5.*vae/i), small, big };
  if (Object.values(m).every(Boolean)) return m;
  const ckpt = find(one, 'ckpt_name', /ace.?step.*1\.5.*turbo/i); return ckpt ? { ckpt } : null;
}
function songPlan(m, { style, words, secs, bpm, key, seed }) {
  const [model, clip, vae] = m.ckpt ? [['1', 0], ['1', 1], ['1', 2]] : [['1', 0], ['2', 0], ['3', 0]];
  return {
    ...(m.ckpt ? { 1: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: m.ckpt } } } : {
      1: { class_type: 'UNETLoader', inputs: { unet_name: m.unet, weight_dtype: 'default' } },
      2: { class_type: 'DualCLIPLoader', inputs: { clip_name1: m.small, clip_name2: m.big, type: 'ace', device: 'default' } },
      3: { class_type: 'VAELoader', inputs: { vae_name: m.vae } },
    }),
    4: { class_type: 'ModelSamplingAuraFlow', inputs: { model, shift: 3 } },
    5: { class_type: 'TextEncodeAceStepAudio1.5', inputs: { clip, tags: style, lyrics: words || '[Instrumental]', seed, bpm, duration: secs, timesignature: '4', language: 'en', keyscale: key, generate_audio_codes: true, cfg_scale: 2, temperature: 0.85, top_p: 0.9, top_k: 0, min_p: 0 } },
    6: { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['5', 0] } },
    7: { class_type: 'EmptyAceStep1.5LatentAudio', inputs: { seconds: secs, batch_size: 1 } },
    8: { class_type: 'KSampler', inputs: { model: ['4', 0], positive: ['5', 0], negative: ['6', 0], latent_image: ['7', 0], seed, steps: 8, cfg: 1, sampler_name: 'euler', scheduler: 'simple', denoise: 1 } },
    9: { class_type: 'VAEDecodeAudio', inputs: { samples: ['8', 0], vae } },
    10: { class_type: 'PreviewAudio', inputs: { audio: ['9', 0] } },
  };
}
// gives back the sound itself; src/music.js keeps it
async function song(ask, { signal, onStatus, keep, chatId, onProgress } = {}) {
  const c = cfg(); if (!c.enabled) throw new Error('ComfyUI is turned off in Settings.');
  const mine = (job = asks.find((a) => a.chatId && a.chatId === chatId) || jobFor({ ...ask, kind: 'music' }, chatId)), tell = (p) => { Object.assign(mine, p); try { onProgress?.(p); } catch {} };
  if (mine.stage !== 'Getting ready') tell({ pct: 0, eta: 0, stage: 'Getting ready' });
  try {
    if (!(await status()).running) await start(onStatus, signal);
    const m = await musicModel(); if (!m) throw new Error(NO_MUSIC);
    if (c.free) await freeLlmMemory(onStatus);
    const outs = await carryOut(songPlan(m, ask), { signal, tell: (p) => tell({ ...p, ...(p.stage === 'Drawing' ? { stage: 'Making the music' } : {}) }), what: 'music' }), o = outs.flatMap((x) => x.audio || [])[0];
    if (!o) throw new Error('ComfyUI finished but returned no sound.');
    const sound = await fetchOut(o); if (c.free && !keep) freeModels().catch(() => {});
    return { sound, ext: path.extname(o.filename) || '.flac' };
  } catch (e) { throw refused(e) || /ECONNRESET|UND_ERR_SOCKET/.test(netCode(e)) ? gone('music') : e; } finally { if (job === mine) job = null; }
}

function dataUrl(file) {
  const p = path.join(imgDir(), path.basename(String(file)));
  if (!fs.existsSync(p)) return '';
  return (/\.mp4$/i.test(p) ? 'data:video/mp4;base64,' : /\.jpe?g$/i.test(p) ? 'data:image/jpeg;base64,' : 'data:image/png;base64,') + fs.readFileSync(p).toString('base64');
}
const filePath = (file) => path.join(imgDir(), path.basename(String(file)));

module.exports = { allowed, song, songPlan, announce, current, waiting, progressOf, videoModels, freeModels, status, start, stop, find, generate, dataUrl, filePath, launcherIn, checkpoints, presets };
