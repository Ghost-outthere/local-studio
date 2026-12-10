// ComfyUI integration: talks to a ComfyUI server over its HTTP API (default http://127.0.0.1:8188),
// can start a local portable install, and turns a text prompt into an image with a standard
// text-to-image workflow built from whatever checkpoint is installed.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const store = require('./store');
const ollama = require('./ollama');

const cfg = () => {
  const s = store.getSettings();
  return {
    enabled: s.comfyEnabled !== false,
    url: String(s.comfyUrl || 'http://127.0.0.1:8188').replace(/\/+$/, ''),
    dir: s.comfyDir || '', checkpoint: s.comfyCheckpoint || '',
    free: s.comfyFree !== false, size: Number(s.comfySize) || 1024,
  };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(p, opts = {}, ms = 8000) {
  const c = cfg();
  const r = await fetch(c.url + p, { ...opts, signal: opts.signal || AbortSignal.timeout(ms) });
  return r;
}
const getJson = async (p, ms) => { const r = await api(p, {}, ms); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); };

// ---------- install detection & lifecycle ----------
function launcherIn(dir) {
  if (!dir || !fs.existsSync(dir)) return null;
  for (const f of ['run_nvidia_gpu.bat', 'run_cpu.bat']) if (fs.existsSync(path.join(dir, f))) return { kind: 'bat', file: path.join(dir, f), cwd: dir };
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
  } catch (e) { out.error = String(e.message || e); }
  return out;
}
async function checkpoints() {
  const j = await getJson('/object_info/CheckpointLoaderSimple', 5000);
  const list = j?.CheckpointLoaderSimple?.input?.required?.ckpt_name?.[0];
  return Array.isArray(list) ? list : [];
}
async function start(onStatus) {
  if ((await status()).running) return { already: true };
  const c = cfg(), L = launcherIn(c.dir);
  if (!L) throw new Error('ComfyUI isnâ€™t running and no ComfyUI folder is set. Choose its folder in Settings â†’ ComfyUI.');
  onStatus?.('Starting ComfyUIâ€¦ (the first start can take a minute or two)');
  const port = (() => { try { return new URL(c.url).port || '8188'; } catch { return '8188'; } })();
  if (L.kind === 'bat') started = spawn('cmd.exe', ['/c', L.file], { cwd: L.cwd, windowsHide: true, detached: true, stdio: 'ignore' });
  else started = spawn(L.py, ['-s', L.main, '--windows-standalone-build', '--port', port], { cwd: L.cwd, windowsHide: true, detached: true, stdio: 'ignore' });
  started.unref();
  for (let i = 0; i < 120; i++) { await sleep(2500); if ((await status()).running) return { started: true }; }
  throw new Error('ComfyUI was started but did not answer within 5 minutes.');
}
function stop() {
  return new Promise((resolve) => {
    if (!started?.pid) return resolve({ note: 'Local Studio did not start this ComfyUI, so it is left running. Close it from its own window.' });
    execFile('taskkill', ['/PID', String(started.pid), '/T', '/F'], () => { started = null; resolve({ stopped: true }); });
  });
}

// ---------- generation ----------
function recipe(name) {
  if (/flux/i.test(name)) return { steps: /schnell/i.test(name) ? 4 : 20, cfg: 1, sampler: 'euler', scheduler: 'simple', flux: true };
  if (/turbo|lightning|lcm|hyper/i.test(name)) return { steps: 6, cfg: 2, sampler: 'euler_ancestral', scheduler: 'normal' };
  return { steps: 25, cfg: 7, sampler: 'dpmpp_2m', scheduler: 'karras' };
}
const imgDir = () => { const d = store.p('images'); fs.mkdirSync(d, { recursive: true }); return d; };

async function freeLlmMemory(onStatus) {
  try {
    const loaded = (await ollama.ps()).models || [];
    if (!loaded.length) return;
    onStatus?.('Freeing GPU memory from loaded language modelsâ€¦');
    for (const m of loaded) await ollama.unload(m.name).catch(() => {});
    await sleep(1500);
  } catch {}
}

