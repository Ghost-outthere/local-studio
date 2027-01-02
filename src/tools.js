// Tool registry: built-in connectors, user MCP connectors, plugin connectors, and skills loader.
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const store = require('./store');
const mcp = require('./mcp');
const skills = require('./skills');
const plugins = require('./plugins');
const textfile = require('./textfile');
const { asksHelper, fileNames } = require('./named');
const secrets = require('./secrets');
const psh = require('./psh');

// curl is another command in Windows PowerShell, one that knows none of curl's options and asks questions nobody answers. Windows has the real one too
const realCurl = (c) => (/(?:^|[\s;|&({])curl\s/i.test(c) && !/\s-(?:uri|usebasicparsing|method|outfile|infile|body|headers\s+@)/i.test(c) ? 'Remove-Item Alias:curl -Force -ErrorAction Ignore; ' + c : c);
const runShell = ({ command, cwd, seconds = 60 }, { signal } = {}) => new Promise((resolve) => {
  const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psh.ready(realCurl(String(command)))], { cwd: path.resolve(process.env.USERPROFILE, String(cwd || '')), windowsHide: true, env: psh.env() });
  let out = '';
  for (const s of [ps.stdout, ps.stderr]) { const read = psh.reader(); s.on('data', (d) => { out += read(d); if (out.length > 60000) out = out.slice(-60000); }); }
  const kill = () => { execFile('taskkill', ['/F', '/T', '/PID', String(ps.pid)], { windowsHide: true, timeout: 8000 }, () => { try { ps.kill(); } catch {} }); }; // with what it started: a server would hold on to the output, and the reply would wait for it forever
  const t = setTimeout(() => { kill(); out += `\n[timed out after ${seconds}s. For something that keeps running or takes longer use start_program]`; }, seconds * 1000);
  signal?.addEventListener('abort', kill, { once: true });
  ps.on('close', (code) => { clearTimeout(t); resolve((out.trim() ? clip(out) : '(It printed nothing.)') + `\n[exit ${code}]`); });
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
// The address of the page after this one, when it is a list on several pages. A helper guessed the addresses, stopped after seven of ten and did not say so
function nextPage(html, base) {
  const to = (tag) => { const h = /\bhref\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(tag); try { const u = new URL((h[1] || h[2] || h[3]).replace(/&amp;/g, '&'), base), b = new URL(base); u.hash = b.hash = ''; return /^https?:$/.test(u.protocol) && u.host === b.host && u.href !== b.href ? u.href : ''; } catch { return ''; } };
  for (const m of html.matchAll(/<(?:a|link)\b[^<>]{0,1500}>/gi)) { const u = /\srel\s*=\s*["']?(?:[\w-]+ )*next\b/i.test(m[0]) && to(m[0]); if (u) return u; }
  for (const m of html.matchAll(/(<a\b[^<>]{0,1500}>)([^]{1,300}?)<\/a>/gi)) { const u = /^\W*(?:next(?: page)?|older(?: posts| entries)?|weiter|n(?:ä|ae)chste(?: seite)?|siguiente|(?:page )?suivante?)\W*$/i.test(m[2].replace(/<[^<>]*>|&#?\w+;/g, ' ').trim()) && to(m[1]); if (u) return u; }
  return '';
}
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
// A file that was attached to the chat is not on the disk, but some models look for it there. They get its text then, instead of “not found”
const attachedFiles = (chat) => (chat?.messages || []).flatMap((m) => (m.role === 'user' && m.files) || []).filter((f) => f.text).reverse().filter((f, i, a) => a.findIndex((x) => x.name === f.name) === i);
function attached(chat, p) {
  const want = String(p || '').replace(/\\/g, '/').toLowerCase(), base = (n) => n.split('/').pop(), all = attachedFiles(chat).map((f) => [String(f.name).replace(/\\/g, '/').toLowerCase(), f]);
  return base(want) ? (all.find(([n]) => want === n || want.endsWith('/' + n)) || all.find(([n]) => base(n) === base(want)))?.[1] : undefined;
}
// Told to add a line to a file, small models often save that line alone, or they read a file and write it anew in one go, with words such as
// “translation goes here”: what was in the file would be gone. Before anybody is asked for an OK, the model is told what is in the file and
// what it can do. A file that is to be written anew, whatever is in it, is not held back.
const ADDING = /^\s*(append|prepend)/i, ADDS = /\b(?:add|append|prepend|insert|put|include|note|enter|jot|write)\b/i;
const TOP = /\b(?:at|to|on|in) the (?:very )?(?:top|beginning|start|front)\b|\bas (?:the |its |a )?(?:first line|title|heading)\b/i, END = /\b(?:at|to) the (?:very )?(?:end|bottom)\b|\bas (?:the |its )?last line\b/i;
const REWORK = /\b(?:translat|summari[sz]|short|longer|better|clearer|nicer|fix|correct|improv|polish|sort|convert|format|reformat|re-?writ|re-?word|rephras|simplif|expand|extend|clean|proofread|chang|edit|updat|delet|remov|replac)\w*/i; // for these it has to know the text
const RIGHT = /\bput\b(?=(?:[^.!?\n]|\.(?=\w)){1,60}\b(?:right|straight|in order)\b)/gi; // “put span.js right” adds nothing: it is such a job too
const KEPT = /^Error: “(.+?)” exists already, and this content would replace all that is in it/;
const newest = (chat) => (chat?.messages || []).findLast((m) => m.role === 'user')?.content || '';
// the file that would lose what is in it, or null
function losing({ path: p, content }, chat) {
  let abs; try { abs = safePath(p, chat); if (!fs.statSync(abs).isFile()) return null; } catch { return null; } // a new file, or one that run() refuses
  const file = textfile.open(abs); return textfile.loses(file.text, String(content ?? '')) ? { abs, file, says: `“${path.basename(abs)}” exists already, and this content would replace all that is in it` } : null;
}
// “Add the title at the top of plan.txt”: where it goes is said
function whereTo(args, chat) {
  const q = newest(chat), top = TOP.test(q); if (top === END.test(q) || fileNames(q).length > 1) return args;
  try { return ADDING.test(args.mode || '') || (ADDS.test(q) && losing(args, chat)) ? { ...args, mode: top ? 'prepend' : 'append' } : args; } catch { return args; }
}
// Returns why the call goes back to the model, '' when nothing is lost
function thrownAway(args, chat) {
  let it; try { it = losing(args, chat); } catch (e) { return e.message; } // not a text file, or too big
  if (!it || ADDING.test(args.mode || '')) return '';
  const ms = chat?.messages || [], now = Math.max(0, ms.findLastIndex((m) => m.role === 'assistant')), before = ms.slice(0, now), calls = new Map(before.flatMap((m) => (m.tool_calls || []).map((c) => [c.id, c]))); // before it wrote this call
  const told = (m) => m.role === 'tool' && String(m.content).includes(it.says), seen = before.some((m) => {
    const c = m.role === 'tool' && calls.get(m.callId), t = c && c.name.split('__').pop(); if (told(m)) return true; if (t !== 'read_file' && t !== 'write_file') return false;
    try { return m.status === 'done' && safePath(c.args?.path, chat) === it.abs && (t === 'read_file' || !ADDING.test(c.args?.mode || '')); } catch { return false; }
  });
  const q = newest(chat), adds = ADDS.test(q.replace(/\bwrite\b/gi, '').replace(RIGHT, '')), reads = (ms[now]?.tool_calls || []).some((c) => { try { return /read_file$/.test(c.name) && safePath(c.args?.path, chat) === it.abs; } catch { return false; } }); // read in the same step: it does not know the text yet
  if (/^\s*replace/i.test(args.mode || '') && (seen ? !adds || ms.slice(ms.findLastIndex((m) => m.role === 'user'), now).some(told) : !adds && !reads && ((!REWORK.test(q) && q.search(RIGHT) < 0) || q.includes(String(args.content).trim())))) return ''; // told once is enough: a file can also be written anew and get something added
  return `${it.says}. Nothing was saved yet. This is in the file now:\n\n${clip(it.file.text, 1500)}\n\nCall write_file again now, do not answer yet: with mode "append" to add your text at the end, "prepend" to add it at the beginning, or with the whole new text of the file to put it anywhere else. Only if all of it is to be replaced: mode "replace", with the whole new text written out.`;
}
// For reading or changing something that has to be there: what is there instead helps a model more than Windows' own words
function mustBe(p, chat) {
  const abs = safePath(p, chat), root = filesRoots(chat)[0]; if (fs.existsSync(abs)) return abs;
  if (!fs.existsSync(root)) throw new Error(`The shared folder “${root}” is not there any more. The user can choose it again under Connectors → Files.`);
  let dir = path.dirname(abs), has = []; while (!fs.existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  try { safePath(dir, chat); has = fs.readdirSync(dir, { withFileTypes: true }).map((e) => e.name + (e.isDirectory() ? '/' : '')); } catch {}
  const sub = path.relative(path.resolve(root), dir).replace(/\\/g, '/');
  throw new Error(`There is no “${p}”. ${sub && !sub.startsWith('..') ? `In “${sub}”` : 'In the shared folder itself'} there ${has.length ? `is: ${has.slice(0, 40).join(', ')}${has.length > 40 ? ` and ${has.length - 40} more` : ''}` : 'is nothing'}. Give the path from the shared folder on, such as “${has.find((n) => /\.\w+$/.test(n)) || 'notes.txt'}”.`);
}
function onDisk(p, chat) { try { return fs.existsSync(safePath(p, chat)); } catch { return false; } }
// Small models put the folder in front of its files (“shared/plan.txt”, or its own name), or begin at the top as on Linux (“/plan.txt”)
function fromRoot(p, roots) {
  let rel = String(p || '.'); const within = (abs) => roots.some((r) => { const x = path.relative(path.resolve(r), abs); return !x.startsWith('..') && !path.isAbsolute(x); });
  if (/^[\\/](?![\\/])/.test(rel) && !within(path.resolve(rel))) rel = '.' + rel;
  const [first, ...rest] = path.isAbsolute(rel) ? [] : path.normalize(rel).split(path.sep);
  if (first && !fs.existsSync(path.join(roots[0], first))) {
    const named = roots.find((r) => path.basename(path.resolve(r)).toLowerCase() === first.toLowerCase()) || (/^(?:(?:my|the)[ _-]?)?shared(?:[ _-]?(?:folder|files))?$/i.test(first) && ((rest.length && roots.find((r) => fs.existsSync(path.join(r, ...rest)))) || roots[0]));
    if (named && /^(?:folder|files)$/i.test(rest[0]) && !fs.existsSync(path.join(named, rest[0]))) rest.shift(); // “shared/folder/plan.txt”
    if (named) return path.resolve(named, rest.join(path.sep) || '.');
  }
  return path.resolve(roots[0], rel);
}
function safePath(p, chat) {
  const roots = filesRoots(chat);
  if (!roots.length) throw new Error('No folder is shared. Add one under Connectors → Files, or use “Work in a folder” in the chat.');
  const abs = fromRoot(p, roots);
  let real = abs; // where it really is: a link in the folder may lead out of it, also for a new file in a new folder behind that link
  for (let up = abs, rest = ''; ; rest = path.join(path.basename(up), rest), up = path.dirname(up)) { try { real = path.join(fs.realpathSync(up), rest); break; } catch { if (path.dirname(up) === up) break; } }
  const ok = roots.some((r) => {
    let rr = path.resolve(r);
    try { rr = fs.realpathSync(rr); } catch {}
    const rel = path.relative(rr, real);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  });
  if (!ok) throw new Error('Path is outside the shared folders.');
  if (secrets.is(abs)) throw new Error(secrets.WHY);
  return abs;
}

// ---------- documents (docs.js) ----------
const docs = require('./docs'), figures = require('./figures');
// a file is long: what was shown of it, and where to go on. t: a part of a text file that begins at byte “at”
function goesOn(t, at, size, cap = Infinity) {
  let text = t.text, end = at + 60000; if (text.length > cap) { text = text.slice(0, Math.max(800, cap - 200)); const nl = text.lastIndexOf('\n'); if (nl > text.length / 2) text = text.slice(0, nl + 1); end = at + (t.bom && !at ? (t.enc === 'utf16le' ? 2 : 3) : 0) + (t.enc === 'utf16le' ? text.length * 2 : t.enc === 'west' ? text.length : Buffer.byteLength(text)); }
  return end < size ? `${text.replace(/\n$/, '')}\n…(There is more: this was byte ${at} to ${end} of ${size}. Go on with read_file and start ${end}, or use search_text to find a certain place.)` : t.text;
}
async function readDoc(abs, start, ctx) {
  const d = await docs.read(abs), name = path.basename(abs), from = Math.max(0, Math.floor(Number(start)) || 0), cap = Math.max(1000, Math.min(60000, ctx?.cap || 60000) - 300);
  if (d.scan) {
    if (!ctx?.sees) return `“${name}” is a scan: its ${d.pages} page${d.pages > 1 ? 's hold pictures' : ' holds a picture'} and no words, and you cannot see pictures. Say so, and that a model that can see pictures is needed for this file.`;
    const most = require('./backends').owns(ctx.chat?.model) ? 1 : 3; // Colibri takes one picture at a time, and of three pages beside each other nothing can be read
    const first = Math.min(d.pages, Math.max(1, from)), images = await docs.draw(abs, first, Math.min(most, d.pages - first + 1), ctx.signal), last = first + images.length - 1; if (!images.length) return `“${name}” is a scan without words, and its pages could not be shown.`;
    return { text: `“${name}” is a scan of ${d.pages} page${d.pages > 1 ? 's' : ''}: there are no words in it that could be read. Here ${images.length > 1 ? `are pictures of the pages ${first} to ${last}` : `is a picture of page ${first}`}: read them yourself, and look closely at figures.${last < d.pages ? ` For the next pages call read_file with start ${last + 1}.` : ''}`, images, pic: true };
  }
  const all = d.text || '(There is no text in it.)'; if (from >= all.length) return `(That is the end of the file: its text has ${all.length} characters.)`;
  let piece = all.slice(from, from + cap); const nl = piece.lastIndexOf('\n'); if (from + cap < all.length && nl > cap / 2) piece = piece.slice(0, nl); const end = from + piece.length;
  return `${from ? '' : `“${name}”, ${d.kind}${d.kind === 'PDF' && d.pages > 1 ? `, ${d.pages} pages` : ''}. This is its text:\n\n`}${piece}${end < all.length ? `\n…(There is more: this was ${from} to ${end} of ${all.length}. Go on with read_file and start ${end}.)` : ''}`;
}
const isDoc = (args, chat) => { try { return /^(\.docx|\.xlsx|\.pdf)$/i.test(path.extname(safePath(args?.path, chat))); } catch { return false; } };
const cellsOf = (c) => { if (typeof c === 'string') { try { c = JSON.parse(c); } catch { return null; } } return c && typeof c === 'object' && !Array.isArray(c) && Object.keys(c).length ? c : null; };
// Written anew, a document of the user would lose its look: colours, widths, letterhead. Returns why the call goes back to the model
async function lookLost(args, chat) {
  let abs; try { abs = safePath(args?.path, chat); } catch { return ''; } const name = path.basename(abs), there = fs.existsSync(abs), xls = /\.xls[xm]$/i.test(abs);
  if (cellsOf(args.cells) && !String(args.content || '').trim()) return !xls ? `“cells” are only for Excel files. ${docs.kind(abs) === 'Word' ? 'Change words in a Word file with edit_file.' : 'Give the whole text in “content”.'}` : there ? '' : `There is no “${name}” yet, so there are no cells to change. Give the whole table in “content”.`;
  if (there && ADDING.test(args.mode || '')) return `Nothing was saved: adding with “mode” works for text files only, and “${name}” is ${docs.kind(abs) === 'Word' ? 'a Word file. To add something, call edit_file with a line that stands in it as old_text, and the same line with yours after it as new_text' : xls ? 'an Excel file. To add something, call write_document with “cells”, such as {"A9": "Rye", "B9": "4.20"}' : 'a PDF. Write all of it anew with write_document'}.`;
  if (!there || String(args.replace) === 'true' || require('./undo').made(abs) || await docs.ours(abs)) return '';
  return `“${name}” is there already and was not made by you. Written anew it would lose how it looks, such as colours, widths and pictures. Nothing was saved. ${xls ? 'To change some of its cells call write_document with “cells”, such as {"B5": "12.50"}.' : /docx$/i.test(abs) ? 'To change words in it use edit_file.' : 'A PDF cannot be changed in place.'} Or save yours under another name. Only if the user wants all of it replaced, call write_document again with replace: true.`;
}
// puts it on the disk, with a copy for undo
function kept(abs, buf, ctx, text) {
  const undo = require('./undo'), uid = undo.snap(abs, { chat: ctx?.chat, turn: ctx?.turn });
  try { fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, buf); } catch (e) { if (uid) undo.drop(uid); if (/^(EBUSY|EPERM|EACCES)$/.test(e.code) && fs.existsSync(abs)) throw new Error(`“${path.basename(abs)}” cannot be written: it seems to be open in another program. Save it under another name, or ask the user to close it.`); throw e; }
  if (uid) undo.done(uid, abs); return { text, undo: uid || undefined };
}
async function saveDoc({ path: p, content, cells }, ctx) {
  const abs = safePath(p, ctx?.chat), set = cellsOf(cells), only = set && !String(content || '').trim(); if (cells && !set && !String(content || '').trim()) throw new Error('“cells” has to look like {"B5": "12.50", "C5": "=B5*2"}.');
  if (!(only ? /\.xls[xm]$/i : /\.(docx|xlsx|pdf)$/i).test(abs)) throw new Error('The name of the file has to end in .docx, .xlsx or .pdf.');
  const r = only ? await docs.change(fs.readFileSync(abs), set) : await docs.make(abs, content); return kept(abs, r.buf, ctx, `Saved ${abs}, ${Math.max(1, Math.round(r.buf.length / 1024))} KB.${r.says ? '\n' + r.says : ''}`);
}

async function chatModels() {
  const a = await require('./ollama').listModels().catch(() => []);
  const b = await require('./backends').listModels().catch(() => []);
  return [...a, ...b].filter((m) => m.chat !== false && !m.embedding);
}
// Models this PC can hardly run, or not at all. gemma4 once gave a short translation to one of 43 GB, which filled the whole memory
const tooBig = (m) => m.fit === 'heavy' || m.fit === 'nofit';
// Handing a task on is offered only when it is asked for: gemma4 gave every translation to another model, whatever the description of the
// tool said, and each time that model has to be loaded, mostly in place of its own
const helping = async (chat) => {
  const text = [store.getSettings().systemPrompt, chat?.system, ...(chat?.messages || []).filter((m) => m.role === 'user').map((m) => m.content)].filter(Boolean).join('\n');
  return asksHelper(text) || asksHelper(text, (await Promise.race([chatModels(), new Promise((r) => setTimeout(r, 1500, []))])).map((m) => m.name)); // no long wait for an Ollama that does not answer
};


// ---------- web access, optionally through Tor ----------
// With Tor on, every request goes through a SOCKS5 proxy (Tor Browser listens on 9150, the Tor service on 9050).
// The proxy rule has no "direct" fallback, so if Tor is not running the request fails instead of leaking your IP.
let torSes = null, torRule = '';
function torRuleOf() {
  const addr = String(store.getSettings().torProxy || '127.0.0.1:9150').trim().replace(/^socks5h?:\/\//i, '');
  if (!/^[\w.\-\[\]:]+:\d{2,5}$/.test(addr)) throw new Error('The Tor proxy address should look like 127.0.0.1:9150.');
  return 'socks5://' + addr;
}
async function torSession() {
  const { session } = require('electron'), rule = torRuleOf();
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
async function searchWeb(query, { signal } = {}) {
  const r = await webRequest('https://html.duckduckgo.com/html/', {
    method: 'POST', signal: AbortSignal.any([signal, AbortSignal.timeout(torOn() ? 60000 : 20000)].filter(Boolean)),
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'Mozilla/5.0 LocalStudio' },
    body: 'q=' + encodeURIComponent(query),
  });
  const html = await r.text(), out = [], re = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:class="result__snippet"[^>]*>([\s\S]*?)<\/a>)?/g; let m;
  while ((m = re.exec(html)) && out.length < 8) {
    let href = m[1].replace(/&amp;/g, '&'); const u = href.match(/uddg=([^&]+)/); if (u) href = decodeURIComponent(u[1]);
    out.push({ title: stripHtml(m[2]), url: href, snippet: m[3] ? stripHtml(m[3]) : '' });
  }
  return out;
}
// the words of a page, for the app itself (the fact check). Only pages of the internet
async function readPage(url, { signal, most = 300000 } = {}) {
  const fine = (u) => { try { const x = new URL(u); return /^https?:$/.test(x.protocol) && !require('./browse').isPrivate(x.hostname); } catch { return false; } }; if (!fine(url)) return null;
  const r = await webRequest(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(torOn() ? 60000 : 15000)].filter(Boolean)), headers: { 'user-agent': 'Mozilla/5.0 LocalStudio' } }), type = r.headers.get('content-type') || '';
  if (!r.ok || !fine(r.url || url) || !/html|text\/plain|json/i.test(type)) return null; const raw = (await r.text()).slice(0, 3_000_000);
  return { url: r.url || url, title: stripHtml(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(raw)?.[1] || '').slice(0, 160), text: (/html/i.test(type) ? stripHtml(raw) : raw).slice(0, most) };
}
async function testTor() {
  try {
    const r = await webRequest('https://check.torproject.org/api/ip', { signal: AbortSignal.timeout(30000) });
    const j = await r.json();
    return { ok: true, isTor: !!j.IsTor, ip: j.IP || '' };
  } catch (e) { return { ok: false, error: String(e.message || e).slice(0, 300) }; }
}

const Wish = require('./renderer/wish.js');
// A picture or video job can start from the picture the chat is about. Without this “turn this picture into a video” only gave one that was made up from words
const FROM = {
  image: 'true: change the newest picture of this chat (one the user attached or one made here, or the one the user counts: “the first picture”) instead of drawing a new one. The prompt then says what to change.',
  video: 'true: start from the newest picture of this chat (one the user attached or one made here, or the one the user counts: “the first picture”), and it comes to life. Always use this when the user wants a picture turned into a video. The prompt then says only what the user wants to happen.',
};
const request = (chat) => (chat?.messages || []).findLast((m) => m.role === 'user')?.content, NO_PICTURE = 'There is no such picture in this chat to start from. Leave out from_picture to make one from words only, or ask the user to attach a picture.';
function startFrom(use, chat, op, prompt) {
  if (use !== true && use !== 'true') return {};
  const p = require('./gallery').fromChat(chat, request(chat)); if (!p) throw new Error(NO_PICTURE);
  require('./comfy').allowed({ op, source: p.file, prompt });
  return { op, source: p.file };
}
// “Turn this picture into a video” means the picture, also when the model forgets to say so. Added before the user is asked, so that
// it can be seen there; only for the first picture or video of an answer, the next one may be about something else
const fromIt = (op) => (args, chat) => {
  const all = chat?.messages || [], at = all.findLastIndex((m) => m.role === 'user'), text = all[at]?.content;
  if (at < 0 || !args || typeof args !== 'object' || String(args.from_picture) === 'true' || all.slice(at).some((m) => m.gen)) return args;
  const no = String(args.from_picture) === 'false'; // often only filled in, so words that name the picture count more
  const ago = Wish.since(chat), wish = Wish.pictureWish(text, !no && ago <= 3) || (!no && ago <= 1 ? Wish.follows(text) : null);
  return wish?.op === op && require('./gallery').meant(chat, text) ? { ...args, from_picture: true } : args;
};
// the card that asks for the user's OK shows the picture; when there is none, the model is told before anybody is asked
const itsPicture = { shows: (args, chat) => (String(args.from_picture) === 'true' ? require('./gallery').card(chat, request(chat)) : null), check: (args, chat) => (String(args.from_picture) === 'true' && !require('./gallery').meant(chat, request(chat)) ? NO_PICTURE : '') };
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
          const next = text === raw ? '' : nextPage(raw, r.url || url); return `HTTP ${r.status} ${ct}\n\n` + clip(text, 14000) + (next ? `\n\n(This list goes on. The next page: ${next})` : '');
        },
      },
      {
        name: 'web_search', risk: 'act', description: 'Search the web and return the top results (title, url, snippet).',
        parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
        run: async ({ query }, { signal }) => {
          const out = (await searchWeb(query, { signal })).map((x, i) => `${i + 1}. ${x.title}\n   ${x.url}\n   ${x.snippet}`);
          return out.length ? out.join('\n') : 'No results (the search provider may have blocked the request).';
        },
      },
    ],
  },
  browse: {
    name: 'Websites', icon: '🧭', description: 'Open websites in a window of the app, press buttons, fill in forms and collect information. What sends, buys, deletes or agrees to something asks you every time. Signing in is your part.',
    tools: require('./browse').TOOLS,
  },
  image: {
    name: 'Images (ComfyUI)', icon: '🎨', description: 'Lets the model make pictures with your local ComfyUI. Heavy on the GPU, so it asks first.',
    tools: [{
      name: 'generate_image', risk: 'act', fill: fromIt('edit'), ...itsPicture,
      description: 'Generate an image from a detailed text description using the local ComfyUI. The image is shown to the user automatically; do not try to display it yourself. Write a vivid prompt: subject, style, lighting, composition. It can also change the newest picture of this chat, see from_picture.',
      parameters: { type: 'object', properties: { prompt: { type: 'string', description: 'What to draw, in detail' }, from_picture: { type: 'boolean', description: FROM.image }, negative_prompt: { type: 'string', description: 'What to avoid (optional)' }, width: { type: 'number', description: 'Pixels, multiple of 8 (optional)' }, height: { type: 'number', description: 'Pixels, multiple of 8 (optional)' } }, required: ['prompt'] },
      run: async ({ prompt, negative_prompt, width, height, from_picture }, { signal, chat, notice, progress }) => {
        const gpu = require('./gpu'), start = startFrom(from_picture, chat, 'edit', prompt); let did = {};
        const over = require('./comfy').announce({ prompt, op: start.op }, { chatId: chat?.id, onProgress: progress });
        const img = await gpu.withGpu({ chat, notice, signal, label: 'a picture job', keep: !require('./backends').owns(chat?.model) }, (d) => { did = d; return require('./comfy').generate({ prompt, negative: negative_prompt || '', ...(start.op ? start : { width, height }) }, { signal, onStatus: notice, onProgress: progress, keep: d.kept, chatId: chat?.id }); }).finally(over);
        return { text: `${start.op ? 'The picture was changed and the new one is' : 'Image generated and'} shown to the user (${img.width}x${img.height}, ${Math.round(img.ms / 1000)}s). Briefly say what you made, and nothing about memory, unloading or ComfyUI. If the user then wants it changed or turned into a video, use from_picture: true. ${gpu.summary(did)}`.trim(), gen: [img] };
      },
    }, {
      name: 'generate_video', risk: 'act', fill: fromIt('animate'), ...itsPicture,
      description: 'Generate a short video clip (a few seconds) using the local ComfyUI, from a text description or from the newest picture of this chat (from_picture). It is shown to the user automatically. A video is only made when you call this tool: never say that you made one, or that you cannot, without calling it.',
      parameters: { type: 'object', properties: { prompt: { type: 'string', description: 'What happens in the clip, in detail: subject, action, place, camera and style. But with from_picture only what the user wants to happen, in the user’s own words (“the sun goes down”) and nothing else: it is written out in full for the video model afterwards.' }, from_picture: { type: 'boolean', description: FROM.video }, negative_prompt: { type: 'string' } }, required: ['prompt'] },
      run: async ({ prompt, negative_prompt, from_picture }, { signal, chat, notice, progress }) => {
        const gpu = require('./gpu'), start = startFrom(from_picture, chat, 'animate', prompt); let did = {};
        const comfy = require('./comfy'), motion = require('./motion'), over = comfy.announce({ kind: 'video', op: start.op, prompt }, { chatId: chat?.id, onProgress: progress }); let v;
        try {
          const theirs = motion.quotes(prompt, request(chat)), { full, keepOut } = start.op ? await motion.write({ ...start, prompt, at: comfy.filePath(start.source), by: chat?.model, always: !theirs, said: theirs ? '' : request(chat), signal, notice }) : {};
          v = await gpu.withGpu({ chat, notice, signal, label: 'a video job', keep: !require('./backends').owns(chat?.model) }, (d) => { did = d; return comfy.generate({ kind: 'video', prompt, full, keepOut, negative: negative_prompt || '', ...start }, { signal, onStatus: notice, onProgress: progress, keep: d.kept, chatId: chat?.id }); });
        } finally { over(); }
        return { text: `${start.op ? 'The picture was turned into a video, which is' : 'Video generated and'} shown to the user (${v.secs}s, ${v.width}x${v.height}). Briefly say what you made, and nothing about memory, unloading or ComfyUI. ${gpu.summary(did)}`.trim(), gen: [v] };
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
          const abs = mustBe(p, ctx?.chat), others = filesRoots(ctx?.chat).filter((r) => path.resolve(r) !== abs), top = abs === safePath('.', ctx?.chat);
          return [...fs.readdirSync(abs, { withFileTypes: true }).slice(0, 300).map((e) => (e.isDirectory() ? e.name + '/' : e.name)), top && others.length ? `(Also shared, each with its own files: ${others.map((r) => path.basename(path.resolve(r)) + '/').join(', ')})` : ''].filter(Boolean).join('\n') || '(empty)';
        },
      },
      {
        name: 'look_at_page', risk: 'read', description: 'Open a web page as a visitor sees it and look at it: an HTML file in the folder, or the address of a server on this PC (http://localhost:…). Shows you pictures of it, as on a wide screen and on a phone, and says what is broken: missing pictures, errors in scripts, text on other text.',
        parameters: { type: 'object', properties: { page: { type: 'string', description: 'The HTML file, or an address that begins with http://localhost' } }, required: ['page'] },
        run: async ({ page, path: p, url }, ctx) => {
          const pages = require('./pages'), at = String(page || url || p || '').trim(), web = /^https?:/i.test(at); if (web && !pages.isLocal(at)) return 'Only pages on this PC can be looked at like this. For a page on the internet use web_fetch.';
          const abs = web ? '' : mustBe(at, ctx?.chat); if (abs && !pages.isPage(abs)) return 'That is not an HTML file. Read it with read_file.';
          const r = await pages.open({ url: web ? at : '', file: abs, root: abs && filesRoots(ctx?.chat).find((x) => !path.relative(x, abs).startsWith('..')), web: !!ctx?.web && !!ctx?.chat?.goal?.allow?.tools?.includes('web') }, { signal: ctx?.signal });
          return { text: `${web ? at : path.basename(abs)}, opened as in a browser.\n${pages.words(r)}`, images: pages.pictures(r), shot: true };
        },
      },
      {
        name: 'read_file', risk: 'read', description: 'Read a file from the disk: text, PDF, Word, Excel or PowerPoint (a long one in parts; set start to go on). Files attached to the chat are not there: their text is already in the message. A picture file (png, jpg, webp) is shown to you if you can see pictures.',
        parameters: { type: 'object', properties: { path: { type: 'string' }, start: { type: 'integer', description: 'Where to go on reading, default 0' } }, required: ['path'] },
        run: async ({ path: p, start }, ctx) => {
          const own = attached(ctx?.chat, p);
          if (own && !onDisk(p, ctx?.chat)) return own.text.length > 12000 ? `“${own.name}” is attached to this chat: its text is in the user’s message above. Answer from it.` : `“${own.name}” is attached to this chat. This is its text${own.truncated ? ' (only the beginning)' : ''}:\n\n${own.text}`;
          const abs = mustBe(p, ctx?.chat);
          if (PIC.test(abs)) return pictureFor(abs);
          if (VID.test(abs)) return `This is a video file (${Math.round(fs.statSync(abs).size / 1048576)} MB). Videos can't be read as text here; use list_dir to see it.`;
          if (AUD.test(abs)) return `This is an audio file. It can't be read as text.`;
          if (docs.outdated(abs)) return docs.outdated(abs); const sums = start > 0 ? '' : await figures.note(abs); if (docs.kind(abs)) { const r = await readDoc(abs, start, { ...ctx, cap: (ctx?.cap || 60000) - sums.length }); return typeof r === 'string' ? r + sums : r; }
          const t = textfile.part(abs, start, 60000);
          if (!t) return `This is a binary file (${path.extname(abs) || 'no extension'}, ${fs.statSync(abs).size} bytes), not text, so it can't be read as text. Use list_dir to see it; don't try to read pictures, videos or audio.`;
          if (!t.text) { const { size } = fs.statSync(abs); return size ? `(That is the end of the file: it has ${size} bytes.)` : '(This file is empty: it has 0 bytes. Reading it again, or in another way, will not change that.)'; } // an answer without a word sends a model looking for it again and again
          return goesOn(t, Math.max(0, Math.floor(Number(start)) || 0), fs.statSync(abs).size, (ctx?.cap || Infinity) - sums.length) + sums;
        },
      },
      {
        name: 'write_file', risk: 'act', fill: whereTo, check: (args, chat) => (isDoc(args, chat) ? lookLost(args, chat) : thrownAway(args, chat)), description: 'Save text in a file. A file that is not there is created. For a file that exists, set mode: "append" adds the content at its end, "prepend" at its beginning, and both keep what is in it; "replace" puts the content in place of all that is in it.',
        parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' }, mode: { type: 'string', enum: ['append', 'prepend', 'replace'], description: 'For a file that exists: "append" or "prepend" to add to it, "replace" to write all of it anew' } }, required: ['path', 'content'] },
        run: async ({ path: p, content, mode }, ctx) => {
          if (isDoc({ path: p }, ctx?.chat)) return saveDoc({ path: p, content }, ctx); // text under such a name would be a broken file
          const abs = safePath(p, ctx?.chat), old = fs.existsSync(abs) ? textfile.open(abs) : null, more = !!old?.text && ADDING.exec(mode || '')?.[1].toLowerCase(), first = more === 'prepend';
          const data = old ? textfile.encode(more ? textfile.added(old, content, first) : textfile.ends(content, old.nl), old) : Buffer.from(String(content ?? '')); // it stays the kind of file it was
          const undo = require('./undo'), uid = undo.snap(abs, { chat: ctx?.chat, turn: ctx?.turn });
          try { fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, data); } catch (e) { if (uid) undo.drop(uid); throw e; }
          if (uid) undo.done(uid, abs);
          return { text: more ? `Added at the ${first ? 'beginning' : 'end'} of ${abs}, which has ${data.length} bytes now` : `Wrote ${data.length} bytes to ${abs}`, undo: uid || undefined };
        },
      },
      {
        name: 'write_document', risk: 'act', check: lookLost, description: 'Make a Word (.docx), Excel (.xlsx) or PDF file. Word and PDF: “content” is Markdown with headings, lists, **bold** and tables. Excel: “content” is a table, one line for each row with | between the cells; a line “# Name” begins another sheet; a cell that begins with = is a formula, such as =SUM(C2:C9). Let formulas work out every sum: the answer tells you what they give. To change only some cells of an Excel file that exists, give “cells” instead. Words in a Word file are changed with edit_file.',
        parameters: { type: 'object', properties: { path: { type: 'string', description: 'The file, ending in .docx, .xlsx or .pdf' }, content: { type: 'string', description: 'Markdown, or the table for Excel' }, cells: { type: 'object', description: 'Only for an Excel file that exists: the cells to change and what goes in, such as {"B5": "12.50", "Prices!C3": "=B3*2"}', additionalProperties: { type: 'string' } }, replace: { type: 'boolean', description: 'true: write a file anew that is there already and was not made by you' } }, required: ['path'] },
        run: (args, ctx) => saveDoc(args, ctx),
      },
      {
        name: 'search_text', risk: 'read', description: 'Search for text (case-insensitive) inside the files of a folder, recursively, or in one file, also in PDF, Word and Excel files. Returns up to 60 matching lines as path:line: text.',
        parameters: { type: 'object', properties: { query: { type: 'string' }, path: { type: 'string', description: 'Folder or file to search, default "."' } }, required: ['query'] },
        run: async ({ query, path: p }, ctx) => {
          const q = String(query || '').toLowerCase(), out = [], here = onDisk(p, ctx?.chat), own = !here && attached(ctx?.chat, p); let root;
          if (!q) throw new Error('Give some text to search for.');
          const find = (name, text) => text.split(/\r?\n/).forEach((l, i) => { if (out.length < 60 && l.toLowerCase().includes(q)) out.push(`${name}:${i + 1}: ${l.trim().slice(0, 200)}`); });
          // attached files belong to a search of everything, but not to one in a certain folder or file
          for (const f of own ? [own] : !here || /^[.\\/]*$/.test(String(p || '')) ? attachedFiles(ctx?.chat) : []) find(f.name + ' (attached to this chat)', f.text);
          if (own) return out.join('\n') || 'No matches.';
          try { root = safePath(p, ctx?.chat); if (!here) throw new Error('That folder does not exist. Use list_dir on "." to see the real folders.'); } catch (e) { if (out.length) return out.join('\n'); throw e; }
          const SKIP = /^(node_modules|\.git|dist|build|out|__pycache__|\.venv|venv|target|\.next)$/i;
          const papers = [], shut = secrets.marks(), inFile = (fp, name) => {
            if (docs.kind(fp)) { if (!secrets.is(fp, shut)) papers.push([fp, name]); return; }
            let text; try { if (fs.statSync(fp).size > 1_500_000 || secrets.is(fp, shut)) return; const t = textfile.decode(fs.readFileSync(fp)); if (!t) return; text = t.text; } catch { return; }
            find(name, text);
          };
          // documents have to be unpacked first, so they come last and not without end
          const inPapers = async () => { const t0 = Date.now(); let left = 0; for (const [fp, name] of papers) { if (out.length >= 60) break; if (ctx?.signal?.aborted) throw new Error('Stopped.'); if (Date.now() - t0 > 20000) { left++; continue; } try { find(name, (await docs.read(fp)).text); } catch {} } return (out.join('\n') || 'No matches.') + (left ? `\n(${left} more document${left > 1 ? 's were' : ' was'} not searched: it took too long. Search in one of them, or in a smaller folder.)` : ''); };
          if (fs.statSync(root).isFile()) { inFile(root, path.basename(root)); return inPapers(); }
          const walk = (dir, depth) => {
            if (out.length >= 60 || depth > 8) return;
            let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
            for (const e of ents) {
              if (out.length >= 60) return;
              const fp = path.join(dir, e.name);
              if (e.isDirectory()) { if (!SKIP.test(e.name)) walk(fp, depth + 1); continue; }
              inFile(fp, path.relative(root, fp).replace(/\\/g, '/'));
            }
          };
          walk(root, 0);
          return inPapers();
        },
      },
      {
        name: 'edit_file', risk: 'act', description: 'Edit a text or Word file by replacing one exact piece of text, which can span several lines, with another. old_text must appear exactly once; include enough surrounding lines to make it unique.',
        parameters: { type: 'object', properties: { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' } }, required: ['path', 'old_text', 'new_text'] },
        run: async ({ path: p, old_text, new_text }, ctx) => {
          const own = attached(ctx?.chat, p); if (own && !onDisk(p, ctx?.chat)) throw new Error(`“${own.name}” is only attached to this chat, it is not a file in the shared folder. Put the new text in your answer, or save it with write_file if the user wants a file.`);
          const doc = docs.kind(mustBe(p, ctx?.chat)); if (doc === 'Word') { const abs = mustBe(p, ctx?.chat); return kept(abs, await docs.reword(fs.readFileSync(abs), old_text, new_text), ctx, `Edited ${abs}`); }
          if (doc) throw new Error(doc === 'Excel' ? 'In an Excel file the cells are changed: call write_document with this path and “cells”, such as {"B5": "12.50"}.' : `A ${doc} file cannot be changed here. Make a new file with write_document instead.`);
          const abs = mustBe(p, ctx?.chat), old = textfile.open(abs), { n, text, there } = textfile.changed(old, old_text, new_text);
          if (n === 1 && there) return `Nothing was changed in ${abs}: what you want to write there is in this place already, so this change was made before. Go on with the next one.`;
          if (n === 0 && there) throw new Error('old_text is not in the file, but new_text is, so this change seems to be made already. Read the file again before you change more.');
          if (n === 0) throw new Error('old_text was not found in the file. Read the file again and copy the text exactly.');
          if (n > 1) throw new Error(`old_text appears ${n} times; add more surrounding lines so it matches once.`);
          const undo = require('./undo'), uid = undo.snap(abs, { chat: ctx?.chat, turn: ctx?.turn });
          try { fs.writeFileSync(abs, textfile.encode(text, old)); } catch (e) { if (uid) undo.drop(uid); throw e; }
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
  mail: {
    name: 'Email', icon: '✉️', description: 'Lets the model look through your own mailbox, read emails, save what is attached, write drafts and put emails away. Sending asks you each time, and nothing is ever deleted.',
    get tools() { return require('./mail').tools; },
  },
  calendar: {
    name: 'Calendar', icon: '📅', description: 'Lets the model see what is in your calendar and add appointments. Changing or removing one asks you each time.',
    get tools() { return require('./calendar').tools; },
  },
  agents: {
    name: 'Agents', icon: '🤖', description: 'Lets the model hand a task to another local model, and set up schedules or skills for you. Creating anything asks first.',
    tools: [
      {
        name: 'list_models', risk: 'read', when: helping, description: 'List the local models that can be given a task with delegate_task.',
        parameters: { type: 'object', properties: {} },
        run: async () => {
          const all = await chatModels(), big = all.filter(tooBig), good = all.filter((m) => !tooBig(m));
          return all.length ? [...good.map((m) => m.name), big.length ? `Too big to run well on this PC, so only if the user names one: ${big.map((m) => m.name).join(', ')}` : ''].filter(Boolean).join('\n') : 'No models found.';
        },
      },
      {
        name: 'delegate_task', risk: 'act', when: helping,
        description: 'Give a self-contained task to another local model (a helper agent) and get its answer back. It gets only the words you write: it cannot see this conversation, or the pictures and files in it, so give it all the context it needs. The helper has no tools. Use list_models to see the model names. Use it when the user asks for another model or a second opinion, not for what you can answer yourself.',
        parameters: { type: 'object', properties: { model: { type: 'string', description: 'Its name, exactly as list_models gives it' }, task: { type: 'string', description: 'The full task, with all needed context' }, role: { type: 'string', description: 'Optional role for the helper, e.g. "You are a careful code reviewer."' } }, required: ['model', 'task'] },
        run: async ({ model, task, role }, { signal, chat, numCtx, notice, seat, callId }) => {
          const ollama = require('./ollama'), backends = require('./backends');
          if (!model || !task) throw new Error('Both model and task are required.');
          const list = await chatModels(), good = list.filter((m) => !tooBig(m)).map((m) => m.name), all = [...good, ...list.filter(tooBig).map((m) => m.name)];
          const want = String(model).toLowerCase();
          const base = (n) => n.toLowerCase().split(':')[0];
          const pick = all.find((n) => n.toLowerCase() === want) || all.find((n) => n.toLowerCase() === want + ':latest') || all.find((n) => base(n) === want) || all.find((n) => n.toLowerCase().startsWith(want)) || all.find((n) => n.toLowerCase().includes(want));
          if (!pick) throw new Error(`No model matches "${model}". Available: ${(good.length ? good : all).slice(0, 40).join(', ')}. Or do the task yourself.`);
          const it = list.find((m) => m.name === pick), bare = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]/g, '');
          if (tooBig(it) && !(chat?.messages || []).some((m) => m.role === 'user' && bare(m.content).includes(bare(base(pick))))) throw new Error(`“${pick}” is too big to run well on this PC (${it.sizeGB} GB), and the user did not ask for it. Do the task yourself, or choose another one: ${good.slice(0, 20).join(', ')}.`);
          const st = store.getSettings();
          const body = { model: pick, messages: [...(role ? [{ role: 'system', content: String(role) }] : []), { role: 'user', content: String(task) }], options: { temperature: st.temperature, ...(backends.owns(pick) ? {} : { num_ctx: (pick === chat?.model && numCtx) || Math.min(it.ctx || 1e9, Math.max(8192, Math.ceil(String(task).length / 3) + 4096)) }) }, keep_alive: st.keepAlive || '10m' }; // room for this task, not for the longest chat: that alone can take more memory than the model
          if (!backends.owns(pick) || backends.info(pick)?.thinking) body.think = false;
          let text = '';
          if (backends.owns(pick)) seat?.pause(); // or the helper would wait for the one who asked it
          const log = require('./helperlog').begin({ chatId: chat?.id, title: chat?.title, callId, name: it.display || pick, model: pick, task: [role, task].filter(Boolean).join('\n\n'), kind: 'model' }), began = Date.now(); // the user can watch it write
          try {
            for await (const part of ollama.chat(body, signal)) { if (part.fresh) text = ''; if (part.notice) notice?.(part.notice); if (part.message?.content) text += part.message.content; log.on({ type: 'delta', fresh: part.fresh, thinking: part.message?.thinking, content: part.message?.content }); if (part.notice) log.on({ type: 'notice', text: part.notice }); if (part.status !== undefined) log.on({ type: 'status', text: part.status }); }
          } catch (e) { log.end(signal?.aborted ? 'stopped' : 'failed', { error: signal?.aborted ? '' : String(e.message || e) }); throw e; }
          log.end('done', { report: text.trim() });
          return { text: `Answer from ${pick}:\n\n${text.trim() || '(the helper returned nothing)'}`, helper: { id: log.id, kind: 'model', name: it.display || pick, model: pick, state: 'done', calls: [], ms: Date.now() - began } };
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
      name: 'run_command', risk: 'act', check: secrets.command, description: 'Run a PowerShell command and return its output.',
      parameters: { type: 'object', properties: { command: { type: 'string' }, cwd: { type: 'string', description: 'Working directory (optional)' } }, required: ['command'] },
      run: async ({ command, cwd, seconds }, ctx) => {
        const snap = require('./undo').shellBefore({ chat: ctx?.chat, turn: ctx?.turn, command, cwd: cwd || ctx?.chat?.project });
        const text = await runShell({ command, cwd, seconds: Math.min(600, Number(seconds) || 60) }, ctx);
        let saved = null; try { saved = snap?.finish(); } catch {}
        return saved ? { text, undoGroup: saved.group, undoCount: saved.count } : text;
      },
    }, {
      name: 'start_program', risk: 'act', check: secrets.command,
      description: 'Start a program that keeps running beside the chat, such as a small web server, an app you want to try out, or a build that takes longer than a minute. Returns what it printed first and the address it answers at. run_command waits for the end instead, so never use that for a server.',
      parameters: { type: 'object', properties: { command: { type: 'string', description: 'The PowerShell command that runs it, such as node server.js or npm run dev. No Start-Process.' }, name: { type: 'string', description: 'A short name for it' }, wait_for: { type: 'string', description: 'Words it prints when it is ready (optional)' }, cwd: { type: 'string', description: 'Working directory (optional)' } }, required: ['command'] },
      run: (args, ctx) => require('./programs').start(args, ctx),
    }, {
      name: 'program_output', risk: 'read', free: true, // the user said yes to the program itself
      description: 'See what a program started with start_program has printed since you last looked and whether it still runs. With wait it waits up to that many seconds for its end, with stop: true it is stopped.',
      parameters: { type: 'object', properties: { program: { type: 'integer', description: 'Its number' }, wait: { type: 'integer', description: 'Seconds to wait for it to end, up to 600' }, wait_for: { type: 'string', description: 'Or wait until it prints these words' }, stop: { type: 'boolean' } }, required: ['program'] },
      run: (args, ctx) => require('./programs').output(args, ctx),
    }, {
      name: 'run_gpu_job', risk: 'act', check: secrets.command,
      description: 'Run a long PowerShell job that needs the graphics card for ComfyUI (making pictures or video clips). The card is shared with the chat model, so A. I. Studio first unloads the chat model (Colibri), starts ComfyUI, runs your command, closes ComfyUI, and the chat model reloads by itself before your next step. Put the whole batch in ONE command (for example every shot of an episode), because each switch costs a minute or two. Use this instead of run_command for anything that uses ComfyUI. Do not start or stop Colibri or ComfyUI yourself.',
      parameters: { type: 'object', properties: { command: { type: 'string', description: 'The PowerShell command for the whole job' }, cwd: { type: 'string', description: 'Working directory (optional)' }, start_comfyui: { type: 'boolean', description: 'Start ComfyUI first (default true). Use false if the command starts its own ComfyUI.' }, minutes: { type: 'number', description: 'Longest it may run, default 60, at most 240' } }, required: ['command'] },
      run: (args, { signal, chat, notice }) => require('./gpu').runJob(args, { signal, chat, notice, clip }),
    }, {
      name: 'start_gpu_job', risk: 'act', check: secrets.command,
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
// What a model is told about its project folder stays the same from question to question, or it would have to read the whole chat
// again (see setClock in agent.js). It is looked at anew with the clock, or when the notes have changed.
const told = new Map(); // chat id → { root, notes, text }
function projectContext(chat, anew = true) {
  const root = chat?.project;
  if (!root || !fs.existsSync(root)) return '';
  let notes = '';
  for (const f of ['LOCALSTUDIO.md', 'CLAUDE.md', 'AGENTS.md', 'README.md']) {
    const fp = path.join(root, f);
    if (fs.existsSync(fp)) { try { notes = `\n\n${f} (start):\n` + fs.readFileSync(fp, 'utf8').slice(0, 2500); } catch {} break; }
  }
  const was = told.get(chat.id);
  if (!anew && was && was.root === root && was.notes === notes) return was.text;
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
  const text = `The user is working in the project folder "${path.basename(root)}" (${root}). Use the file tools (list_dir, read_file, search_text, edit_file, write_file) with paths relative to it; write_document makes Word, Excel and PDF files; read before you edit, prefer small edit_file changes over rewriting whole files, and explain what you change. Folder overview (files may have come or gone since; list_dir shows it as it is now):\n${lines.join('\n')}${notes}`;
  told.set(chat.id, { root, notes, text }); return text;
}

// `only` narrows the switched-on connectors further; the ones it turns down are not even started, and are listed in `left`.
async function build({ chat, warn = () => {}, only, without = [] }) {
  const off = new Set([...(chat.toolsOff || []), ...without]);
  const defs = [], asked = new Map(); // asked: what decides for several tools is looked up once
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
        if (t.when && !asked.has(t.when)) asked.set(t.when, await t.when(chat));
        if (t.when && !asked.get(t.when)) continue;
        add(`${c.id}__${t.name}`, t, { connectorId: c.id, connectorName: c.name, tool: t.name, risk: t.risk, approval: t.free ? 'auto' : c.approval, run: t.run, fill: t.fill, check: t.check, weigh: t.weigh, key: t.key, shows: t.shows });
      }
    } else {
      for (const t of c._tools || []) {
        const ro = t.annotations?.readOnlyHint === true;
        add(`${safeName(c.name)}__${safeName(t.name)}`, { description: t.description || t.title, parameters: t.inputSchema }, {
          connectorId: c.id, connectorName: c.name, tool: t.name, risk: ro ? 'read' : 'act', approval: c.approval, danger: t.annotations?.destructiveHint === true, check: secrets.args,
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
    for (const t of BUILTIN.files.tools) add(`files__${t.name}`, t, { connectorId: 'files', connectorName: 'Project files', tool: t.name, risk: t.risk, approval: 'smart', run: t.run, fill: t.fill, check: t.check });
  }

  // a goal that may run commands in its folder brings the tool for it along, also when the connector is off for all other chats
  const grants = chat.grants || (chat.goal ? { shell: chat.goal.allow?.shell } : {});
  if (grants.shell && chat.project && !off.has('shell') && !conns.some((c) => c.id === 'shell')) { for (const t of BUILTIN.shell.tools.filter((x) => /^(run_command|start_program|program_output)$/.test(x.name))) add('shell__' + t.name, t, { connectorId: 'shell', connectorName: 'Shell', tool: t.name, risk: t.risk, approval: t.risk === 'read' ? 'smart' : 'ask', run: t.run, check: t.check }); }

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

module.exports = { searchWeb, readPage, webRequest, torRule: torRuleOf, KEPT, realCurl, safePath, testTor, projectContext, build, toolNames, allConnectors, BUILTIN, clip, capResult };
