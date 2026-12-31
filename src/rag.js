// Local document library (RAG): extract -> chunk -> embed with an Ollama embedding model -> cosine search.
const fs = require('fs');
const path = require('path');
const store = require('./store');
const ollama = require('./ollama');

const TEXT_EXT = new Set(['.txt', '.md', '.markdown', '.csv', '.tsv', '.json', '.jsonl', '.yaml', '.yml', '.toml', '.ini', '.log', '.xml', '.html', '.htm', '.rst', '.tex',
  '.js', '.mjs', '.ts', '.tsx', '.jsx', '.py', '.java', '.c', '.h', '.cpp', '.hpp', '.cs', '.go', '.rs', '.rb', '.php', '.sh', '.ps1', '.bat', '.sql', '.css', '.scss', '.swift', '.kt', '.lua', '.r']);
const RICH_EXT = new Set(['.pdf', '.docx', '.docm', '.xlsx', '.xlsm', '.pptx']);
const SKIP_DIRS = /^(node_modules|\.git|\.venv|venv|__pycache__|dist|build|\.next|\.cache)$/i;
const MAX_FILE = 25 * 1024 * 1024, MAX_FILES = 3000;
const PREFERRED = ['nomic-embed-text', 'bge-m3', 'mxbai-embed-large', 'embeddinggemma', 'granite-embedding', 'all-minilm'];

const dir = (id) => store.p('library', id);
const metaFile = (id) => path.join(dir(id), 'meta.json');
const chunkFile = (id) => path.join(dir(id), 'chunks.json');
const cache = new Map(); // id -> { chunks:[{f,n,t,vec}] }
const busy = new Set(), at = new Map(); // at: how far it is, for whoever asks in between
let notify = () => {};
const halt = new Set(), soft = new Map(); // halt: somebody pressed Stop; soft: what reads by itself, with its end to wait for
const setNotifier = (fn) => { notify = (e) => { if (['done', 'error'].includes(e.phase)) at.delete(e.id); else at.set(e.id, e); fn(e); }; };
const working = () => [...busy].map((id) => ({ id, name: get(id)?.name || 'Library', done: at.get(id)?.done || 0, total: at.get(id)?.total || 0 }));

function ensureRoot() { fs.mkdirSync(store.p('library'), { recursive: true }); }
function list() {
  ensureRoot();
  const out = [];
  for (const e of fs.readdirSync(store.p('library'), { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const m = store.readJSON(path.join(store.p('library'), e.name, 'meta.json'), null);
    if (m) out.push({ ...m, indexing: busy.has(m.id) });
  }
  return out.sort((a, b) => a.created - b.created);
}
const get = (id) => store.readJSON(metaFile(id), null);

async function pickEmbedModel() {
  const want = store.getSettings().embedModel;
  const models = await ollama.listModels();
  const emb = models.filter((m) => m.embedding);
  if (want && emb.some((m) => m.name === want)) return want;
  for (const p of PREFERRED) { const m = emb.find((x) => x.name.startsWith(p)); if (m) return m.name; }
  if (emb[0]) return emb[0].name;
  throw new Error('No embedding model is installed. Download one on the Models screen (for example nomic-embed-text).');
}

function create(name) {
  ensureRoot();
  const id = store.uid();
  fs.mkdirSync(dir(id), { recursive: true });
  const meta = { id, name: name || 'Documents', created: Date.now(), embedModel: '', sources: [], files: {}, chunkCount: 0 };
  store.writeJSON(metaFile(id), meta);
  store.writeJSON(chunkFile(id), []);
  return meta;
}
function remove(id) {
  halt.add(id); if (!busy.has(id)) halt.delete(id);
  cache.delete(id);
  const d = dir(id);
  if (path.dirname(d) === store.p('library') && fs.existsSync(d)) fs.rmSync(d, { recursive: true, force: true });
}
function rename(id, name) { const m = get(id); if (m) { m.name = name; store.writeJSON(metaFile(id), m); } }

// ---------- extraction ----------
const stripHtml = (h) => h.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<\/(p|div|h\d|li|tr|br)>/gi, '\n').replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/[ \t]+/g, ' ');

async function extract(file) {
  const ext = path.extname(file).toLowerCase();
  const st = fs.statSync(file);
  if (st.size > MAX_FILE) throw new Error('file is larger than 25 MB');
  const old = require('./docs').outdated(file); if (old) throw new Error(old);
  if (RICH_EXT.has(ext)) { const d = await require('./docs').read(file); if (d.scan) throw new Error('it is a scan: there are no words in it, only pictures of pages'); return d.text; }
  const buf = fs.readFileSync(file);
  const t = require('./textfile').decode(buf)?.text; if (t === undefined) throw new Error('looks like a binary file');
  return ext === '.html' || ext === '.htm' ? stripHtml(t) : t;
}

