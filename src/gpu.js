// Sharing one graphics card between Colibri (the chat model) and ComfyUI (pictures and video).
// They cannot both be in memory, so a job that needs ComfyUI first unloads Colibri, runs, closes the ComfyUI it
// started, and leaves Colibri to start again on its own: the agent loop calls backends.ensureRunning before every step.
const { spawn, execFile } = require('child_process');
const store = require('./store');
const backends = require('./backends');
const comfy = require('./comfy');

const enabled = () => store.getSettings().gpuHandoff !== false;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Make room for ComfyUI. Returns what was unloaded, for the message that goes back to the model.
async function makeRoom({ chat, notice } = {}) {
  const did = { colibri: false, note: '' };
  if (!enabled()) return did;
  const st = await backends.status({ quick: true }).catch(() => ({ running: false }));
  if (!st.running) return did;
  // a Colibri this chat is not using, and that is busy with someone else's request, is left alone
  const mine = backends.owns(chat?.model);
  if (!mine && (st.health?.active || st.health?.queued)) { did.note = 'Colibri is busy with another request, so it was left running'; return did; }
  notice?.('Unloading Colibri so ComfyUI can use the graphics card…');
  await backends.stop();
  did.colibri = true;
  await sleep(1500); // let the card hand its memory back
  return did;
}

// Run fn with the graphics card to ComfyUI. needComfy starts the configured ComfyUI if it is not already up,
// and closes it again afterwards only if this call started it.
async function withGpu({ chat, notice, needComfy = true }, fn) {
  const did = await makeRoom({ chat, notice });
  did.startedComfy = false;
  try {
    if (needComfy && !(await comfy.status()).running) { await comfy.start(notice); did.startedComfy = true; }
    return await fn(did);
  } finally {
    if (did.startedComfy) { notice?.('Closing ComfyUI so the chat model can come back…'); await comfy.stop().catch(() => {}); await sleep(1500); }
  }
}

// Words for the model: what just happened, so it does not think memory is still short.
function summary(did) {
  const bits = [];
  if (did.colibri) bits.push('Colibri was unloaded for this job and reloads by itself before your next step');
  if (did.startedComfy) bits.push('ComfyUI was started for it and has been closed again');
  if (did.note) bits.push(did.note);
  return bits.length ? `[${bits.join('; ')}.]` : '';
}

function killTree(pid) { try { execFile('taskkill', ['/PID', String(pid), '/T', '/F'], () => {}); } catch {} }

// Run a PowerShell command that may take a long time (a whole batch of pictures or clips).
function runCommand({ command, cwd, minutes = 60, signal }) {
  return new Promise((resolve) => {
    const mins = Math.max(1, Math.min(240, Math.round(+minutes || 60)));
    if (signal?.aborted) return resolve({ out: 'Stopped before the job started.', code: -1, timedOut: false, mins });
    const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { cwd: cwd || process.env.USERPROFILE, windowsHide: true });
    let out = '', over = false;
    const add = (d) => { out += d.toString(); if (out.length > 60000) out = out.slice(-60000); };
    ps.stdout.on('data', add); ps.stderr.on('data', add);
    const kill = () => killTree(ps.pid);
    const t = setTimeout(() => { over = true; kill(); }, mins * 60000);
    signal?.addEventListener('abort', kill, { once: true });
    ps.on('close', (code) => { clearTimeout(t); resolve({ out, code, timedOut: over, mins }); });
    ps.on('error', (e) => { clearTimeout(t); resolve({ out: 'Error: ' + e.message, code: -1, timedOut: false, mins }); });
  });
}

async function runJob({ command, cwd, start_comfyui, minutes }, { signal, chat, notice, clip }) {
  if (!String(command || '').trim()) throw new Error('Give the PowerShell command that does the job.');
  const comfyOn = start_comfyui !== false && comfy_enabled();
  let res, did;
  await withGpu({ chat, notice, needComfy: comfyOn }, async (d) => {
    did = d;
    notice?.('Running the job… this can take a long time. You can keep using A. I. Studio meanwhile.');
    res = await runCommand({ command, cwd, minutes, signal });
  });
  const tail = res.timedOut ? `\n[stopped: it ran longer than ${res.mins} minutes]` : '';
  return `${clip(res.out)}${tail}\n[exit ${res.code}]\n${summary(did)}`.trim();
}
const comfy_enabled = () => store.getSettings().comfyEnabled !== false;

module.exports = { enabled, makeRoom, withGpu, summary, runCommand, runJob };
