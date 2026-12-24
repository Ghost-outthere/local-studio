// Tool registry: built-in connectors, user MCP connectors, plugin connectors, and skills loader.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const store = require('./store');
const mcp = require('./mcp');
const skills = require('./skills');
const plugins = require('./plugins');

const runShell = ({ command, cwd }, { signal } = {}) => new Promise((resolve) => {
  const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { cwd: cwd || process.env.USERPROFILE, windowsHide: true });
  let out = '';
  const add = (d) => { out += d.toString(); if (out.length > 60000) out = out.slice(-60000); };
  ps.stdout.on('data', add); ps.stderr.on('data', add);
  const kill = () => { try { ps.kill(); } catch {} };
  const t = setTimeout(() => { kill(); out += '\n[timed out after 60s]'; }, 60000);
  signal?.addEventListener('abort', kill, { once: true });
  ps.on('close', (code) => { clearTimeout(t); resolve(clip(out) + `\n[exit ${code}]`); });
  ps.on('error', (e) => { clearTimeout(t); resolve('Error: ' + e.message); });
});
const clip = (s, n = 20000) => (s.length > n ? s.slice(0, n) + `\n…[truncated ${s.length - n} chars]` : s);
// one tool result is cut to the user's limit, saying how much was left out and how to get the rest
const capResult = (s, n) => (s.length > n ? s.slice(0, n) + `\n…[shortened: ${s.length - n} more characters not shown. Ask for a smaller part, such as a narrower search, or read_file with "start" set to ${n}.]` : s);
const PIC = /\.(png|jpe?g|webp|gif|bmp)$/i, VID = /\.(mp4|mov|webm|mkv|avi|m4v)$/i, AUD = /\.(wav|mp3|flac|ogg|m4a)$/i;
// a picture, made small enough to send to a model that can see (about 1280 px on the long side)
function pictureFor(abs) {
  const st = fs.statSync(abs);
  if (st.size > 30 * 1024 * 1024) return { text: `This picture is ${Math.round(st.size / 1048576)} MB, too large to show the model.` };
  const { nativeImage } = require('electron');
  let img = nativeImage.createFromPath(abs);
  if (img.isEmpty()) return { text: 'This picture could not be opened.' };
  const s = img.getSize();
  if (Math.max(s.width, s.height) > 1280) img = img.resize(s.width >= s.height ? { width: 1280, quality: 'good' } : { height: 1280, quality: 'good' });
  return { text: `Picture ${path.basename(abs)} (${s.width}×${s.height}). It is attached so you can look at it, if you can see pictures.`, images: [img.toJPEG(82).toString('base64')], pic: true };
}

// ---------- built-in connectors ----------
function stripHtml(html) {
  return html
    .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(p|div|h[1-6]|li|tr|br|section|article)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*/g, '\n\n').trim();
}

function filesRoots(chat) {
  const g = (store.getSettings().builtin.files.roots || []).filter(Boolean);
  return chat?.project ? [chat.project, ...g.filter((r) => r !== chat.project)] : g;
}
function safePath(p, chat) {
  const roots = filesRoots(chat);
  if (!roots.length) throw new Error('No folder is shared. Add one under Connectors → Files, or use “Work in a folder” in the chat.');
  const abs = path.resolve(roots[0], p || '.');
  let real = abs;
  try { real = fs.realpathSync(abs); } catch { try { real = path.join(fs.realpathSync(path.dirname(abs)), path.basename(abs)); } catch {} }
  const ok = roots.some((r) => {
    let rr = path.resolve(r);
    try { rr = fs.realpathSync(rr); } catch {}
    const rel = path.relative(rr, real);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  });
  if (!ok) throw new Error('Path is outside the shared folders.');
  return abs;
}

async function chatModelNames() {
  const a = await require('./ollama').listModels().catch(() => []);
  const b = await require('./backends').listModels().catch(() => []);
  return [...a, ...b].filter((m) => m.chat !== false && !m.embedding).map((m) => m.name);
}