function chunkText(text, size = 900, overlap = 140) {
  text = text.replace(/\r\n/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!text) return [];
  const out = [];
  let cur = '';
  const flush = () => { if (cur.trim().length > 20) out.push(cur.trim()); };
  const tail = (s) => { const t = s.slice(-overlap); const i = t.search(/\s/); return i > 0 ? t.slice(i + 1) : t; };
  for (const para of text.split(/\n\n/)) {
    if ((cur + '\n\n' + para).length <= size) { cur = cur ? cur + '\n\n' + para : para; continue; }
    flush();
    cur = cur ? tail(cur) : '';
    if (para.length > size) {
      for (let i = 0; i < para.length; i += size - overlap) { const piece = para.slice(i, i + size); out.push(piece.trim()); }
      cur = tail(para);
    } else cur = cur ? cur + '\n\n' + para : para;
  }
  flush();
  return out;
}

// ---------- embedding ----------
const prefixDoc = (model) => (/nomic-embed/.test(model) ? 'search_document: ' : '');
const prefixQuery = (model) => (/nomic-embed/.test(model) ? 'search_query: ' : '');
function normalize(v) { let n = 0; for (const x of v) n += x * x; n = Math.sqrt(n) || 1; const f = new Float32Array(v.length); for (let i = 0; i < v.length; i++) f[i] = v[i] / n; return f; }
const enc = (f) => Buffer.from(f.buffer, f.byteOffset, f.byteLength).toString('base64');
const dec = (s) => { const b = Buffer.from(s, 'base64'); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };

async function embedAll(model, texts, onBatch, extra) {
  const out = [];
  for (let i = 0; i < texts.length; i += 12) {
    const batch = texts.slice(i, i + 12).map((t) => prefixDoc(model) + t);
    const r = await ollama.embed(model, batch, extra);
    for (const e of r) out.push(normalize(e));
    onBatch && onBatch(Math.min(i + 12, texts.length), texts.length);
  }
  return out;
}