async function generate({ prompt, negative = '', width, height, steps, seed, checkpoint }, { signal, onStatus } = {}) {
  const c = cfg();
  if (!c.enabled) throw new Error('ComfyUI is turned off in Settings.');
  prompt = String(prompt || '').trim();
  if (!prompt) throw new Error('Describe the image you want.');
  const t0 = Date.now();
  if (!(await status()).running) await start(onStatus);
  const cks = await checkpoints();
  if (!cks.length) throw new Error('ComfyUI has no checkpoint models. Put one in its models/checkpoints folder, then try again.');
  const ck = [checkpoint, c.checkpoint].find((x) => x && cks.includes(x)) || cks[0];
  const rc = recipe(ck);
  width = Math.max(512, Math.min(2048, Math.round((width || c.size) / 8) * 8));
  height = Math.max(512, Math.min(2048, Math.round((height || c.size) / 8) * 8));
  seed = Number.isFinite(+seed) && seed !== undefined && seed !== null && seed !== '' ? Math.floor(+seed) : crypto.randomInt(0, 2 ** 31);
  let latent = 'EmptyLatentImage';
  if (rc.flux) { try { const r = await api('/object_info/EmptySD3LatentImage', {}, 4000); if (r.ok) latent = 'EmptySD3LatentImage'; } catch {} }
  if (c.free) await freeLlmMemory(onStatus);
  const wf = {
    1: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: ck } },
    2: { class_type: 'CLIPTextEncode', inputs: { text: prompt, clip: ['1', 1] } },
    3: { class_type: 'CLIPTextEncode', inputs: { text: negative, clip: ['1', 1] } },
    4: { class_type: latent, inputs: { width, height, batch_size: 1 } },
    5: { class_type: 'KSampler', inputs: { model: ['1', 0], positive: ['2', 0], negative: ['3', 0], latent_image: ['4', 0], seed, steps: steps || rc.steps, cfg: rc.cfg, sampler_name: rc.sampler, scheduler: rc.scheduler, denoise: 1 } },
    6: { class_type: 'VAEDecode', inputs: { samples: ['5', 0], vae: ['1', 2] } },
    // PreviewImage keeps results in ComfyUI's temp folder instead of its output folder
    7: { class_type: 'PreviewImage', inputs: { images: ['6', 0] } },
  };
  onStatus?.(`Generating with ${ck.replace(/\.(safetensors|ckpt)$/i, '')} (${width}Ã—${height})â€¦ the first image also loads the model, which can take a while.`);
  let r = await api('/prompt', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: wf, client_id: 'local-studio' }), signal }, 30000);
  if (!r.ok) {
    let msg = await r.text(); try { const j = JSON.parse(msg); msg = Object.values(j.node_errors || {}).map((n) => (n.errors || []).map((e) => e.message + (e.details ? ' (' + e.details + ')' : '')).join('; ')).filter(Boolean).join(' | ') || j.error?.message || msg; } catch {}
    throw new Error('ComfyUI rejected the job: ' + String(msg).slice(0, 400));
  }
  const { prompt_id } = await r.json();
  let entry = null;
  const deadline = Date.now() + 25 * 60 * 1000;
  while (Date.now() < deadline) {
    if (signal?.aborted) { api('/interrupt', { method: 'POST' }, 3000).catch(() => {}); throw Object.assign(new Error('Stopped'), { name: 'AbortError' }); }
    await sleep(900);
    try {
      const h = await getJson('/history/' + prompt_id, 6000);
      if (h[prompt_id]) {
        const st = h[prompt_id].status;
        if (st?.status_str === 'error') {
          const m = (st.messages || []).find((x) => x[0] === 'execution_error');
          throw new Error('ComfyUI failed: ' + (m?.[1]?.exception_message || 'execution error').slice(0, 400) + (/out of memory|oom/i.test(JSON.stringify(m || '')) ? ' â€” not enough GPU memory. Stop Colibri on the Models screen or lower the image size.' : ''));
        }
        if (h[prompt_id].outputs && Object.keys(h[prompt_id].outputs).length) { entry = h[prompt_id]; break; }
      }
    } catch (e) { if (/ComfyUI failed/.test(e.message)) throw e; }
  }
  if (!entry) throw new Error('ComfyUI took too long to finish this image.');
  const im = Object.values(entry.outputs).flatMap((o) => o.images || [])[0];
  if (!im) throw new Error('ComfyUI finished but returned no image.');
  const vr = await api(`/view?filename=${encodeURIComponent(im.filename)}&subfolder=${encodeURIComponent(im.subfolder || '')}&type=${encodeURIComponent(im.type || 'temp')}`, {}, 30000);
  if (!vr.ok) throw new Error('Could not download the image from ComfyUI (HTTP ' + vr.status + ').');
  const file = crypto.randomUUID() + '.png';
  fs.writeFileSync(path.join(imgDir(), file), Buffer.from(await vr.arrayBuffer()));
  if (c.free) api('/free', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ unload_models: true, free_memory: true }) }, 5000).catch(() => {});
  return { file, prompt, negative, width, height, seed, checkpoint: ck, ms: Date.now() - t0 };
}

function dataUrl(file) {
  const p = path.join(imgDir(), path.basename(String(file)));
  if (!fs.existsSync(p)) return '';
  return 'data:image/png;base64,' + fs.readFileSync(p).toString('base64');
}
const filePath = (file) => path.join(imgDir(), path.basename(String(file)));

module.exports = { status, start, stop, find, generate, dataUrl, filePath, launcherIn, checkpoints };
