// Local document library (RAG): extract -> chunk -> embed with an Ollama embedding model -> cosine search.
const fs = require('fs');
const path = require('path');
const store = require('./store');
const ollama = require('./ollama');

const TEXT_EXT = new Set(['.txt', '.md', '.markdown', '.csv', '.tsv', '.json', '.jsonl', '.yaml', '.yml', '.toml', '.ini', '.log', '.xml', '.html', '.htm', '.rst', '.tex',
  '.js', '.mjs', '.ts', '.tsx', '.jsx', '.py', '.java', '.c', '.h', '.cpp', '.hpp', '.cs', '.go', '.rs', '.rb', '.php', '.sh', '.ps1', '.bat', '.sql', '.css', '.scss', '.swift', '.kt', '.lua', '.r']);
const RICH_EXT = new Set(['.pdf', '.docx']);
const SKIP_DIRS = /^(node_modules|\.git|\.venv|venv|__pycache__|dist|build|\.next|\.cache)$/i;
const MAX_FILE = 25 * 1024 * 1024, MAX_FILES = 3000;
const PREFERRED = ['nomic-embed-text', 'bge-m3', 'mxbai-embed-large', 'embeddinggemma', 'granite-embedding', 'all-minilm'];

const dir = (id) => store.p('library', id);
const metaFile = (id) => path.join(dir(id), 'meta.json');
const chunkFile = (id) => path.join(dir(id), 'chunks.json');
const cache = new Map(); // id -> { chunks:[{f,n,t,vec}] }
const busy = new Set();
let notify = () => {};
const setNotifier = (fn) => { notify = fn; };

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
  const buf = fs.readFileSync(file);
  if (ext === '.pdf') {
    const pdf = require('pdf-parse/lib/pdf-parse.js');
    // Electron's main process mis-parses Node Buffers here; a plain Uint8Array copy works.
    return (await pdf(new Uint8Array(buf))).text;
  }
  if (ext === '.docx') return (await require('mammoth').extractRawText({ buffer: buf })).value;
  if (buf.subarray(0, 4096).includes(0)) throw new Error('looks like a binary file');
  const t = buf.toString('utf8');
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

async function embedAll(model, texts, onBatch) {
  const out = [];
  for (let i = 0; i < texts.length; i += 12) {
    const batch = texts.slice(i, i + 12).map((t) => prefixDoc(model) + t);
    const r = await ollama.embed(model, batch);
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

async function reindex(id, { full = false } = {}) {
  if (busy.has(id)) return false;
  busy.add(id);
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
        notify({ id, phase: 'embedding', file: path.basename(f), done, total: todo.length });
        try {
          const text = await extract(f);
          const parts = chunkText(text);
          if (!parts.length) throw new Error('no readable text');
          const vecs = await embedAll(model, parts);
          parts.forEach((t, n) => chunks.push({ f, n, t, v: enc(vecs[n]) }));
          newFiles[f] = { mtime: fs.statSync(f).mtimeMs, size: fs.statSync(f).size, chunks: parts.length };
        } catch (e) {
          newFiles[f] = { mtime: 0, size: 0, chunks: 0, error: String(e.message || e).slice(0, 160) };
        }
        done++;
        if (done % 10 === 0) { store.writeJSON(chunkFile(id), chunks); }
      }
      chunks = chunks.filter((c) => newFiles[c.f] && !newFiles[c.f].error);
      store.writeJSON(chunkFile(id), chunks);
      const fresh = get(id);
      Object.assign(fresh, { files: newFiles, embedModel: model, chunkCount: chunks.length, updated: Date.now() });
      store.writeJSON(metaFile(id), fresh);
      cache.delete(id);
      notify({ id, phase: 'done', total: todo.length, chunks: chunks.length });
    } catch (e) {
      notify({ id, phase: 'error', error: String(e.message || e) });
    } finally { busy.delete(id); }
  })();
  return true;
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

module.exports = { list, get, create, remove, rename, addSources, removeSource, reindex, search, setNotifier, pickEmbedModel, chunkText, TEXT_EXT, extract, RICH_EXT };
