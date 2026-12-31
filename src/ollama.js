// Thin client for the local Ollama HTTP API.
const os = require('os');
const store = require('./store');
const backends = require('./backends');
const longFetch = require('./longfetch');
const turns = require('./turns');

let host = 'http://127.0.0.1:11434';
const setHost = (h) => { host = (h || host).replace(/\/+$/, ''); };
const getHost = () => host;

async function j(path, opts = {}) {
  const r = await fetch(host + path, { headers: { 'content-type': 'application/json' }, ...opts });
  if (!r.ok) {
    let t = await r.text();
    try { t = JSON.parse(t).error || t; } catch {}
    throw new Error(t || `HTTP ${r.status}`);
  }
  return r.json();
}
const post = (path, body, signal) => j(path, { method: 'POST', body: JSON.stringify(body), signal });

async function* ndjson(path, body, signal) {
  const r = await longFetch(host + path, { method: 'POST', body: JSON.stringify(body), signal, headers: { 'content-type': 'application/json' } });
  if (!r.ok) {
    let t = await r.text();
    try { t = JSON.parse(t).error || t; } catch {}
    throw new Error(t || `HTTP ${r.status}`);
  }
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      const obj = JSON.parse(line);
      if (obj.error) throw new Error(obj.error);
      yield obj;
    }
  }
  if (buf.trim()) {
    const obj = JSON.parse(buf);
    if (obj.error) throw new Error(obj.error);
    yield obj;
  }
}

let beforeChat = async () => {};
const setBeforeChat = (fn) => { beforeChat = fn; };
const full = (name) => (/:[^/]*$/.test(name) ? name : name + ':latest');
const asked = new Set(), used = (name) => (name ? asked.has(full(name)) : asked.size > 0), forget = () => asked.clear(); // models of this app that may still be loaded
// Its turn beside Colibri, see turns.js. Whoever asks several times, or has a time limit, takes the seat first and passes it on
const seat = (model, o) => (backends.owns(model) ? turns.seat('colibri', o) : modelsCache.find((m) => m.name === full(model))?.cloud ? turns.FREE : turns.seat('ollama', o));
// Nothing in Ollama ends an answer that does not end by itself: gemma4 once wrote for 71 minutes, and everything else waited. A tool call shows only once it is whole, so nobody saw what was going on
const MOST = 32768;
async function* own(body, signal, { seat: mine = seat(body.model) } = {}) {
  try { yield* mine.turn(signal); asked.add(full(body.model)); await beforeChat().catch(() => {}); yield* ndjson('/api/chat', { stream: true, ...body, options: { num_predict: MOST, ...body.options } }, signal); } finally { mine.rest(); }
}
const chat = (body, signal, o) => (backends.owns(body.model) ? backends.chat(body, signal, o) : own(body, signal, o));
// text to speech, for the models that can: answers with a WAV
async function speak(body, signal) {
  const mine = seat(body.model);
  try { await mine.wait({ signal }); asked.add(full(body.model)); await beforeChat().catch(() => {}); return await spoken(body, signal); } finally { mine.rest(); }
}
async function spoken(body, signal) {
  const r = await longFetch(host + '/v1/audio/speech', { method: 'POST', body: JSON.stringify({ response_format: 'wav', ...body }), signal, headers: { 'content-type': 'application/json' } });
  if (!r.ok) { let t = await r.text(); try { t = JSON.parse(t).error?.message || JSON.parse(t).error || t; } catch {} throw new Error('The voice could not speak this: ' + String(t || 'HTTP ' + r.status).slice(0, 200)); }
  return Buffer.from(await r.arrayBuffer());
}
const pull = (name, signal) => ndjson('/api/pull', { model: name, stream: true }, signal);
// extra: how to load it, for work that nobody waits for (see rag.update)
const embed = async (model, input, extra) => (await post('/api/embed', { model, input, truncate: true, ...extra })).embeddings;
const ps = () => j('/api/ps');
const version = () => j('/api/version');
const remove = (name) => j('/api/delete', { method: 'DELETE', body: JSON.stringify({ model: name }) }).catch((e) => {
  if (/Unexpected end of JSON/.test(e.message)) return {};
  throw e;
});
// a test copy may play with an Ollama of its own, but never takes a model away from the user's real one
const unload = async (name) => (process.env.LS_TEST && /:11434$/.test(host) ? {} : post('/api/generate', { model: name, keep_alive: 0 }));