// ---------- web access, optionally through Tor ----------
// With Tor on, every request goes through a SOCKS5 proxy (Tor Browser listens on 9150, the Tor service on 9050).
// The proxy rule has no "direct" fallback, so if Tor is not running the request fails instead of leaking your IP.
let torSes = null, torRule = '';
async function torSession() {
  const { session } = require('electron');
  const addr = String(store.getSettings().torProxy || '127.0.0.1:9150').trim().replace(/^socks5h?:\/\//i, '');
  if (!/^[\w.\-\[\]:]+:\d{2,5}$/.test(addr)) throw new Error('The Tor proxy address should look like 127.0.0.1:9150.');
  const rule = 'socks5://' + addr;
  if (!torSes) torSes = session.fromPartition('tor-web');
  if (torRule !== rule) { await torSes.setProxy({ proxyRules: rule }); torRule = rule; }
  return torSes;
}
const torOn = () => !!store.getSettings().torEnabled;
async function webRequest(url, opts = {}) {
  if (!torOn()) return fetch(url, opts);
  const ses = await torSession();
  try { return await ses.fetch(url, opts); }
  catch (e) {
    if (/PROXY|SOCKS|CONNECTION_REFUSED|TUNNEL/i.test(String(e.message))) throw new Error('Tor is switched on but the Tor proxy is not reachable (' + store.getSettings().torProxy + '). Start Tor Browser, or switch Tor off under Connectors → Web. Nothing was sent without Tor.');
    throw e;
  }
}
async function testTor() {
  try {
    const r = await webRequest('https://check.torproject.org/api/ip', { signal: AbortSignal.timeout(30000) });
    const j = await r.json();
    return { ok: true, isTor: !!j.IsTor, ip: j.IP || '' };
  } catch (e) { return { ok: false, error: String(e.message || e).slice(0, 300) }; }
}

const BUILTIN = {
  time: {
    name: 'Time', icon: '🕒', description: 'Lets the model read the current date and time.',
    tools: [{
      name: 'current_datetime', risk: 'read', description: 'Get the current local date, time and timezone.',
      parameters: { type: 'object', properties: {} },
      run: async () => `${new Date().toString()} (ISO: ${new Date().toISOString()})`,
    }],
  },
  web: {
    name: 'Web', icon: '🌐', description: 'Fetch web pages and search the web (DuckDuckGo). Needs internet.',
    tools: [
      {
        name: 'web_fetch', risk: 'act', description: 'Download a web page by URL and return its readable text.',
        parameters: { type: 'object', properties: { url: { type: 'string', description: 'http(s) URL' } }, required: ['url'] },
        run: async ({ url }, { signal }) => {
          if (!/^https?:\/\//i.test(url || '')) throw new Error('URL must start with http:// or https://');
          const r = await webRequest(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(torOn() ? 60000 : 20000)].filter(Boolean)), headers: { 'user-agent': 'Mozilla/5.0 LocalStudio' } });
          const ct = r.headers.get('content-type') || '';
          const raw = (await r.text()).slice(0, 2_000_000);
          const text = /html/i.test(ct) || /^\s*<(!doctype|html)/i.test(raw) ? stripHtml(raw) : raw;
          return `HTTP ${r.status} ${ct}\n\n` + clip(text, 14000);
        },
      },
      {
        name: 'web_search', risk: 'act', description: 'Search the web and return the top results (title, url, snippet).',
        parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
        run: async ({ query }, { signal }) => {
          const r = await webRequest('https://html.duckduckgo.com/html/', {
            method: 'POST', signal: AbortSignal.any([signal, AbortSignal.timeout(torOn() ? 60000 : 20000)].filter(Boolean)),
            headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'Mozilla/5.0 LocalStudio' },
            body: 'q=' + encodeURIComponent(query),
          });
          const html = await r.text();
          const out = [];
          const re = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:class="result__snippet"[^>]*>([\s\S]*?)<\/a>)?/g;
          let m;
          while ((m = re.exec(html)) && out.length < 8) {
            let href = m[1].replace(/&amp;/g, '&');
            const u = href.match(/uddg=([^&]+)/);
            if (u) href = decodeURIComponent(u[1]);
            out.push(`${out.length + 1}. ${stripHtml(m[2])}\n   ${href}\n   ${m[3] ? stripHtml(m[3]) : ''}`);
          }
          return out.length ? out.join('\n') : 'No results (the search provider may have blocked the request).';
        },
      },
    ],
  },
  image: {
    name: 'Images (ComfyUI)', icon: '🎨', description: 'Lets the model make pictures with your local ComfyUI. Heavy on the GPU, so it asks first.',
    tools: [{
      name: 'generate_image', risk: 'act',
      description: 'Generate an image from a detailed text description using the local ComfyUI. The image is shown to the user automatically; do not try to display it yourself. Write a vivid prompt: subject, style, lighting, composition.',
      parameters: { type: 'object', properties: { prompt: { type: 'string', description: 'What to draw, in detail' }, negative_prompt: { type: 'string', description: 'What to avoid (optional)' }, width: { type: 'number', description: 'Pixels, multiple of 8 (optional)' }, height: { type: 'number', description: 'Pixels, multiple of 8 (optional)' } }, required: ['prompt'] },
      run: async ({ prompt, negative_prompt, width, height }, { signal, chat, notice, progress }) => {
        const gpu = require('./gpu'); let did = {};
        const over = require('./comfy').announce({ prompt }, { chatId: chat?.id, onProgress: progress });
        const img = await gpu.withGpu({ chat, notice, signal, label: 'a picture job', keep: !require('./backends').owns(chat?.model) }, (d) => { did = d; return require('./comfy').generate({ prompt, negative: negative_prompt || '', width, height }, { signal, onStatus: notice, onProgress: progress, keep: d.kept, chatId: chat?.id }); }).finally(over);
        return { text: `Image generated and shown to the user (${img.width}x${img.height}, ${Math.round(img.ms / 1000)}s). Briefly say what you made, and nothing about memory, unloading or ComfyUI. ${gpu.summary(did)}`.trim(), gen: [img] };
      },
    }, {
      name: 'generate_video', risk: 'act',
      description: 'Generate a short video clip (a few seconds) from a text description using the local ComfyUI. It takes 10 to 30 minutes and is shown to the user automatically. Describe the subject, action, camera and style.',
      parameters: { type: 'object', properties: { prompt: { type: 'string', description: 'What happens in the clip, in detail' }, negative_prompt: { type: 'string' } }, required: ['prompt'] },
      run: async ({ prompt, negative_prompt }, { signal, chat, notice, progress }) => {
        const gpu = require('./gpu'); let did = {};
        const over = require('./comfy').announce({ kind: 'video', prompt }, { chatId: chat?.id, onProgress: progress });
        const v = await gpu.withGpu({ chat, notice, signal, label: 'a video job', keep: !require('./backends').owns(chat?.model) }, (d) => { did = d; return require('./comfy').generate({ kind: 'video', prompt, negative: negative_prompt || '' }, { signal, onStatus: notice, onProgress: progress, keep: d.kept, chatId: chat?.id }); }).finally(over);
        return { text: `Video generated and shown to the user (${v.secs}s, ${v.width}x${v.height}). Briefly say what you made, and nothing about memory, unloading or ComfyUI. ${gpu.summary(did)}`.trim(), gen: [v] };
      },
    }],
  },
  files: {
    name: 'Files', icon: '📁', description: 'Read, list and write files inside folders you choose. Nothing outside them is reachable.',
    tools: [
      {
        name: 'list_dir', risk: 'read', description: 'List files and folders in a directory (relative to the shared folder).',
        parameters: { type: 'object', properties: { path: { type: 'string', description: 'Directory path, default "."' } } },
        run: async ({ path: p }, ctx) => {
          const abs = safePath(p, ctx?.chat);
          return fs.readdirSync(abs, { withFileTypes: true }).slice(0, 300).map((e) => (e.isDirectory() ? e.name + '/' : e.name)).join('\n') || '(empty)';
        },
      },
      {
        name: 'read_file', risk: 'read', description: 'Read a text file (60 KB at a time; set start to continue). A picture file (png, jpg, webp) is shown to you if you can see pictures.',
        parameters: { type: 'object', properties: { path: { type: 'string' }, start: { type: 'integer', description: 'Byte to start from, default 0' } }, required: ['path'] },
        run: async ({ path: p, start }, ctx) => {
          const abs = safePath(p, ctx?.chat);
          if (PIC.test(abs)) return pictureFor(abs);
          if (VID.test(abs)) return `This is a video file (${Math.round(fs.statSync(abs).size / 1048576)} MB). Videos can't be read as text here; use list_dir to see it.`;
          if (AUD.test(abs)) return `This is an audio file. It can't be read as text.`;
          const fd = fs.openSync(abs, 'r');
          const buf = Buffer.alloc(60000);
          const n = fs.readSync(fd, buf, 0, 60000, Math.max(0, Number(start) || 0));
          fs.closeSync(fd);
          if (buf.slice(0, n).includes(0)) return `This is a binary file (${path.extname(abs) || 'no extension'}, ${fs.statSync(abs).size} bytes), not text, so it can't be read as text. Use list_dir to see it; don't try to read pictures, videos or audio.`;
          return buf.slice(0, n).toString('utf8');
        },
      },
      {
        name: 'write_file', risk: 'act', description: 'Create or overwrite a text file.',
        parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] },
        run: async ({ path: p, content }, ctx) => {
          const abs = safePath(p, ctx?.chat);
          const undo = require('./undo'), uid = undo.snap(abs, { chat: ctx?.chat, turn: ctx?.turn });
          try { fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, String(content ?? '')); } catch (e) { if (uid) undo.drop(uid); throw e; }
          if (uid) undo.done(uid, abs);
          return { text: `Wrote ${Buffer.byteLength(String(content ?? ''))} bytes to ${abs}`, undo: uid || undefined };
        },
      },
      {
        name: 'search_text', risk: 'read', description: 'Search for text (case-insensitive) inside the files of a folder, recursively. Returns up to 60 matching lines as path:line: text.',
        parameters: { type: 'object', properties: { query: { type: 'string' }, path: { type: 'string', description: 'Folder to search, default "."' } }, required: ['query'] },
        run: async ({ query, path: p }, ctx) => {
          const root = safePath(p, ctx?.chat), q = String(query || '').toLowerCase();
          if (!q) throw new Error('Give some text to search for.');
          if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error('That folder does not exist. Use list_dir on "." to see the real folders.');
          const out = [], SKIP = /^(node_modules|\.git|dist|build|out|__pycache__|\.venv|venv|target|\.next)$/i;
          const walk = (dir, depth) => {
            if (out.length >= 60 || depth > 8) return;
            let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
            for (const e of ents) {
              if (out.length >= 60) return;
              const fp = path.join(dir, e.name);
              if (e.isDirectory()) { if (!SKIP.test(e.name)) walk(fp, depth + 1); continue; }
              let st; try { st = fs.statSync(fp); } catch { continue; }
              if (st.size > 1_500_000) continue;
              let text; try { const b = fs.readFileSync(fp); if (b.subarray(0, 2048).includes(0)) continue; text = b.toString('utf8'); } catch { continue; }
              const lines = text.split(/\r?\n/);
              for (let i = 0; i < lines.length && out.length < 60; i++) if (lines[i].toLowerCase().includes(q)) out.push(`${path.relative(root, fp).replace(/\\/g, '/')}:${i + 1}: ${lines[i].trim().slice(0, 200)}`);
            }
          };
          walk(root, 0);
          return out.length ? out.join('\n') : 'No matches.';
        },
      },
      {
        name: 'edit_file', risk: 'act', description: 'Edit a text file by replacing one exact piece of text with another. old_text must appear exactly once; include enough surrounding lines to make it unique.',
        parameters: { type: 'object', properties: { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' } }, required: ['path', 'old_text', 'new_text'] },
        run: async ({ path: p, old_text, new_text }, ctx) => {
          const abs = safePath(p, ctx?.chat);
          const cur = fs.readFileSync(abs, 'utf8');
          const n = old_text ? cur.split(old_text).length - 1 : 0;
          if (n === 0) throw new Error('old_text was not found in the file. Read the file again and copy the text exactly.');
          if (n > 1) throw new Error(`old_text appears ${n} times; add more surrounding lines so it matches once.`);
          const undo = require('./undo'), uid = undo.snap(abs, { chat: ctx?.chat, turn: ctx?.turn });
          try { fs.writeFileSync(abs, cur.replace(old_text, () => String(new_text ?? ''))); } catch (e) { if (uid) undo.drop(uid); throw e; }
          if (uid) undo.done(uid, abs);
          return { text: `Edited ${abs}`, undo: uid || undefined };
        },
      },
    ],
  },
  video: {
    name: 'Watch video', icon: '🎬', description: 'Lets the model watch a YouTube, TikTok, Instagram or other video link: what is said, plus still frames.',
    tools: [{
      name: 'watch_video', risk: 'act', description: 'Watch an online video from its link (YouTube, TikTok, Instagram and most other sites). Returns the title, what is said and still frames. Use this, not web_fetch, whenever the user gives a video link.',
      parameters: { type: 'object', properties: { url: { type: 'string', description: 'The video link' } }, required: ['url'] },
      run: async ({ url }, { signal, chat } = {}) => {
        const info = await require('./ollama').modelInfo(chat?.model).catch(() => null);
        return require('./video').watch(url, { signal, canSee: !!info?.vision });
      },
    }],
  },
  social: {
    name: 'Social accounts', icon: '📣', description: 'Lets the model look at your YouTube, TikTok, Facebook Page and Instagram accounts (stats, posts, comments), and upload or post videos. You can connect several accounts of each kind. Every upload or post asks you first.',
    get tools() { return require('./social').tools; },
  },
  agents: {
    name: 'Agents', icon: '🤖', description: 'Lets the model hand a task to another local model, and set up schedules or skills for you. Creating anything asks first.',
    tools: [
      {
        name: 'list_models', risk: 'read', description: 'List the local models that can be given a task with delegate_task.',
        parameters: { type: 'object', properties: {} },
        run: async () => {
          const names = await chatModelNames();
          return names.length ? names.join('\n') : 'No models found.';
        },
      },
      {
        name: 'delegate_task', risk: 'act',
        description: 'Give a self-contained task to another local model (a helper agent) and get its answer back. Write the task with all the context it needs, because it cannot see this conversation. The helper has no tools. Use list_models to see the model names; pick a different one when a specialist fits (coding, writing, vision).',
        parameters: { type: 'object', properties: { model: { type: 'string', description: 'Model name, e.g. qwen2.5-coder:7b' }, task: { type: 'string', description: 'The full task, with all needed context' }, role: { type: 'string', description: 'Optional role for the helper, e.g. "You are a careful code reviewer."' } }, required: ['model', 'task'] },
        run: async ({ model, task, role }, { signal }) => {
          const ollama = require('./ollama'), backends = require('./backends');
          if (!model || !task) throw new Error('Both model and task are required.');
          const all = await chatModelNames();
          const want = String(model).toLowerCase();
          const base = (n) => n.toLowerCase().split(':')[0];
          const pick = all.find((n) => n.toLowerCase() === want) || all.find((n) => n.toLowerCase() === want + ':latest') || all.find((n) => base(n) === want) || all.find((n) => n.toLowerCase().startsWith(want)) || all.find((n) => n.toLowerCase().includes(want));
          if (!pick) throw new Error(`No model matches "${model}". Available: ${all.slice(0, 40).join(', ')}`);
          const st = store.getSettings();
          const body = { model: pick, stream: false, messages: [...(role ? [{ role: 'system', content: String(role) }] : []), { role: 'user', content: String(task) }], options: { temperature: st.temperature }, keep_alive: st.keepAlive || '10m' };
          if (!backends.owns(pick) || backends.info(pick)?.thinking) body.think = false;
          let text = '';
          for await (const part of ollama.chat(body, signal)) if (part.message?.content) text += part.message.content;
          return `Answer from ${pick}:\n\n${text.trim() || '(the helper returned nothing)'}`;
        },
      },
      {
        name: 'create_schedule', risk: 'act',
        description: 'Create a schedule that runs a prompt automatically and saves each run as its own chat. The scheduled run has no tools and cannot take actions. Use kind "daily" with time "HH:MM", "weekly" with time and days (0=Sunday), "interval" with every_minutes, or "once" with at (ISO date-time).',
        parameters: { type: 'object', properties: { name: { type: 'string' }, prompt: { type: 'string', description: 'What the model should do each run' }, model: { type: 'string', description: 'Model name (optional, defaults to this chat\'s model)' }, kind: { type: 'string', enum: ['daily', 'weekly', 'interval', 'once'] }, time: { type: 'string', description: 'HH:MM, 24-hour' }, days: { type: 'array', items: { type: 'number' }, description: 'Weekdays 0-6 for weekly' }, every_minutes: { type: 'number' }, at: { type: 'string', description: 'ISO date-time for once' } }, required: ['name', 'prompt', 'kind'] },
        run: async (a, { chat }) => {
          const kind = a.kind;
          if (!['daily', 'weekly', 'interval', 'once'].includes(kind)) throw new Error('kind must be daily, weekly, interval or once.');
          if (!a.name || !a.prompt) throw new Error('name and prompt are required.');
          const rec = { name: String(a.name).slice(0, 80), prompt: String(a.prompt), model: a.model || chat?.model || store.getSettings().defaultModel, kind, useTools: false, allowActions: false, catchUp: true, enabled: true, time: /^\d{1,2}:\d{2}$/.test(a.time || '') ? a.time : '09:00', days: kind === 'weekly' ? ((a.days || []).filter((d) => d >= 0 && d <= 6).length ? a.days.filter((d) => d >= 0 && d <= 6) : [1, 2, 3, 4, 5]) : [1, 2, 3, 4, 5], everyMin: Math.max(1, Math.round(+a.every_minutes || 60)) };
          if (kind === 'once') { const d = new Date(a.at); if (isNaN(d)) throw new Error('For kind "once", give at as an ISO date-time.'); rec.at = d.toISOString(); }
          const r = require('./scheduler').save(rec);
          return `Schedule "${r.name}" created: ${require('./scheduler').list().find((x) => x.id === r.id)?.describe || kind}. Next run: ${r.nextRun || 'none'}. The user can edit or delete it on the Schedules screen.`;
        },
      },
      {
        name: 'create_skill', risk: 'act',
        description: 'Save a reusable skill (a named set of instructions) that can be loaded later or called with /name. Write clear, step-by-step instructions.',
        parameters: { type: 'object', properties: { name: { type: 'string' }, description: { type: 'string', description: 'One line: when to use it' }, instructions: { type: 'string', description: 'The full instructions' } }, required: ['name', 'description', 'instructions'] },
        run: async ({ name, description, instructions }) => {
          if (!name || !instructions) throw new Error('name and instructions are required.');
          const id = skills.create(String(name).slice(0, 60), String(description || '').replace(/\s+/g, ' ').slice(0, 200), String(instructions));
          return `Skill "${name}" saved (id ${id}). The user can edit or delete it on the Skills screen.`;
        },
      },
    ],
  },
  shell: {
    name: 'Shell', icon: '⌨️', description: 'Run PowerShell commands on this PC. Powerful and risky: every command asks first.',
    tools: [{
      name: 'run_command', risk: 'act', description: 'Run a PowerShell command and return its output.',
      parameters: { type: 'object', properties: { command: { type: 'string' }, cwd: { type: 'string', description: 'Working directory (optional)' } }, required: ['command'] },
      run: async ({ command, cwd }, ctx) => {
        const snap = require('./undo').shellBefore({ chat: ctx?.chat, turn: ctx?.turn, command, cwd: cwd || ctx?.chat?.project });
        const text = await runShell({ command, cwd }, ctx);
        let saved = null; try { saved = snap?.finish(); } catch {}
        return saved ? { text, undoGroup: saved.group, undoCount: saved.count } : text;
      },
    }, {
      name: 'run_gpu_job', risk: 'act',
      description: 'Run a long PowerShell job that needs the graphics card for ComfyUI (making pictures or video clips). The card is shared with the chat model, so A. I. Studio first unloads the chat model (Colibri), starts ComfyUI, runs your command, closes ComfyUI, and the chat model reloads by itself before your next step. Put the whole batch in ONE command (for example every shot of an episode), because each switch costs a minute or two. Use this instead of run_command for anything that uses ComfyUI. Do not start or stop Colibri or ComfyUI yourself.',
      parameters: { type: 'object', properties: { command: { type: 'string', description: 'The PowerShell command for the whole job' }, cwd: { type: 'string', description: 'Working directory (optional)' }, start_comfyui: { type: 'boolean', description: 'Start ComfyUI first (default true). Use false if the command starts its own ComfyUI.' }, minutes: { type: 'number', description: 'Longest it may run, default 60, at most 240' } }, required: ['command'] },
      run: (args, { signal, chat, notice }) => require('./gpu').runJob(args, { signal, chat, notice, clip }),
    }, {
      name: 'start_gpu_job', risk: 'act',
      description: 'Like run_gpu_job, but the job runs in the background and this returns at once. It starts when your current reply is finished: A. I. Studio then unloads the chat model, runs ComfyUI and the command, gives the card back, and tells the user (and adds a note to this chat) when it is done. Use it for long batches (many minutes) so the user is not left waiting. Tell the user what you started and that they can watch it in the GPU panel. Use gpu_job_status to check on it later.',
      parameters: { type: 'object', properties: { start_at: { type: 'string', description: 'Hold the job until a time: "tonight" (the overnight hour set in A. I. Studio), "2am", "23:30" or a date. Use it for long batches the user does not need now.' }, after_previous: { type: 'boolean', description: 'Run only after the most recent unfinished GPU job ends successfully (a chain: render, then voice, then compose)' }, command: { type: 'string', description: 'The PowerShell command for the whole job' }, title: { type: 'string', description: 'A short name for the job' }, cwd: { type: 'string' }, start_comfyui: { type: 'boolean', description: 'Start ComfyUI first (default true)' }, minutes: { type: 'number', description: 'Longest it may run, default 60, at most 240' } }, required: ['command'] },
      run: (args, { chat }) => {
        const J = require('./jobs'), j = J.start({ ...args, chatId: chat?.id, after: args.after_previous ? J.lastActiveId() : '', runAt: args.start_at ? J.parseWhen(args.start_at) : 0 });
        const warn = j.warnings?.length ? ' Pre-flight warnings: ' + j.warnings.join(' ') : '';
        return warn + ` Job "${j.title}" is ${j.status === 'waiting' ? (j.after ? 'queued and starts after the job before it finishes' : j.runAt ? 'held until ' + new Date(j.runAt).toLocaleString() : 'queued and starts when this reply ends') : 'starting'} (id ${j.id}). The chat model will be unloaded while it runs and reloads afterwards. Tell the user it is running and where to watch it (the GPU panel).`;
      },
    }, {
      name: 'gpu_job_status', risk: 'read', description: 'Check a background GPU job started with start_gpu_job: its state, notes and the end of its output. Without an id, lists recent jobs.',
      parameters: { type: 'object', properties: { id: { type: 'string', description: 'Job id (optional)' } } },
      run: ({ id }) => {
        const jobs = require('./jobs');
        if (id) { const j = jobs.get(id); return j ? `${j.title}: ${j.status}. ${j.note}${j.tail ? '\n---\n' + j.tail.slice(-1500) : ''}` : 'No job with that id.'; }
        const all = jobs.list().slice(0, 8);
        return all.length ? all.map((j) => `${j.id}  ${j.status.padEnd(11)} ${j.title}`).join('\n') : 'No GPU jobs yet.';
      },
    }],
  },
};

