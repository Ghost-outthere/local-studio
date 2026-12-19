// Free disk space: a full disk makes uploads, backups and saves fail in confusing ways, so it is watched.
const fs = require('fs');
const path = require('path');

const GB = 1024 ** 3;
const rootOf = (p) => { try { return path.parse(path.resolve(String(p))).root || ''; } catch { return ''; } };
function space(p) {
  if (process.env.LS_DISK_FREE_GB) return { free: Number(process.env.LS_DISK_FREE_GB) * GB, total: 100 * GB }; // tests only: pretend the disk is nearly full
  try { const s = fs.statfsSync(p); return { free: Number(s.bavail) * Number(s.bsize), total: Number(s.blocks) * Number(s.bsize) }; }
  catch { return null; } // a drive that is not there (an unplugged disk) is not a problem to report
}

// one entry per drive that any of these folders or files lives on
function check(paths, minBytes) {
  const out = new Map();
  for (const p of paths) {
    const root = rootOf(p);
    if (!root || out.has(root)) continue;
    const s = space(root);
    if (s) out.set(root, { drive: root.replace(/[\\/]+$/, '') || root, free: s.free, total: s.total, low: s.free < minBytes });
  }
  return [...out.values()];
}

// how much a folder holds, without ever running for long on a huge tree
async function sizeOf(dir, { maxFiles = 40000, ms = 4000 } = {}) {
  const end = Date.now() + ms;
  let bytes = 0, files = 0, partial = false;
  const todo = [dir];
  while (todo.length) {
    if (files > maxFiles || Date.now() > end) { partial = true; break; }
    const d = todo.pop();
    let list = [];
    try { list = await fs.promises.readdir(d, { withFileTypes: true }); } catch { continue; }
    for (const e of list) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) todo.push(f);
      else if (e.isFile()) { try { bytes += (await fs.promises.stat(f)).size; files++; } catch {} }
    }
  }
  return { bytes, files, partial };
}

const gb = (b) => Math.round((b / GB) * 10) / 10;
module.exports = { GB, check, space, sizeOf, rootOf, gb };
