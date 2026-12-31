// JSON-file persistence. Every chat lives in its own file so chats never share state.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let root = '';
const uid = () => crypto.randomUUID();

const DEFAULTS = {
  host: 'http://127.0.0.1:11434',
  defaultModel: '',
  theme: 'dark',
  accent: '',
  temperature: 0.7,
  numCtx: 8192,
  keepAlive: '10m',
  think: true,
  systemPrompt: '',
  trayMode: true,
  launchAtLogin: false,
  diskMinGb: 5, summaryHour: 8, summaryLast: '', updateAlerted: '', pauseUntil: 0, quietHours: { on: false, from: '23:00', to: '07:00', urgent: true, through: [] }, watchRules: [], mailRules: [], toolResultCap: 12000, gpuGuard: { on: false, maxTemp: 85, resumeTemp: 75, apps: [], maxPauseMin: 120 }, backupWarned: '', backupAuto: true, backupDir: '', backupLast: 0, backupError: '',
  linksInPanel: false, // links in chats open in the browser at the side of the window
  goalOffer: true, goalLineHeld: false, goalAhead: true, goalCheck: true,
  queuePaused: false, tasksPaused: false, // held by hand: nothing is removed, it just does not run
  recentModels: [],
  embedModel: '', ragTopK: 5, ownVoice: null, libraryAuto: true, // new and changed files are read while nobody is at the PC
  voiceEngine: 'windows', micDevice: '', ttsVoice: '', ttsRate: 1, autoRead: false, autoSend: false,
  updateUrl: '', autoUpdate: true,
  colibriEnabled: true, colibriUrl: 'http://127.0.0.1:8000', colibriKey: '', colibriLast: [], colibriModel: '', colibriBest: {},
  memoryEnabled: true,
  remoteEnabled: false, remotePort: 8765, remoteShell: false, remoteAwake: true,
  quickEnabled: true, quickHotkey: 'Control+Shift+Space', screenAsk: true, screenHotkey: 'Super+Shift+Q', digest: [],
  comfyEnabled: true, comfyUrl: 'http://127.0.0.1:8188', comfyDir: '', comfyCheckpoint: '', comfyImagePreset: '', comfyVideoPreset: '', comfyFree: true, comfyKeepMin: 5, startView: 'home', setupDone: false, gpuHandoff: true, colibriIdleMin: 0, comfyVideoLast: [], comfySize: 1024,
  torEnabled: false, torProxy: '127.0.0.1:9150',
  skillsOff: [],
  pluginsOff: [],
  pluginConnectorsOn: {},
  builtin: {
    time: { enabled: true, approval: 'smart' },
    web: { enabled: true, approval: 'smart' },
    browse: { enabled: false, approval: 'smart' },
    files: { enabled: false, approval: 'smart', roots: [] },
    shell: { enabled: false, approval: 'ask' },
    image: { enabled: false, approval: 'smart' },
    agents: { enabled: false, approval: 'smart' },
    video: { enabled: true, approval: 'smart' },
    social: { enabled: false, approval: 'smart' },
    mail: { enabled: false, approval: 'smart' },
    calendar: { enabled: false, approval: 'smart' },
  },
};

let settings = null;
const chatCache = new Map(); // id -> chat object (shared identity with the agent)
let chatIndex = new Map(); // id -> meta
let trashed = new Set(); // ids of chats in Recently deleted

function init(dir) {
  root = dir;
  for (const d of ['chats', 'deleted', 'skills', 'plugins']) fs.mkdirSync(path.join(root, d), { recursive: true });
  settings = null;
  chatCache.clear();
  chatIndex = new Map();
  for (const f of fs.readdirSync(path.join(root, 'chats'))) {
    if (!f.endsWith('.json')) continue;
    const c = readJSON(path.join(root, 'chats', f), null);
    if (c && c.id) chatIndex.set(c.id, meta(c));
  }
  trashed = new Set(fs.readdirSync(path.join(root, 'deleted')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).filter((id) => !chatIndex.has(id)));
  sweepDeleted();
}
const p = (...a) => { if (!root && process.env.LS_TEST) throw new Error('The data folder is not known yet.'); return path.join(root, ...a); }; // asked too early it is the folder the app was started in: a test has to notice
const dataDir = () => root || p('.');

function readJSON(file, def) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return def; }
}
function writeJSON(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

function merge(a, b) {
  const out = { ...a };
  for (const k of Object.keys(b || {})) {
    if (b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) && a[k] && typeof a[k] === 'object' && !Array.isArray(a[k])) out[k] = merge(a[k], b[k]);
    else out[k] = b[k];
  }
  return out;
}
function getSettings() {
  if (!settings) settings = merge(DEFAULTS, readJSON(p('settings.json'), {}));
  return settings;
}
function setSettings(patch) {
  settings = merge(getSettings(), patch);
  writeJSON(p('settings.json'), settings);
  return settings;
}