// ---------- unified connector list (for the UI and the agent) ----------
function allConnectors() {
  const s = store.getSettings();
  const out = [];
  for (const [id, b] of Object.entries(BUILTIN)) {
    const st = s.builtin[id] || {};
    out.push({
      id, kind: 'builtin', name: b.name, icon: b.icon, description: b.description,
      enabled: !!st.enabled, approval: st.approval || 'smart', roots: st.roots,
      tools: b.tools.map((t) => ({ name: t.name, description: t.description, risk: t.risk })),
    });
  }
  for (const c of store.connectors()) out.push({ ...c, kind: 'custom', icon: c.icon || '🔌', approval: c.approval || 'smart' });
  for (const pl of plugins.list()) {
    if (!pl.enabled) continue;
    for (const c of pl.connectors) {
      const id = `plugin:${pl.id}:${c.name}`;
      out.push({ ...c, id, kind: 'plugin', icon: '🧩', plugin: pl.name, enabled: !!s.pluginConnectorsOn[id], approval: s.builtin[id]?.approval || 'smart' });
    }
  }
  return out.map((c) => (c.kind === 'builtin' ? c : { ...c, status: mcp.status(c.id) }));
}

const safeName = (s) => String(s).replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30) || 'x';

// Build the tool definitions + dispatch table for one chat.
// A short orientation for a chat that works in a project folder: a tree of the top levels and its README/notes.
function projectContext(chat) {
  const root = chat?.project;
  if (!root || !fs.existsSync(root)) return '';
  const SKIP = /^(node_modules|\.git|dist|build|out|__pycache__|\.venv|venv|target|\.next)$/i;
  const lines = [];
  const walk = (dir, depth, prefix) => {
    if (lines.length >= 70) return;
    let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    ents.sort((a, b) => (b.isDirectory() - a.isDirectory()) || a.name.localeCompare(b.name));
    for (const e of ents) {
      if (lines.length >= 70) { lines.push(prefix + '…'); return; }
      if (e.isDirectory()) { if (SKIP.test(e.name)) continue; lines.push(prefix + e.name + '/'); if (depth < 2) walk(path.join(dir, e.name), depth + 1, prefix + '  '); }
      else lines.push(prefix + e.name);
    }
  };
  walk(root, 0, '');
  let notes = '';
  for (const f of ['LOCALSTUDIO.md', 'CLAUDE.md', 'AGENTS.md', 'README.md']) {
    const fp = path.join(root, f);
    if (fs.existsSync(fp)) { try { notes = `\n\n${f} (start):\n` + fs.readFileSync(fp, 'utf8').slice(0, 2500); } catch {} break; }
  }
  return `The user is working in the project folder "${path.basename(root)}" (${root}). Use the file tools (list_dir, read_file, search_text, edit_file, write_file) with paths relative to it; read before you edit, prefer small edit_file changes over rewriting whole files, and explain what you change. Folder overview:\n${lines.join('\n')}${notes}`;
}