// ---------- indexing ----------
function walk(root, out = []) {
  let ents;
  try { ents = fs.readdirSync(root, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    if (out.length >= MAX_FILES) break;
    const p = path.join(root, e.name);
    if (e.isDirectory()) { if (!SKIP_DIRS.test(e.name)) walk(p, out); }
    else if (TEXT_EXT.has(path.extname(e.name).toLowerCase()) || RICH_EXT.has(path.extname(e.name).toLowerCase())) out.push(p);
  }
  return out;
}

function addSources(id, paths) {
  const m = get(id);
  if (!m) throw new Error('Library not found');
  for (const p of paths) {
    if (!fs.existsSync(p)) continue;
    const kind = fs.statSync(p).isDirectory() ? 'folder' : 'file';
    if (!m.sources.some((s) => s.path === p)) m.sources.push({ path: p, kind });
  }
  store.writeJSON(metaFile(id), m);
  return reindex(id);
}

const HALT = Object.assign(new Error('Stopped.'), { halt: true });
function stop(id) { if (!busy.has(id)) return false; halt.add(id); return true; }

async function reindex(id, { full = false } = {}) {
  if (soft.has(id)) { halt.add(id); await soft.get(id); } // the user comes before what the app does by itself
  if (busy.has(id)) return false;
  busy.add(id); halt.delete(id);
  notify({ id, phase: 'start' });
  (async () => {
    try {
      const m = get(id);
      const model = await pickEmbedModel();
      if (m.embedModel && m.embedModel !== model) full = true; // different model => vectors incompatible
      const old = full ? [] : store.readJSON(chunkFile(id), []);
      const files = [];
      for (const s of m.sources) {
        if (!fs.existsSync(s.path)) continue;
        if (s.kind === 'folder') files.push(...walk(s.path)); else files.push(s.path);
      }
      const uniq = [...new Set(files)].slice(0, MAX_FILES);
      const keep = old.filter((c) => uniq.includes(c.f) && m.files[c.f] && fs.existsSync(c.f) && m.files[c.f].mtime === fs.statSync(c.f).mtimeMs);
      const keepSet = new Set(keep.map((c) => c.f));
      const todo = uniq.filter((f) => !keepSet.has(f));
      const newFiles = full ? {} : Object.fromEntries(Object.entries(m.files).filter(([f]) => keepSet.has(f)));
      let chunks = full ? [] : keep;
      let done = 0;
      for (const f of todo) {
        if (halt.has(id)) break;
        notify({ id, phase: 'embedding', file: path.basename(f), done, total: todo.length });
        try {
          const text = await extract(f);
          const parts = chunkText(text);
          if (!parts.length) throw new Error('no readable text');
          const vecs = await embedAll(model, parts, () => { if (halt.has(id)) throw HALT; });
          parts.forEach((t, n) => chunks.push({ f, n, t, v: enc(vecs[n]) }));
          newFiles[f] = { mtime: fs.statSync(f).mtimeMs, size: fs.statSync(f).size, chunks: parts.length };
        } catch (e) {
          if (e === HALT) break;
          newFiles[f] = { mtime: 0, size: 0, chunks: 0, error: String(e.message || e).slice(0, 160), seen: stamp(f) };
        }
        done++;
        if (done % 10 === 0) { store.writeJSON(chunkFile(id), chunks); }
      }
      const stopped = halt.has(id);
      if (stopped && !full) for (const f of todo.slice(done)) if (m.files[f] && !m.files[f].error) { newFiles[f] = m.files[f]; chunks.push(...old.filter((c) => c.f === f)); } // what it knew of those before stays until they are read again
      chunks = chunks.filter((c) => newFiles[c.f] && !newFiles[c.f].error);
      const fresh = get(id); if (!fresh) return; // deleted in the meantime
      store.writeJSON(chunkFile(id), chunks);
      Object.assign(fresh, { files: newFiles, embedModel: model, chunkCount: chunks.length, updated: Date.now() });
      store.writeJSON(metaFile(id), fresh);
      cache.delete(id);
      notify({ id, phase: 'done', total: todo.length, chunks: chunks.length, stopped });
    } catch (e) {
      notify({ id, phase: 'error', error: String(e.message || e) });
    } finally { busy.delete(id); halt.delete(id); }
  })();
  return true;
}

// ---------- by itself, while nobody is at the PC (libwatch.js says when) ----------
const stamp = (f) => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } };
const there = (p) => fs.promises.access(p).then(() => true, () => false);
async function walkSoft(root, out, go) { // the same files as walk, without holding the window up
  let ents; try { ents = await fs.promises.readdir(root, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    if (out.length >= MAX_FILES || !go()) return; const p = path.join(root, e.name), x = path.extname(e.name).toLowerCase();
    if (e.isDirectory()) { if (!SKIP_DIRS.test(e.name)) await walkSoft(p, out, go); } else if (TEXT_EXT.has(x) || RICH_EXT.has(x)) out.push(p);
  }
}
// What is new, changed or gone since the last time. A folder that cannot be reached (an unplugged drive) is not an empty one: what is known of it stays
async function changed(id, go = () => true) {
  const m = get(id), now = Date.now(), todo = [], seen = new Set(), away = []; if (!m) return null;
  for (const s of m.sources) {
    if (!(await there(s.path))) { if (s.kind === 'folder' || !(await there(path.dirname(s.path)))) away.push(s.path); continue; }
    const files = []; if (s.kind === 'folder') await walkSoft(s.path, files, go); else files.push(s.path);
    for (const f of files) {
      if (!go()) return null; if (seen.has(f)) continue; seen.add(f); const old = m.files[f], st = await fs.promises.stat(f).catch(() => null);
      if (!st || old && (old.error ? old.seen === st.mtimeMs : old.mtime === st.mtimeMs) || Math.abs(now - st.mtimeMs) < 60000) continue; // just being written: next time
      todo.push(f);
    }
  }
  const gone = []; for (const f of Object.keys(m.files)) if (!seen.has(f) && !away.some((a) => f === a || f.startsWith(a + path.sep)) && !(await there(f))) gone.push(f);
  return { todo: todo.slice(0, Math.max(0, MAX_FILES - Object.keys(m.files).length + gone.length + todo.filter((f) => m.files[f]).length)), gone };
}
// go: whether it may go on. It stops between two pieces and keeps what it has; the rest waits for the next time
async function update(id, { go = () => true, extra } = {}) {
  if (busy.has(id)) return null; busy.add(id); halt.delete(id); let end; soft.set(id, new Promise((r) => { end = r; })); const on = () => go() && !halt.has(id), out = { read: 0, bad: 0, gone: 0, left: 0 };
  try {
    const m = get(id), what = m && m.embedModel ? await changed(id, on) : null; if (!what) return out; if (!what.todo.length && !what.gone.length) return out;
    if (what.todo.length && !(await ollama.listModels()).some((x) => x.name === m.embedModel)) return out; // a library is read with one model from beginning to end
    let chunks = store.readJSON(chunkFile(id), []); const files = { ...m.files }, drop = new Set(what.gone); for (const f of what.gone) delete files[f]; out.gone = what.gone.length; out.left = what.todo.length;
    const save = () => { const fresh = get(id); if (!fresh) return; chunks = chunks.filter((c) => !drop.has(c.f)); drop.clear(); store.writeJSON(chunkFile(id), chunks); Object.assign(fresh, { files, chunkCount: chunks.length, updated: Date.now() }); store.writeJSON(metaFile(id), fresh); cache.delete(id); };
    for (const f of what.todo) {
      if (!on()) break; notify({ id, phase: 'embedding', file: path.basename(f), done: out.read + out.bad, total: what.todo.length, auto: true });
      const at0 = stamp(f); let mine = [], parts = null, bad = '';
      try { parts = chunkText(await extract(f)); if (!parts.length) bad = 'no readable text'; } catch (e) { bad = String(e.message || e); }
      if (!bad) try { const vecs = await embedAll(m.embedModel, parts, () => { if (!on()) throw HALT; }, extra); mine = parts.map((t, n) => ({ f, n, t, v: enc(vecs[n]) })); } catch (e) {
        if (e === HALT) break; bad = String(e.message || e); const well = await ollama.embed(m.embedModel, ['one'], extra).then(() => true, () => false); if (!well) { out.error = bad; break; } // Ollama is away: this says nothing about the file
      }
      files[f] = bad ? { mtime: 0, size: 0, chunks: 0, error: bad.slice(0, 160), seen: at0 } : { mtime: at0, size: fs.statSync(f).size, chunks: parts.length }; out[bad ? 'bad' : 'read']++;
      chunks = chunks.filter((c) => c.f !== f); chunks.push(...mine); out.left--; if ((out.read + out.bad) % 25 === 0) save();
    }
    if (out.read || out.bad || out.gone) save(); return out;
  } finally { busy.delete(id); halt.delete(id); soft.delete(id); at.delete(id); if (get(id)) notify({ id, phase: 'done', auto: true, ...out }); end(); }
}

function removeSource(id, p) {
  const m = get(id);
  if (!m) return;
  m.sources = m.sources.filter((s) => s.path !== p);
  store.writeJSON(metaFile(id), m);
  return reindex(id);
}

// ---------- search ----------
function load(id) {
  if (cache.has(id)) return cache.get(id);
  const raw = store.readJSON(chunkFile(id), []);
  const c = raw.map((x) => ({ f: x.f, n: x.n, t: x.t, vec: dec(x.v) }));
  cache.set(id, c);
  return c;
}
const words = (s) => new Set((s.toLowerCase().match(/[a-z0-9][a-z0-9-]{2,}/g) || []));

async function search(ids, query, k) {
  k = k || store.getSettings().ragTopK || 5;
  const metas = ids.map(get).filter((m) => m && m.chunkCount);
  if (!metas.length || !query.trim()) return [];
  const qWords = words(query);
  const byModel = new Map();
  for (const m of metas) { if (!byModel.has(m.embedModel)) byModel.set(m.embedModel, []); byModel.get(m.embedModel).push(m); }
  const hits = [];
  for (const [model, group] of byModel) {
    const q = normalize((await ollama.embed(model, [prefixQuery(model) + query]))[0]);
    for (const m of group) for (const c of load(m.id)) {
      let s = 0;
      for (let i = 0; i < q.length; i++) s += q[i] * c.vec[i];
      if (qWords.size) { let hit = 0; const cw = words(c.t); for (const w of qWords) if (cw.has(w)) hit++; s += 0.12 * (hit / qWords.size); }
      hits.push({ file: c.f, name: path.basename(c.f), text: c.t, score: +s.toFixed(3), library: m.name });
    }
  }
  hits.sort((a, b) => b.score - a.score);
  // keep only passages that are close to the best match, so unrelated files aren't cited
  const top = hits[0]?.score || 0;
  return hits.filter((h) => h.score >= 0.35 && h.score >= top * 0.6).slice(0, k);
}

module.exports = { stop, changed, update, working, list, get, create, remove, rename, addSources, removeSource, reindex, search, setNotifier, pickEmbedModel, chunkText, TEXT_EXT, extract, RICH_EXT };
