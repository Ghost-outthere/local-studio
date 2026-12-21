// Keeps an output folder from filling the disk: "keep the newest 20 pictures and clips in this folder".
// Only media files directly in the folder are touched, never folders, and never anything outside the folder.
const fs = require('fs');
const path = require('path');
const store = require('./store');

const MEDIA = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'mp4', 'mov', 'webm', 'mkv', 'avi', 'wav', 'mp3', 'flac', 'latent'];
const lc = (p) => path.resolve(p).toLowerCase().replace(/[\\/]+$/, '');

// folders that must never be cleaned, because they hold the user's own things or the system
function refusal(dir) {
  const d = lc(dir);
  if (path.parse(path.resolve(dir)).root.toLowerCase().replace(/[\\/]+$/, '') === d) return 'That is the whole drive. Choose the folder the job writes its files to.';
  const home = process.env.USERPROFILE ? lc(process.env.USERPROFILE) : '';
  const bad = [home, home && path.join(home, 'Desktop'), home && path.join(home, 'Documents'), home && path.join(home, 'Downloads'), home && path.join(home, 'Pictures'), home && path.join(home, 'Videos'),
    process.env.SystemRoot, process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.APPDATA, process.env.LOCALAPPDATA, store.dataDir && store.dataDir()].filter(Boolean).map(lc);
  if (bad.includes(d)) return 'That folder is one A. I. Studio will not clean (it is a system folder, your own documents folder or the app\'s data). Choose the folder a job writes to.';
  const here = lc(store.dataDir ? store.dataDir() : '');
  if (here && (d === here || d.startsWith(here + path.sep))) return 'That is where A. I. Studio keeps its own data.';
  return '';
}

function plan({ dir, keep, exts } = {}) {
  dir = String(dir || '').trim();
  if (!dir) throw new Error('Choose a folder.');
  const bad = refusal(dir); if (bad) throw new Error(bad);
  if (!(Math.round(+keep) >= 1)) throw new Error('Keep at least one file.');
  keep = Math.min(100000, Math.round(+keep));
  let st; try { st = fs.statSync(dir); } catch {}
  if (!st || !st.isDirectory()) throw new Error(`The folder ${dir} does not exist.`);
  const ok = new Set((Array.isArray(exts) && exts.length ? exts : MEDIA).map((e) => String(e).toLowerCase().replace(/^\./, '')));
  const files = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!e.isFile() || !ok.has(path.extname(e.name).slice(1).toLowerCase())) continue;
    try { const s = fs.statSync(path.join(dir, e.name)); files.push({ name: e.name, size: s.size, mtime: s.mtimeMs }); } catch {}
  }
  files.sort((a, b) => b.mtime - a.mtime || a.name.localeCompare(b.name));
  const remove = files.slice(keep);
  return { dir: path.resolve(dir), total: files.length, keep: Math.min(keep, files.length), remove, bytes: remove.reduce((n, f) => n + f.size, 0) };
}

async function run(opts = {}, trash) {
  const p = plan(opts);
  let removed = 0, bytes = 0, failed = 0;
  for (const f of p.remove) {
    const full = path.join(p.dir, f.name);
    if (path.dirname(path.resolve(full)).toLowerCase() !== p.dir.toLowerCase()) { failed++; continue; }
    try { if (opts.recycle !== false && trash) await trash(full); else fs.unlinkSync(full); removed++; bytes += f.size; } catch { failed++; }
  }
  return { removed, bytes, failed, dir: p.dir, recycled: opts.recycle !== false && !!trash };
}

// makes a few throwaway files in a scratch folder and cleans them with the Recycle Bin switched on,
// to see that it really works on this PC before a real rule relies on it
async function selfTest(trash) {
  const os = require('os'), steps = [], add = (name, ok, detail = '') => steps.push({ name, ok: !!ok, detail });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-studio-cleanup-test-'));
  try {
    for (let i = 1; i <= 4; i++) { const f = path.join(dir, `test${i}.png`); fs.writeFileSync(f, 'x'.repeat(2000)); const t = new Date(Date.now() - (10 - i) * 60000); fs.utimesSync(f, t, t); }
    add('Made four test pictures in a scratch folder', fs.readdirSync(dir).length === 4, dir);
    const p = plan({ dir, keep: 2 });
    add('The rule picks the two oldest', p.remove.map((f) => f.name).join() === 'test2.png,test1.png', p.remove.map((f) => f.name).join());
    let res; try { res = await run({ dir, keep: 2, recycle: true }, trash); } catch (e) { add('Moving them to the Recycle Bin', false, String(e.message || e)); return { ok: false, steps }; }
    add('Moving them to the Recycle Bin', res.removed === 2 && res.failed === 0 && res.recycled, `${res.removed} moved, ${res.failed} failed`);
    const left = fs.readdirSync(dir).sort().join();
    add('They are gone from the folder and the newest two stay', left === 'test3.png,test4.png', left);
  } finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
  return { ok: steps.every((s) => s.ok), steps, note: 'Two tiny test files are now in your Recycle Bin. You can empty them.' };
}
const rules = () => store.getSettings().cleanupRules || [];
function clean(r = {}) {
  const dir = String(r.dir || '').trim(), bad = dir && refusal(dir);
  if (!String(r.name || '').trim()) throw new Error('Give the rule a name.');
  if (!dir) throw new Error('Choose the folder to keep tidy.');
  if (bad) throw new Error(bad);
  return { id: r.id || store.uid(), name: String(r.name).trim().slice(0, 60), dir, keep: Math.max(1, Math.min(100000, Math.round(+r.keep || 20))), recycle: r.recycle !== false };
}
module.exports = { selfTest, plan, run, rules, clean, refusal, MEDIA };
