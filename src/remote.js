// Phone access: a small web server that lets a paired phone use this app. It listens on this computer only (127.0.0.1);
// Tailscale carries it to the phone over the user's own private network with HTTPS, so nothing is opened on the router.
// The phone can do only what is listed in `routes` below: it never names files or settings on the PC.
const fs = require('fs');
const path = require('path');
const mask = require('./mask');
const http = require('http');
const crypto = require('crypto');
const { execFile } = require('child_process');
const push = require('./push');
const asking = require('./renderer/asking.js');

const CODE_LIFE = 10 * 60000, CODE_TRIES = 5;
const MAX_JSON = 20 * 1024 * 1024, MAX_VIDEO = 1024 * 1024 * 1024;
const VIDEO = /\.(mp4|mov|webm|mkv|m4v)$/i, SOUND = /\.(mp3|wav|m4a|aac|flac|ogg|opus|wma)$/i;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // nothing that reads like something else

let deps = null, server = null, lastError = '', pairing = null;
const streams = new Set(); // { res, device }
const live = new Map(); // chatId -> what a reply in progress has said so far
// The models a phone was told about last. Choosing one of them is saved at once: asking Ollama, Colibri and ComfyUI again can take seconds, and a
// message sent in that time would still go to the model before
const offered = new Set();
let news = 0; // counts what the phones are told. Their questions and these news take different ways, so a phone can tell which of two things is the newer one
const phoneRuns = new Map(); // chatId -> when a reply asked for from the phone began, so it can say when it is ready
const sentAt = new Map(); // device id -> recent alert times, to keep a runaway from flooding a phone
const activity_note = (text) => deps && deps.call('activity:add', { kind: 'stop', text }).catch(() => {});
const KINDS = ['approvals', 'replies', 'tasks', 'posts', 'colibri', 'disk', 'tailscale', 'updates', 'backup', 'summary'];
const wantsKind = (p, k) => (k === 'summary' ? p?.[k] === true : p?.[k] !== false); // the morning summary is opt-in, the rest are on until switched off

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const file = (n) => path.join(deps.userData, n);
const uploads = () => file('phone-uploads');
function devices() { try { const a = JSON.parse(fs.readFileSync(file('remote-devices.json'), 'utf8')); return Array.isArray(a) ? a : []; } catch { return []; } }
function saveDevices(a) { const f = file('remote-devices.json'); fs.writeFileSync(f + '.tmp', JSON.stringify(a, null, 2)); fs.renameSync(f + '.tmp', f); }

class Refused extends Error { constructor(status, message) { super(message); this.status = status; } }

// ---------------- pairing ----------------
function newCode() {
  const code = Array.from(crypto.randomBytes(8), (b) => ALPHABET[b % ALPHABET.length]).join('');
  pairing = { code, expires: Date.now() + CODE_LIFE, tries: 0 };
  return { code: code.slice(0, 4) + '-' + code.slice(4), expires: pairing.expires };
}
function pair({ code, name }) {
  if (!pairing || Date.now() > pairing.expires) { pairing = null; throw new Refused(403, 'No pairing code is active. On your PC, press “Pair a phone”.'); }
  const given = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (given !== pairing.code) {
    if (++pairing.tries >= CODE_TRIES) { pairing = null; throw new Refused(403, 'Too many wrong codes. Make a new one on your PC.'); }
    throw new Refused(403, 'That code is not right.');
  }
  pairing = null; // one phone per code
  const token = crypto.randomBytes(32).toString('base64url');
  const d = { id: crypto.randomBytes(6).toString('hex'), name: String(name || 'Phone').slice(0, 60), hash: sha(token), created: Date.now(), seen: Date.now() };
  saveDevices([...devices(), d]);
  deps.log('INFO', `phone access: paired “${d.name}”`);
  deps.call('activity:add', { kind: 'phone', text: `Phone “${d.name}” paired` }).catch(() => {});
  deps.changed();
  return { token };
}
function who(req) {
  const m = /^Bearer ([\w-]{20,100})$/.exec(req.headers.authorization || '');
  const list = devices(), d = m && list.find((x) => x.hash === sha(m[1]));
  if (!d) throw new Refused(401, 'This phone is not paired.');
  if (Date.now() - d.seen > 60000) { d.seen = Date.now(); saveDevices(list); }
  return d;
}
function revoke(id) {
  saveDevices(devices().filter((d) => d.id !== id));
  for (const s of streams) if (s.device === id) { s.res.end(); streams.delete(s); }
  deps.changed();
  return true;
}

// ---------------- what the phone sees ----------------
const clip = (s, n) => (String(s || '').length > n ? String(s).slice(0, n) + '…' : String(s || ''));
const told = (g) => (g.full ? { full: clip(g.full, 2000), ...(Array.isArray(g.keepOut) ? { keepOut: g.keepOut.slice(0, 8).map((x) => clip(x, 20)) } : {}) } : {}); // what the video model was told (motion.js)
// A goal as the phone sees it: its folder only by name, and nothing of the rest of the PC
function goalOf(c) {
  const g = c?.goal; if (!g) return undefined;
  return { state: g.state, why: g.why, ask: g.ask || '', error: clip(g.error, 300), text: clip(g.text, 1500), steps: g.steps.map((s) => ({ text: s.text, state: s.state, proof: clip(s.proof, 300), checked: s.checked, tries: s.tries, again: s.again })), points: (g.points || []).map((p) => ({ text: clip(p.text, 300), is: p.is, why: clip(p.why, 300) })), limitMin: g.limitMin, perMin: g.perMin, spentMs: g.spentMs, retryAt: g.retryAt || 0,
    allow: { files: g.allow.files, shell: g.allow.shell, tools: g.allow.tools }, folder: c.project ? path.basename(c.project) : '', changed: !!g.turns?.length && !g.undone, routine: g.routine, kept: g.kept, shellOff: !!g.allow.shell && !!g.without?.includes('shell'), learned: g.learned && { name: g.learned.name, use: g.learned.use, text: g.learned.text, state: g.learned.state, better: !!g.learned.better, was: g.learned.was } };
}
// Programs that keep running beside a chat. The phone sees what they are called and can stop them; starting one is a command, and for the PC
const programsOf = (id) => require('./programs').list(id).slice(-20).map((p) => ({ n: p.n, name: p.name, state: p.state, code: p.code, ts: p.ts, url: p.url, why: p.why }));
function message(m) {
  return {
    id: m.id, role: m.role, ts: m.ts, model: m.model, name: m.name,
    content: m.role === 'tool' ? clip(m.content, 1500) : m.content || '',
    thinking: m.thinking ? clip(m.thinking, 4000) : undefined, stopped: m.stopped || undefined, paused: m.paused || undefined, warning: m.warning || undefined,
    status: m.helper ? m.status : undefined, calls: m.tool_calls?.map((t) => t.name), did: m.did || undefined,
    pictures: m.images?.length || undefined,
    files: m.files?.map((f) => f.name), goal: m.goal || undefined, answered: m.brief?.answers?.map((a) => ({ ask: clip(a.ask, 300), say: clip(a.say, 600) })), recipe: m.recipe?.map((r) => r.name),
    helper: m.helper ? { id: m.helper.id || m.id, name: m.helper.name, kind: m.helper.kind, state: m.helper.state, ms: m.helper.ms, calls: (m.helper.calls || []).map((x) => ({ name: x.name, what: clip(x.what, 90), status: x.status, ms: x.ms, say: x.say ? clip(x.say, 240) : undefined, out: x.out ? clip(x.out, 200) : undefined })) } : undefined,
    auto: m.auto || undefined,
    made: m.gen?.map((g) => g.kind || 'picture'),
    source: m.source ? path.basename(String(m.source)) : undefined, making: m.imageRequest ? true : undefined, again: m.ask ? true : undefined,
    media: m.gen?.filter((g) => g && g.file).slice(0, 8).map((g) => ({ file: path.basename(String(g.file)), kind: g.kind === 'video' ? 'video' : 'image', prompt: clip(g.prompt, 200), w: g.width, h: g.height, ...told(g) })),
  };
}
// what a helper does, step by step (helperlog.js), in shorter pieces than on the PC
const runOf = (r) => (!r ? null : { ...r, title: undefined, chatId: r.chatId, task: clip(r.task, 1500), report: r.report === undefined ? undefined : clip(r.report, 3000), error: clip(r.error, 300), now: r.now && { ...r.now, text: r.now.text ? r.now.text.slice(-500) : undefined },
  steps: r.steps?.slice(-100).map((s) => ({ ...s, text: s.text ? clip(s.text, 1500) : undefined, out: s.out ? clip(s.out, 1200) : undefined, args: s.args && Object.fromEntries(Object.entries(s.args).map(([k, v]) => [k, typeof v === 'string' ? clip(v, 400) : v])) })) });