// ---- chats ----
// one plain line of a reply for the chat lists: no code blocks, bold marks or headings
const oneLine = (t, most = 110) => String(t || '').replace(/```[\s\S]*?(```|$)/g, ' ').replace(/^\s*(#{1,6}|>|[-*])\s+/gm, '').replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ').trim().slice(0, most);
function meta(c) {
  const last = [...(c.messages || [])].reverse().find((m) => m.role === 'assistant' && m.content);
  return {
    id: c.id, title: c.title, model: c.model, ...(c.auto ? { auto: true } : {}), updated: c.updated, created: c.created,
    pinned: !!c.pinned, scheduleId: c.scheduleId || null, ...(c.branchOf ? { branch: true } : {}), ...(c.list ? { list: c.list } : {}), ...(c.project ? { place: c.project } : {}), ...(c.goal ? { goal: require('./goals').brief(c.goal), aim: { ...require('./goals').sum(c.goal), folder: c.project ? path.basename(c.project) : '' } } : {}),
    preview: last ? oneLine(last.content) : '',
    count: (c.messages || []).length,
  };
}
function listChats() {
  return [...chatIndex.values()].sort((a, b) => (b.updated || 0) - (a.updated || 0));
}
function getChat(id) {
  if (chatCache.has(id)) return chatCache.get(id);
  if (!chatIndex.has(id)) return null;
  const c = readJSON(p('chats', id + '.json'), null);
  if (c) chatCache.set(id, c);
  return c;
}
function importChat(c) {
  chatCache.set(c.id, c);
  writeJSON(p('chats', c.id + '.json'), c);
  chatIndex.set(c.id, meta(c));
}
function createChat(init = {}) {
  const now = Date.now();
  const c = {
    id: uid(), title: 'New chat', model: init.model || getSettings().defaultModel || '',
    system: '', messages: [], created: now, updated: now, pinned: false, toolsOff: [], ...init,
  };
  if (c.model === 'auto') { c.auto = true; c.model = ''; } // Auto fills in the model it picks for each message
  chatCache.set(c.id, c);
  saveChat(c);
  return c;
}
function saveChat(c) {
  if (c.temp) return; // a helper's own chat (helpers.js) is gone when its report is there
  // a reply that was still being written when its chat was deleted stays with the deleted chat
  if (trashed.has(c.id)) { const f = trashFile(c.id), was = readJSON(f, null); if (was) writeJSON(f, { ...c, deletedAt: was.deletedAt }); return; }
  c.updated = Date.now();
  writeJSON(p('chats', c.id + '.json'), c);
  chatIndex.set(c.id, meta(c));
}
// ---- deleted chats wait 30 days before they are gone for good ----
const KEEP_DELETED = 30 * 86400000;
const trashFile = (id) => p('deleted', path.basename(String(id)) + '.json');
function deleteChat(id) {
  const c = getChat(id);
  chatCache.delete(id);
  chatIndex.delete(id);
  if (c?.messages?.length) { writeJSON(trashFile(id), { ...c, deletedAt: Date.now() }); trashed.add(id); } // an empty chat has nothing to bring back
  try { fs.unlinkSync(p('chats', id + '.json')); } catch {}
}
function listDeleted() {
  return [...trashed].map((id) => readJSON(trashFile(id), null)).filter((c) => c && c.id)
    .map((c) => ({ ...meta(c), deletedAt: c.deletedAt || 0, goneAt: (c.deletedAt || 0) + KEEP_DELETED })).sort((a, b) => b.deletedAt - a.deletedAt);
}
function putBack(id) {
  const c = trashed.has(id) && readJSON(trashFile(id), null);
  if (!c) return null;
  const { deletedAt, ...out } = c;
  if (chatIndex.has(out.id)) out.id = uid(); // a backup brought it back already: keep both
  importChat(out);
  eraseDeleted(id);
  return out;
}
function eraseDeleted(id) {
  if (!trashed.has(id)) return false;
  fs.rmSync(trashFile(id), { force: true });
  return trashed.delete(id);
}
function sweepDeleted(now = Date.now()) {
  let n = 0;
  for (const id of [...trashed]) { const c = readJSON(trashFile(id), null); if (c && now - (c.deletedAt || 0) > KEEP_DELETED && eraseDeleted(id)) n++; }
  return n;
}

// ---- simple collections ----
const connectors = () => readJSON(p('connectors.json'), []);
const saveConnectors = (a) => writeJSON(p('connectors.json'), a);
const schedules = () => readJSON(p('schedules.json'), []);
const saveSchedules = (a) => writeJSON(p('schedules.json'), a);
const modelCache = () => readJSON(p('model-cache.json'), {});
const saveModelCache = (o) => writeJSON(p('model-cache.json'), o);

module.exports = { oneLine,
  init, uid, dataDir, p, readJSON, writeJSON, getSettings, setSettings,
  listChats, getChat, createChat, importChat, saveChat, deleteChat, listDeleted, putBack, eraseDeleted, sweepDeleted,
  connectors, saveConnectors, schedules, saveSchedules, modelCache, saveModelCache,
};
