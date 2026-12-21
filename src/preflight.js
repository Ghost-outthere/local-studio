// Checks a GPU job before it starts, so a mistake shows up now and not three hours in:
// the folder and script exist, the disk has room, ComfyUI can be started, nothing outside the app is holding the card.
const fs = require('fs');
const path = require('path');
const store = require('./store');

const GB = 1024 ** 3;
const FILE_RE = /[^\s"'`;|&()<>=,]+\.(?:py|ps1|bat|cmd|js|json|yaml|yml|txt|csv)\b/gi;
// the script a command runs first, e.g. "python render.py x.json" -> render.py
const FIRST_SCRIPT = /^\s*(?:&\s*)?(?:(?:python[\d.]*|py|node)\s+(?:-\S+\s+)*|(?:pwsh|powershell(?:\.exe)?)\s+(?:-\S+\s+)*(?:-File\s+)?)?["']?([^\s"']+\.(?:py|ps1|bat|cmd|js))["']?/i;

function freeBytes(dir) {
  try { const s = fs.statfsSync(dir); return Number(s.bavail) * Number(s.bsize); } catch { return null; }
}
const resolve = (cwd, f) => path.resolve(cwd || process.env.USERPROFILE || '.', f);

// total size of the files in a folder (and the ones below it), counting at most `cap` entries
function dirSize(dir, cap = 30000) {
  let n = 0, seen = 0; const stack = [dir];
  while (stack.length && seen < cap) {
    const d = stack.pop(); let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) { if (++seen > cap) break; const f = path.join(d, e.name); if (e.isDirectory()) stack.push(f); else if (e.isFile()) { try { n += fs.statSync(f).size; } catch {} } }
  }
  return n;
}
// the checks that need nothing but the file system
function quick({ command, cwd, comfy = true, hasAfter = false, outDir = '', expectBytes = 0 } = {}) {
  const blockers = [], warnings = [];
  const base = cwd ? path.resolve(cwd) : '';
  if (base) { let st; try { st = fs.statSync(base); } catch {} if (!st || !st.isDirectory()) blockers.push(`The working folder ${base} does not exist.`); }
  const first = String(command || '').match(FIRST_SCRIPT);
  if (first && !/^[a-z]+:\/\//i.test(first[1])) {
    const f = resolve(base, first[1]);
    if (!fs.existsSync(f)) (hasAfter ? warnings : blockers).push(`The script ${f} was not found${hasAfter ? ' (it may be made by the job before this one)' : ''}.`);
  }
  const seen = new Set(first ? [resolve(base, first[1])] : []);
  for (const m of String(command || '').match(FILE_RE) || []) {
    if (/^[a-z]+:\/\//i.test(m) || /^-/.test(m)) continue;
    const f = resolve(base, m);
    if (seen.has(f) || fs.existsSync(f) || /[*?$%{}\[\]]/.test(m)) continue;
    seen.add(f); warnings.push(`${f} was not found.`);
    if (warnings.length >= 4) break;
  }
  const s = store.getSettings();
  const free = freeBytes(base && fs.existsSync(base) ? base : (s.comfyDir && fs.existsSync(s.comfyDir) ? s.comfyDir : process.env.USERPROFILE || '.'));
  // how much this job usually writes, from its past runs
  if (expectBytes > 0) {
    const where = outDir && fs.existsSync(outDir) ? freeBytes(outDir) : free;
    if (where !== null && where < expectBytes * 1.1) warnings.push(`This job usually writes about ${(expectBytes / GB).toFixed(1)} GB and only ${(where / GB).toFixed(1)} GB is free${outDir ? ' where it writes' : ''}.`);
  }
  if (free !== null) {
    if (free < 2 * GB) blockers.push(`Only ${(free / GB).toFixed(1)} GB of disk space is free. A batch of pictures or clips needs more than that.`);
    else if (free < 10 * GB) warnings.push(`Only ${(free / GB).toFixed(1)} GB of disk space is free. A long batch may fill it.`);
  }
  if (comfy && s.comfyEnabled !== false && s.comfyDir && !fs.existsSync(s.comfyDir)) blockers.push(`The ComfyUI folder ${s.comfyDir} (Settings → Pictures) does not exist.`);
  return { blockers, warnings };
}

// everything, including what only the running programs can tell
async function check(job) {
  const r = quick(job), s = store.getSettings();
  try {
    const gpu = require('./gpu'), comfyMod = require('./comfy');
    if (job.comfy !== false && s.comfyEnabled !== false) {
      const up = (await comfyMod.status().catch(() => ({ running: false }))).running;
      if (!up && !s.comfyDir) r.blockers.push('ComfyUI is not running and no ComfyUI folder is set in Settings, so A. I. Studio cannot start it.');
    }
    const st = await gpu.status();
    if (st.vram && !st.colibri.running && !st.comfy.running && !st.busy && st.vram.usedMB > st.vram.totalMB * 0.6) r.warnings.push(`Something outside A. I. Studio is using ${(st.vram.usedMB / 1024).toFixed(1)} of ${(st.vram.totalMB / 1024).toFixed(0)} GB on the graphics card, so the job may run out of memory.`);
  } catch { /* the checks above still count */ }
  return { ok: !r.blockers.length, ...r };
}

module.exports = { quick, check, dirSize, FIRST_SCRIPT };