const shellBlocked = () => !deps.settings().remoteShell;
const without = () => (shellBlocked() ? ['shell'] : []);
function approvals() {
  return deps.approvals().map((a) => ({ id: a.id, chatId: a.chatId, connector: a.connector, tool: a.tool, args: clip(JSON.stringify(a.args || {}, null, 2), 4000), risk: a.risk, why: a.why || '', safe: !!a.safe, ...(a.hand ? { hand: true } : {}), by: a.by ? clip(a.by, 40) : undefined, blocked: shellBlocked() && String(a.name).startsWith('shell__'), ...(a.picture ? { picture: a.picture } : {}) }));
}
const photoKey = (k) => { if (!/^[cl]\d{1,14}$/.test(String(k || ''))) throw new Refused(400, 'The photo is missing.'); return String(k); };
const filmKey = (k) => { if (!/^(v:[0-9a-f]{16}|g:[^\\/:*?"<>|]{1,200}\.(mp4|webm))$/i.test(String(k || ''))) throw new Refused(400, 'The video is missing.'); return String(k); };
const need = (v, what) => { if (typeof v !== 'string' || !v) throw new Refused(400, what + ' is missing.'); return v; };
const chatOf = (id) => { const c = deps.chat(need(id, 'The chat')); if (!c) throw new Refused(404, 'That chat no longer exists.'); return c; };
// documents sent from the phone for one message: read once, then removed
const DOCS = /\.(txt|md|csv|json|log|pdf|docx|xlsx|pptx|html?|xml|ya?ml|py|js|ts|rtf)$/i, MAX_DOC = 25 * 1024 * 1024;
const docs = () => file('phone-files');
function sentFile(id) {
  const f = path.join(docs(), path.basename(need(id, 'The file')));
  if (!fs.existsSync(f)) throw new Refused(404, 'That file is no longer on the PC. Send it again.');
  return f;
}
async function receiveDoc(req, url) {
  const name = String(url.searchParams.get('name') || '');
  const ext = (DOCS.exec(name) || [])[0];
  if (!ext) throw new Refused(400, 'Send a text, Markdown, CSV, JSON, log, PDF, Word, Excel, PowerPoint, HTML, XML or code file.');
  if (Number(req.headers['content-length']) > MAX_DOC) throw new Refused(413, 'Files from the phone can be at most 25 MB.');
  const room = await deps.call('disk:room').catch(() => Infinity);
  if (Number(req.headers['content-length']) + 256 * 1024 * 1024 > room) throw new Refused(507, 'The PC is too low on disk space for this file. Free some space first.');
  const base = name.slice(0, -ext.length).replace(/[^\w \-()]+/g, '_').trim().slice(0, 60) || 'file';
  const id = `${base} ${crypto.randomBytes(3).toString('hex')}${ext.toLowerCase()}`;
  fs.mkdirSync(docs(), { recursive: true });
  const dest = path.join(docs(), id), part = dest + '.part';
  try {
    let n = 0;
    await require('stream/promises').pipeline(req, async function* (src) { for await (const d of src) { n += d.length; if (n > MAX_DOC) throw new Refused(413, 'Files from the phone can be at most 25 MB.'); yield d; } }, fs.createWriteStream(part));
    if (!n) throw new Refused(400, 'The file arrived empty.');
    fs.renameSync(part, dest);
  } finally { fs.rmSync(part, { force: true }); }
  return { fileId: id, name: id.replace(/ [0-9a-f]{6}(\.\w+)$/, '$1') };
}
function uploaded(id) {
  const f = path.join(uploads(), path.basename(need(id, 'The video')));
  if (!VIDEO.test(f) || !fs.existsSync(f)) throw new Refused(400, 'That video is not on the PC any more. Choose it again.');
  return f;
}
// a piece for the clip editor: a video in the Gallery, or one this phone sent
const clipPart = (p) => ({ ...(p?.file ? { file: path.basename(String(p.file)) } : { path: uploaded(p?.upload) }), name: clip(p?.name, 120), from: p?.from, to: p?.to, pos: p?.pos, follow: !!p?.follow, caps: Array.isArray(p?.caps) ? p.caps.slice(0, 400) : [] });
function sentSound(id) { const f = path.join(uploads(), path.basename(need(id, 'The music'))); if (!SOUND.test(f) || !fs.existsSync(f)) throw new Refused(400, 'That music is not on the PC any more. Choose it again.'); return f; }
let clipFromPhone = false, momentsFromPhone = false, batchFromPhone = false, shortFromPhone = false, musicFromPhone = false, factFromPhone = false;
let worksFromPhone = false, thumbFromPhone = false, checkFromPhone = ''; // the video whose check was started on a phone
const cut = (b) => (b && typeof b === 'object' ? { x: Number(b.x) || 0, y: Number(b.y) || 0, w: Number(b.w) || 0, h: Number(b.h) || 0 } : undefined), only = (l) => (Array.isArray(l) ? { cast: l.slice(0, 100).map(String) } : {});
const capsLook = (c) => (c && typeof c === 'object' ? { look: c.look, place: c.place, size: c.size } : {});
const pictures = (a) => (Array.isArray(a) ? a : []).filter((b) => typeof b === 'string' && /^(iVBORw0KGgo|\/9j\/)[A-Za-z0-9+/=]*$/.test(b)).slice(0, 4);

// a message from the phone. fresh: a chat that was begun on the phone while the PC was away; it gets the id it has there
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/, sending = new Map();
async function sendNow({ chatId, text, images, model, fileIds, fresh }, msgId) {
  if (fresh && UUID.test(chatId) && !deps.chat(chatId)) {
    if ((await deps.call('chats:deleted')).some((c) => c.id === chatId)) throw new Refused(404, 'That chat was deleted on the PC.');
    const s = deps.settings(); await deps.call('chats:create', { id: chatId, model: pictures(images).length ? 'auto' : s.defaultModel || s.recentModels?.[0] || String(model || '') }); // with a picture Auto finds a model that can see
  }
  if (fresh) model = undefined; // the PC's own choice, as for any new chat
  if (msgId && chatOf(chatId).messages.some((m) => m.id === msgId)) return true; // it had arrived; only the answer to the phone was lost
  chatOf(chatId);
  if (deps.runningIds().includes(chatId)) throw new Refused(409, 'This chat is still busy. Let it finish, or press Stop.');
  const t = String(text || ''), pics = pictures(images);
  const ids = (Array.isArray(fileIds) ? fileIds : []).slice(0, 4).map((x) => sentFile(x));
  if (!t.trim() && !pics.length && !ids.length) throw new Refused(400, 'Write something first.');
  // “/image a red fox”, and anything said to a video model, is for ComfyUI, as on the PC
  const videoModel = String(model || chatOf(chatId).model).startsWith('comfy::'), im = !pics.length && !ids.length && (t.trim().match(/^\/(image|video)\s+([\s\S]+)$/i) || (videoModel && !/^\s*\//.test(t) && ['', 'video', t]));
  if (im) {
    const kind = im[1].toLowerCase();
    await deps.call('image:generate', { chatId, msgId, prompt: im[2].trim(), kind, ...(kind === 'video' && videoModel ? { preset: String(model || chatOf(chatId).model).slice(7) } : {}) });
  } else {
    const read = ids.length ? await deps.call('files:read', { paths: ids }) : { files: [] };
    await deps.call('chat:send', { chatId, msgId, text: t, images: pics, files: read.files, model: model ? String(model) : undefined, without: without() });
    for (const f of ids) fs.rmSync(f, { force: true });
  }
  phoneRuns.set(chatId, Date.now()); deps.external(chatId);
  return true;
}

const prefsOf = (p) => ({ ...Object.fromEntries(KINDS.map((k) => [k, wantsKind(p, k)])), buttons: p?.buttons !== false }); // buttons: answer a request in the alert itself

// the graphics card, when Colibri is not there to report it
let smi = { at: 0, v: null };
function gpuNow() {
  if (Date.now() - smi.at < 4000) return Promise.resolve(smi.v);
  return new Promise((resolve) => {
    execFile('nvidia-smi', ['--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw', '--format=csv,noheader,nounits'], { windowsHide: true, timeout: 3000 }, (err, out) => {
      const f = String(out || '').split('\n')[0].split(',').map((x) => x.trim()), n = (i) => (Number.isFinite(parseFloat(f[i])) ? parseFloat(f[i]) : null);
      smi = { at: Date.now(), v: err || f.length < 6 ? null : { name: f[0], util: n(1), used: n(2) == null ? null : n(2) / 1024, total: n(3) == null ? null : n(3) / 1024, temp: n(4), power: n(5) } };
      resolve(smi.v);
    });
  });
}
const round1 = (x) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : null);

let backingUp = false;
async function updateInfo() {
  const u = await deps.call('update:state');
  const uploading = (await deps.call('queue:list').catch(() => [])).filter((it) => it.targets.some((t) => t.status === 'posting')).length;
  return { status: u.status, current: u.current, version: u.version, percent: u.percent || 0, checked: u.checked || 0, error: clip(u.error, 160), busy: { replies: deps.runningIds().length, uploading } };
}
const routes = {
  state: async () => ({ version: deps.version, edition: edition(), running: deps.runningIds(), approvals: approvals(), live: Object.fromEntries(live), shell: !shellBlocked(), offer: deps.settings().goalOffer !== false, n: news }),
  // what the PC is busy with, for the phone's status card
  status: async () => {
    const [col, ps, sched, queue] = await Promise.all([deps.call('colibri:status').catch(() => null), deps.call('models:ps').catch(() => []), deps.call('schedules:list').catch(() => []), deps.call('queue:list').catch(() => [])]);
    let colibri = null;
    if (col?.enabled) {
      if (col.running) { const busy = (col.health?.active || 0) > 0 || (col.health?.queued || 0) > 0 || !!col.health?.line; colibri = { state: busy ? 'busy' : 'idle', line: busy ? clip(col.health?.line || 'Working on a request', 160) : '', queued: col.health?.queued || 0, models: (col.models || []).slice(0, 4) }; }
      else if (col.loading) colibri = { state: 'loading', line: 'Loading ' + clip(col.loading, 60) };
      else if (col.installed) colibri = { state: 'stopped', line: '' };
    }
    const g = col?.health?.gpu ? { name: col.health.gpu.name, util: col.health.gpu.util, used: col.health.gpu.mem_used_gb, total: col.health.gpu.mem_total_gb, temp: col.health.gpu.temp, power: col.health.gpu.power_w } : await gpuNow();
    const waiting = queue.filter((it) => it.targets.some((t) => t.status === 'waiting')), next = Math.min(...waiting.map((it) => Number(it.when) || Infinity));
    const soon = Math.min(...sched.filter((s) => s.enabled && s.nextRun).map((s) => s.nextRun));
    return {
      version: deps.version, colibri, disk: await deps.call('disk:state').catch(() => null), tailscale: await deps.call('ts:state').catch(() => null), paused: await deps.call('pause:get'), backupHealth: await deps.call('backup:health').catch(() => null), backup: await deps.call('backup:state').then((b) => ({ auto: b.auto, last: b.last, error: !!b.error })).catch(() => null),
      gpu: g ? { name: clip(g.name, 40), util: g.util == null ? null : Math.round(g.util), used: round1(g.used), total: round1(g.total), temp: g.temp == null ? null : Math.round(g.temp), power: g.power == null ? null : Math.round(g.power) } : null,
      loaded: ps.map((m) => clip(m.name, 60)).slice(0, 6),
      work: { replies: deps.runningIds().length, approvals: deps.approvals().length, drafts: (await deps.call('queue:drafts').catch(() => [])).length, tasks: sched.filter((s) => s.enabled).length, nextTask: Number.isFinite(soon) ? soon : 0, posts: waiting.length, nextPost: Number.isFinite(next) ? next : 0 },
    };
  },
  chats: async () => (await deps.call('chats:list')).filter((c) => !c.list).sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0)).slice(0, 100).map((c) => ({ id: c.id, title: c.title, model: c.model, auto: !!c.auto, updated: c.updated, preview: c.preview, pinned: !!c.pinned, goal: c.goal || undefined })),
  chat: async ({ id, find }) => {
    const c = chatOf(id), n = c.messages.length, q = String(find || '').trim().toLowerCase();
    let start = Math.max(0, n - 60);
    if (q.length >= 2) { // coming from a search: show the stretch around the first match, not the end
      const i = c.messages.findIndex((m) => m.role !== 'tool' && m.role !== 'error' && String(m.content || '').toLowerCase().includes(q));
      if (i >= 0) start = Math.max(0, Math.min(i - 3, n - 60));
    }
    const end = Math.min(n, start + 60), b = c.branchOf, from = b && deps.chat(b.id);
    return { id: c.id, title: c.title, model: c.model, auto: !!c.auto, pinned: !!c.pinned, updated: c.updated, taskId: c.scheduleId || '', goal: goalOf(c), programs: programsOf(c.id), ...(b ? { branch: { id: from ? b.id : '', title: clip(from?.title || b.title, 120), after: b.msg } } : {}), messages: c.messages.slice(start, end).map(message), earlier: start, later: n - end };
  },
  // rename, pin, delete and the model, from the phone
  chatDelete: async ({ id }) => { chatOf(id); if (deps.runningIds().includes(id)) throw new Refused(409, 'Wait for the reply to finish, or press Stop first.'); await deps.call('chats:delete', { id }); return true; },
  // chats deleted in the last 30 days
  chatsDeleted: async () => (await deps.call('chats:deleted')).slice(0, 100).map((c) => ({ id: c.id, title: c.title, preview: clip(c.preview, 160), count: c.count, deletedAt: c.deletedAt, goneAt: c.goneAt })),
  chatPutBack: async ({ id }) => deps.call('chats:putBack', { id: need(id, 'The chat') }),
  chatErase: async ({ id }) => ({ removed: await deps.call('chats:erase', { id: need(id, 'The chat') }) }),
  chatRename: async ({ id, title }) => {
    chatOf(id);
    const t = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!t) throw new Refused(400, 'Type a name first.');
    await deps.call('chats:update', { id, patch: { title: t } });
    return { title: t };
  },
  // a copy of a chat, up to one of its messages or as far as it is now; the original stays as it is
  chatBranch: async ({ id, msgId }) => { const c = chatOf(id); if (msgId !== undefined && !c.messages.some((m) => m.id === msgId)) throw new Refused(404, 'That message is no longer there.'); if (!c.messages.length) throw new Refused(400, 'There is nothing in this chat to branch yet.'); const r = await deps.call('chats:branch', { id, msgId }); return { id: r.id, title: r.title }; },
  // ---- goals. The phone names no folder: a goal works in the one its chat has. Commands stay off unless this PC allows them from the phone ----
  goalOptions: async ({ id }) => {
    const c = chatOf(id), list = await deps.call('connectors:list');
    return { ahead: deps.settings().goalAhead !== false, busy: (await deps.call('goals:all')).working, folder: c.project ? path.basename(c.project) : '', noShell: shellBlocked() ? 'Commands can only be allowed on your PC.' : '', sitesOff: !deps.settings().builtin?.browse?.enabled, tools: list.filter((x) => x.enabled && !['files', 'shell', 'social'].includes(x.id)).slice(0, 60).map((x) => ({ id: x.id, name: clip(x.name, 60), free: x.approval === 'auto' })) };
  },
  // before it starts: what the model would have to ask, and what it will need (wants.js)
  goalAhead: async ({ key, text, chatId, place, model }) => {
    const c = chatId ? chatOf(chatId) : /^routine:/.test(String(place || '')) ? { project: (await deps.call('routine:get', { id: String(place).slice(8) })).folder } : place ? chatOf(place) : null; if (!/^[a-z0-9]{6,20}$/.test(String(key || ''))) throw new Refused(400, 'That did not work.');
    const use = chatId ? undefined : model === 'auto' || offered.has(model) ? model : ''; if (use === '') throw new Refused(400, 'Choose a model from the list.');
    const r = await deps.call('goal:ahead', { key: 'phone-' + key, text: clip(text, 6000), folder: c?.project || '', chatId: chatId || undefined, model: use });
    return { points: r.points, questions: r.questions, needs: r.needs.map((n) => ({ id: n.id, name: clip(n.name, 60), on: n.on, free: n.free })) };
  },
  goalAheadStop: async ({ key }) => deps.call('goal:aheadStop', { key: 'phone-' + String(key || '').slice(0, 40) }),
  // a goal kept with the way it was reached. The phone gets its words and the name of its folder; the PC knows where that is
  routineGet: async ({ id }) => { const r = await deps.call('routine:get', { id: need(id, 'The routine') }); return { id: r.id, name: r.name, text: r.text, steps: r.steps.length, minutes: r.minutes, took: r.took, model: r.model, allow: { files: r.allow.files, shell: r.allow.shell && !shellBlocked(), tools: r.allow.tools }, folder: r.folder ? path.basename(r.folder) : '' }; },
  routineMatch: async ({ text }) => { const r = await deps.call('routine:match', { text: clip(text, 6000) }); return r && { id: r.id, name: r.name, text: r.text, steps: r.steps.length, took: r.took, same: r.same }; },
  routineKeep: async ({ chatId, better }) => { const c = chatOf(chatId); const r = await deps.call('routine:keep', { chatId, id: better ? c.goal?.routine?.id : undefined }); return { id: r.id, name: r.name }; },
  routineRemove: async ({ id }) => deps.call('routine:delete', { id: need(id, 'The routine') }),
  // a job for a whole list: it is started on the PC. From here it can be looked at, held and let go on
  listGet: async ({ id }) => deps.call('list:get', { id: need(id, 'The list') }),
  listAct: async ({ id, what }) => { if (!['pause', 'go', 'stop', 'again'].includes(what)) throw new Refused(400, 'That is not something a list can do.'); return deps.call('list:act', { id: need(id, 'The list'), what, without: without() }); },
  listRemove: async ({ id }) => deps.call('list:delete', { id: need(id, 'The list') }),
  goalMore: async ({ chatId }) => { chatOf(chatId); const r = await deps.call('goal:more', { chatId }); deps.external(chatId); return r; },
  goalStart: async ({ chatId, text, minutes, allow, msgId, recipes, points, answers, routine }) => {
    chatOf(chatId); if (deps.runningIds().includes(chatId)) throw new Refused(409, 'Wait for the reply to finish, or press Stop first.');
    const a = allow && typeof allow === 'object' ? allow : {};
    const r = await deps.call('goal:start', { chatId, msgId: UUID.test(msgId) ? msgId : undefined, text: clip(text, 6000), minutes: Number(minutes) || 60, allow: { files: !!a.files, shell: !!a.shell && !shellBlocked(), tools: Array.isArray(a.tools) ? a.tools.map(String).slice(0, 40) : [] }, recipes: Array.isArray(recipes) ? recipes.map(String).slice(0, 4) : undefined, points: Array.isArray(points) ? points.slice(0, 20) : undefined, answers: Array.isArray(answers) ? answers.slice(0, 5) : undefined, routine: routine ? String(routine).slice(0, 60) : undefined, without: without() });
    deps.external(chatId); return { chatId: r.chatId, goal: goalOf(chatOf(chatId)) };
  },
  recipeMatch: async ({ text }) => (await deps.call('recipe:match', { text: clip(text, 6000) })).map((r) => ({ id: r.id, name: r.name, text: r.text })),
  recipeKeep: async ({ chatId }) => { chatOf(chatId); await deps.call('recipe:keep', { chatId }); return goalOf(chatOf(chatId)); },
  recipeDrop: async ({ chatId }) => { chatOf(chatId); await deps.call('recipe:drop', { chatId }); return goalOf(chatOf(chatId)); },
  // all goals on one screen, and the line of those that wait. A folder is chosen by the chat that has it, never by its path
  goals: async () => {
    const d = await deps.call('goals:all'), own = (g) => ({ id: g.id, title: clip(g.title, 160), state: g.state, why: g.why, ask: g.ask, error: g.error, done: g.done, of: g.of, at: g.at, now: g.now, proof: g.proof, unchecked: g.unchecked, lacks: g.lacks, perMin: g.perMin, limitMin: g.limitMin, spentMs: g.spentMs, retryAt: g.retryAt, from: g.from, changed: g.changed, folder: g.folder, model: g.model, ok: g.ok });
    return { needs: d.needs.map(own), work: d.work.map(own), paused: d.paused.map(own), done: d.done.map(own), line: d.line, lists: d.lists, routines: d.routines, held: d.held, free: d.free, working: d.working };
  },
  goalPlaces: async () => {
    const list = [], had = new Set(); for (const c of await deps.call('chats:list')) { const f = c.place; if (!f || c.list || had.has(f.toLowerCase())) continue; // newest first
      had.add(f.toLowerCase()); list.push({ id: c.id, name: path.basename(f) }); if (list.length >= 30) break; }
    const o = (await deps.call('connectors:list')).filter((x) => x.enabled && !['files', 'shell', 'social'].includes(x.id)).slice(0, 60).map((x) => ({ id: x.id, name: clip(x.name, 60), free: x.approval === 'auto' }));
    return { ahead: deps.settings().goalAhead !== false, folders: list, tools: o, noShell: shellBlocked() ? 'Commands can only be allowed on your PC.' : '', sitesOff: !deps.settings().builtin?.browse?.enabled, model: deps.settings().defaultModel || '' };
  },
  goalNew: async ({ text, minutes, allow, place, model, recipes, line, points, answers, routine }) => {
    const own = /^routine:/.test(String(place || '')) ? await deps.call('routine:get', { id: String(place).slice(8) }) : null, c = own ? { project: own.folder } : place ? chatOf(place) : null, a = allow && typeof allow === 'object' ? allow : {}, use = model === 'auto' || offered.has(model) ? model : ''; if (!use) throw new Refused(400, 'Choose a model from the list.'); if (place && !c.project) throw new Refused(409, 'That folder is not there any more.');
    const o = { text: clip(text, 6000), minutes: Number(minutes) || 60, folder: c?.project || '', model: use, allow: { files: !!a.files, shell: !!a.shell && !shellBlocked(), tools: Array.isArray(a.tools) ? a.tools.map(String).slice(0, 40) : [] }, recipes: Array.isArray(recipes) ? recipes.map(String).slice(0, 4) : undefined, points: Array.isArray(points) ? points.slice(0, 20) : undefined, answers: Array.isArray(answers) ? answers.slice(0, 5) : undefined, routine: routine ? String(routine).slice(0, 60) : undefined, without: without() };
    if (line) { const r = await deps.call('line:add', o); return { waiting: !!r.waiting, chatId: r.chatId || '' }; }
    const r = await deps.call('goal:start', o); deps.external(r.chatId); return { chatId: r.chatId };
  },
  lineRemove: async ({ id }) => deps.call('line:remove', { id: need(id, 'The goal') }),
  lineMove: async ({ id, by }) => deps.call('line:move', { id: need(id, 'The goal'), by: Number(by) < 0 ? -1 : 1 }),
  lineNow: async ({ id }) => { const r = await deps.call('line:now', { id: need(id, 'The goal'), without: without() }); return { chatId: r?.chatId || '' }; },
  lineHold: async ({ on }) => deps.call('line:hold', { on: !!on }),
  goalPause: async ({ chatId }) => { chatOf(chatId); return deps.call('goal:pause', { chatId }); },
  goalResume: async ({ chatId }) => { chatOf(chatId); const r = await deps.call('goal:resume', { chatId, without: without() }); deps.external(chatId); return r; },
  goalStop: async ({ chatId }) => { chatOf(chatId); return deps.call('goal:stop', { chatId }); },
  // what it did to the files: each by an id the PC gave out, never by a path
  goalChanges: async ({ chatId }) => (await deps.call('changes:list', { chatId: chatOf(chatId).id })).slice(0, 400),
  goalChange: async ({ chatId, id }) => { const d = await deps.call('changes:show', { chatId: chatOf(chatId).id, id: need(id, 'The file') }); return { ...d, ...(d.rows ? { rows: d.rows.slice(0, 1500), more: (d.more || 0) + Math.max(0, d.rows.length - 1500) } : {}) }; },
  goalChangeKeep: async ({ chatId, id, on }) => deps.call('changes:keep', { chatId: chatOf(chatId).id, id: need(id, 'The file'), on: !!on }),
  goalChangeBack: async ({ chatId, id, force }) => deps.call('changes:back', { chatId: chatOf(chatId).id, id: need(id, 'The file'), force: force === true }),
  goalUndo: async ({ chatId }) => { const r = await deps.call('goal:undo', { chatId: chatOf(chatId).id }); return { restored: r.restored, skipped: r.skipped.length, why: clip(r.skipped[0]?.error || '', 200) }; },
  programStop: async ({ chatId, n }) => { const p = require('./programs').list(chatOf(chatId).id).find((x) => x.n === Number(n)); if (!p) throw new Refused(404, 'That program is not on the list any more.'); return deps.call('program:stop', { id: p.id }); },
  // the helpers of one chat: those at work with their steps, and one whole when it is unfolded
  helpers: async ({ chatId }) => (await deps.call('helper:runs', { chatId: chatOf(chatId).id, only: true })).filter((x) => x.state === 'work').slice(0, 4).map(runOf),
  helperRun: async ({ chatId, id }) => { const x = runOf(await deps.call('helper:run', { chatId: chatOf(chatId).id, id: need(id, 'The helper') })); if (!x) throw new Refused(404, 'Its steps are not there any more.'); return x; },
  programOutput: async ({ chatId, n }) => { const p = require('./programs').list(chatOf(chatId).id).find((x) => x.n === Number(n)); if (!p) throw new Refused(404, 'That program is not on the list any more.'); const o = await deps.call('program:output', { id: p.id }); return { n: p.n, name: p.name, command: clip(p.command, 400), text: o.text.slice(-6000) }; },
  chatPin: async ({ id, pinned }) => { chatOf(id); await deps.call('chats:update', { id, patch: { pinned: !!pinned } }); return { pinned: !!pinned }; },
  chatModel: async ({ id, model }) => {
    const c = chatOf(id); if ((c.auto ? 'auto' : c.model) === model) return { model }; // a message for it was quicker
    if (deps.runningIds().includes(id)) throw new Refused(409, 'Wait for the reply to finish first.');
    const name = String(model || '');
    if (name !== 'auto' && !offered.has(name) && !(await deps.call('models:list')).models.some((m) => m.name === name && !m.embedding && m.chat !== false)) throw new Refused(400, 'That model is not available.');
    await deps.call('chats:update', { id, patch: { model: name } });
    return { model: name };
  },
  // ---- gallery, making pictures and videos, and the chat doctor ----
  galleryList: async ({ q, kind, fav, offset }) => {
    const r = await deps.call('gallery:list', { q: clip(q, 100), kind: kind === 'image' || kind === 'video' ? kind : '', fav: !!fav, offset: Math.max(0, Number(offset) || 0), limit: 30 });
    return { total: r.total, favourites: r.favourites, items: r.items.map((g) => ({ file: g.file, kind: g.kind, prompt: clip(g.prompt, 300), w: g.w, h: g.h, secs: g.secs, fav: g.fav, when: g.when, chatId: g.chatId, op: g.op || '', ...told(g), again: g.again && g.op !== 'upscale' })) };
  },
  galleryFav: async ({ file, on }) => ({ fav: await deps.call('gallery:fav', { file: need(file, 'The file'), on: !!on }) }),
  galleryDelete: async ({ file }) => { await deps.call('gallery:delete', { file: need(file, 'The file') }); return true; },
  galleryAgain: async ({ file, chatId, count, full }) => {
    if (chatId) { chatOf(chatId); if (deps.runningIds().includes(chatId)) throw new Refused(409, 'This chat is already making something.'); }
    const r = await deps.call('gallery:again', { file: need(file, 'The file'), chatId: chatId || '', ...(count === 4 ? { count: 4 } : {}), ...(full ? { full: clip(full, 2000) } : {}) });
    phoneRuns.set(r.chatId, Date.now()); deps.external(r.chatId);
    return r;
  },
  makeInfo: async () => {
    const s = await deps.call('comfy:status').catch(() => null);
    const pick = (l) => (l || []).map((p) => ({ id: p.id, label: clip(p.label, 40) }));
    return { enabled: !!s && s.enabled !== false, running: !!s?.running, installed: !!s?.installed, image: pick(s?.presets?.image), video: pick(s?.presets?.video), edit: pick(s?.presets?.edit), upscale: pick(s?.presets?.upscale), animate: pick(s?.presets?.animate), continue: pick(s?.presets?.continue) };
  },
  make: async ({ chatId, prompt, kind, shape, preset, count, cast }) => {
    const t = String(prompt || '').trim();
    if (!t) throw new Refused(400, 'Describe what to make first.');
    const dims = { square: [1024, 1024], tall: [832, 1216], wide: [1216, 832] }[shape];
    let id = chatId;
    if (id) { chatOf(id); if (deps.runningIds().includes(id)) throw new Refused(409, 'This chat is still busy. Let it finish, or press Stop.'); }
    else { const s = deps.settings(); id = (await deps.call('chats:create', { model: s.defaultModel || s.recentModels?.[0] || '' })).id; }
    await deps.call('image:generate', { chatId: id, prompt: t, kind: kind === 'video' ? 'video' : 'image', ...(dims && kind !== 'video' ? { width: dims[0], height: dims[1] } : {}), ...(count === 4 ? { count: 4 } : {}), ...(preset ? { preset: String(preset).slice(0, 200) } : {}), ...only(cast) });
    phoneRuns.set(id, Date.now()); deps.external(id);
    return { chatId: id };
  },
  // work on a picture that exists: one the models made, or a photo from this phone
  photoAdd: async ({ image }) => { const [b] = pictures([image]); if (!b) throw new Refused(400, 'Send a JPEG or PNG picture.'); return deps.call('image:import', { data: b }); },
  edit: async ({ chatId, file, op, prompt, preset, paint, cast }) => {
    if (!['edit', 'upscale', 'animate', 'continue'].includes(op)) throw new Refused(400, 'Unknown kind of change.');
    if (op !== 'edit') paint = null; try { paint = mask.check(paint); } catch (e) { throw new Refused(400, e.message); }
    if (op === 'edit' && !paint && !String(prompt || '').trim()) throw new Refused(400, 'Say what to change first.');
    if (chatId) { chatOf(chatId); if (deps.runningIds().includes(chatId)) throw new Refused(409, 'This chat is still busy. Let it finish, or press Stop.'); }
    const r = await deps.call('image:edit', { chatId: chatId || '', file: need(file, 'The picture'), op, prompt: clip(prompt, 2000), ...(paint ? { paint } : {}), ...(preset ? { preset: String(preset).slice(0, 200) } : {}), ...only(cast) });
    phoneRuns.set(r.chatId, Date.now()); deps.external(r.chatId);
    return r;
  },
  // ---- clip editor ----
  clipReady: async () => deps.call('clips:ready'),
  clipInfo: async ({ part }) => { const { url, ...i } = await deps.call('clips:info', { part: clipPart(part) }); return i; },
  clipStrip: async ({ part }) => deps.call('clips:strip', { part: clipPart(part) }),
  clipHear: async ({ part }) => deps.call('clips:hear', { part: clipPart(part) }),
  clipFollow: async ({ part, shape }) => deps.call('clips:follow', { part: clipPart(part), shape: String(shape || '') }),
  clipBatch: async ({ part, count, caps, follow, fit }) => { const r = await deps.call('clips:batch', { part: clipPart(part), count: Number(count) || 4, caps: caps ? capsLook(caps) : false, follow: follow !== false, fit: fit === 'blur' ? 'blur' : 'fill' }); batchFromPhone = true; return r; },
  clipMake: async ({ spec }) => {
    const parts = (Array.isArray(spec?.parts) ? spec.parts : []).slice(0, 30).map(clipPart), m = spec?.music;
    const r = await deps.call('clips:make', { spec: { parts, shape: spec?.shape, fit: spec?.fit, caps: capsLook(spec?.caps), sound: spec?.sound, name: clip(spec?.name, 200), music: m?.song ? { song: String(m.song), volume: m.volume, from: m.from } : m?.upload ? { path: sentSound(m.upload), volume: m.volume, from: m.from } : null, voice: spec?.voice?.id ? { id: String(spec.voice.id), at: spec.voice.at, volume: spec.voice.volume, captions: spec.voice.captions !== false } : null } });
    clipFromPhone = true;
    return r;
  },
  clipStop: async () => deps.call('clips:stop'),
  sayVoices: async () => deps.call('say:voices'),
  saySpeak: async ({ text, voice, rate }) => { const { text: t, ...r } = await deps.call('say:speak', { text: clip(text, 5000), voice: clip(voice, 100), rate: Number(rate) || 1 }); return r; },
  saySound: async ({ id }) => ({ data: (await deps.call('say:sound', { id: need(id, 'The voice') })).split(',')[1] }),
  sayWrite: async ({ about, secs, parts }) => deps.call('say:write', { about: clip(about, 3000), secs: Number(secs) || 20, parts: (Array.isArray(parts) ? parts : []).slice(0, 4).map(clipPart) }),
  momentsKnown: async ({ part }) => deps.call('moments:known', { part: clipPart(part) }),
  momentsFind: async ({ part }) => { const r = await deps.call('moments:find', { part: clipPart(part) }); momentsFromPhone = true; return r; },
  // ---- a topic becomes a short. The phone never names a file on the PC: music is one it sent, a picture one in the Gallery ----
  shortState: async () => deps.call('shorts:state'),
  shortSave: async ({ patch }) => { const p = patch && typeof patch === 'object' ? { ...patch } : {}, m = p.music; delete p.music; if (m === null) p.music = null; else if (m?.song) p.music = { song: String(m.song) }; else if (m?.upload) p.music = { path: sentSound(m.upload), name: clip(m.name, 120) }; return deps.call('shorts:save', { patch: p }); },
  shortNew: async () => deps.call('shorts:new'),
  shortPic: async ({ id, file }) => deps.call('shorts:pic', { id: String(id || ''), file: path.basename(need(file, 'The picture')) }),
  shortWrite: async () => { const r = await deps.call('shorts:write', {}); shortFromPhone = true; return r; },
  shortDraw: async ({ id }) => { const r = await deps.call('shorts:draw', { id: id ? String(id) : undefined }); shortFromPhone = !id; return r; },
  shortListen: async ({ id }) => deps.call('shorts:listen', { id: String(id || '') }),
  shortMake: async () => { const r = await deps.call('shorts:make', {}); shortFromPhone = true; return r; },
  shortStop: async () => deps.call('shorts:stop'),
  // ---- your own music. The phone names a piece by its number ----
  // your own characters: the phone names them by their number, and a picture by its plain name in the Gallery
  cast: async () => deps.call('cast:list'),
  castAdd: async ({ file, box, name, what, look }) => deps.call('cast:add', { file: need(file, 'The picture'), box: cut(box), name: clip(name, 60), what: clip(what, 60), look: clip(look, 300) }),
  castLook: async ({ id, file, box }) => deps.call('cast:look', id ? { id: String(id) } : { file: need(file, 'The picture'), box: cut(box) }),
  castEdit: async ({ id, name, what, look }) => deps.call('cast:edit', { id: need(id, 'The character'), name: clip(name, 60), what: clip(what, 60), look: clip(look, 300) }),
  castDrop: async ({ id }) => deps.call('cast:delete', { id: need(id, 'The character') }),
  castPic: async ({ id }) => ({ data: await deps.call('cast:pic', { id: need(id, 'The character') }) }),
  music: async () => deps.call('music:state'),
  musicMake: async ({ about, words, secs, name }) => { const r = await deps.call('music:make', { about: clip(about, 400), words: clip(words, 6000), secs: Number(secs) || 60, name: clip(name, 60) }); musicFromPhone = true; return r; },
  musicAgain: async ({ id }) => { const r = await deps.call('music:again', { id: need(id, 'The music') }); musicFromPhone = true; return r; },
  musicStop: async () => deps.call('music:stop'),
  musicName: async ({ id, name }) => deps.call('music:name', { id: need(id, 'The music'), name: clip(name, 80) }),
  musicDrop: async ({ id }) => deps.call('music:delete', { id: need(id, 'The music') }),
  // ---- the fact check. The phone gives a text, or names a video on the board by its number; a file on the PC it cannot name ----
  facts: async () => deps.call('facts:state'),
  // voice notes: the phone sends the sound with a number of its own, so a second try finds the first (jots.js)
  jots: async () => deps.call('jots:list'),
  jotAdd: async ({ id, at, secs, kind, chatId, fresh, text, sound, type }) => deps.call('jots:take', { id: need(id, 'The note'), at: Number(at) || 0, secs, kind, chatId, fresh: !!fresh, text: text ? String(text) : '', sound: sound ? String(sound) : '', type: String(type || '') }), // a chat that is gone is said later, next to the words, so that they are not lost
  jotEdit: async ({ id, text, kind, done }) => deps.call('jots:edit', { id: need(id, 'The note'), text: text === undefined ? undefined : String(text), kind: kind === undefined ? undefined : String(kind), done: done === undefined ? undefined : !!done }),
  jotAgain: async ({ id, anew }) => deps.call('jots:again', { id: need(id, 'The note'), anew: !!anew }),
  jotDrop: async ({ id }) => deps.call('jots:delete', { id: need(id, 'The note') }),
  jotClear: async () => deps.call('jots:clear'),
  factGet: async ({ id }) => deps.call('facts:get', { id: need(id, 'The check') }),
  factCheck: async ({ text, name, model, video }) => { const r = await deps.call('facts:check', { text: String(text || '').slice(0, 40001), name: clip(name, 80), model: clip(model, 200), video: /^[0-9a-f]{16}$/.test(String(video || '')) ? video : '' }); factFromPhone = true; return r; },
  factGo: async ({ id }) => { const r = await deps.call('facts:go', { id: need(id, 'The check') }); factFromPhone = true; return r; },
  factAgain: async ({ id, claim }) => deps.call('facts:again', { id: need(id, 'The check'), claim: String(claim || '') }),
  factStop: async () => deps.call('facts:stop'),
  factMark: async ({ id, claim, mine }) => deps.call('facts:mark', { id: need(id, 'The check'), claim: String(claim || ''), mine: String(mine || '') }),
  factDrop: async ({ id }) => deps.call('facts:delete', { id: need(id, 'The check') }),
  factText: async ({ id }) => ({ text: await deps.call('facts:text', { id: need(id, 'The check') }) }),
  factSave: async ({ id }) => deps.call('facts:save', { id: need(id, 'The check') }),
  factUndo: async ({ id }) => deps.call('facts:undo', { id: need(id, 'The change') }),
  factShort: async () => deps.call('facts:short'),
  // ---- the board of the videos. The phone presses the buttons; folders and commands are only set on the PC ----
  videos: async ({ fresh }) => ({ ...(await deps.call('videos:board', { fresh: !!fresh })), folders: [] }),
  videoThumb: async ({ id }) => ({ data: await deps.call('videos:thumb', { id: need(id, 'The video') }) }),
  videoRun: async ({ id, stage }) => deps.call('videos:run', { id: need(id, 'The video'), stage: String(stage || '') }),
  videoRest: async ({ id }) => deps.call('videos:rest', { id: need(id, 'The video') }),
  videoStop: async ({ id }) => deps.call('videos:stop', { id: need(id, 'The video') }),
  videoMark: async ({ id, on }) => deps.call('videos:mark', { id: need(id, 'The video'), on: !!on }),
  videoQueue: async ({ id }) => deps.call('videos:queue', { id: need(id, 'The video') }),
  videoScript: async ({ id }) => deps.call('videos:script', { id: need(id, 'The video') }),
  videoList: async ({ all }) => deps.call('videos:list', { all: !!all }),
  // ---- the check before posting: a video on the board by its number, or one in the Gallery by its plain name ----
  // ---- what works: numbers only, and the accounts are those the PC named ----
  works: async ({ account, fresh }) => deps.call('works:get', { account: String(account || ''), fresh: !!fresh }),
  worksTopics: async ({ model, again }) => { const x = await deps.call('works:topics', { model: clip(model || 'auto', 200), again: !!again }); worksFromPhone = true; return x; },
  worksMove: async ({ id, topic }) => deps.call('works:move', { id: need(id, 'The video'), topic: clip(topic || '', 60) }),
  worksStop: async () => deps.call('works:stop'),
  // ---- thumbnails. The page draws them; a picture to draw on is named by the number the PC gave it, or is one in the Gallery ----
  thumbs: async () => deps.call('thumbs:state'),
  thumbSave: async ({ patch }) => { const p = patch && typeof patch === 'object' ? patch : {}, out = {}; for (const k of ['name', 'text', 'wide', 'model', 'scene', 'designs']) if (k in p) out[k] = p[k]; return deps.call('thumbs:save', { patch: out }); },
  thumbTake: async ({ key }) => deps.call('thumbs:take', { key: filmKey(key) }),
  thumbNew: async () => deps.call('thumbs:new'),
  thumbStop: async () => deps.call('thumbs:stop'),
  thumbIdeas: async () => { const x = await deps.call('thumbs:ideas'); thumbFromPhone = true; return x; },
  thumbDraw: async () => { const x = await deps.call('thumbs:draw'); thumbFromPhone = true; return x; },
  thumbOffer: async () => ({ items: await deps.call('thumbs:offer') }),
  thumbLook: async ({ n }) => { if (!/^[fp]\d{1,2}$/.test(String(n || ''))) throw new Refused(400, 'The picture is missing.'); return { data: await deps.call('thumbs:look', { n }) }; },
  thumbUse: async ({ n, file }) => { if (!file && !/^[fp]\d{1,2}$/.test(String(n || ''))) throw new Refused(400, 'The picture is missing.'); return deps.call('thumbs:use', file ? { file: path.basename(String(file)) } : { n }); },
  thumbPicture: async () => ({ data: await deps.call('thumbs:picture') }),
  thumbKeep: async ({ i, image, video }) => deps.call(video ? 'thumbs:toVideo' : 'thumbs:keep', { i: Number(i), image: String(image || '') }),
  // ---- real photos from free archives. A picture is named by the id the PC gave it, a video by its number, a missing picture by its place in the list ----
  photos: async ({ text, where, page }) => deps.call('archive:search', { text: clip(text, 200), where: ['loc', 'commons'].includes(where) ? where : '', page: Number(page) || 0 }),
  photoPic: async ({ id, big }) => ({ data: await deps.call('archive:pic', { id: photoKey(id), big: !!big }) }),
  photoTake: async ({ id }) => deps.call('archive:take', { id: photoKey(id) }),
  photoKept: async () => ({ items: await deps.call('archive:kept') }),
  photoCredits: async ({ ids }) => ({ text: await deps.call('archive:credits', { ids: (Array.isArray(ids) ? ids : []).slice(0, 200).map(photoKey) }) }),
  photoLacks: async ({ video }) => deps.call('archive:lacks', { video: need(video, 'The video') }),
  photoVideo: async ({ id, video, as }) => deps.call('archive:video', { id: photoKey(id), video: need(video, 'The video'), as: Number.isInteger(as) ? as : -1 }),
  photoUndo: async ({ id }) => deps.call('archive:undo', { id: need(id, 'The change') }),
  checkGet: async ({ key }) => deps.call('check:get', { key: filmKey(key) }),
  checkRun: async ({ key }) => { const x = await deps.call('check:run', { key: filmKey(key) }); checkFromPhone = key; return x; },
  checkStop: async ({ key }) => deps.call('check:stop', { key: filmKey(key) }),
  checkOkay: async ({ key, what, on }) => deps.call('check:okay', { key: filmKey(key), what: clip(what, 60), on: !!on }),
  checkMoment: async ({ key, at }) => ({ data: await deps.call('check:moment', { key: filmKey(key), at: Number(at) || 0 }) }),
  clipLast: async ({ file }) => ({ data: await deps.call('clips:last', { file: need(file, 'The video') }) }),
  doctorCheck: async ({ chatId }) => { chatOf(chatId); return deps.call('doctor:check', { chatId }); },
  doctorFix: async ({ chatId, ids }) => { chatOf(chatId); const r = await deps.call('doctor:fix', { chatId, ids: Array.isArray(ids) ? ids : [] }); deps.external(chatId); return r; },
  searchChats: async ({ q }) => {
    const t = String(q || '').trim().slice(0, 100);
    if (t.length < 2) return { items: [] };
    return { items: (await deps.call('chats:searchText', { q: t })).slice(0, 30).map((x) => ({ id: x.id, title: x.title, updated: x.updated, count: x.count, snippet: String(x.snippet || '').slice(0, 200) })) };
  },
  // the PC's own choice of model first, as a new chat there would have
  newChat: async ({ model }) => { const s = deps.settings(); return { id: (await deps.call('chats:create', { model: s.defaultModel || s.recentModels?.[0] || String(model || '') })).id }; },
  // A phone that got no answer sends the message again later, under the same id; it is then sent once all the same
  send: async (b) => {
    const id = UUID.test(b.msgId) ? b.msgId : undefined;
    if (!id) return sendNow(b);
    if (!sending.has(id)) sending.set(id, sendNow(b, id).finally(() => sending.delete(id)));
    return sending.get(id);
  },
  // get the answer that did not come: a reply goes on where it stopped, a picture or video is asked for again
  regenerate: async ({ chatId }) => {
    const q = [...chatOf(chatId).messages].reverse().find((m) => m.role === 'user');
    if (q?.imageRequest && !q.ask) throw new Refused(400, 'Ask for this picture again in a new message.');
    if (q?.imageRequest && chatOf(chatId).messages.at(-1).role === 'assistant') return false; // it is there already
    const ok = q?.imageRequest ? await deps.call('image:generate', { chatId, ...q.ask, retry: q.id }) : await deps.call('chat:regenerate', { chatId, without: without(), resume: true });
    phoneRuns.set(chatId, Date.now()); deps.external(chatId); return ok;
  },
  stop: async ({ chatId }) => { await deps.call('chat:stop', { chatId: need(chatId, 'The chat') }); return true; },
  answer: async ({ id, decision, from }) => {
    const a = approvals().find((x) => x.id === id);
    if (!a) throw new Refused(404, 'That request has already been answered.');
    if (!['once', 'always', 'deny'].includes(decision)) throw new Refused(400, 'Unknown answer.');
    if (a.blocked && decision !== 'deny') throw new Refused(403, 'Shell commands can only be approved on the PC.');
    if (from === 'alert' && (decision === 'always' || (decision === 'once' && (a.why || a.safe)))) throw new Refused(403, 'Open the page to look at this one first.');
    await deps.call('tool:answer', { id, decision });
    return true;
  },
  models: async () => {
    const [l, ps] = await Promise.all([deps.call('models:list'), deps.call('models:ps')]);
    const loaded = new Set(ps.map((m) => m.name)), list = l.models.filter((m) => !m.embedding && m.chat !== false); offered.clear(); for (const m of list) offered.add(m.name);
    return list.map((m) => ({ name: m.name, display: m.display, provider: m.provider || 'ollama', size: m.sizeLabel, vision: !!m.vision, tools: m.tools !== false, loaded: loaded.has(m.name) || (m.provider === 'colibri' && !m.offline) }));
  },
  unload: async ({ name }) => { await deps.call('models:unload', { name: need(name, 'The model') }); return true; },
  colibri: async () => { const s = await deps.call('colibri:status'); return { enabled: s.enabled, installed: s.installed, running: s.running, loading: s.loading || '', models: s.models || [] }; },
  colibriStart: async () => { deps.call('colibri:start').catch((e) => deps.log('ERROR', 'phone access: Colibri did not start: ' + e.message)); return true; },
  tasks: async () => ({ paused: (await deps.call('pause:get')).tasks, schedules: (await deps.call('schedules:list')).map((s) => ({ id: s.id, name: s.name, describe: s.describe, enabled: s.enabled, finished: !!s.finished, nextRun: s.nextRun, goal: s.goal ? s.history?.[0]?.goal || 'none' : undefined })), watched: (await deps.call('watch:list')).filter((r) => r.goal).map((r) => ({ id: r.id, name: clip(r.goal.name, 60), on: !!r.on, waiting: r.waiting })), digest: (deps.settings().digest || []).slice(0, 15).map((d) => ({ name: d.name, chatId: d.chatId, ts: d.ts, error: d.error, snippet: d.snippet })) }),
  postStats: async ({ id, index }) => {
    const it = (await deps.call('queue:list')).find((x) => x.id === need(id, 'The post')), t = it?.targets[Number(index) | 0];
    if (!t) throw new Refused(404, 'That post is no longer in the queue.');
    if (t.status !== 'posted') throw new Refused(409, 'It has not been posted yet.');
    return deps.call('social:videoStats', { accountId: t.accountId, result: t.result });
  },
  quietGet: async () => { const q = deps.settings().quietHours || {}; return { on: !!q.on, from: q.from || '23:00', to: q.to || '07:00', urgent: q.urgent !== false, held: quietMod.held(0).length, through: (q.through || []).filter((k) => KINDS.includes(k)), now: isQuiet() }; },
  quietSet: async ({ on, from, to, through, urgent }) => {
    if (hm(from) < 0 || hm(to) < 0) throw new Refused(400, 'Times look like 23:00 and 07:00.');
    if (hm(from) === hm(to)) throw new Refused(400, 'The two times must be different.');
    const th = [...new Set((Array.isArray(through) ? through : (deps.settings().quietHours?.through || [])).map(String).filter((k) => KINDS.includes(k)))];
    const urg = urgent === undefined ? deps.settings().quietHours?.urgent !== false : !!urgent;
    await deps.call('settings:set', { patch: { quietHours: { on: !!on, from: String(from), to: String(to), urgent: urg, through: th } } });
    return { on: !!on, from: String(from), to: String(to), urgent: urg, through: th, now: isQuiet() };
  },
  queueRetryFailed: async () => deps.call('queue:retryFailed'),
  auditList: async ({ filter, limit } = {}) => (await deps.call('audit:list', { filter: ['all', 'flagged', 'shell', 'files', 'denied'].includes(filter) ? filter : 'flagged', limit: Math.max(1, Math.min(100, +limit || 40)) })).map((r) => ({ t: r.t, chat: r.chat, chatId: r.chatId, tool: r.tool, connector: r.connector, decision: r.decision, flag: r.flag || '', what: clip(String(r.args?.command || r.args?.path || r.args?._clipped || Object.values(r.args || {}).find((v) => typeof v === 'string') || ''), 220), result: clip(String(r.result || ''), 160) })),
  gpuStatus: async () => deps.call('gpu:status'),
  gpuFree: async () => deps.call('gpu:free', {}),
  jobStop: async ({ id }) => deps.call('jobs:stop', { id: need(id, 'The job') }),
  jobTemplates: async () => deps.call('jobtpl:list'),
  jobTemplateRun: async ({ id, night, values }) => { const r = await deps.call('jobtpl:run', { id: need(id, 'The template'), night: !!night, values: Object.fromEntries(Object.entries(values && typeof values === 'object' ? values : {}).slice(0, 12).map(([k, v]) => [String(k).slice(0, 32), String(v).slice(0, 200)])) }); return { late: r.late || '' }; },
  jobTimeline: async () => deps.call('jobs:timeline'),
  jobStats: async ({ days }) => deps.call('jobs:stats', { days: +days === 30 ? 30 : 7 }),
  watchList: async () => (await deps.call('watch:list')).map((r) => ({ id: r.id, tplName: r.tplName, dir: r.dir, exts: r.exts, on: r.on, error: r.error || '' })),
  watchToggle: async ({ id, on }) => deps.call('watch:toggle', { id: need(id, 'The watch rule'), on: !!on }),
  reviewGet: async ({ id }) => { const r = await deps.call('review:get', { id: need(id, 'The job') }); return { id: r.id, title: r.title, undecided: r.undecided, files: r.files.slice(0, 40).map((f) => ({ file: f.file, name: f.name, kind: f.kind, size: f.size, verdict: f.verdict, gone: !!f.gone, thumb: f.thumb || '' })) }; },
  reviewDecide: async ({ id, file, verdict }) => deps.call('review:decide', { id: need(id, 'The job'), file: need(file, 'The file'), verdict: ['keep', 'discard', 'clear'].includes(verdict) ? verdict : 'keep' }),
  guardGet: async () => { const g = await deps.call('guard:get'); return { on: g.on, maxTemp: g.maxTemp, temp: g.temp, paused: g.paused }; },
  guardSet: async ({ on }) => { const g = await deps.call('guard:set', { on: !!on }); return { on: g.on }; },
  jobMove: async ({ id, dir }) => deps.call('jobs:move', { id: need(id, 'The job'), dir: +dir < 0 ? -1 : 1 }),
  pipelines: async () => deps.call('pipe:list'),
  pipelineRun: async ({ id, night }) => deps.call('pipe:run', { id: need(id, 'The pipeline'), night: !!night }),
  jobNote: async ({ id, text, tags }) => deps.call('jobs:note', { id: need(id, 'The job'), text: String(text || '').slice(0, 400), tags: String(tags || '').slice(0, 200) }),
  jobOutput: async ({ id }) => { const o = await deps.call('jobs:output', { id: need(id, 'The job') }); return { title: o.title, status: o.status, text: clip(o.text.slice(-6000), 6000) }; },
  morningReport: async () => deps.call('report:build'),
  jobTemplateCheck: async ({ id }) => deps.call('jobtpl:check', { id: need(id, 'The template') }),
  safeState: async () => deps.call('safe:state'),
  // the phone can switch safe mode on, but only the PC can switch it off
  safeMode: async ({ on } = {}) => { if (on === false) throw new Refused(403, 'Safe mode can only be switched off on the PC.'); return on === true ? deps.call('safe:set', { on: true }) : deps.call('safe:get'); },
  searchAll: async ({ q }) => { const r = await deps.call('search:all', { q: String(q || '').slice(0, 100) }); const cut = (a) => a.slice(0, 12).map((x) => ({ ...x, snippet: clip(x.snippet, 200) })); return { chats: cut(r.chats), tools: cut(r.tools), audit: cut(r.audit), jobs: cut(r.jobs) }; },
  jobRetry: async ({ id, resume }) => { await deps.call('jobs:retry', { id: need(id, 'The job'), resume: !!resume }); return true; },
  runTask: async ({ id }) => { await deps.call('schedules:run', { id: need(id, 'The task'), without: without() }); return true; }, // as with every goal from here: no commands unless the PC allows it
  toggleWatched: async ({ id, on }) => { if (!(await deps.call('watch:list')).some((r) => r.goal && r.id === id)) throw new Refused(404, 'That folder is not watched any more.'); await deps.call('watch:toggle', { id, on: !!on }); return true; },
  toggleTask: async ({ id, enabled }) => { await deps.call('schedules:toggle', { id: need(id, 'The task'), enabled: !!enabled }); return true; },
  queue: async () => ({
    paused: (await deps.call('pause:get')).queue, until: (await deps.call('pause:get')).until,
    items: (await deps.call('queue:list')).map((it) => ({ id: it.id, name: it.name || path.basename(it.path), when: it.when, targets: it.targets.map((t) => ({ label: t.label, platform: t.platform, status: t.status, result: t.result, title: t.fields?.title || t.fields?.caption || '', check: t.check ? { state: t.check.state, note: t.check.note || '' } : null, stats: t.platform === 'youtube' && t.status === 'posted' && /Video id/i.test(t.result || '') })) })),
    accounts: (await deps.call('social:status')).accounts.map((a) => ({ id: a.id, platform: a.platform, label: a.label })),
    drafts: await deps.call('queue:drafts'),
  }),
  queueDropDraft: async ({ id }) => deps.call('queue:dropDraft', { id: need(id, 'The clip') }),
  queueAdd: async ({ uploadId, file: made, when, targets }) => {
    const kept = made ? deps.mediaPath(path.basename(String(made))) : '';
    if (made && (!VIDEO.test(kept) || !fs.existsSync(kept))) throw new Refused(400, 'That video is no longer in the Gallery.');
    const it = await deps.call('queue:add', { post: { path: kept || uploaded(uploadId), when: Number(when), targets: (Array.isArray(targets) ? targets : []).map((t) => ({ accountId: String(t.accountId), fields: t.fields || {} })) } });
    return { id: it.id };
  },
  queueRemove: async ({ id }) => { await deps.call('queue:remove', { id: need(id, 'The post') }); return true; },
  queueRun: async ({ id }) => { await deps.call('queue:run', { id: need(id, 'The post') }); return true; },
  summary: async () => deps.call('summary:get'),
  // ---- backup now, and updates: the PC does the work, the phone only asks ----
  backupNow: async () => {
    if (backingUp) throw new Refused(409, 'A backup is already being saved.');
    backingUp = true;
    try { const r = await deps.call('backup:now'); deps.log('INFO', `phone access: backup saved (${r.chats} chats)`); return { at: Date.now(), chats: r.chats, kept: r.kept }; }
    catch { throw new Refused(500, 'The backup could not be saved. The PC may be low on disk space, or the backup folder is not available.'); }
    finally { backingUp = false; }
  },
  updateState: async () => updateInfo(),
  updateCheck: async () => {
    try { await deps.call('update:check'); } catch (e) { throw new Refused(409, clip(String(e.message || e).split('\n')[0], 160)); }
    return updateInfo();
  },
  updateInstall: async () => {
    const u = await updateInfo();
    if (u.status !== 'ready') throw new Refused(409, 'No update is ready yet.');
    if (u.busy.replies) throw new Refused(409, 'A reply is still being written. Let it finish, or use Stop everything first.');
    if (u.busy.uploading) throw new Refused(409, 'A video is being uploaded. Let it finish first.');
    deps.log('INFO', `phone access: installing update ${u.version}`);
    deps.call('activity:add', { kind: 'phone', text: `Updating to ${u.version} from a phone` }).catch(() => {});
    setTimeout(() => deps.call('update:install').catch((e) => deps.log('ERROR', 'phone access: update did not start: ' + (e.message || e))), 1500); // after the answer has gone out
    return { restarting: true, version: u.version };
  },
  queueCheck: async ({ id }) => { await deps.call('queue:check', { id: need(id, 'The post') }); return true; },
  // ---- connectors, skills, plugins: switch on/off and look; adding, editing, deleting and signing in stay on the PC ----
  tools: async () => {
    const [conns, skills, plugins, starters] = await Promise.all([deps.call('connectors:list'), deps.call('skills:list'), deps.call('plugins:list'), deps.call('skills:catalog')]);
    return {
      connectors: conns.map((c) => ({
        id: c.id, name: c.name, icon: c.icon, description: clip(c.description, 160), enabled: !!c.enabled, plugin: c.plugin,
        tools: c.kind === 'builtin' ? c.tools.length : c.status?.tools, state: c.kind === 'builtin' ? 'connected' : c.status?.state, error: clip(c.status?.error, 160),
        signedOut: !!(c.signIn && !c.signedIn), locked: c.id === 'shell' && shellBlocked() && !c.enabled,
      })),
      skills: skills.map((s) => ({ id: s.id, name: s.name, description: clip(s.description, 200), source: s.source, enabled: !!s.enabled })),
      plugins: plugins.map((p) => ({ id: p.id, name: p.name, description: clip(p.description, 200), version: p.version, enabled: !!p.enabled, skills: p.skillCount, connectors: p.connectors?.length || 0 })),
      starters: starters.filter((x) => !x.installed).map((x) => ({ id: x.id, name: x.name, description: clip(x.description, 200) })),
    };
  },
  setConnector: async ({ id, enabled }) => {
    const c = (await deps.call('connectors:list')).find((x) => x.id === need(id, 'The connector'));
    if (!c) throw new Refused(404, 'That connector no longer exists.');
    if (enabled && c.id === 'shell' && shellBlocked()) throw new Refused(403, 'Shell can only be turned on at the PC (or by allowing it for the phone in Settings).');
    await deps.call('connectors:toggle', { id: c.id, enabled: !!enabled });
    return true;
  },
  testConnector: async ({ id }) => {
    const c = (await deps.call('connectors:list')).find((x) => x.id === need(id, 'The connector'));
    if (!c) throw new Refused(404, 'That connector no longer exists.');
    const r = await deps.call('connectors:test', { id: c.id }); // its own readable error comes back if it fails
    return { tools: r.tools.length, names: r.tools.slice(0, 30) };
  },
  setSkill: async ({ id, enabled }) => {
    if (!(await deps.call('skills:list')).some((x) => x.id === need(id, 'The skill'))) throw new Refused(404, 'That skill no longer exists.');
    await deps.call('skills:toggle', { id, enabled: !!enabled });
    return true;
  },
  skillText: async ({ id }) => { const s = await deps.call('skills:get', { id: need(id, 'The skill') }); if (!s) throw new Refused(404, 'That skill no longer exists.'); return { name: s.name, text: clip(s.text, 8000) }; },
  installSkill: async ({ id }) => { // only the ready-made ones that come with A. I. Studio
    if (!(await deps.call('skills:catalog')).some((x) => x.id === need(id, 'The skill') && !x.installed)) throw new Refused(404, 'That skill is not available to add.');
    await deps.call('skills:installStarter', { id });
    return true;
  },
  setPlugin: async ({ id, enabled }) => {
    if (!(await deps.call('plugins:list')).some((x) => x.id === need(id, 'The plugin'))) throw new Refused(404, 'That plugin no longer exists.');
    await deps.call('plugins:toggle', { id, enabled: !!enabled });
    return true;
  },
  // which of the switched-on connectors one chat may use
  chatTools: async ({ id }) => {
    const c = chatOf(id), off = new Set(c.toolsOff || []);
    return (await deps.call('connectors:list')).filter((x) => x.enabled).map((x) => ({ id: x.id, name: x.name, icon: x.icon, on: !off.has(x.id) }));
  },
  setChatTool: async ({ chatId, id, on }) => {
    const c = chatOf(chatId), off = new Set(c.toolsOff || []);
    if (!(await deps.call('connectors:list')).some((x) => x.id === need(id, 'The connector'))) throw new Refused(404, 'That connector no longer exists.');
    on ? off.delete(id) : off.add(id);
    await deps.call('chats:update', { id: chatId, patch: { toolsOff: [...off] } });
    return true;
  },
  // ---- alerts: the phone's browser hands over an address at its push service; we send short encrypted notes there ----
  pushKey: async () => ({ key: push.publicKey() }),
  pushStatus: async (_, dev) => { const d = devices().find((x) => x.id === dev.id); return { subscribed: !!d?.push, prefs: prefsOf(d?.push?.prefs) }; },
  pushSubscribe: async ({ subscription, prefs }, dev) => {
    if (!push.validSubscription(subscription)) throw new Refused(400, 'That phone did not give a usable alert address. Try again.');
    const all = devices(), d = all.find((x) => x.id === dev.id);
    d.push = { sub: { endpoint: subscription.endpoint, keys: { p256dh: subscription.keys.p256dh, auth: subscription.keys.auth } }, prefs: prefsOf(prefs) };
    saveDevices(all); deps.changed();
    return { prefs: d.push.prefs };
  },
  pushPrefs: async ({ prefs }, dev) => {
    const all = devices(), d = all.find((x) => x.id === dev.id);
    if (!d?.push) throw new Refused(400, 'Alerts are not switched on for this phone.');
    d.push.prefs = prefsOf(prefs); saveDevices(all);
    return { prefs: d.push.prefs };
  },
  pushOff: async (_, dev) => { const all = devices(), d = all.find((x) => x.id === dev.id); if (d) { delete d.push; saveDevices(all); deps.changed(); } return true; },
  pushTest: async (_, dev) => {
    const d = devices().find((x) => x.id === dev.id);
    if (!d?.push) throw new Refused(400, 'Alerts are not switched on for this phone.');
    const r = await deliver(d, { title: 'A. I. Studio', body: 'Alerts work. This is a test.', tag: 'test', data: { kind: 'test' } }, 'high', true);
    if (r !== 'sent') throw new Refused(502, r === 'gone' ? 'This phone’s alert address has expired. Switch alerts off and on again.' : 'The alert could not be delivered. Check that the PC has internet.');
    return true;
  },
  // ---- holding things: nothing is removed, it just does not run until resumed ----
  pauseFor: async ({ minutes }) => {
    const m = Math.round(Number(minutes));
    if (!(m >= 5 && m <= 480)) throw new Refused(400, 'Choose a pause between 5 minutes and 8 hours.');
    return deps.call('pause:set', { queue: true, tasks: true, minutes: m });
  },
  bestTimes: async ({ accountId }) => {
    const a = (await deps.call('social:status')).accounts.find((x) => x.id === need(accountId, 'The account'));
    if (!a) throw new Refused(404, 'That account is not connected.');
    return deps.call('social:bestTimes', { accountId: a.id });
  },
  setPause: async ({ queue, tasks }) => deps.call('pause:set', { queue: queue === undefined ? undefined : !!queue, tasks: tasks === undefined ? undefined : !!tasks }),
  stopAll: async () => {
    const ids = deps.runningIds(), asked = approvals().length;
    for (const a of approvals()) await deps.call('tool:answer', { id: a.id, decision: 'deny' }).catch(() => {});
    for (const id of ids) await deps.call('chat:stop', { chatId: id }).catch(() => {});
    await deps.call('goal:pauseAll').catch(() => {}); // also those that wait to be tried again
    const p = await deps.call('pause:set', { queue: true, tasks: true });
    const uploading = (await deps.call('queue:list')).filter((it) => it.targets.some((t) => t.status === 'posting')).length;
    deps.call('activity:add', { kind: 'stop', text: `Stop everything from a phone: ${ids.length} repl${ids.length === 1 ? 'y' : 'ies'} stopped, ${asked} request${asked === 1 ? '' : 's'} denied` }).catch(() => {});
    deps.log('INFO', `phone access: stop everything (${ids.length} repl${ids.length === 1 ? 'y' : 'ies'} stopped, ${asked} request(s) denied, ${uploading} upload(s) already running)`);
    return { replies: ids.length, asked, uploading, ...p };
  },
  resumeAll: async () => { activity_note('Resumed everything from a phone'); return deps.call('pause:set', { queue: false, tasks: false }); },
  activity: async ({ q }) => ({ items: await deps.call('activity:list', { limit: 80, q: String(q || '').slice(0, 80) }) }),
  queueDraft: async ({ model, about, targets }) => deps.call('queue:draft', { model: need(model, 'The model'), about: String(about || ''), targets: (Array.isArray(targets) ? targets : []).slice(0, 12).map((t) => ({ platform: String(t.platform), label: String(t.label) })) }),
};

// ---------------- alerts ----------------
async function deliver(d, msg, urgency = 'normal', pressed = false) { // pressed: the person asked for this one, so no cap
  const now = Date.now(), recent = (sentAt.get(d.id) || []).filter((t) => now - t < 60000);
  if (recent.length >= 20 && !pressed) return 'failed';
  sentAt.set(d.id, [...recent, now]);
  const r = await push.send(d.push.sub, msg, { urgency, ttl: urgency === 'high' ? 3600 : 6 * 3600 }, deps.fetch);
  if (r === 'gone') { const all = devices(), x = all.find((y) => y.id === d.id); if (x) { delete x.push; saveDevices(all); deps.changed(); } }
  else if (r === 'failed') deps.log('WARN', 'phone alerts: the push service did not take a message');
  return r;
}
// Only short titles travel, never what you or the model wrote.
// quiet hours: no buzzing between two times of day on this PC (the diary still records everything)
const hm = (v) => { const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(v || '')); return m ? +m[1] * 60 + +m[2] : -1; };
const quietMod = require('./quiet');
function isQuiet(now = new Date()) { return quietMod.inWindow(deps?.settings().quietHours, now); }
const wants = (kind) => devices().filter((d) => d.push && wantsKind(d.push.prefs, kind)).length;
function alert(kind, title, body, data = {}, urgency = 'normal') {
  if (!server || !deps) return 0;
  if (quietMod.decide(deps.settings().quietHours, kind, data) === 'hold') { quietMod.hold(kind, title, body); return 0; }
  let sent = 0; const { ask, ...rest } = data;
  for (const d of devices()) if (d.push && wantsKind(d.push.prefs, kind)) { sent++; deliver(d, { title: clip(title, 80), body: clip(body, 120), tag: kind + (data.chatId || ''), data: { kind, ...rest, ...(ask && prefsOf(d.push.prefs).buttons ? { ask } : {}) } }, urgency).catch(() => {}); }
  return sent;
}

// ---------------- events ----------------
// Reply progress is kept as well as passed on, so a phone that joins (or comes back) mid-reply sees what was said so far.
function event(channel, p) {
  if (!server) return;
  let out = null;
  if (channel === 'chat:event' && phoneRuns.has(p.chatId)) {
    const began = phoneRuns.get(p.chatId); // chat titles come from what was typed, so they are not sent
    if (p.goal) { if (p.type === 'done') phoneRuns.delete(p.chatId); } // a goal says itself when it is over or needs somebody (goalrun.js)
    else if (p.type === 'error') { phoneRuns.delete(p.chatId); alert('replies', 'A reply failed', 'Tap to open the chat.', { chatId: p.chatId, urgent: true }); }
    else if (p.type === 'done' || p.type === 'stopped') { phoneRuns.delete(p.chatId); if (p.paused) alert('replies', 'Your chat has paused', 'Tap to open it and continue.', { chatId: p.chatId }); else if (p.type === 'done' && Date.now() - began > 15000) alert('replies', 'Your reply is ready', 'Tap to open the chat.', { chatId: p.chatId }); }
  }
  if (channel === 'clips:event') {
    out = { type: 'clip', ...p };
    if (!p.busy && p.kind === 'make' && clipFromPhone) { clipFromPhone = false; if (!p.result?.stopped) alert('replies', p.result?.ok ? 'Your clip is ready' : 'Your clip could not be made', p.result?.ok ? 'It is in the Gallery.' : 'Open the clip editor to see why.', { kind: 'clips', chatId: '' }); }
    if (!p.busy && p.kind === 'moments' && momentsFromPhone) { momentsFromPhone = false; if (!p.result?.stopped) alert('replies', p.result?.ok ? 'The best moments are ready' : 'The best moments could not be found', 'Open the clip editor to see them.', { kind: 'clips', chatId: '' }); }
    if (!p.busy && p.kind === 'batch' && batchFromPhone) { batchFromPhone = false; const n = p.result?.made?.length || 0; if (!p.result?.stopped) alert('replies', p.result?.ok ? `${n} clip${n === 1 ? ' is' : 's are'} ready` : 'Your clips could not be made', p.result?.ok ? 'They wait in the Post queue for your OK.' : 'Open the clip editor to see why.', { kind: p.result?.ok ? 'drafts' : 'clips', chatId: '' }); }
  }
  if (channel === 'shorts:event') {
    out = { type: 'short', ...p };
    if (!p.busy && shortFromPhone && p.kind !== 'speak') { shortFromPhone = false; const done = { write: 'The script is ready', draw: 'The pictures are ready', make: 'Your short is ready' }[p.kind]; if (!p.result?.stopped) alert('replies', p.result?.ok ? done : 'Your short needs a look', p.result?.ok ? 'Tap to open it.' : 'Something went wrong. Tap to see what.', { kind: 'shorts', chatId: '' }); }
  }
  if (channel === 'videos:changed') out = { type: 'videos' };
  if (channel === 'works:event') {
    out = { type: 'works', ...p };
    if (p.done && worksFromPhone) { worksFromPhone = false; if (!p.done.stopped) alert('replies', p.done.ok ? 'Your videos are sorted by topic' : 'Your videos could not be sorted', p.done.ok ? 'Tap to look.' : 'Tap to see why.', { kind: 'works', chatId: '' }); }
  }
  if (channel === 'thumbs:event') {
    out = { type: 'thumb', ...p };
    if (p.done && thumbFromPhone) { thumbFromPhone = false; if (!p.done.stopped) alert('replies', p.done.ok ? (p.done.kind === 'draw' ? 'The picture for your thumbnail is ready' : 'Ideas for your thumbnail are ready') : 'Your thumbnail could not be finished', p.done.ok ? 'Tap to look.' : 'Tap to see why.', { kind: 'thumbs', chatId: '' }); }
  }
  if (channel === 'check:event') {
    out = { type: 'check', ...p };
    if (p.done && checkFromPhone === p.done.key) { checkFromPhone = ''; if (!p.done.stopped) alert('replies', p.done.ok ? 'Your video is checked' : 'Your video could not be checked', p.done.ok ? (p.done.found ? `${p.done.found} thing${p.done.found === 1 ? '' : 's'} to look at.` : 'Nothing was found.') : 'Open it to see why.', { kind: p.done.key.startsWith('v:') ? 'videos' : 'gallery', chatId: '' }); }
  }
  if (channel === 'jots:changed') out = { type: 'jots' };
  if (channel === 'facts:event') {
    out = { type: 'fact', ...p };
    if (p.done && factFromPhone) { factFromPhone = false; if (!p.done.stopped) alert('replies', p.done.ok ? 'The fact check is done' : 'The fact check did not finish', p.done.ok ? (p.done.counts.wrong ? `${p.done.counts.wrong} contradicted. Tap to look.` : 'Tap to look at it.') : 'Tap to see why.', { kind: 'facts', chatId: '' }); }
  }
  if (channel === 'cast:event') out = { type: 'cast', list: p.list };
  if (channel === 'music:event') {
    out = { type: 'music', ...p };
    if (p.done && musicFromPhone) { musicFromPhone = false; if (!p.done.stopped) alert('replies', p.done.ok ? 'Your music is ready' : 'Your music could not be made', p.done.ok ? 'Tap to listen.' : 'Tap to see why.', { kind: 'music', chatId: '' }); }
  }
  if (channel === 'tool:request') alert('approvals', p.safe ? 'Safe mode: needs your OK' : 'Needs your OK', asking.title(p), { chatId: p.chatId, ask: p.id }, 'high'); // the phone asks this PC what exactly it is about (phone/sw.js)
  if (channel === 'chat:event') {
    const id = p.chatId;
    if (p.type === 'start') live.set(id, { content: '', thinking: '', status: '', notices: [] });
    const l = live.get(id);
    if (l && p.type === 'delta') { if (p.fresh) l.content = l.thinking = ''; l.content += p.content || ''; l.thinking = clip(l.thinking + (p.thinking || ''), 4000); }
    if (l && p.type === 'status') l.status = p.text;
    if (l && p.type === 'notice') l.notices.push(p.text);
    if (l && p.type === 'progress') { l.progress = { pct: p.pct, eta: p.eta, stage: p.stage }; if (p.about) l.about = clip(p.about, 120); }
    if (l && (p.type === 'assistant' || p.type === 'tool')) { l.content = ''; l.thinking = ''; l.status = ''; l.progress = null; }
    if (p.type === 'done' || p.type === 'stopped') live.delete(id);
    out = { type: 'chat', chatId: id, kind: p.type, ...(p.type === 'goal' ? { goal: goalOf(deps.chat(id)) } : {}), content: p.content, thinking: p.thinking, fresh: p.fresh, text: p.text, paused: p.paused, ...(p.type === 'progress' ? { progress: { pct: p.pct, eta: p.eta, stage: p.stage }, about: p.about ? clip(p.about, 120) : undefined } : {}), message: p.type === 'error' ? p.message : undefined };
  } else if (channel === 'helper:event') out = { type: 'helper', chatId: p.chatId, id: p.id, name: p.name, kind: p.kind, state: p.state, count: p.n, t: p.t, began: p.began, now: p.now };
  else if (channel === 'tool:request' || channel === 'tool:done') out = { type: 'approvals' };
  else if (channel === 'chats:changed') out = { type: 'chats', deleted: p?.deleted };
  else if (channel === 'queue:changed') out = { type: 'queue' };
  else if (channel === 'schedules:changed') out = { type: 'tasks' };
  else if (channel === 'goals:changed') out = { type: 'goals' };
  else if (channel === 'program:changed' && p?.chatId) out = { type: 'programs', chatId: p.chatId, list: programsOf(p.chatId) };
  if (!out) return;
  out.n = ++news; if (!streams.size) return;
  const line = `data: ${JSON.stringify(out)}\n\n`;
  for (const s of streams) s.res.write(line);
}

// ---------------- http ----------------
const PAGES = {
  '/': ['phone/index.html', 'text/html'], '/app.js': ['phone/app.js', 'text/javascript'], '/style.css': ['phone/style.css', 'text/css'],
  '/util.js': ['renderer/util.js', 'text/javascript'], '/kept.js': ['phone/kept.js', 'text/javascript'], '/asking.js': ['renderer/asking.js', 'text/javascript'], '/helpersteps.js': ['renderer/helpersteps.js', 'text/javascript'], '/filmcheck.js': ['renderer/filmcheck.js', 'text/javascript'], '/archive.js': ['renderer/archive.js', 'text/javascript'], '/works.js': ['renderer/works.js', 'text/javascript'], '/thumbmaker.js': ['renderer/thumbmaker.js', 'text/javascript'], '/goals.js': ['renderer/goals.js', 'text/javascript'], '/changes.js': ['renderer/changes.js', 'text/javascript'], '/goalboard.js': ['renderer/goalboard.js', 'text/javascript'], '/bigjob.js': ['renderer/bigjob.js', 'text/javascript'], '/away.js': ['phone/away.js', 'text/javascript'], '/native.js': ['phone/native.js', 'text/javascript'], '/talk.js': ['phone/talk.js', 'text/javascript'], '/share.js': ['phone/share.js', 'text/javascript'], '/clipedit.js': ['renderer/clipedit.js', 'text/javascript'], '/shortmaker.js': ['renderer/shortmaker.js', 'text/javascript'], '/songs.js': ['renderer/songs.js', 'text/javascript'], '/jots.js': ['renderer/jots.js', 'text/javascript'], '/voicenote.js': ['phone/voicenote.js', 'text/javascript'], '/factcheck.js': ['renderer/factcheck.js', 'text/javascript'], '/videoboard.js': ['renderer/videoboard.js', 'text/javascript'], '/castname.js': ['renderer/castname.js', 'text/javascript'], '/cast.js': ['renderer/cast.js', 'text/javascript'], '/change.js': ['renderer/change.js', 'text/javascript'], '/paint.js': ['renderer/paint.js', 'text/javascript'], '/create.css': ['renderer/create.css', 'text/css'], '/sw.js': ['phone/sw.js', 'text/javascript'],
};
// All files of the page carry one edition number, and its worker (phone/sw.js) keeps that set on the phone: so the page also opens
// while this PC is off, and never with files of two versions mixed.
let made = '';
const edition = () => { if (!made) { const h = crypto.createHash('sha256'); for (const [f] of Object.values(PAGES)) h.update(fs.readFileSync(path.join(__dirname, f))); made = h.digest('hex').slice(0, 12); } return made; };
const parts = () => ['/', ...Object.keys(PAGES).filter((p) => p !== '/' && p !== '/sw.js').map((p) => `${p}?v=${edition()}`), '/manifest.json', '/icon-192.png'];
function page(p) {
  const b = fs.readFileSync(path.join(__dirname, PAGES[p][0]));
  if (p === '/') return b.toString('utf8').replaceAll('%EDITION%', edition()).replace(/(src|href)="([\w-]+\.(?:js|css))"/g, `$1="$2?v=${edition()}"`);
  return p === '/sw.js' ? b.toString('utf8').replace('%EDITION%', edition()).replace('%PARTS%', parts().join(' ')) : b;
}
const HEADERS = {
  'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY', 'cache-control': 'no-store',
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'",
};
const answer = (res, status, type, body) => { res.writeHead(status, { ...HEADERS, 'content-type': type + (type.startsWith('image/') ? '' : '; charset=utf-8') }); res.end(body); };
const json = (res, status, o) => answer(res, status, 'application/json', JSON.stringify(o ?? null));

// Only our own names: a web page elsewhere that points its domain at this computer is turned away.
function checkHost(req) {
  const host = String(req.headers.host || '').toLowerCase();
  const name = host.replace(/:\d+$/, '');
  if (!(name === '127.0.0.1' || name === 'localhost' || name.endsWith('.ts.net'))) throw new Refused(421, 'Unknown address.');
  const origin = req.headers.origin;
  if (origin) { let o = ''; try { o = new URL(origin).host.toLowerCase(); } catch {} if (o !== host) throw new Refused(403, 'Not allowed from another site.'); }
}
function readJson(req) {
  return new Promise((resolve, reject) => {
    if (!String(req.headers['content-type'] || '').startsWith('application/json')) return reject(new Refused(415, 'Expected JSON.'));
    const parts = []; let n = 0;
    req.on('data', (d) => { n += d.length; if (n > MAX_JSON) { reject(new Refused(413, 'That is too large to send.')); req.destroy(); } else parts.push(d); });
    req.on('end', () => { try { const o = JSON.parse(Buffer.concat(parts).toString('utf8') || '{}'); resolve(o && typeof o === 'object' ? o : {}); } catch { reject(new Refused(400, 'Unreadable request.')); } });
    req.on('error', reject);
  });
}
async function receiveVideo(req, url, kinds = VIDEO) {
  const name = String(url.searchParams.get('name') || '');
  const ext = (kinds.exec(name) || [])[0];
  if (!ext && kinds === SOUND) throw new Refused(400, 'Only .mp3, .wav, .m4a, .aac, .flac, .ogg, .opus and .wma files can be sent as music.');
  if (!ext) throw new Refused(400, 'Only .mp4, .mov, .webm, .mkv and .m4v videos can be sent.');
  if (Number(req.headers['content-length']) > MAX_VIDEO) throw new Refused(413, 'Videos from the phone can be at most 1 GB.');
  const room = await deps.call('disk:room').catch(() => Infinity);
  if (Number(req.headers['content-length']) + 512 * 1024 * 1024 > room) throw new Refused(507, 'The PC is too low on disk space for this video. Free some space on it first.');
  const base = name.slice(0, -ext.length).replace(/[^\w \-()]+/g, '_').trim().slice(0, 60) || 'video';
  const id = `${base} ${crypto.randomBytes(3).toString('hex')}${ext.toLowerCase()}`;
  fs.mkdirSync(uploads(), { recursive: true });
  const dest = path.join(uploads(), id), part = dest + '.part';
  try {
    let n = 0;
    await require('stream/promises').pipeline(req, async function* (src) { for await (const d of src) { n += d.length; if (n > MAX_VIDEO) throw new Refused(413, 'Videos from the phone can be at most 1 GB.'); yield d; } }, fs.createWriteStream(part));
    if (!n) throw new Refused(400, 'The video arrived empty.');
    fs.renameSync(part, dest);
  } finally { fs.rmSync(part, { force: true }); }
  return { uploadId: id };
}
// videos sent from the phone that no queued post uses any more
function tidy(queued) {
  let old = []; try { old = fs.readdirSync(docs()); } catch {}
  for (const n of old) { const f = path.join(docs(), n); try { if (Date.now() - fs.statSync(f).mtimeMs > 86400000) fs.unlinkSync(f); } catch {} }
  const used = new Set(queued.map((it) => path.resolve(it.path)));
  let names = []; try { names = fs.readdirSync(uploads()); } catch {}
  for (const n of names) { const f = path.join(uploads(), n); try { if (!used.has(path.resolve(f)) && Date.now() - fs.statSync(f).mtimeMs > 86400000) fs.unlinkSync(f); } catch {} }
}

// a picture or video the model made, shown in the phone's chat; only files in the images folder, by plain name
const MEDIA = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.mp4': 'video/mp4', '.webm': 'video/webm' };
async function sendMedia(res, { file, thumb, upload, song, video, jot }) {
  const sent = upload ? uploaded(upload) : song ? deps.song(String(song)) : video ? await deps.film(String(video)) : jot ? deps.jot(String(jot)) : '', name = path.basename(sent || need(file, 'The file')), type = MEDIA[path.extname(name).toLowerCase()] || (jot ? 'audio/' + ({ '.m4a': 'mp4' }[path.extname(name)] || path.extname(name).slice(1)) : song ? 'audio/mp4' : sent ? 'video/mp4' : '');
  if (!type) throw new Refused(400, 'That is not a picture or video.');
  if (thumb && !sent && deps.thumb) { const b = await deps.thumb(name, thumb === 'kept' ? 480 : 240); if (b) { res.writeHead(200, { ...HEADERS, 'content-type': 'image/jpeg', 'content-length': b.length, 'cache-control': 'private, max-age=3600' }); return res.end(b); } if (type.startsWith('video/')) throw new Refused(404, 'There is no small picture of that video.'); }
  const f = sent || deps.mediaPath(name);
  let st; try { st = fs.statSync(f); } catch {}
  if (!st || !st.isFile()) throw new Refused(404, 'That file is no longer on the PC.');
  if (st.size > 200 * 1024 * 1024) throw new Refused(413, 'That file is too large to show on the phone.');
  res.writeHead(200, { ...HEADERS, 'content-type': type, 'content-length': st.size, 'cache-control': 'private, max-age=3600' });
  fs.createReadStream(f).on('error', () => res.end()).pipe(res);
}

async function handle(req, res) {
  try {
    checkHost(req);
    const url = new URL(req.url, 'http://x');
    if (req.method === 'GET') {
      if (PAGES[url.pathname]) return answer(res, 200, PAGES[url.pathname][1], page(url.pathname));
      if (url.pathname === '/manifest.json') return json(res, 200, { name: 'A. I. Studio', short_name: 'A. I. Studio', start_url: '/', display: 'standalone', shortcuts: [{ name: 'Voice note', short_name: 'Voice note', url: '/#kind=jots', icons: [{ src: '/icon-192.png', sizes: '192x192', type: 'image/png' }] }], background_color: '#000000', theme_color: '#000000', id: '/',
        // Android shows the app in its Share menu. What is shared stays on the phone: the page's own worker takes it (phone/sw.js)
        share_target: { action: '/share', method: 'POST', enctype: 'multipart/form-data', params: { title: 'title', text: 'text', url: 'url', files: [{ name: 'files', accept: ['image/*', 'video/*'] }] } }, icons: [192, 512].map((s) => ({ src: `/icon-${s}.png`, sizes: `${s}x${s}`, type: 'image/png' })) });
      const icon = /^\/icon-(192|512)\.png$/.exec(url.pathname);
      if (icon) return answer(res, 200, 'image/png', deps.icon(Number(icon[1])));
      if (url.pathname === '/api/events') {
        const d = who(req);
        res.writeHead(200, { ...HEADERS, 'content-type': 'text/event-stream' });
        res.write(': hello\n\n');
        const s = { res, device: d.id }, beat = setInterval(() => res.write(': still here\n\n'), 20000);
        streams.add(s);
        res.on('close', () => { clearInterval(beat); streams.delete(s); });
        return;
      }
    } else if (req.method === 'POST') {
      if (url.pathname === '/api/pair') return json(res, 200, pair(await readJson(req)));
      if (url.pathname === '/share') { req.resume(); res.writeHead(303, { ...HEADERS, location: '/#kind=shared&lost=1' }); return res.end(); } // only when the page's worker is not running yet: nothing is kept
      const dev = who(req);
      if (url.pathname === '/api/upload') return json(res, 200, await receiveVideo(req, url));
      if (url.pathname === '/api/uploadSound') return json(res, 200, await receiveVideo(req, url, SOUND));
      if (url.pathname === '/api/sendFile') return json(res, 200, await receiveDoc(req, url));
      if (url.pathname === '/api/media') return await sendMedia(res, await readJson(req));
      const name = url.pathname.replace('/api/', '');
      if (url.pathname.startsWith('/api/') && Object.hasOwn(routes, name)) return json(res, 200, await routes[name](await readJson(req), dev));
    }
    throw new Refused(404, 'Not found.');
  } catch (e) {
    if (res.headersSent) return res.end();
    req.resume();
    json(res, e.status || 400, { error: String(e.message || e) });
  }
}

// ---------------- on / off ----------------
function init(d) { deps = d; push.init(d.userData); }
async function start(port) {
  await stop();
  lastError = ''; made = '';
  const s = http.createServer(handle);
  s.requestTimeout = 30 * 60000; // a long video over a phone connection
  try { await new Promise((res, rej) => { s.once('error', rej); s.listen(port, '127.0.0.1', res); }); server = s; }
  catch (e) { lastError = e.code === 'EADDRINUSE' ? `Port ${port} is already used by another program.` : e.message; }
  if (server) { try { tidy(await deps.call('queue:list')); } catch {} }
  return !!server;
}
async function stop() {
  for (const s of streams) s.res.end();
  streams.clear(); live.clear(); pairing = null;
  if (server) { const s = server; server = null; s.closeAllConnections(); await new Promise((r) => s.close(r)); }
}
const on = () => !!server;

// ---------------- tailscale ----------------
const exe = () => [path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Tailscale', 'tailscale.exe')].find((f) => fs.existsSync(f)) || '';
const run = (args, ms = 8000) => new Promise((resolve) => {
  const fake = process.env.LS_TAILSCALE; // tests: a script standing in for tailscale.exe
  execFile(fake ? process.execPath : exe(), fake ? [fake, ...args] : args, { windowsHide: true, timeout: ms, env: { ...process.env, ...(fake ? { ELECTRON_RUN_AS_NODE: '1' } : {}) } }, (err, out, errOut) => resolve({ ok: !err, out: String(out || ''), all: `${out || ''}\n${errOut || ''}`.trim() }));
});
const parse = (s) => { try { return JSON.parse(s); } catch { return null; } };
// what HTTPS address, if any, Tailscale forwards to our port
async function tailscale(port) {
  if (!process.env.LS_TAILSCALE && !exe()) return { state: 'missing' };
  const st = parse((await run(['status', '--json'])).out);
  if (st?.BackendState !== 'Running') return { state: 'stopped', signedOut: st?.BackendState === 'NeedsLogin' };
  const name = String(st.Self?.DNSName || '').replace(/\.$/, '');
  const web = parse((await run(['serve', 'status', '--json'])).out)?.Web || {};
  const root = web[`${name}:443`]?.Handlers?.['/']?.Proxy || '';
  const ours = root === `http://127.0.0.1:${port}`;
  const exp = Date.parse(st.Self?.KeyExpiry || ''); // Tailscale signs a device out when its key expires; no date (or year 1) means it never does
  const expires = Number.isFinite(exp) && exp > Date.UTC(2000, 0, 1) ? exp : 0;
  return { state: 'ready', url: ours ? 'https://' + name : '', taken: !!root && !ours, expires };
}
async function serve(port) {
  const t = await tailscale(port);
  if (t.state !== 'ready') throw new Error(t.state === 'missing' ? 'Install Tailscale on this PC first.' : 'Open Tailscale and sign in first.');
  if (t.taken) throw new Error('Tailscale is already serving something else on this PC at its HTTPS address, so it was left alone.');
  const r = await run(['serve', '--bg', String(port)], 20000);
  const after = await tailscale(port);
  if (after.url) return after;
  const link = /https:\/\/login\.tailscale\.com\/\S+/.exec(r.all);
  if (link) return { ...after, enable: link[0] };
  throw new Error(clip(r.all || 'Tailscale did not set up the address.', 400));
}
async function unserve(port) { if ((await tailscale(port)).url) await run(['serve', '--https=443', 'off']); }

module.exports = {
  say: ({ msgId, ...m }) => sendNow(m, msgId), // a voice note goes into its chat as if it had been typed on the phone, with the same limits
  init, start, stop, on, event, newCode, revoke, tailscale, serve, unserve,
  alert, wants, isQuiet, devices: () => devices().map(({ hash, push: p, ...d }) => ({ ...d, alerts: !!p })), error: () => lastError,
};
