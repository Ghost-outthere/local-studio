// Watch folders: a new file that lands in a folder queues a job template, with the file's path filled into {file}, or starts a
// goal that works on a copy of it (autogoals.js).
// Files already in the folder when a rule is made are ignored, and each file is queued once.
const fs = require('fs');
const path = require('path');
const store = require('./store');

const SEEN = () => store.p('watch-seen.json');
const EXT = /^\.?[a-z0-9]{1,6}$/i;
const SCAN_MAX = 3, DAY_MAX = 30, GOALS_MAX = 10, SEEN_KEEP = 400;

// a rule: { id, tpl (template id) or goal: { name, text, model, folder, minutes, allow }, dir, exts: ['mp4','mov'], on, settle (seconds a file must sit unchanged) }
function clean(r = {}) {
  const dir = String(r.dir || '').trim();
  if (!dir) throw new Error('Choose the folder to watch.');
  const goal = r.goal && typeof r.goal === 'object' ? r.goal : null;
  if (goal ? !String(goal.text || '').trim() : !String(r.tpl || '').trim()) throw new Error(goal ? 'Say what is to be done with each new file.' : 'Choose the job template to run.');
  const exts = (Array.isArray(r.exts) ? r.exts : String(r.exts || '').split(/[\s,;]+/)).map((e) => String(e).trim().replace(/^\*?\./, '').toLowerCase()).filter((e) => EXT.test(e));
  return { id: String(r.id || store.uid()), ...(goal ? { goal } : { tpl: String(r.tpl) }), dir, exts: [...new Set(exts)].slice(0, 12), on: r.on !== false, settle: Math.max(5, Math.min(600, Math.round(+r.settle || 20))), ...(r.error ? { error: String(r.error).slice(0, 200) } : {}) };
}
const loadSeen = () => { const v = store.readJSON(SEEN(), {}); return v && typeof v === 'object' ? v : {}; };
const saveSeen = (s) => store.writeJSON(SEEN(), s);
const stamp = (f, st) => `${f}|${st.size}|${Math.round(st.mtimeMs)}`;
const wanted = (rule, name) => !rule.exts.length || rule.exts.includes(path.extname(name).slice(1).toLowerCase());

function listDir(rule) {
  let names = [];
  try { names = fs.readdirSync(rule.dir); } catch { return null; }
  const out = [];
  for (const n of names) {
    if (!wanted(rule, n) || /^~|\.(tmp|part|crdownload)$/i.test(n)) continue;
    const f = path.join(rule.dir, n);
    try { const st = fs.statSync(f); if (st.isFile() && st.size) out.push({ file: f, name: n, st }); } catch {} // an empty one: browsers put it there under the final name while the download still runs
  }
  return out;
}
// everything already there counts as seen, so a new rule does not queue the whole folder
function baseline(rule) {
  const seen = loadSeen(), list = listDir(rule) || [];
  seen[rule.id] = { files: list.map((x) => stamp(x.file, x.st)).slice(-SEEN_KEEP), day: new Date().toDateString(), n: 0, sizes: {} };
  saveSeen(seen);
  return list.length;
}
// files to queue now. A file waits until it has not changed for `settle` seconds and its size is the same as last time.
function scan(rules, now = Date.now()) {
  const seen = loadSeen(), hits = [], problems = [];
  for (const rule of rules) {
    if (!rule.on) continue;
    const st = seen[rule.id] || (seen[rule.id] = { files: [], day: new Date().toDateString(), n: 0, sizes: {} });
    if (st.day !== new Date(now).toDateString()) { st.day = new Date(now).toDateString(); st.n = 0; }
    const list = listDir(rule);
    if (!list) { problems.push({ rule, error: 'The folder cannot be read.' }); continue; }
    let took = 0;
    for (const x of list.sort((a, b) => a.st.mtimeMs - b.st.mtimeMs)) {
      const key = stamp(x.file, x.st);
      if (st.files.includes(key)) continue;
      const quiet = now - x.st.mtimeMs >= rule.settle * 1000, sameSize = st.sizes[x.file] === x.st.size;
      st.sizes[x.file] = x.st.size;
      if (!quiet || !sameSize) continue;                       // still being written, or just appeared: look again next time
      const day = rule.goal ? GOALS_MAX : DAY_MAX; if (took >= SCAN_MAX || st.n >= day) { if (st.n >= day) problems.push({ rule, error: `Stopped for today after ${day} files.` }); break; }
      st.files.push(key); delete st.sizes[x.file]; st.n++; took++;
      hits.push({ rule, file: x.file, name: x.name });
    }
    st.files = st.files.slice(-SEEN_KEEP);
    for (const f of Object.keys(st.sizes)) if (!list.some((x) => x.file === f)) delete st.sizes[f];
  }
  saveSeen(seen);
  return { hits, problems };
}
const forget = (id) => { const s = loadSeen(); delete s[id]; saveSeen(s); };
module.exports = { clean, baseline, scan, forget, SCAN_MAX, DAY_MAX, GOALS_MAX };
