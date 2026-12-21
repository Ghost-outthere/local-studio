// Review a finished job's output: keep or discard each file, or send one to the post queue.
// Only files inside the job's own output folder can be touched, and "discard" goes to the Recycle Bin.
const fs = require('fs');
const path = require('path');
const store = require('./store');

const F = () => store.p('job-review.json');
const KINDS = { image: /\.(png|jpe?g|webp|gif|bmp)$/i, video: /\.(mp4|mov|webm|mkv|avi|m4v)$/i, audio: /\.(wav|mp3|flac|ogg|m4a)$/i };
const kindOf = (n) => (KINDS.image.test(n) ? 'image' : KINDS.video.test(n) ? 'video' : KINDS.audio.test(n) ? 'audio' : '');
const load = () => { const v = store.readJSON(F(), {}); return v && typeof v === 'object' ? v : {}; };

const inside = (dir, file) => { const d = path.resolve(dir), f = path.resolve(file); return f !== d && f.toLowerCase().startsWith(d.toLowerCase() + path.sep); };

// media files made by the run: in the output folder (two levels deep), changed since the job began
function files(outDir, { since = 0, until = 0, limit = 80 } = {}) {
  const out = [];
  const walk = (dir, depth) => {
    let names = []; try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of names) {
      const f = path.join(dir, e.name);
      if (e.isDirectory() && depth < 2) walk(f, depth + 1);
      else if (e.isFile() && kindOf(e.name)) {
        try { const st = fs.statSync(f); if (st.mtimeMs >= since - 60000 && (!until || st.mtimeMs <= until + 5 * 60000)) out.push({ file: f, name: e.name, kind: kindOf(e.name), size: st.size, when: Math.round(st.mtimeMs) }); } catch {}
      }
    }
  };
  if (outDir) walk(outDir, 0);
  return out.sort((a, b) => b.when - a.when).slice(0, limit);
}
function get(job) {
  if (!job) throw new Error('That job is no longer on the list.');
  if (!job.outDir) throw new Error('This job has no output folder, so there is nothing to review. Set an output folder on its template.');
  const verdicts = load()[job.id] || {};
  const list = files(job.outDir, { since: job.begun || job.started || 0, until: job.ended || 0 }).map((x) => ({ ...x, verdict: verdicts[x.file] || '' }));
  // files already discarded are gone from disk but stay listed, so the list does not shrink under you
  for (const [f, v] of Object.entries(verdicts)) if (v === 'discard' && !list.some((x) => x.file === f)) list.push({ file: f, name: path.basename(f), kind: kindOf(f), size: 0, when: 0, verdict: 'discard', gone: true });
  return { id: job.id, title: job.title, outDir: job.outDir, files: list, undecided: list.filter((x) => !x.verdict).length };
}
// verdict: keep | discard | clear. `trash(file)` moves to the Recycle Bin.
async function decide(job, file, verdict, trash) {
  if (!job || !job.outDir) throw new Error('That job has no output folder.');
  if (!['keep', 'discard', 'clear'].includes(verdict)) throw new Error('Choose keep or discard.');
  file = path.resolve(String(file || ''));
  if (!inside(job.outDir, file) || !kindOf(file)) throw new Error('That file is not one of this job’s outputs.');
  const all = load(), mine = all[job.id] || (all[job.id] = {});
  if (verdict === 'discard') { if (fs.existsSync(file)) await trash(file); mine[file] = 'discard'; }
  else if (verdict === 'keep') { if (!fs.existsSync(file)) throw new Error('That file is gone.'); mine[file] = 'keep'; }
  else delete mine[file];
  const ids = Object.keys(all); if (ids.length > 150) for (const k of ids.slice(0, ids.length - 150)) delete all[k];
  store.writeJSON(F(), all);
  return { file, verdict: verdict === 'clear' ? '' : verdict };
}
// a path the post queue may be offered: a kept or undecided video from this job, never a discarded one
function forQueue(job, file) {
  if (!job || !job.outDir) throw new Error('That job has no output folder.');
  file = path.resolve(String(file || ''));
  if (!inside(job.outDir, file) || kindOf(file) !== 'video') throw new Error('Only a video from this job can go to the post queue.');
  if (!fs.existsSync(file)) throw new Error('That file is gone.');
  if ((load()[job.id] || {})[file] === 'discard') throw new Error('You discarded that file.');
  return file;
}
module.exports = { files, get, decide, forQueue, kindOf, inside };