// ---- model catalogue ----
let modelsCache = [];
const GB = 1024 ** 3;

async function pool(items, n, fn) {
  const q = [...items];
  await Promise.all(Array.from({ length: n }, async () => {
    while (q.length) { const it = q.shift(); try { await fn(it); } catch {} }
  }));
}

async function listModels() {
  const t = await j('/api/tags');
  const cache = store.modelCache();
  let dirty = false;
  const missing = [];
  for (const m of t.models) {
    if (Array.isArray(m.capabilities)) continue;
    if (!cache[m.digest]) missing.push(m);
  }
  await pool(missing, 6, async (m) => {
    const s = await post('/api/show', { model: m.name });
    cache[m.digest] = { caps: s.capabilities || ['completion'], ctx: (s.model_info && Object.entries(s.model_info).find(([k]) => k.endsWith('.context_length'))?.[1]) || 0 };
    dirty = true;
  });
  if (dirty) store.saveModelCache(cache);
  const ram = os.totalmem();
  const title = titles(t.models.map((m) => m.name));
  modelsCache = t.models.map((m) => {
    const caps = Array.isArray(m.capabilities) ? m.capabilities : (cache[m.digest]?.caps || ['completion']);
    const embedding = caps.includes('embedding') && !caps.includes('completion');
    const d = m.details || {};
    const cloud = !!(m.remote_host || m.remote_model);
    return {
      name: m.name,
      display: title(m.name),
      size: m.size, sizeGB: +(m.size / GB).toFixed(1),
      digest: m.digest, family: d.family || '', params: d.parameter_size || '', quant: d.quantization_level || '',
      ctx: d.context_length || cache[m.digest]?.ctx || 0,
      caps, vision: caps.includes('vision'), tools: caps.includes('tools'), thinking: caps.includes('thinking'),
      embedding, chat: !embedding, cloud,
      modified: m.modified_at,
      fit: cloud ? '' : m.size > ram * 0.9 ? 'nofit' : m.size > 24 * GB ? 'heavy' : '',
    };
  });
  return modelsCache;
}
async function modelInfo(name) {
  if (backends.owns(name)) { const i = backends.info(name); if (!i || (!i.family && !i.offline)) await backends.listModels(); return backends.info(name); } // no kind known yet: ask again
  if (!modelsCache.length) { try { await listModels(); } catch {} }
  return modelsCache.find((m) => m.name === name) || modelsCache.find((m) => m.name === name + ':latest') || null;
}
// Whether what a model thought before reaches it when it is sent back. Ollama does that for the formats it knows itself (lfm3: yes) and
// drops it without a word for a model file with a template of its own (measured with a Gemma 26B and minicpm-v4.6)
const takes = new Map();
async function takesThoughts(name) {
  if (backends.owns(name)) return true;
  if (!takes.has(name)) { try { const s = await post('/api/show', { model: name }); takes.set(name, !!s.renderer || /\.Thinking\b/.test(s.template || '')); } catch { return false; } }
  return takes.get(name);
}
// What is shown for a name. “huggingface.co/owner/Some-Model-GGUF:latest” says nothing where there is little room, as on the phone, so
// only its last part is shown. Two that would then look the same keep their whole names
const HUB = /^(?:huggingface\.co|hf\.co)\/[^/]+\/(?=[^/])/i;
function titles(names) {
  const whole = (n) => n.replace(/:latest$/, ''), short = (n) => (HUB.test(n) ? whole(n).replace(HUB, '').replace(/[-_.]GGUF(?=:|$)/i, '') : whole(n)), seen = new Map();
  for (const n of names) { const k = short(n).toLowerCase(); seen.set(k, (seen.get(k) || 0) + 1); }
  return (n) => (seen.get(short(n).toLowerCase()) > 1 ? whole(n) : short(n));
}
const markNoTools = (name) => { if (backends.owns(name)) return backends.markNoTools(name); const m = modelsCache.find((x) => x.name === name); if (m) m.tools = false; };
const markNoThinking = (name) => { if (backends.owns(name)) return backends.markNoThinking(name); const m = modelsCache.find((x) => x.name === name); if (m) m.thinking = false; };

module.exports = { seat, used, forget, setBeforeChat, setHost, getHost, chat, speak, embed, pull, ps, version, remove, unload, listModels, modelInfo, takesThoughts, titles, markNoTools, markNoThinking };