// `only` narrows the switched-on connectors further; the ones it turns down are not even started, and are listed in `left`.
async function build({ chat, warn = () => {}, only, without = [] }) {
  const off = new Set([...(chat.toolsOff || []), ...without]);
  const defs = [];
  const byName = {};
  const add = (name, def, entry) => {
    let n = name, i = 1;
    while (byName[n]) n = name.slice(0, 60) + '_' + ++i;
    byName[n] = entry;
    defs.push({ type: 'function', function: { name: n, description: (def.description || '').slice(0, 900), parameters: def.parameters || { type: 'object', properties: {} } } });
  };

  const on = allConnectors().filter((c) => c.enabled && !off.has(c.id));
  const conns = only ? on.filter(only) : on;
  const left = on.filter((c) => !conns.includes(c)).map((c) => c.name);
  await Promise.all(conns.map(async (c) => {
    if (c.kind === 'builtin') return;
    try { c._tools = await mcp.tools(c); } catch (e) { warn(`Connector "${c.name}" failed: ${e.message}`); c._tools = []; }
  }));
  for (const c of conns) {
    if (c.kind === 'builtin') {
      for (const t of BUILTIN[c.id].tools) {
        add(`${c.id}__${t.name}`, t, { connectorId: c.id, connectorName: c.name, tool: t.name, risk: t.risk, approval: c.approval, run: t.run });
      }
    } else {
      for (const t of c._tools || []) {
        const ro = t.annotations?.readOnlyHint === true;
        add(`${safeName(c.name)}__${safeName(t.name)}`, { description: t.description || t.title, parameters: t.inputSchema }, {
          connectorId: c.id, connectorName: c.name, tool: t.name, risk: ro ? 'read' : 'act', approval: c.approval,
          run: async (args) => {
            const r = await mcp.call(c, t.name, args);
            return r.isError ? 'Error: ' + r.text : r.text;
          },
        });
      }
    }
  }

  // a chat working in a project folder always gets the file tools (reads free, writes ask first)
  if (chat.project && !conns.some((c) => c.id === 'files')) {
    for (const t of BUILTIN.files.tools) add(`files__${t.name}`, t, { connectorId: 'files', connectorName: 'Project files', tool: t.name, risk: t.risk, approval: 'smart', run: t.run });
  }

  // skills loader
  const enabledSkills = skills.list(plugins.list()).filter((s) => s.enabled);
  if (enabledSkills.length) {
    add('load_skill', {
      description: 'Load the full instructions of a skill by name. Use it when a listed skill matches the task.',
      parameters: { type: 'object', properties: { name: { type: 'string', description: 'Skill name' } }, required: ['name'] },
    }, {
      connectorId: 'skills', connectorName: 'Skills', tool: 'load_skill', risk: 'read', approval: 'auto',
      run: async ({ name }) => {
        const s = enabledSkills.find((x) => x.name.toLowerCase() === String(name).toLowerCase() || x.id === name);
        return s ? clip(s.body, 16000) : `No skill named "${name}". Available: ${enabledSkills.map((x) => x.name).join(', ')}`;
      },
    });
  }
  return { defs, byName, skills: enabledSkills, left };
}

// the names of a connector's tools, as far as they are known without starting it
const toolNames = (c) => (c.kind === 'builtin' ? BUILTIN[c.id]?.tools || [] : mcp.known(c.id)).map((t) => String(t.name));

module.exports = { testTor, projectContext, build, toolNames, allConnectors, BUILTIN, clip, capResult };
