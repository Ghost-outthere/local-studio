const { app, session, BrowserWindow, ipcMain, dialog, shell, Tray, Menu, Notification, nativeImage, nativeTheme, net, protocol } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { globalShortcut, powerSaveBlocker } = require('electron');
const { spawn } = require('child_process');
const { Readable } = require('stream');

const store = require('./store');
const ollama = require('./ollama');
const agent = require('./agent'), automodel = require('./automodel'), screenask = require('./screenask');
const tools = require('./tools'), psh = require('./psh');
const mcp = require('./mcp');
const skills = require('./skills');
const plugins = require('./plugins');
const scheduler = require('./scheduler');
const icon = require('./icon');
const rag = require('./rag');
const voice = require('./voice');
const turns = require('./turns');
const updater = require('./updater');
const postqueue = require('./postqueue');
const catalog = require('./catalog');
const backends = require('./backends');
const notes = require('./notes');
const activity = require('./activity');
const summary = require('./summary');
const branch = require('./branch');
const goals = require('./goals'), helpers = require('./helpers'), recipes = require('./recipes');
const besttime = require('./besttime');
const disk = require('./disk');
const comfy = require('./comfy');
const audit = require('./audit');
const undo = require('./undo'), changes = require('./changes');
const jobs = require('./jobs');
const gpu = require('./gpu');
const shellpolicy = require('./shellpolicy');
const presets = require('./presets');
const starterSkills = require('./skill-catalog');
const pluginCatalog = require('./plugin-catalog');
const mcpImport = require('./mcp-import');
const { spawnSync } = require('child_process');
const remote = require('./remote');

app.setName('A. I. Studio');
if (process.env.LS_FAKE_MIC) { app.commandLine.appendSwitch('use-fake-device-for-media-stream'); app.commandLine.appendSwitch('use-fake-ui-for-media-stream'); }
app.setPath('userData', process.env.LS_DATA || path.join(app.getPath('appData'), 'LocalStudio'));
if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }
// how the clip editor's player reads a video: in pieces, so a long recording opens at once
protocol.registerSchemesAsPrivileged([{ scheme: 'aistudio', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true } }]);

let win = null, tray = null, quitting = false;
const runs = new Map(); // chatId -> { ac }
const pending = new Map(); // approval id -> { resolve, chatId, key }
const allowed = new Map(); // chatId -> Set(key) approved "for this chat"
const pulls = new Map(), pullAt = new Map(); // model -> AbortController, and how far it is

// ---- log: errors and notable events, kept in a small file so problems can be looked at later ----
let logFile = '';
function log(level, msg) {
  try {
    logFile ||= path.join(store.dataDir(), 'app.log');
    const line = `${new Date().toISOString()} ${level} ${String(msg).replace(/\r?\n/g, ' ⏎ ').slice(0, 1200)}\n`;
    fs.appendFileSync(logFile, line);
    if (fs.statSync(logFile).size > 400_000) fs.writeFileSync(logFile, fs.readFileSync(logFile, 'utf8').split('\n').slice(-1500).join('\n'));
  } catch {}
}
process.on('uncaughtException', (e) => log('ERROR', 'uncaught: ' + (e?.stack || e)));
process.on('unhandledRejection', (e) => log('ERROR', 'unhandled rejection: ' + (e?.stack || e)));
const replyOn = new Map(); // chatId -> how its reply ended, for the activity diary
const taskChats = new Set(); // chats a scheduled task is writing: the task's own line covers them
function diary(ch, p) {
  if (ch !== 'chat:event' || !p || !p.chatId || taskChats.has(p.chatId)) return;
  if (p.type === 'start') replyOn.set(p.chatId, 'going');
  else if (p.type === 'error' || p.type === 'stopped') { if (replyOn.has(p.chatId)) replyOn.set(p.chatId, p.type); }
  else if (p.type === 'done' && p.goal) replyOn.delete(p.chatId); // a goal has lines of its own
  else if (p.type === 'done' && replyOn.has(p.chatId)) {
    const how = p.paused ? 'paused' : replyOn.get(p.chatId); replyOn.delete(p.chatId);
    const t = (() => { try { return store.getChat(p.chatId)?.title; } catch { return ''; } })() || 'a chat';
    activity.add('reply', how === 'error' ? `Reply failed in “${t}”` : how === 'stopped' ? `Reply stopped in “${t}”` : how === 'paused' ? `Reply paused in “${t}”` : `Reply finished in “${t}”`, p.chatId);
  }
}
const send = (ch, payload) => { if (win && !win.isDestroyed()) win.webContents.send(ch, payload); remote.event(ch, payload); try { diary(ch, payload); } catch {} };
const appIcon = () => nativeImage.createFromBuffer(icon.png(256));

function createWindow() {
  win = new BrowserWindow({
    width: 1320, height: 860, minWidth: 640, minHeight: 420,
    backgroundColor: store.getSettings().theme === 'light' ? '#faf9f5' : '#1f1e1b',
    title: 'A. I. Studio', icon: appIcon(), show: false, autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  // Keep an (auto-hidden) menu: Electron only wires Ctrl+C/V/X/A/Z through menu roles.
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'pasteAndMatchStyle', visible: false }, { role: 'selectAll' }] },
    { label: 'View', submenu: [{ role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
  ]));
  win.setMenuBarVisibility(false);
  win.webContents.on('context-menu', (e, p) => {
    const items = [];
    if (p.misspelledWord) for (const sug of p.dictionarySuggestions.slice(0, 4)) items.push({ label: sug, click: () => win.webContents.replaceMisspelling(sug) });
    if (items.length) items.push({ type: 'separator' });
    if (p.isEditable) items.push({ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' });
    else if (p.selectionText) items.push({ role: 'copy' }, { role: 'selectAll' });
    else items.push({ role: 'selectAll' });
    Menu.buildFromTemplate(items).popup({ window: win });
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('file:')) { e.preventDefault(); if (/^https?:/i.test(url)) shell.openExternal(url); } });
  win.on('hide', () => dock.hush('hidden', true)); win.on('show', () => dock.hush('hidden', false)); win.on('closed', () => dock.quit());
  win.on('close', (e) => {
    if (!quitting && store.getSettings().trayMode && (scheduler.activeCount() > 0 || postqueue.pending() > 0 || remote.on() || goalrun.atWork().length || programs.running().length || goalsAsked() || autogoals.waiting().length)) { e.preventDefault(); win.hide(); }
  });
  if (process.argv.includes('--dev')) win.webContents.openDevTools({ mode: 'detach' });
}

const trayMenu = () => [
  { label: 'Open A. I. Studio', click: showWin },
  ...(store.getSettings().screenAsk === false ? [] : [{ label: 'Ask about your screen', click: () => setTimeout(askScreen, 300) }]), // once the menu is gone
  { label: `${scheduler.activeCount()} active schedule(s)${store.getSettings().tasksPaused ? ' (paused)' : ''}`, enabled: false },
  { label: `${postqueue.pending()} video(s) waiting to post${store.getSettings().queuePaused ? ' (paused)' : ''}`, enabled: false },
  { label: remote.on() ? 'Phone access is on' : 'Phone access is off', enabled: false },
  ...(goalrun.atWork().length ? [{ label: `${goalrun.atWork().length} goal(s) at work`, enabled: false }] : []),
  ...(programs.running().length ? [{ label: `${programs.running().length} program(s) running`, enabled: false }] : []),
  { type: 'separator' },
  { label: 'Quit', click: () => { quitting = true; app.quit(); } },
];
function createTray() {
  tray = new Tray(nativeImage.createFromBuffer(icon.png(32)));
  tray.setToolTip('A. I. Studio');
  tray.on('click', showWin);
  tray.on('right-click', () => tray.popUpContextMenu(Menu.buildFromTemplate(trayMenu())));
}
function showWin() { if (!win || win.isDestroyed()) createWindow(); else { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } }

// ---------- chat runs ----------
// "Auto": choose the model for this message, then answer as usual
const warm = new Set(); // Ollama models that answered since the app was opened: Windows still has them in memory, so they load in seconds
const autoFacts = async () => { const [l, ps, card] = await Promise.all([handlers.get('models:list')(), handlers.get('models:ps')(), gpu.status().catch(() => null)]); return { models: l.models, loaded: ps.map((m) => m.name), warm: [...warm], settings: store.getSettings(), vram: card?.vram?.totalMB ? card.vram.totalMB / 1024 : 8 }; };
async function pickModel(chat, { emit, signal }) {
  const facts = await autoFacts(), notice = (text) => emit({ type: 'notice', text });
  let got = automodel.choose(chat, facts);
  const take = () => { chat.model = got.name; if (goals.active(chat)) chat.goal.model = got.name; chat.autoKind = got.kind; chat.autoWhy = got.why; emit({ type: 'auto', model: got.name, why: got.why }); notice(`Auto chose ${got.display}: ${got.why}.`); };
  take();
  const seat = backends.owns(got.name) && ollama.seat(got.name, { label: chat.title });
  if (seat) try { await gpu.ready(seat, { signal, notice, status: (text) => emit({ type: 'status', text }) }); }
  catch (e) {
    if (signal.aborted) return;
    const skip = facts.models.filter((m) => backends.owns(m.name)).map((m) => m.name); // the engine itself did not start, so none of its models will do
    try { got = automodel.choose(chat, { ...facts, skip }); } catch { throw e; }
    notice(`Colibri did not start (${String(e.message || e).slice(0, 160)}), so another model answers.`); take();
  } finally { seat.end(); }
}
async function runAgent(o) {
  const { chat, signal, emit } = o;
  const run = async (x) => { await agent.run(x); const m = chat.messages.at(-1); if (m?.role === 'assistant' && m.model && !backends.owns(m.model)) warm.add(m.model); };
  if (!chat.auto) return run(o);
  emit({ type: 'start', model: '' });
  try { await pickModel(chat, { emit, signal }); } catch (e) {
    const msg = String(e.message || e);
    if (signal.aborted) emit({ type: 'stopped' }); else { chat.messages.push({ id: store.uid(), role: 'error', content: msg, ts: Date.now() }); store.saveChat(chat); emit({ type: 'error', message: msg }); }
    return emit({ type: 'done' });
  }
  return run({ ...o, started: true });
}
function startRun(chat, without) {
  const ac = new AbortController(), goal = goals.active(chat);
  runs.set(chat.id, { ac });
  send('chats:changed'); if (goal) keepAwake();
  runAgent({
    chat, signal: ac.signal, without, jobWaits: () => jobs.waitsFor(chat.id),
    emit: (e) => { if (e.type === 'error') log('ERROR', `chat "${chat.title}" (${chat.model}): ${e.message}`); send('chat:event', { chatId: chat.id, ...e }); },
    approve: (req) => askApproval(chat, req, ac.signal),
  }).finally(() => {
    runs.delete(chat.id);
    for (const [id, p] of pending) if (p.chatId === chat.id) { p.resolve('deny'); pending.delete(id); send('tool:done', { id }); }
    send('chats:changed');
    try { jobs.turnEnded(chat.id); } catch {}   // background GPU jobs this reply asked for can start now
    if (goal) goalrun.after(chat);
  });
}
// a goal goes on past a single reply, see goalrun.js
const goalrun = require('./goalrun')({
  runs, log, send: (ch, p) => send(ch, p), startRun, over: (chat) => autogoals.over(chat),
  // the window as the model is loaded: with another one Ollama would load it anew
  room: (chat) => async (name) => { const at = ((await ollama.ps().catch(() => null))?.models || []).find((m) => m.name === name || m.name === name + ':latest')?.context_length || 0; return at >= 8192 ? at : chat?.numCtx || store.getSettings().numCtx || 8192; },
  rested: () => autogoals.rest(), goesOn: () => autogoals.hold(false), keepAwake: () => keepAwake(), useModel: (c, m) => useModel(c, m), preset: (c) => applyPresetIfNew(c),
  tell: (chat, title, body, urgent) => {
    const data = { chatId: chat.id, urgent }; if (quietHeld('tasks', title, body, data)) return;
    remote.alert('tasks', title, body, data);
    if (Notification.isSupported() && (!win || !win.isVisible() || !win.isFocused())) { try { const n = new Notification({ title, body: chat.title, icon: appIcon() }); n.on('click', () => { showWin(); send('navigate', { chat: chat.id }); }); n.show(); } catch {} }
  },
});

// programs that keep running beside a chat, see programs.js
const programs = require('./programs');
programs.init({ log, tell: (chatId) => send('program:changed', { chatId }) });

function askApproval(chat, req, signal) {
  if (!req.each && allowed.get(chat.id)?.has(req.key) && !safemode.active()) return Promise.resolve('allow');
  const id = store.uid();
  return new Promise((resolve) => {
    pending.set(id, { resolve, chatId: chat.id, key: req.key, req: { id, chatId: chat.id, ...req } });
    signal.addEventListener('abort', () => { pending.delete(id); send('tool:done', { id }); resolve('deny'); }, { once: true });
    send('tool:request', { id, chatId: chat.id, ...req });
    if (win && !win.isVisible()) win.show();
  });
}

async function runScheduled(s, { manual, without } = {}) {
  if (s.goal) { // it works in the background from here on, see autogoals.js
    const r = await autogoals.add({ from: 'schedule', of: s.id, name: s.name, text: s.prompt, model: s.model, ...s.goal, manual, without }); if (r.error) taskOver(s.name, '', r.error);
    return { chatId: r.chatId, error: r.error, goal: r.error ? 'failed' : r.waiting ? 'queued' : 'working' };
  }
  const when = new Date().toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const chat = store.createChat({ model: s.model, title: `${s.name} · ${when}`, scheduleId: s.id, system: s.system || '', library: s.library || [] });
  chat.messages.push({ id: store.uid(), role: 'user', content: s.prompt, ts: Date.now() });
  store.saveChat(chat);
  send('chats:changed');
  const ac = new AbortController();
  runs.set(chat.id, { ac });
  taskChats.add(chat.id);
  let error;
  await runAgent({
    chat, signal: ac.signal, unattended: true, allowActions: !!s.allowActions, useTools: !!s.useTools,
    emit: (e) => { if (e.type === 'error') error = e.message; else if (e.type === 'done' && e.paused) error = `Paused after ${e.paused.steps} steps, before it was finished. Open its chat and press Continue.`; send('chat:event', { chatId: chat.id, ...e }); },
    approve: async () => 'deny',
  });
  runs.delete(chat.id);
  taskChats.delete(chat.id);
  send('chats:changed');
  try {
    const last = [...chat.messages].reverse().find((m) => m.role === 'assistant' && m.content);
    const st = store.getSettings();
    store.setSettings({ digest: [{ id: store.uid(), name: s.name, chatId: chat.id, ts: Date.now(), error: error || '', snippet: store.oneLine(last?.content, 300), seen: false }, ...(st.digest || [])].slice(0, 60) });
    if (error) log('ERROR', `schedule "${s.name}": ${error}`);
    send('schedules:changed');
    activity.add('task', error ? `Task “${s.name}” failed` : `Task “${s.name}” finished`, chat.id);
    remote.alert('tasks', error ? `${s.name} failed` : s.name, error ? 'It did not finish. Open the task to see why.' : 'Finished.', { chatId: chat.id, failed: !!error });
    if (Notification.isSupported() && !quietHeld('tasks', error ? `${s.name} failed` : s.name, error ? 'It did not finish.' : 'Finished.', { failed: !!error })) {
      const n = new Notification({ title: error ? `${s.name} failed` : s.name, body: error || store.oneLine(last?.content || 'Finished', 160), icon: appIcon() });
      n.on('click', () => { showWin(); send('navigate', { chat: chat.id }); });
      n.show();
    }
  } catch {}
  return { chatId: chat.id, error };
}

// ---- goals that start by themselves ----
let goalsUp = false;
const autogoals = require('./autogoals');
// a line in “Recent results”; the same chat has only one
function taskOver(name, chatId, error, snippet = '') {
  const st = store.getSettings(); store.setSettings({ digest: [{ id: store.uid(), name, chatId, ts: Date.now(), error: error || '', snippet: store.oneLine(snippet, 300), seen: false }, ...(st.digest || []).filter((x) => (chatId ? x.chatId !== chatId : x.chatId || x.name !== name || x.error !== error))].slice(0, 60) });
  send('schedules:changed');
}
autogoals.init({
  log, start: (o) => goalrun.calls['goal:start'](o), ready: () => !store.getSettings().tasksPaused && !safemode.active() && !goaltest.busy(), free: () => !safemode.active() && !goaltest.busy(), changed: () => send('goals:changed'), asks: (id) => [...pending.values()].some((p) => p.chatId === id),
  over: (job, { chatId, state, why, error }) => {
    if (job.from === 'list') return goallist.over(job, { chatId, state, why, error });
    if (job.from === 'schedule') scheduler.note(job.of, { chatId, state, error });
    if (job.from === 'line') { if (error && !chatId) { activity.add('task', `“${job.name}” could not start: ${error}`); tellPc(`${job.name} could not start`, error, 'goals'); remote.alert('tasks', 'A goal in your line could not start', 'Open the app to see why.', { failed: true }); } else if (state === 'working') activity.add('task', `The next goal in your line started: “${job.name}”`, chatId); return; } // how it ended is told like that of any goal
    if (error && !chatId) { taskOver(job.name, '', error); activity.add('task', `“${job.name}” could not start: ${error}`); tellPc(`${job.name} could not start`, error, 'schedules'); remote.alert('tasks', `${job.name} could not start`, 'Open the app to see why.', { failed: true }); return; }
    const name = job.file ? `${job.name} · ${path.basename(job.file)}` : job.name; // several files of one folder can be told apart
    if (state === 'working') { activity.add('task', `Goal “${name}” started by itself`, chatId); send('schedules:changed'); return; }
    const chat = store.getChat(chatId), last = chat?.messages.findLast((m) => m.role === 'assistant' && m.content);
    if (chat && state !== 'stopped') taskOver(name, chatId, state === 'paused' ? error || 'It is paused. Open it to see why.' : '', why === 'ask' ? `Asks you: ${chat.goal.ask}` : last?.content);
  },
});

// ---- one job for a whole list ----
const goallist = require('./goallist');
goallist.init({
  log, add: (job) => autogoals.add(job), forget: (id) => autogoals.forget(id), waits: (id) => autogoals.waiting().some((j) => j.of === id), changed: () => send('goals:changed'), drop: (id) => handlers.get('chats:delete')({ id }),
  pause: (chatId) => goalrun.calls['goal:pause']({ chatId }), resume: (chatId, without) => goalrun.calls['goal:resume']({ chatId, without }), stop: (chatId) => goalrun.calls['goal:stop']({ chatId }),
  tell: (l, word, more, failed) => { activity.add('task', `${word}: “${l.name}”. ${more}`); tellPc(word, `“${l.name}”: ${more}`, 'goals'); remote.alert('tasks', word, more, failed ? { failed: true } : {}); if (l.state === 'done') taskOver(l.name, '', '', `${more} The table is in ${path.basename(l.folder)}.`); },
});

// ---- which model is good at goals ----
const goaltest = require('./goaltest');
goaltest.init({
  log, run: (o) => runAgent(o), models: async () => (await handlers.get('models:list')()).models, loaded: async () => (await handlers.get('models:ps')()).map((m) => m.name), unload: async (name) => { if (!backends.owns(name)) await handlers.get('models:unload')({ name }); }, // Colibri makes room by itself when an Ollama model needs it (turns.js)
  changed: () => { send('goaltest:event', goaltest.state()); keepAwake(); },
  over: (s) => { if (s.stopped) return; const n = s.models.length; activity.add('task', `Goal test finished for ${n} model${n === 1 ? '' : 's'}`); tellPc('The goal test is finished', 'See which of your models does best.', 'models'); remote.alert('tasks', 'The goal test is finished', 'See the result on your PC, under Models.'); autogoals.next().catch(() => {}); },
});

// ---------- IPC ----------
const handlers = new Map(); // also what phone access calls, through its own short list
const handle = (name, fn) => { handlers.set(name, fn); ipcMain.handle(name, async (_e, arg) => fn(arg || {})); };

handle('app:info', () => ({ version: app.getVersion(), dataDir: store.dataDir(), host: ollama.getHost(), platform: process.platform }));
handle('auto:preview', async () => automodel.preview(await autoFacts()));
handle('memory:list', () => notes.memory.list());
handle('memory:add', ({ text }) => notes.memory.add(text));
handle('memory:update', ({ id, text }) => notes.memory.update(id, text));
handle('memory:remove', ({ id }) => notes.memory.remove(id));
handle('prompts:list', () => notes.prompts.list());
handle('prompts:save', (p) => notes.prompts.save(p));
handle('prompts:remove', ({ id }) => notes.prompts.remove(id));
handle('chats:searchText', ({ q }) => notes.search(q));
// ---- side-by-side comparison: one prompt, several models, no tools ----
const compareRuns = new Map();
handle('compare:run', ({ runId, prompt, models }) => {
  const ac = new AbortController();
  compareRuns.set(runId, ac);
  const settings = store.getSettings();
  const answer = async ({ model, i, first }) => {
    const notice = (text) => send('compare:event', { runId, i, type: 'notice', text });
    const seat = ollama.seat(model); let t0 = Date.now(), tFirst = 0, loadMs = 0, final = null, content = ''; // loading is told apart, or a fast model that had to load looks slow
    try {
      if (ac.signal.aborted) throw new Error('Stopped');
      send('compare:event', { runId, i, type: 'turn' });
      if (backends.owns(model)) { await gpu.waitIdle({ signal: ac.signal, notice }); await seat.wait({ signal: ac.signal, notice, status: (t) => t && notice(t) }); t0 = Date.now(); await backends.ensureRunning(notice, ac.signal); loadMs = Date.now() - t0; }
      else if (first) { await gpu.clearColibri({ signal: ac.signal, notice, usedByChat: colibriInUse }); t0 = Date.now(); }
      const info = await ollama.modelInfo(model);
      const body = { model, messages: [...(settings.systemPrompt ? [{ role: 'system', content: settings.systemPrompt }] : []), { role: 'user', content: prompt }], options: { temperature: settings.temperature, num_ctx: backends.owns(model) ? undefined : Math.min(settings.numCtx || 8192, info?.ctx || 1e9) }, keep_alive: settings.keepAlive || '10m' };
      for await (const part of ollama.chat(body, ac.signal, { seat })) {
        const m = part.message || {};
        if (part.notice || part.status) notice(part.notice || part.status);
        if (part.waited) t0 = Date.now();
        if (!tFirst && (m.content || m.thinking)) tFirst = Date.now();
        if (m.thinking) send('compare:event', { runId, i, type: 'thinking', text: m.thinking });
        if (m.content) { content += m.content; send('compare:event', { runId, i, type: 'delta', text: m.content }); }
        if (part.done) final = part;
      }
      const genMs = (final?.eval_duration || 0) / 1e6; loadMs += Math.round((final?.load_duration || 0) / 1e6);
      send('compare:event', { runId, i, type: 'done', content, stats: { tokens: final?.eval_count || 0, tps: genMs > 0 && final.eval_count > 1 ? +(final.eval_count / (genMs / 1000)).toFixed(1) : 0, loadMs, firstMs: tFirst ? Math.max(0, tFirst - t0 - loadMs) : 0, totalMs: Date.now() - t0 } });
    } catch (e) {
      send('compare:event', { runId, i, type: ac.signal.aborted ? 'stopped' : 'error', text: String(e.message || e) });
    } finally { seat.rest(); }
  };
  // Two models on one graphics card slow each other down, and then their speeds mean nothing: they take turns.
  // A Colibri that is already loaded goes first, otherwise last. Cloud models do not use the card.
  (async () => {
    const all = await Promise.all(models.map(async (model, i) => ({ model, i, colibri: backends.owns(model), cloud: !backends.owns(model) && !!(await ollama.modelInfo(model).catch(() => null))?.cloud })));
    const coli = all.filter((x) => x.colibri), local = all.filter((x) => !x.colibri && !x.cloud);
    if (local[0]) local[0].first = true;
    const up = coli.length && local.length && (backends.isLoading() || (await backends.status({ quick: true }).catch(() => ({}))).running);
    const turns = up ? [...coli, ...local] : [...local, ...coli];
    await Promise.all([(async () => { for (const x of turns) await answer(x); })(), ...all.filter((x) => x.cloud).map(answer)]);
  })().catch((e) => log('ERROR', 'compare: ' + (e.stack || e))).finally(() => compareRuns.delete(runId));
  return true;
});
handle('compare:stop', ({ runId }) => compareRuns.get(runId)?.abort());
handle('chats:fromCompare', ({ model, prompt, answer }) => {
  const now = Date.now();
  const c = store.createChat({ model, title: prompt.replace(/\s+/g, ' ').slice(0, 50) || 'Comparison', messages: [{ id: store.uid(), role: 'user', content: prompt, ts: now }, { id: store.uid(), role: 'assistant', content: answer, model, ts: now }] });
  send('chats:changed');
  return c;
});
handle('stats:usage', () => {
  const per = new Map(), days = new Map();
  let replies = 0, tokens = 0;
  for (const meta of store.listChats()) {
    const c = store.getChat(meta.id);
    if (!c) continue;
    for (const m of c.messages) {
      if (m.role !== 'assistant' || !m.stats) continue;
      const name = m.model || c.model || 'unknown';
      const e = per.get(name) || { model: name, replies: 0, tokens: 0, tpsSum: 0, tpsN: 0, genMs: 0, last: 0 };
      e.replies++; e.tokens += m.stats.tokens || 0; e.genMs += m.stats.totalMs || 0; e.last = Math.max(e.last, m.ts || 0);
      if (m.stats.tps > 0 && m.stats.tokens / m.stats.tps > 0.05) { e.tpsSum += m.stats.tps; e.tpsN++; } // older versions noted up to 360,000 tokens a second for a tool request, which comes in one piece
      per.set(name, e);
      replies++; tokens += m.stats.tokens || 0;
      const d = new Date(m.ts || 0); const key = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
      days.set(key, (days.get(key) || 0) + 1);
    }
  }
  const out = [];
  for (let i = 13; i >= 0; i--) { const d = new Date(Date.now() - i * 86400000); const key = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); out.push({ day: key, n: days.get(key) || 0 }); }
  return { replies, tokens, chats: store.listChats().length, models: [...per.values()].map((e) => ({ model: e.model, replies: e.replies, tokens: e.tokens, tps: e.tpsN ? +(e.tpsSum / e.tpsN).toFixed(1) : 0, last: e.last })).sort((a, b) => b.replies - a.replies), days: out };
});
// ---- backup & restore (chats, memory, prompts, connectors, schedules, skills, optionally settings) ----
// Everything a backup holds. Keys and tokens are left out unless asked for, so a file in a folder is safe to keep around.
// quiet hours: a desktop pop-up or phone alert held back is kept for the morning report
function quietHeld(kind, title, body, data = {}) {
  const q = store.getSettings().quietHours;
  if (require('./quiet').decide(q, kind, data) !== 'hold') return false;
  require('./quiet').hold(kind, title, body);
  return true;
}
function buildBackup(keys) {
  const skillDirs = [];
  const sroot = store.p('skills');
  if (fs.existsSync(sroot)) for (const e of fs.readdirSync(sroot, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const files = {};
    for (const f of fs.readdirSync(path.join(sroot, e.name))) { const fp = path.join(sroot, e.name, f); try { if (fs.statSync(fp).isFile() && fs.statSync(fp).size < 400000) files[f] = fs.readFileSync(fp, 'utf8'); } catch {} }
    skillDirs.push({ dir: e.name, files });
  }
  const chats = store.listChats().map((m) => store.getChat(m.id)).filter(Boolean);
  const blank = (o) => Object.fromEntries(Object.keys(o || {}).map((k) => [k, '']));
  const connectors = store.connectors().map((c) => keys ? c : { ...c, env: blank(c.env), headers: blank(c.headers) });
  const settings = { ...store.getSettings() };
  if (!keys) settings.colibriKey = '';
  return { app: 'local-studio', version: 1, created: new Date().toISOString(), keysIncluded: !!keys, settings, chats, connectors, schedules: store.schedules(), memory: notes.memory.list(), jots: jots.pack(), prompts: notes.prompts.list(), helpers: helpers.list(), recipes: recipes.list(), routines: require('./routines').pack(), skills: skillDirs, characters: characters.pack() };
}
handle('backup:export', async () => {
  const r = await dialog.showSaveDialog(win, { defaultPath: `local-studio-backup-${new Date().toISOString().slice(0, 10)}.json`, filters: [{ name: 'A. I. Studio backup', extensions: ['json'] }] });
  if (r.canceled || !r.filePath) return null;
  const bundle = buildBackup(true);
  fs.writeFileSync(r.filePath, JSON.stringify(bundle));
  return { file: r.filePath, chats: bundle.chats.length, skills: bundle.skills.length, connectors: bundle.connectors.length };
});
// ---- automatic backups: one file a day in a folder, the newest 7 kept, no keys inside ----
// a copy that runs with its own data folder (a test) keeps its backups there too, never among the real ones
const backupDir = () => String(store.getSettings().backupDir || '').trim() || path.join(process.env.LS_DATA ? app.getPath('userData') : app.getPath('documents'), 'Local Studio backups');
const BACKUP_KEEP = 7;
function backupFiles() {
  try { return fs.readdirSync(backupDir()).filter((f) => /^local-studio-auto-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort(); } catch { return []; }
}
function backupNow() {
  const day = new Date(); const stamp = day.getFullYear() + '-' + String(day.getMonth() + 1).padStart(2, '0') + '-' + String(day.getDate()).padStart(2, '0');
  const dir = backupDir();
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `local-studio-auto-${stamp}.json`), tmp = file + '.tmp';
  const bundle = buildBackup(false);
  fs.writeFileSync(tmp, JSON.stringify(bundle)); fs.renameSync(tmp, file);
  const all = backupFiles();
  for (const f of all.slice(0, Math.max(0, all.length - BACKUP_KEEP))) { try { fs.unlinkSync(path.join(dir, f)); } catch {} }
  store.setSettings({ backupLast: Date.now(), backupError: '' });
  activity.add('backup', `Backup saved (${bundle.chats.length} chats)`);
  log('INFO', `backup: saved ${bundle.chats.length} chats to ${file}`);
  return { file, chats: bundle.chats.length, kept: backupFiles().length };
}
// is the automatic backup keeping up? 'ok', 'old' (nothing new for over 3 days), 'failed', or 'off'
function backupHealth(now = Date.now()) {
  const s = store.getSettings(), last = Number(s.backupLast) || 0;
  if (s.backupAuto === false) return { state: 'off', last };
  if (s.backupError) return { state: 'failed', last };
  if (!last || now - last > 3 * 86400000) return { state: 'old', last, days: last ? Math.floor((now - last) / 86400000) : null };
  return { state: 'ok', last };
}
handle('backup:health', () => backupHealth());
// tell the phone once a day while it is not
function backupWatch(now = Date.now()) {
  const h = backupHealth(now);
  if (h.state !== 'failed' && h.state !== 'old') return false;
  const day = new Date(now).toDateString() + h.state;
  if (store.getSettings().backupWarned === day) return false;
  store.setSettings({ backupWarned: day });
  const text = h.state === 'failed' ? 'The last automatic backup failed' : 'No automatic backup for ' + (h.days == null ? 'a while' : h.days + ' days');
  activity.add('backup', text);
  remote.alert('backup', 'Backup problem', text + '. Open A. I. Studio on your PC and look at Settings → Backup.', { urgent: true });
  return true;
}
function backupCheck() {
  const s = store.getSettings();
  if (s.backupAuto === false) return;
  if (Date.now() - (Number(s.backupLast) || 0) < 20 * 3600000) return;
  try { backupNow(); } catch (e) { store.setSettings({ backupError: String(e.message || e).slice(0, 200) }); log('ERROR', 'backup failed: ' + (e.message || e)); }
}
// free disk space, on every drive A. I. Studio writes to or reads a queued video from
const diskWarned = new Map();
function diskState() {
  const min = Math.max(1, Number(store.getSettings().diskMinGb) || 5);
  const paths = [app.getPath('userData'), backupDir()];
  for (const it of postqueue.list()) if (it.targets.some((t) => t.status === 'waiting' || t.status === 'posting')) paths.push(it.path);
  const drives = disk.check(paths, min * disk.GB).map((d) => ({ drive: d.drive, freeGb: disk.gb(d.free), totalGb: disk.gb(d.total), low: d.low }));
  return { minGb: min, drives, low: drives.some((d) => d.low) };
}
function diskCheck(now = Date.now()) {
  const st = diskState();
  for (const d of st.drives) {
    if (!d.low) { diskWarned.delete(d.drive); continue; }
    if (now - (diskWarned.get(d.drive) || 0) < 24 * 3600000) continue; // say it once a day, not every ten minutes
    diskWarned.set(d.drive, now);
    const text = `${d.drive} has ${d.freeGb} GB free`;
    log('WARN', `low disk space: ${text}`);
    activity.add('disk', 'Low disk space: ' + text);
    remote.alert('disk', 'Low disk space', text + '. Uploads and backups may fail.', { urgent: true });
    if (Notification.isSupported() && !process.env.LS_TEST) { try { new Notification({ title: 'Low disk space', body: text + '. Uploads and backups may fail.', icon: appIcon() }).show(); } catch {} }
  }
  return st;
}
handle('disk:state', () => diskState());
handle('disk:room', () => (disk.space(app.getPath('userData')) || { free: Infinity }).free);
handle('disk:use', async () => {
  const ud = app.getPath('userData');
  const dirs = [['Videos sent from your phone', path.join(ud, 'phone-uploads')], ['Chats', store.p('chats')], ['Backups', backupDir()]];
  const items = [];
  for (const [name, dir] of dirs) { const r = await disk.sizeOf(dir); items.push({ name, path: dir, bytes: r.bytes, partial: r.partial }); }
  const q = new Map();
  for (const it of postqueue.list()) if (it.targets.some((t) => t.status === 'waiting' || t.status === 'posting')) q.set(path.dirname(it.path), (q.get(path.dirname(it.path)) || 0) + (Number(it.size) || 0));
  return { items, queued: [...q].map(([dir, bytes]) => ({ path: dir, bytes })).sort((a, b) => b.bytes - a.bytes) };
});
// Tailscale sign-in: when it ends, the phone silently loses this PC
const TS_WARN_DAYS = 7, tsSeen = new Map();
let tsCache = { at: 0, v: null };
async function tsState(fresh) {
  if (!fresh && tsCache.v && Date.now() - tsCache.at < 60000) return tsCache.v;
  const t = await remote.tailscale(phonePort()).catch(() => null);
  tsCache = { at: Date.now(), v: t ? { state: t.state, signedOut: !!t.signedOut, expires: t.expires || 0 } : null };
  return tsCache.v;
}
const tsDays = (v, now = Date.now()) => (v && v.expires ? Math.ceil((v.expires - now) / 86400000) : null);
// what the daily summary says: only when the sign-in is about to end, or already has
function tsTrouble(now = Date.now()) {
  const v = tsCache.v;
  if (!v || !remote.on()) return null;
  if (v.signedOut || (v.expires && v.expires <= now)) return { out: true };
  const d = tsDays(v, now);
  return d != null && d <= TS_WARN_DAYS ? { days: d } : null;
}
async function tsCheck(now = Date.now()) {
  if (!remote.on()) return null;
  const v = await tsState(true);
  const bad = tsTrouble(now);
  if (!bad) { tsSeen.clear(); return v; }
  const kind = bad.out ? 'out' : 'soon';
  if (now - (tsSeen.get(kind) || 0) < 24 * 3600000) return v; // once a day
  tsSeen.set(kind, now);
  const title = bad.out ? 'Tailscale signed out' : 'Tailscale sign-in ends soon';
  const text = bad.out ? 'Your phone cannot reach this PC until you sign in to Tailscale again.' : `In ${bad.days} day${bad.days === 1 ? '' : 's'} your phone loses this PC unless you sign in to Tailscale again.`;
  log('WARN', `${title}: ${text}`);
  activity.add('tailscale', `${title}: ${text}`);
  remote.alert('tailscale', title, text);
  if (Notification.isSupported() && !process.env.LS_TEST) { try { new Notification({ title, body: text, icon: appIcon() }).show(); } catch {} }
  return v;
}
handle('ts:state', async () => { const v = await tsState(); return v && { ...v, days: tsDays(v) }; });
// a new version has been downloaded: tell the phone once per version
function updateReady(s) {
  const v = String(s.version || '');
  if (!v || store.getSettings().updateAlerted === v) return;
  store.setSettings({ updateAlerted: v });
  activity.add('updates', `Update ${v} is ready to install`);
  log('INFO', `update ${v} is ready`);
  remote.alert('updates', 'Update ready', `Version ${v} is ready. Open A. I. Studio on your phone and choose Check for updates.`);
}
// the morning summary
function buildSummary() {
  const s = store.getSettings();
  const au = audit.stats(), jl = jobs.list().filter((j) => (j.ended || 0) > Date.now() - 86400000);
  return summary.build({ ai: { total: au.total, flagged: au.flagged, jobsDone: jl.filter((j) => j.status === 'done').length, jobsFailed: jl.filter((j) => j.status === 'failed').length }, queue: postqueue.list(), activity: activity.list(300), backup: { auto: s.backupAuto !== false, last: Number(s.backupLast) || 0, error: s.backupError || '' }, paused: { queue: !!s.queuePaused, tasks: !!s.tasksPaused }, disk: diskState(), tailscale: tsTrouble() });
}
function summaryCheck(now = new Date()) {
  const s = store.getSettings(), key = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  if (s.summaryLast === key) return false; // already sent today
  const due = new Date(now); due.setHours(Number.isFinite(Number(s.summaryHour)) ? Number(s.summaryHour) : 8, 0, 0, 0);
  if (now < due) return false;
  if (now - due > 12 * 3600000) { store.setSettings({ summaryLast: key }); return false; } // the PC was off in the morning: a morning summary at night is no use
  if (!remote.wants('summary')) return false; // no phone has asked for it, so today is not used up
  const r = buildSummary();
  remote.alert('summary', r.title, r.body, {});
  store.setSettings({ summaryLast: key });
  activity.add('summary', 'Daily summary sent: ' + r.body);
  return true;
}
handle('summary:get', () => buildSummary());
handle('activity:list', ({ limit, q } = {}) => activity.list(limit, q));
handle('activity:add', ({ kind, text, chatId }) => activity.add(kind, text, chatId));
handle('backup:state', () => { const s = store.getSettings(); return { auto: s.backupAuto !== false, dir: backupDir(), last: Number(s.backupLast) || 0, error: s.backupError || '', count: backupFiles().length, keep: BACKUP_KEEP }; });
handle('backup:now', async () => { try { return backupNow(); } catch (e) { store.setSettings({ backupError: String(e.message || e).slice(0, 200) }); log('ERROR', 'backup failed: ' + (e.message || e)); throw e; } });
handle('backup:folder', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Choose where backups are kept', properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths.length) return null;
  store.setSettings({ backupDir: r.filePaths[0] }); return r.filePaths[0];
});
handle('backup:open', async () => { fs.mkdirSync(backupDir(), { recursive: true }); return shell.openPath(backupDir()); });
handle('backup:import', async ({ withSettings }) => {
  const r = await dialog.showOpenDialog(win, { title: 'Choose an A. I. Studio backup', properties: ['openFile'], filters: [{ name: 'A. I. Studio backup', extensions: ['json'] }] });
  if (r.canceled || !r.filePaths.length) return null;
  let b; try { b = JSON.parse(fs.readFileSync(r.filePaths[0], 'utf8')); } catch { throw new Error('That file is not a valid backup.'); }
  if (b.app !== 'local-studio' || !Array.isArray(b.chats)) throw new Error('That file is not an A. I. Studio backup.');
  const out = { chats: 0, connectors: 0, schedules: 0, memory: 0, prompts: 0, skills: 0, characters: characters.unpack(b.characters), settings: false };
  const have = new Set(store.listChats().map((c) => c.id));
  for (const c of b.chats) { if (c && c.id && !have.has(c.id)) { store.importChat(c); out.chats++; } }
  const cons = store.connectors(); const cids = new Set(cons.map((c) => c.id));
  for (const c of b.connectors || []) if (c && c.id && !cids.has(c.id)) { cons.push(c); out.connectors++; }
  if (out.connectors) store.saveConnectors(cons);
  const sch = store.schedules(); const sids = new Set(sch.map((c) => c.id));
  for (const c of b.schedules || []) if (c && c.id && !sids.has(c.id)) { sch.push(c); out.schedules++; }
  if (out.schedules) { store.saveSchedules(sch); scheduler.reload && scheduler.reload(); }
  const mem = new Set(notes.memory.list().map((m) => m.text));
  for (const m of (b.memory || []).slice().reverse()) if (m && m.text && !mem.has(m.text)) { notes.memory.add(m.text); out.memory++; }
  const pt = new Set(notes.prompts.list().map((p) => p.title + '\n' + p.text));
  for (const p of (b.prompts || []).slice().reverse()) if (p && p.title && p.text && !pt.has(p.title + '\n' + p.text)) { notes.prompts.save({ title: p.title, text: p.text }); out.prompts++; }
  { const names = new Set(helpers.list().map((x) => x.name.toLowerCase())); for (const x of Array.isArray(b.helpers) ? b.helpers : []) if (x?.name && !names.has(String(x.name).toLowerCase())) try { helpers.save({ ...x, id: undefined }); } catch {} }
  { const names = new Set(recipes.list().map((x) => x.name.toLowerCase())); for (const x of Array.isArray(b.recipes) ? b.recipes : []) if (x?.name && !names.has(String(x.name).toLowerCase())) try { recipes.save({ ...x, id: undefined }); } catch {} }
  require('./routines').unpack(b.routines); jots.unpack(b.jots);
  for (const sk of b.skills || []) {
    const name = path.basename(String(sk.dir || ''));
    if (!name || name.startsWith('.')) continue;
    const dst = path.join(store.p('skills'), name);
    if (fs.existsSync(dst)) continue;
    fs.mkdirSync(dst, { recursive: true });
    for (const [f, text] of Object.entries(sk.files || {})) fs.writeFileSync(path.join(dst, path.basename(f)), String(text));
    out.skills++;
  }
  if (withSettings && b.settings) { store.setSettings(b.settings); out.settings = true; if (b.settings.host) ollama.setHost(b.settings.host); }
  send('chats:changed');
  return out;
});
// ---- restore one chat from a backup ----
let pickedBackup = '', backupRead = { key: '', b: null };
function readBackup(token) {
  let file;
  if (token === '::picked') file = pickedBackup;
  else { if (!/^local-studio-auto-\d{4}-\d{2}-\d{2}\.json$/.test(String(token))) throw new Error('Choose one of the backups in the list.'); file = path.join(backupDir(), token); }
  let st; try { st = fs.statSync(file); } catch { throw new Error('That backup file is no longer there.'); }
  const key = file + '|' + st.mtimeMs + '|' + st.size;
  if (backupRead.key === key) return backupRead.b;
  let b; try { b = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw new Error('That file is not a valid backup.'); }
  if (b.app !== 'local-studio' || !Array.isArray(b.chats)) throw new Error('That file is not an A. I. Studio backup.');
  backupRead = { key, b };
  return b;
}
handle('backup:files', () => backupFiles().reverse().map((f) => { let size = 0; try { size = fs.statSync(path.join(backupDir(), f)).size; } catch {} return { file: f, day: f.slice(18, 28), size }; }));
handle('backup:pick', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Choose an A. I. Studio backup', properties: ['openFile'], filters: [{ name: 'A. I. Studio backup', extensions: ['json'] }] });
  if (r.canceled || !r.filePaths.length) return null;
  pickedBackup = r.filePaths[0];
  readBackup('::picked'); // refuse a wrong file now
  return { file: '::picked', name: path.basename(pickedBackup) };
});
handle('backup:chats', ({ file }) => {
  const b = readBackup(file);
  return b.chats.filter((c) => c && c.id).map((c) => {
    const last = [...(c.messages || [])].reverse().find((m) => m && typeof m.content === 'string' && m.content.trim());
    return { id: c.id, title: String(c.title || 'Untitled'), model: String(c.model || ''), updated: c.updated || c.created || 0, count: (c.messages || []).length, preview: last ? store.oneLine(last.content) : '', exists: !!store.getChat(c.id) };
  }).sort((a, b2) => b2.updated - a.updated);
});
handle('backup:restoreChat', ({ file, id }) => {
  const c = readBackup(file).chats.find((x) => x && x.id === id);
  if (!c) throw new Error('That chat is not in this backup.');
  const copy = !!store.getChat(c.id); // never overwrite a chat you still have: bring it back next to it
  const out = copy ? { ...JSON.parse(JSON.stringify(c)), id: store.uid(), title: String(c.title || 'Chat') + ' (restored)', updated: Date.now() } : JSON.parse(JSON.stringify(c));
  store.importChat(out);
  send('chats:changed');
  activity.add('backup', `Restored chat “${String(out.title).slice(0, 60)}” from a backup`);
  log('INFO', `backup: restored chat ${out.id}${copy ? ' as a copy' : ''}`);
  return { id: out.id, title: out.title, copy };
});
// ---- ComfyUI: status, start/stop, image generation ----
handle('comfy:status', () => comfy.status());
handle('comfy:start', () => comfy.start());
handle('comfy:stop', () => comfy.stop());
handle('comfy:find', () => comfy.find());
handle('comfy:browse', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Choose your ComfyUI folder (the one with run_nvidia_gpu.bat)', properties: ['openDirectory'] });
  if (r.canceled || !r.filePaths.length) return null;
  const dir = r.filePaths[0];
  const ok = comfy.launcherIn(dir) ? dir : [path.join(dir, 'ComfyUI_windows_portable'), path.join(dir, 'ComfyUI')].find((d) => comfy.launcherIn(d));
  if (!ok) throw new Error('That folder has no run_nvidia_gpu.bat, run_cpu.bat or python_embeded — pick the ComfyUI_windows_portable folder.');
  return ok;
});
const galleryMod = require('./gallery'), editsMod = require('./edits'), mask = require('./mask'), motion = require('./motion');
handle('image:get', ({ file }) => comfy.dataUrl(file));
handle('image:save', async ({ file }) => {
  const vid = /\.mp4$/i.test(String(file)), jpg = /\.jpe?g$/i.test(String(file));
  const r = await dialog.showSaveDialog(win, { defaultPath: vid ? 'video.mp4' : jpg ? 'image.jpg' : 'image.png', filters: [vid ? { name: 'MP4 video', extensions: ['mp4'] } : jpg ? { name: 'JPEG image', extensions: ['jpg'] } : { name: 'PNG image', extensions: ['png'] }] });
  if (r.canceled || !r.filePath) return false;
  fs.copyFileSync(comfy.filePath(file), r.filePath);
  return r.filePath;
});
function checkSource(op, n) {
  const want = op === 'continue' ? 'video' : 'image';
  if (galleryMod.KIND(n) !== want || !fs.existsSync(comfy.filePath(n))) throw new Error(want === 'video' ? 'That video is no longer on the PC.' : 'That picture is no longer on the PC.');
}
// one or several pictures (or clips), with the graphics card held for all of them so they come one right after the other.
// asks may be functions: what is asked for can depend on what came before
async function drawAll({ asks, chat, chatId, label, signal, notice, onProgress, onEach }) {
  return gpu.withGpu({ chat, notice, signal, needComfy: store.getSettings().comfyEnabled !== false, label, keep: true }, async (d) => {
    let took = 0;
    for (let i = 0; i < asks.length; i++) {
      if (signal.aborted) throw Object.assign(new Error('Stopped'), { name: 'AbortError' });
      const ask = typeof asks[i] === 'function' ? asks[i]() : asks[i], t0 = Date.now();
      const img = await comfy.generate(ask, { signal, onStatus: notice, keep: d.kept, chatId, onProgress: (p) => onProgress?.(p, i), batch: { i, n: asks.length, took } });
      took = (Date.now() - t0) / 1000;
      onEach(img, i, ask);
    }
  });
}
handle('image:generate', ({ chatId, msgId, prompt, negative, width, height, seed, kind, preset, frames, op, source, retry, paint, count, cast, full, keepOut }) => {
  const chat = store.getChat(chatId);
  if (!chat) throw new Error('Chat not found');
  if (runs.has(chatId)) throw new Error('This chat is already generating.');
  prompt = String(prompt || '').trim(); paint = op === 'edit' ? mask.check(paint) || undefined : undefined;
  if (op) { source = galleryMod.plain(source); kind = ['animate', 'continue'].includes(op) ? 'video' : 'image'; checkSource(op, source); if (op === 'edit' && !prompt && !paint) throw new Error('Say what to change.'); comfy.allowed({ op, source, prompt }); }
  else if (!prompt) throw new Error('Describe what you want after /image or /video.');
  count = !op && kind !== 'video' && Number(count) === 4 ? 4 : undefined; // four versions to choose from
  cast = Array.isArray(cast) ? cast.slice(0, 100).map(String) : undefined; // only these of your characters; without it, everybody who is named
  const said = op === 'continue' ? 'Continue this clip' + (prompt ? ': ' + prompt : '') : op === 'upscale' ? 'Make this picture larger' : op === 'animate' ? 'Turn this picture into a video' + (prompt ? ': ' + prompt : '') : paint ? (prompt ? 'Change the painted part: ' + prompt : 'Remove the painted part') : prompt;
  const emit = (e) => send('chat:event', { chatId, ...e });
  full = kind === 'video' && op ? String(full || '').slice(0, 2000) : ''; keepOut = full && Array.isArray(keepOut) ? keepOut.slice(0, 20).map(String) : undefined; // what the video model was told the last time, for the same clip again
  // everything needed to ask again, for a request that was stopped; asking again does not repeat the message
  const ask = JSON.parse(JSON.stringify({ prompt, negative, width, height, kind, preset, frames, op, source, paint, count, cast, full: full || undefined, keepOut })), at = retry ? chat.messages.findIndex((m) => m.id === retry) : -1;
  if (at >= 0 && chat.messages[at].imageRequest && chat.messages.slice(at + 1).every((m) => m.role === 'error')) chat.messages.length = at + 1;
  else chat.messages.push({ id: msgId || store.uid(), role: 'user', content: said, imageRequest: true, ...(kind === 'video' ? { videoRequest: true } : {}), ...(op ? { source } : {}), ask, ts: Date.now() });
  if (!chat.title || chat.title === 'New chat') chat.title = said.length > 52 ? said.slice(0, 50).trimEnd() + '…' : said;
  store.saveChat(chat);
  const ac = new AbortController();
  runs.set(chatId, { ac });
  send('chats:changed');
  emit({ type: 'start', model: 'ComfyUI' });
  (async () => {
    const onProgress = (p) => emit({ type: 'progress', ...p }), over = comfy.announce({ kind, op, prompt, about: count ? 'Making four pictures: ' + prompt.slice(0, 200) : '' }, { chatId, onProgress });
    let still = ''; const made = [], show = (note) => { const asst = { id: store.uid(), role: 'assistant', content: note, gen: made, model: 'ComfyUI · ' + made[0].label, ts: Date.now(), stats: { totalMs: made.reduce((n, x) => n + x.ms, 0) } }; chat.messages.push(asst); store.saveChat(chat); emit({ type: 'assistant', message: asst }); };
    try {
      const notice = (text) => emit({ type: 'notice', text });
      if (op === 'continue') { still = path.join(os.tmpdir(), `ls-still-${store.uid()}.png`); await clips.canGoOn(source); await clips.lastFrame(comfy.filePath(source), still); }
      if (kind === 'video' && op) {
        const own = !!prompt; if (op === 'continue') prompt ||= galleryMod.about(source)?.prompt || '';
        if (!full) ({ full = '', keepOut } = await motion.write({ op, source, prompt, own, always: !own, at: still || comfy.filePath(source), cast, signal: ac.signal, notice })); // going on without words: what the clip was about is over, somebody has to see where it stands
        if (full && !ask.full) { const q = chat.messages.findLast((m) => m.imageRequest && m.ask); if (q) { q.ask = { ...q.ask, full, keepOut }; store.saveChat(chat); } } // trying again uses the same words
      }
      // free the graphics card first (Colibri, Ollama), start ComfyUI if needed, and keep it warm for the next one
      await drawAll({ asks: Array.from({ length: count || 1 }, (_, i) => ({ kind, prompt, negative, width, height, seed: count && Number.isFinite(seed) ? seed + i : seed, preset, frames, op, source, still, paint, cast, full, keepOut })), chat, chatId, label: kind === 'video' ? 'a video job' : count ? 'four pictures' : 'a picture job', signal: ac.signal, notice, onProgress, onEach: (img) => made.push(img) });
      const img = made[0]; let note = '';
      if (op === 'continue') {
        onProgress({ pct: 98, eta: 0, stage: 'Joining the two' });
        // the new part alone is no use once it is joined; if joining fails it is kept, so the work is not lost
        try { const j = await clips.goOn(source, img.file, ac.signal), part = comfy.filePath(img.file); Object.assign(img, j); fs.rmSync(part, { force: true }); }
        catch (e) { if (ac.signal.aborted) throw e; note = `The new part is ready, but it could not be joined to the first one: ${e.message} You can join them in the Clip editor.`; }
      }
      show(note);
    } catch (e) {
      // of four pictures, the ones that were finished are shown
      if (count && made.length) show(`${ac.signal.aborted ? 'Stopped' : 'It went wrong'} after ${made.length} of ${count}.${ac.signal.aborted ? '' : ' ' + String(e.message || e)}`);
      if (ac.signal.aborted) emit({ type: 'stopped' });
      else if (count && made.length) log('ERROR', 'four pictures: ' + e.message);
      else { const msg = String(e.message || e); chat.messages.push({ id: store.uid(), role: 'error', content: msg, ts: Date.now() }); store.saveChat(chat); emit({ type: 'error', message: msg }); }
    } finally { if (still) fs.rm(still, { force: true }, () => {}); over(); emit({ type: 'done' }); runs.delete(chatId); send('chats:changed'); }
  })();
  return true;
});
// a new chat that gets a project folder with a saved preset picks the preset up; one with messages is left alone
function applyPresetIfNew(c) {
  if ((c.messages || []).length) return undefined;
  const did = presets.apply(c);
  return did.length ? did : undefined;
}
handle('presets:list', () => presets.list());
handle('presets:get', ({ project }) => presets.get(project));
handle('presets:save', ({ chatId }) => { const c = store.getChat(chatId); if (!c) throw new Error('Chat not found'); const p = presets.save(c.project, c); send('chats:changed'); return p; });
handle('presets:forget', ({ project }) => { presets.remove(project); send('chats:changed'); return true; });
handle('presets:apply', ({ chatId }) => { const c = store.getChat(chatId); if (!c) throw new Error('Chat not found'); const did = presets.apply(c); store.saveChat(c); send('chats:changed'); return { did, chat: c }; });
handle('chats:setProject', ({ id, dir }) => {
  const c = store.getChat(id);
  if (!c) throw new Error('Chat not found');
  let st; try { st = fs.statSync(String(dir)); } catch { st = null; }
  if (!st || !st.isDirectory()) throw new Error('That is not a folder.');
  c.project = path.resolve(String(dir));
  const did = applyPresetIfNew(c);
  store.saveChat(c);
  send('chats:changed');
  return did ? { ...c, presetApplied: did } : c;
});
handle('chats:pickProject', async ({ id }) => {
  const c = store.getChat(id);
  if (!c) throw new Error('Chat not found');
  const r = await dialog.showOpenDialog(win, { title: 'Choose the project folder this chat should work in', properties: ['openDirectory'] });
  if (r.canceled || !r.filePaths.length) return null;
  c.project = r.filePaths[0];
  const did = applyPresetIfNew(c);
  store.saveChat(c);
  send('chats:changed');
  return did ? { ...c, presetApplied: did } : c;
});
// ---- run a code block (Python / JavaScript / PowerShell) in a throwaway folder ----
handle('code:run', async ({ lang, code }) => {
  const l = String(lang || '').toLowerCase();
  const kind = { python: 'py', py: 'py', python3: 'py', javascript: 'js', js: 'js', node: 'js', powershell: 'ps', ps1: 'ps', pwsh: 'ps' }[l];
  if (!kind) throw new Error('Running ' + (lang || 'this') + ' code is not supported yet. Python, JavaScript and PowerShell are.');
  const dir = path.join(os.tmpdir(), 'local-studio-run-' + store.uid().slice(0, 8));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, kind === 'py' ? 'snippet.py' : kind === 'js' ? 'snippet.js' : 'snippet.ps1');
  fs.writeFileSync(file, (kind === 'ps' ? '\ufeff' : '') + String(code || '')); // without the mark Windows PowerShell reads “ü” and “€” as other signs
  let cmd, args, env = { ...process.env };
  if (kind === 'js') { cmd = process.execPath; args = [file]; env.ELECTRON_RUN_AS_NODE = '1'; }
  else if (kind === 'py') { cmd = 'python'; args = ['-X', 'utf8', file]; env.PYTHONIOENCODING = 'utf-8'; }
  else { cmd = 'powershell.exe'; args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psh.ready(`& '${file.replace(/'/g, "''")}'; exit $LASTEXITCODE`)]; }
  const t0 = Date.now();
  return new Promise((resolve) => {
    let out = '', done = false;
    const p = spawn(cmd, args, { cwd: dir, env, windowsHide: true });
    for (const s of [p.stdout, p.stderr]) { const read = psh.reader(); s.on('data', (d) => { if (out.length < 24000) out += read(d); }); }
    const finish = (code, note) => { if (done) return; done = true; clearTimeout(timer); try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} resolve({ code, out: out.slice(0, 24000) + (note || ''), ms: Date.now() - t0 }); };
    const timer = setTimeout(() => { try { p.kill(); } catch {} finish(null, '\n[stopped after 30 seconds]'); }, 30000);
    p.on('error', (e) => finish(-1, (kind === 'py' && e.code === 'ENOENT') ? 'Python was not found on this PC. Install it from python.org and try again.' : String(e.message || e)));
    p.on('close', (c) => finish(c));
  });
});
handle('colibri:status', () => backends.status());
handle('colibri:start', () => backends.start());
handle('colibri:stop', () => backends.stop());
handle('colibri:use', ({ id }) => backends.use(id));
// social accounts (YouTube, TikTok): secrets stay in the main process; the page only ever sees names and yes/no flags
handle('social:status', () => require('./social').status());
handle('social:videoStats', async ({ accountId, result }) => { try { return await require('./social').videoStats(String(accountId || ''), String(result || '')); } catch (e) { throw new Error(String(e.message || e).split('\n')[0].slice(0, 200)); } });
handle('social:bestTimes', async ({ accountId }) => { try { return await besttime.forAccount(String(accountId || ''), require('./social')); } catch (e) { throw new Error(String(e.message || e).split('\n')[0].slice(0, 200)); } });
handle('social:save', ({ platform, clientId, clientSecret }) => require('./social').saveKeys(platform, { clientId, clientSecret }));
handle('social:signin', async ({ platform }) => {
  try { const r = await require('./social').signIn(platform); log('INFO', `social sign-in ${platform}: connected ${r.added.map((a) => a.name).join(', ')}`); return r; }
  catch (e) { log('ERROR', `social sign-in ${platform}: ${e.message}`); throw e; }
});
handle('social:cancel', () => require('./social').cancelSignIn());
handle('social:signout', ({ id }) => require('./social').signOut(id));
handle('social:rename', ({ id, label }) => require('./social').renameAccount(id, label));
handle('update:state', () => updater.getState());
// ---- update safety net: older installers, going back, and what to send when something breaks ----
const safety = require('./safety');
const T_SAFE = { spawn: undefined, fetch: undefined };
const rollbackState = () => {
  const cur = app.getVersion(), p = safety.previous(cur);
  return { current: cur, previous: p ? { version: p.version, file: path.basename(p.file) } : null, skipping: store.getSettings().updateSkip || '', canDownload: !!safety.repoOf((store.getSettings().updateUrl || require('../package.json').updateFeed || '')) };
};
handle('rollback:state', () => rollbackState());
// look for the release before this one on GitHub (nothing is downloaded yet)
handle('rollback:find', async () => safety.fetchPrevious(app.getVersion(), store.getSettings().updateUrl || require('../package.json').updateFeed || '', T_SAFE.fetch ? { fetchFn: T_SAFE.fetch } : {}));
handle('rollback:download', async ({ info }) => { if (!info || !/^https:\/\/(github\.com|objects\.githubusercontent\.com)\//.test(String(info.url || ''))) throw new Error('That is not a GitHub download.'); await safety.download({ ...info, name: `AI-Studio-Setup-${safety.verOf(String(info.name || '')) || 'x'}.exe` }, T_SAFE.fetch ? { fetchFn: T_SAFE.fetch } : {}); return rollbackState(); });
handle('rollback:run', () => {
  const cur = app.getVersion(), p = safety.previous(cur);
  if (!p) throw new Error('There is no older version kept on this PC yet.');
  log('WARN', `going back from ${cur} to ${p.version}`); activity.add('task', `Going back from version ${cur} to ${p.version}`);
  store.setSettings({ updateSkip: cur });
  safety.rollback(p.file, T_SAFE.spawn ? { spawn: T_SAFE.spawn } : {});
  if (!process.env.LS_TEST) { quitting = true; setTimeout(() => app.quit(), 300); }
  return { to: p.version };
});
handle('rollback:unskip', () => { store.setSettings({ updateSkip: '' }); return rollbackState(); });
// two starts in a row that never got going: say so, and offer the way back
async function offerRollback() {
  const p = safety.previous(app.getVersion());
  if (!p) { log('WARN', 'this version failed to start twice, and no older installer is kept'); return; }
  log('WARN', `version ${app.getVersion()} failed to start twice in a row`);
  const r = await dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, { type: 'warning', buttons: [`Go back to ${p.version}`, 'Keep this version'], defaultId: 0, cancelId: 1, title: 'A. I. Studio', message: `Version ${app.getVersion()} did not start properly the last two times.`, detail: `Version ${p.version} is kept on this PC. Going back closes A. I. Studio, installs it and opens it again. Your chats and settings stay as they are.` });
  if (r.response === 0) { try { handlers.get('rollback:run')(); } catch (e) { log('ERROR', 'rollback: ' + (e.message || e)); } } else safety.bootKeep();
}
// the diagnostics bundle
const diagBuild = async () => {
  const st = store.getSettings(); let gpu = null; try { gpu = await handlers.get('gpu:status')(); } catch {}
  let h = ''; try { h = fs.readFileSync(path.join(store.dataDir(), 'app.log'), 'utf8'); } catch {}
  const q = require('./quiet');
  return require('./diag').build({ app: { version: app.getVersion(), packaged: app.isPackaged }, settings: st, log: h, gpu, jobs: jobs.list(), extra: { update: updater.getState(), safeMode: safemode.state(), quiet: { ...quietState(), heldTitles: q.held(0).map((x) => x.title) }, rollback: rollbackState() } });
};
handle('diag:build', async () => { const d = await diagBuild(); return { lines: d.log.length, jobs: d.jobs.length, keys: Object.keys(d.settings || {}).length, version: d.versions.app }; });
handle('diag:save', async ({ path: file } = {}) => {
  if (!file) { const r = await dialog.showSaveDialog(win, { defaultPath: `ai-studio-diagnostics-${new Date().toISOString().slice(0, 10)}.json`, filters: [{ name: 'Diagnostics', extensions: ['json'] }] }); if (r.canceled || !r.filePath) return null; file = r.filePath; }
  const d = await diagBuild(); fs.writeFileSync(file, JSON.stringify(d, null, 2));
  return { file, lines: d.log.length, jobs: d.jobs.length, bytes: fs.statSync(file).size };
});
handle('update:check', () => updater.check());
handle('update:install', () => updater.install(() => { quitting = true; }));
handle('app:openPath', ({ p }) => shell.openPath(p || store.dataDir()));
handle('app:openExternal', ({ url }) => { if (/^https?:\/\//i.test(url)) shell.openExternal(url); });
handle('pick:folder', async ({ title }) => {
  const r = await dialog.showOpenDialog(win, { title: title || 'Choose a folder', properties: ['openDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});

handle('pick:list', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Choose the list', properties: ['openFile'], filters: [{ name: 'Lists', extensions: ['xlsx', 'xlsm', 'csv', 'tsv', 'txt'] }] });
  return r.canceled ? null : r.filePaths[0];
});

handle('settings:get', () => store.getSettings());
handle('tor:test', () => tools.testTor());
handle('settings:set', ({ patch }) => {
  const s = store.setSettings(patch);
  if (patch.host) ollama.setHost(s.host);
  if (patch.theme) nativeTheme.themeSource = s.theme === 'light' ? 'light' : 'dark';
  if ('launchAtLogin' in patch) app.setLoginItemSettings({ openAtLogin: !!s.launchAtLogin, args: ['--hidden'] });
  return s;
});

// models
handle('models:list', async () => {
  let error = null; // all three at once: one that is slow or closed does not hold up the others
  const [list, ext, video] = await Promise.all([ollama.listModels().catch((e) => { error = String(e.message || e); return []; }), backends.listModels().catch(() => []), comfy.videoModels().catch(() => [])]);
  return { models: [...list, ...ext], video, error: list.length || ext.length ? null : error };
});
handle('models:ps', async () => { try { return (await ollama.ps()).models || []; } catch { return []; } });
handle('models:unload', ({ name }) => (backends.owns(name) ? backends.stop() : ollama.unload(name)));
handle('models:delete', ({ name }) => { if (backends.owns(name)) throw new Error('Colibri models are managed by Colibri, not A. I. Studio.'); return ollama.remove(name); });
handle('models:ping', async ({ host }) => {
  const old = ollama.getHost();
  try { if (host) ollama.setHost(host); const v = await ollama.version(); return { ok: true, version: v.version }; }
  catch (e) { return { ok: false, error: String(e.message || e) }; }
  finally { ollama.setHost(old); }
});
handle('models:pull', async ({ name }) => {
  if (pulls.has(name)) return;
  const ac = new AbortController();
  pulls.set(name, ac);
  try {
    for await (const p of ollama.pull(name, ac.signal)) { pullAt.set(name, { completed: p.completed || 0, total: p.total || 0 }); send('models:pull', { name, status: p.status, completed: p.completed, total: p.total }); }
    send('models:pull', { name, done: true });
  } catch (e) {
    send('models:pull', { name, error: ac.signal.aborted ? 'Cancelled' : String(e.message || e) });
  } finally { pulls.delete(name); pullAt.delete(name); }
});
handle('models:pullCancel', ({ name }) => pulls.get(name)?.abort());

// chats
handle('chats:list', () => store.listChats());
handle('chats:get', ({ id }) => store.getChat(id));
handle('chats:create', ({ model, id }) => { const c = store.createChat({ model, ...(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id) && !store.getChat(id) ? { id } : {}) }); send('chats:changed'); return c; });
handle('chats:branch', ({ id, msgId, asked, name }) => {
  const src = store.getChat(id);
  if (!src) throw new Error('Chat not found');
  const { init, back } = branch.make(src, { msgId, asked, name, busy: runs.has(id), titles: store.listChats().map((c) => c.title) }), c = store.createChat(init);
  if (allowed.get(id)?.size) allowed.set(c.id, new Set(allowed.get(id))); // what was allowed “for this chat” holds in its copy as well
  send('chats:changed');
  return { id: c.id, title: c.title, auto: !!c.auto, back };
});
handle('chat:star', ({ chatId, msgId, starred }) => {
  const c = store.getChat(chatId);
  const m = c && c.messages.find((x) => x.id === msgId);
  if (!m) return false;
  if (starred) m.starred = true; else delete m.starred;
  store.saveChat(c);
  return true;
});
handle('code:save', async ({ text, lang }) => {
  const map = { javascript: 'js', js: 'js', typescript: 'ts', ts: 'ts', python: 'py', py: 'py', html: 'html', css: 'css', json: 'json', bash: 'sh', sh: 'sh', powershell: 'ps1', ps1: 'ps1', sql: 'sql', c: 'c', cpp: 'cpp', java: 'java', go: 'go', rust: 'rs', yaml: 'yml', yml: 'yml', markdown: 'md', md: 'md', xml: 'xml', csharp: 'cs', php: 'php', ruby: 'rb' };
  const ext = map[String(lang || '').toLowerCase()] || 'txt';
  const r = await dialog.showSaveDialog(win, { defaultPath: 'snippet.' + ext, filters: [{ name: ext.toUpperCase(), extensions: [ext] }, { name: 'All files', extensions: ['*'] }] });
  if (r.canceled || !r.filePath) return false;
  fs.writeFileSync(r.filePath, text || '');
  return r.filePath;
});
handle('chats:update', ({ id, patch }) => {
  const c = store.getChat(id);
  if (!c) return null;
  if ('shell' in patch) c.shell = shellpolicy.clean(patch.shell);
  if (patch.model) { useModel(c, patch.model); if (patch.model === automodel.NAME) { patch = { ...patch }; delete patch.model; } }
  for (const k of ['title', 'model', 'system', 'pinned', 'toolsOff', 'think', 'library', 'project', 'temperature', 'numCtx']) if (k in patch) { if (patch[k] === null || patch[k] === '') delete c[k]; else c[k] = patch[k]; }
  store.saveChat(c);
  if (patch.model) { const r = store.getSettings().recentModels.filter((m) => m !== patch.model); store.setSettings({ recentModels: [patch.model, ...r].slice(0, 8) }); }
  send('chats:changed');
  return c;
});
handle('chats:delete', ({ id }) => { runs.get(id)?.ac.abort(); goalrun.rest(id); programs.forget(id); browse.close(id); helperlog.forget(id); galleryMod.keep(store.getChat(id)); store.deleteChat(id); allowed.delete(id); send('chats:changed', { deleted: id }); });
// deleted chats: kept for 30 days, then removed for good
handle('chats:deleted', () => store.listDeleted());
handle('chats:putBack', ({ id }) => { const c = store.putBack(id); if (!c) throw new Error('That chat is no longer in Recently deleted.'); galleryMod.meta(true); send('chats:changed'); return { id: c.id, title: c.title }; });
handle('chats:erase', ({ id, all }) => { let n = 0; for (const x of all ? store.listDeleted().map((c) => c.id) : [id]) if (store.eraseDeleted(x)) n++; send('chats:changed'); return n; });
setInterval(() => { if (store.sweepDeleted()) send('chats:changed'); }, 6 * 3600000).unref();
// ---- digest of scheduled runs ----
handle('digest:list', () => store.getSettings().digest || []);
handle('digest:markSeen', () => { store.setSettings({ digest: (store.getSettings().digest || []).map((d) => ({ ...d, seen: true })) }); send('schedules:changed'); return true; });
handle('digest:clear', () => { store.setSettings({ digest: [] }); send('schedules:changed'); return true; });
handle('digest:summarize', () => {
  const st = store.getSettings();
  const items = (st.digest || []).filter((d) => !d.seen).slice(0, 20);
  if (!items.length) throw new Error('Nothing new to summarize.');
  const model = st.defaultModel || (st.recentModels || [])[0];
  if (!model) throw new Error('Choose a default model in Settings first.');
  const body = items.map((d) => { const c = store.getChat(d.chatId); const last = c && [...c.messages].reverse().find((m) => m.role === 'assistant' && m.content); return `### ${d.name} (${new Date(d.ts).toLocaleString()})\n${d.error ? 'FAILED: ' + d.error : (last?.content || d.snippet).slice(0, 1800)}`; }).join('\n\n');
  const chat = store.createChat({ model, title: 'Digest · ' + new Date().toLocaleDateString([], { month: 'short', day: 'numeric' }) });
  chat.messages.push({ id: store.uid(), role: 'user', content: `Here are the results of my scheduled tasks since I last looked. Write a short digest: one line per task with the key point, then flag anything that failed or needs my attention.\n\n${body}`, ts: Date.now() });
  store.saveChat(chat);
  store.setSettings({ digest: (st.digest || []).map((d) => ({ ...d, seen: true })) });
  send('chats:changed'); send('schedules:changed');
  const ac = new AbortController();
  runs.set(chat.id, { ac });
  runAgent({ chat, signal: ac.signal, unattended: true, allowActions: false, useTools: false, emit: (e) => { if (e.type === 'error') log('ERROR', 'digest: ' + e.message); send('chat:event', { chatId: chat.id, ...e }); }, approve: async () => 'deny' })
    .finally(() => { runs.delete(chat.id); send('chats:changed'); });
  return chat.id;
});
// ---- log screen ----
handle('logs:get', () => { try { return fs.readFileSync(path.join(store.dataDir(), 'app.log'), 'utf8').split('\n').filter(Boolean).slice(-400).join('\n'); } catch { return ''; } });
handle('logs:clear', () => { try { fs.writeFileSync(path.join(store.dataDir(), 'app.log'), ''); } catch {} return true; });
handle('logs:add', ({ level, msg }) => { log(level === 'warn' ? 'WARN' : 'ERROR', 'ui: ' + String(msg).slice(0, 600)); return true; });
// ---- quick ask: a small always-on-top box on a global hotkey; with a second one you first draw a box around something on your screen ----
let quickWin = null, quickPic = null, quickBad = '', quickKeys = { ok: true, screen: { ok: true } }; // quickPic: what is asked about now: { id, data, type, small, chatId, at }
let takeKey = process.env.LS_TEST ? () => true : (key, run) => globalShortcut.register(key, run); // a test copy never takes a key away from the real one
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function showQuick(fresh) {
  const { screen } = require('electron'), open = quickWin && !quickWin.isDestroyed(); if (!fresh && quickPic && Date.now() - quickPic.at > 10 * 60000) quickPic = null; // an old picture does not come back with the next plain question
  const spot = () => screenask.beside(fresh?.work || screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea, fresh?.box);
  if (open) { if (fresh) quickWin.setBounds(spot()); quickWin.show(); quickWin.focus(); quickWin.webContents.send('quick:event', { type: 'show' }); return; }
  quickWin = new BrowserWindow({
    ...spot(), frame: false, transparent: true, resizable: false, skipTaskbar: true, alwaysOnTop: true, show: false, hasShadow: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  quickWin.loadFile(path.join(__dirname, 'renderer', 'quick.html'));
  quickWin.once('ready-to-show', () => { quickWin.show(); quickWin.focus(); });
  quickWin.on('blur', () => { if (quickWin && !quickWin.isDestroyed() && !quickWin.webContents.isDevToolsOpened()) quickWin.hide(); });
  quickWin.on('closed', () => { quickWin = null; });
}
// The screen is looked at only here and for the chat box below: after the shortcut or a click, never by itself and never for a model
async function askScreen({ aside } = {}) {
  const away = aside ? await stepAside() : null; let got = null;
  if (quickWin && !quickWin.isDestroyed() && quickWin.isVisible()) { quickWin.hide(); await wait(180); } // or it would be in the picture
  try { got = await screenask.pick(); if (!got) { away?.(); return false; } quickPic = { ...got, id: store.uid(), at: Date.now() }; quickBad = ''; }
  catch (e) { const why = String(e.message || e); log('WARN', 'screen: ' + why); quickPic = null; quickBad = 'Your screen could not be shown. ' + why; }
  showQuick(got || undefined); return !!got;
}
// the main window makes room, so that what is behind it can be chosen
async function stepAside() {
  if (!win || win.isDestroyed() || !win.isVisible() || win.isMinimized()) return () => {};
  win.minimize(); await wait(420); return () => { if (win && !win.isDestroyed()) { win.restore(); win.focus(); } };
}
function bindQuick() {
  globalShortcut.unregisterAll(); const s = store.getSettings();
  const take = (on, key, run, what) => { if (on === false) return { ok: true, off: true }; let ok = false; try { ok = !!takeKey(key.replace(/\b(win|windows)\b/i, 'Super').replace(/\s+/g, ''), () => run()); } catch (e) { log('WARN', `${what}: ${e.message}`); } if (!ok) log('WARN', `${what}: ${key} could not be used`); return { ok }; };
  return (quickKeys = { ...take(s.quickEnabled, s.quickHotkey || 'Control+Shift+Space', showQuick, 'hotkey'), screen: take(s.screenAsk, s.screenHotkey || 'Super+Shift+Q', askScreen, 'screen shortcut') });
}
// Who looks at the picture: your default model if it can see and is quick to start, otherwise the one that Auto takes for pictures
async function seer() {
  const facts = await autoFacts(), own = facts.models.find((m) => m.name === facts.settings.defaultModel);
  const m = own?.vision && !own.provider ? own : (() => { const n = automodel.choose({ messages: [{ role: 'user', content: 'What is this?', images: ['x'] }] }, facts).name; return facts.models.find((x) => x.name === n); })();
  return m?.vision ? { name: m.name, display: m.display || m.name, cloud: !!m.cloud } : { blind: true };
}
handle('quick:rebind', () => bindQuick());
handle('quick:keys', () => quickKeys);
handle('quick:hide', () => { if (quickWin && !quickWin.isDestroyed()) quickWin.hide(); return true; });
handle('quick:open', ({ chatId }) => { if (quickWin && !quickWin.isDestroyed()) quickWin.hide(); showWin(); send('navigate', { chat: chatId }); return true; });
handle('quick:pic', ({ drop }) => { if (drop) quickPic = null; const error = quickBad; quickBad = ''; return error ? { error } : quickPic && { id: quickPic.id, small: quickPic.small }; });
handle('quick:who', seer);
handle('quick:snip', askScreen);
handle('snip:get', () => screenask.url());
handle('snip:ready', () => screenask.ready());
handle('snip:take', ({ box }) => screenask.take(box));
handle('snip:cancel', () => screenask.cancel());
handle('snip:chat', async () => { const back = await stepAside(); try { const got = await screenask.pick(); return got && { data: got.data, type: got.type }; } finally { back(); } });
// a chat that began with one of the ready questions is named after what the answer says, or the list would be full of the same name
const gist = (s) => { const l = String(s || '').replace(/```[\s\S]*?(```|$)/g, ' ').split('\n').map((x) => x.replace(/[#*_`>|]+/g, '').replace(/^\s*(-|\d+[.)])\s+/, '').trim()).find((x) => /[\p{L}\p{N}]/u.test(x)) || '', a = l.replace(/([.!?:])\s[\s\S]*$/, '$1').replace(/[.:]$/, ''); return a.length > 46 ? a.slice(0, 44).replace(/\s+\S*$/, '') + '…' : a; };
handle('quick:ask', async ({ text, name, pic, key }) => {
  const st = store.getSettings(), q = String(text || '').trim(), about = pic ? quickPic : null;
  if (!q) throw new Error('Type a question.');
  if (pic && about?.id !== pic) throw new Error('That picture is gone. Draw the box again.');
  let chat = about?.chatId ? store.getChat(about.chatId) : null; const first = !chat;
  if (chat && runs.has(chat.id)) throw new Error('Wait until it has answered, or press Stop.');
  if (first) {
    const who = about ? await seer() : { name: st.defaultModel || (st.recentModels || [])[0] }; if (who.blind) throw new Error('None of your models can see pictures. Get one on the Models page, for example gemma4.');
    if (!who.name) throw new Error('Choose a default model in A. I. Studio → Settings first.');
    chat = store.createChat({ model: who.name, title: (about ? 'Screen · ' : 'Quick · ') + (name ? String(name).slice(0, 40) : q.length > 44 ? q.slice(0, 42) + '…' : q) }); if (about) about.chatId = chat.id;
  }
  if (about) about.at = Date.now();
  chat.messages.push({ id: store.uid(), role: 'user', content: q, ...(about && first ? { images: [about.data] } : {}), ts: Date.now() });
  store.saveChat(chat);
  send('chats:changed');
  const ac = new AbortController();
  runs.set(chat.id, { ac });
  const to = (e) => { if (quickWin && !quickWin.isDestroyed()) quickWin.webContents.send('quick:event', { ...e, key }); };
  runAgent({ chat, signal: ac.signal, unattended: true, allowActions: false, useTools: false, emit: (e) => { if (e.type === 'error') log('ERROR', 'quick ask: ' + e.message); to(e); send('chat:event', { chatId: chat.id, ...e }); }, approve: async () => 'deny' })
    .finally(() => {
      runs.delete(chat.id);
      if (first && name) { const c = store.getChat(chat.id), says = gist(c?.messages.find((m) => m.role === 'assistant' && m.content)?.content); if (says && c.title === chat.title) { c.title = 'Screen · ' + says; store.saveChat(c); } }
      send('chats:changed');
    });
  return chat.id;
});
handle('chats:editMessage', ({ chatId, msgId, content }) => {
  const c = store.getChat(chatId);
  const m = c?.messages.find((x) => x.id === msgId);
  if (!m) throw new Error('Message not found');
  if (runs.has(chatId)) throw new Error('Wait for the reply to finish first.');
  m.content = String(content ?? '');
  m.edited = true; if (c.goal?.msg === m.id && m.content.trim()) c.goal.text = m.content.trim();
  delete c.summary; // a cached summary may describe the old text
  store.saveChat(c);
  return c;
});
// HTML or PDF export; the renderer builds the HTML (it already knows how to render Markdown)
handle('chats:exportDoc', async ({ id, format, html }) => {
  const c = store.getChat(id);
  if (!c) return false;
  const pdf = format === 'pdf';
  const r = await dialog.showSaveDialog(win, { defaultPath: `${c.title.replace(/[\\/:*?"<>|]+/g, ' ')}.${pdf ? 'pdf' : 'html'}`, filters: [pdf ? { name: 'PDF', extensions: ['pdf'] } : { name: 'Web page', extensions: ['html'] }] });
  if (r.canceled || !r.filePath) return false;
  if (!pdf) { fs.writeFileSync(r.filePath, html); return r.filePath; }
  const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false } });
  try {
    await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    fs.writeFileSync(r.filePath, await w.webContents.printToPDF({ printBackground: true, pageSize: 'A4', margins: { marginType: 'default' } }));
  } finally { w.destroy(); }
  return r.filePath;
});
handle('chats:export', async ({ id }) => {
  const c = store.getChat(id);
  if (!c) return false;
  const r = await dialog.showSaveDialog(win, { defaultPath: `${c.title.replace(/[\\/:*?"<>|]+/g, ' ')}.md`, filters: [{ name: 'Markdown', extensions: ['md'] }] });
  if (r.canceled) return false;
  const md = [`# ${c.title}`, `_Model: ${c.model}_`, ''];
  for (const m of c.messages) {
    if (m.role === 'user') md.push(`## You\n\n${m.content}\n`);
    else if (m.role === 'assistant' && m.content) md.push(`## ${m.model || 'Assistant'}\n\n${m.content}\n`);
    else if (m.role === 'tool') md.push(`> Tool \`${m.name}\`: ${(m.content || '').slice(0, 300).replace(/\n/g, ' ')}\n`);
  }
  fs.writeFileSync(r.filePath, md.join('\n'));
  return true;
});


// ---- composer attachments: files and folders become text the model can read ----
const ATT_FILE_CHARS = 60000, ATT_TOTAL_CHARS = 150000, ATT_MAX_FILES = 40;
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '__pycache__', '.venv', 'venv', '.next', 'out', 'target']);
function walkFolder(dir, out = []) {
  let ents = []; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  ents.sort((a, b) => a.name.localeCompare(b.name));
  for (const e of ents) {
    if (out.length >= ATT_MAX_FILES * 3) break;
    if (e.name.startsWith('.') && e.isDirectory()) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walkFolder(p, out); }
    else { const x = path.extname(e.name).toLowerCase(); if (rag.TEXT_EXT.has(x) || rag.RICH_EXT.has(x)) out.push(p); }
  }
  return out;
}
async function readAttachments(paths, root) {
  const files = []; let total = 0, skipped = 0;
  for (const f of paths) {
    const name = root ? path.relative(root, f).replace(/\\/g, '/') : path.basename(f);
    if (files.length >= ATT_MAX_FILES || total >= ATT_TOTAL_CHARS) { skipped++; continue; }
    try {
      let text = (await rag.extract(f)).replace(/\r\n/g, '\n');
      let truncated = false;
      const room = Math.min(ATT_FILE_CHARS, ATT_TOTAL_CHARS - total);
      if (text.length > room) { text = text.slice(0, room); truncated = true; }
      total += text.length;
      const sums = await require('./figures').note(f); files.push({ name, text, chars: text.length, truncated, ...(sums ? { sums } : {}) }); // the figures of a table, worked out over all of its rows, also over those that were cut off
    } catch (e) { files.push({ name, text: '', chars: 0, error: String(e.message || e) }); }
  }
  return { files, skipped };
}
handle('files:pick', async ({ kind }) => {
  const r = await dialog.showOpenDialog(win, kind === 'folder'
    ? { title: 'Choose a folder to share with the model', properties: ['openDirectory'] }
    : { title: 'Choose files to share with the model', properties: ['openFile', 'multiSelections'] });
  if (r.canceled || !r.filePaths.length) return null;
  const root = kind === 'folder' ? r.filePaths[0] : '';
  const out = await readAttachments(root ? walkFolder(root) : r.filePaths, root);
  return { ...out, folder: root ? path.basename(root) : '' };
});
// files or folders dropped onto the chat box
handle('files:read', async ({ paths }) => {
  const all = [], dirs = []; let skipped = 0;
  for (const p of (paths || []).slice(0, 50)) {
    let st; try { st = fs.statSync(p); } catch { continue; }
    if (st.isDirectory()) dirs.push(p); // a folder becomes the chat's project folder, not pasted text
    else { const r = await readAttachments([p], ''); all.push(...r.files); skipped += r.skipped; }
  }
  return { files: all, skipped, dirs };
});

// 'auto' is kept as a mark on the chat; its model stays the one that answered last
function useModel(chat, model) { if (model === automodel.NAME) { chat.auto = true; if (String(chat.model).startsWith('comfy::')) chat.model = ''; } else { chat.model = model; delete chat.auto; delete chat.autoKind; delete chat.autoWhy; } }
handle('chat:send', ({ chatId, msgId, text, images, files, model, skills: sk, without }) => {
  const chat = store.getChat(chatId);
  if (!chat) throw new Error('Chat not found');
  if (runs.has(chatId)) throw new Error('This chat is already generating.');
  if (model) useModel(chat, model);
  if (!chat.model && !chat.auto) throw new Error('Pick a model first.');
  goalrun.message(chat, text, without);
  chat.messages.push({ id: msgId || store.uid(), role: 'user', content: text || '', images: images?.length ? images : undefined, files: files?.length ? files : undefined, skills: sk?.length ? sk : undefined, ts: Date.now() });
  store.saveChat(chat);
  if (!chat.auto) { const r = store.getSettings().recentModels.filter((m) => m !== chat.model); store.setSettings({ recentModels: [chat.model, ...r].slice(0, 8) }); }
  startRun(chat, without);
  return true;
});
handle('chat:stop', ({ chatId }) => { const r = runs.get(chatId); if (r) r.ac.abort(); else goalrun.stop(chatId); });
// resume: go on after a reply that failed or was stopped. Tools that already ran are kept, so nothing is done twice.
handle('chat:regenerate', ({ chatId, without, resume }) => {
  const chat = store.getChat(chatId);
  if (!chat || runs.has(chatId)) return false;
  if (resume && ['working', 'paused'].includes(chat.goal?.state)) return goalrun.go(chat, 'user', without);
  let i = chat.messages.length;
  if (resume) {
    while (i > 0 && goalrun.unfinished(chat.messages[i - 1])) i--;
    const last = chat.messages[i - 1];
    if (last?.role === 'assistant' && !last.gen?.length) return false; // the answer is there after all
  } else while (i > 0 && chat.messages[i - 1].role !== 'user') i--;
  if (!i) return false;
  chat.messages.length = i; goalrun.rest(chatId); if (!resume) goals.reset(chat);
  store.saveChat(chat);
  startRun(chat, without);
  return true;
});
handle('chat:truncate', ({ chatId, index }) => {
  const chat = store.getChat(chatId);
  if (!chat || runs.has(chatId)) return false;
  chat.messages.length = Math.max(0, Math.min(index, chat.messages.length)); goalrun.cut(chat);
  store.saveChat(chat);
  send('chats:changed');
  return true;
});
handle('chat:running', () => [...runs.keys()]);
for (const [name, fn] of Object.entries(goalrun.calls)) handle(name, fn);
// websites in a window of the app, see browse.js
const browse = require('./browse');
browse.init({ log, changed: (chatId) => send('browse:changed', { chatId }), icon: () => appIcon(), tor: async () => (store.getSettings().torEnabled ? tools.torRule() : '') });
// what the helpers do, step by step (helperlog.js): for the panel at the side and for the phone
const helperlog = require('./helperlog');
helperlog.init({ changed: (p) => send('helper:event', p) });
const chatById = (id) => { try { return id ? store.getChat(String(id)) : null; } catch { return null; } };
handle('helper:runs', ({ chatId, only } = {}) => helperlog.list({ chat: chatById(chatId), only: !!only }));
handle('helper:run', ({ chatId, id }) => helperlog.get(String(id || ''), chatById(chatId)));
// ---- the panel at the side: what goes on in the background (doing.js) and the user's own browser (dock.js) ----
const dock = require('./dock');
dock.init({ win: () => win, send, log, tor: async () => (store.getSettings().torEnabled ? tools.torRule() : ''), external: (u) => { if (/^(https?|mailto):/i.test(u) && !process.env.LS_TEST) shell.openExternal(u); } });
for (const [k, f] of Object.entries({ state: () => dock.state(), open: ({ url, behind }) => dock.open(String(url || ''), { behind: !!behind }), visit: ({ text, id }) => dock.visit(text, id), go: ({ id, what }) => dock.go(id, what), pick: ({ id }) => dock.pick(id), close: ({ id }) => dock.close(id), put: (o) => dock.put(o), cover: () => dock.cover(), words: ({ id } = {}) => dock.words(id), forget: () => dock.forget(), kept: () => dock.kept() })) handle('dock:' + k, f);
const doing = require('./doing')({
  chats: () => store.listChats(), running: () => [...runs.keys()], lists: () => require('./goallist').list(), clips: () => clips.state(), shorts: () => shorts.state().job, music: () => music.state().job,
  jobs: () => jobs.list(), programs: () => programs.running(), sites: () => browse.list(), libraries: () => rag.working(), pulls: () => [...pullAt].map(([name, p]) => ({ name, ...p })), update: () => updater.getState(),
  posts: () => postqueue.list(), tasks: () => scheduler.list(), more: () => { const j = facts.state().job, n = jots.state(), c = filmcheck.state().now, tb = thumbs.state().job, ww = works.working(), db = dub.working(); return [...(db ? [{ kind: 'dub', id: 'dub', title: 'A video in a second language', sub: db.stage, more: { pct: db.pct, go: { view: 'dub' } } }] : []), ...(ww ? [{ kind: 'works', id: 'works', title: 'Sorting your videos by topic', sub: ww.stage, more: { go: { view: 'works' } } }] : []), ...(tb ? [{ kind: 'thumbs', id: 'thumb', title: tb.kind === 'draw' ? 'A picture for a thumbnail' : 'Ideas for a thumbnail', sub: tb.stage, more: { pct: tb.pct, go: { view: 'thumbs' } } }] : []), ...(c ? [{ kind: 'check', id: c.key, title: 'Checking: ' + c.name, sub: c.stage, more: { pct: c.pct, go: { view: c.key.startsWith('v:') ? 'videos' : 'gallery' } } }] : []), ...(j ? [{ kind: 'facts', id: j.id, title: 'Fact check: ' + j.name, sub: j.stage, more: { pct: j.pct, eta: j.eta, go: { view: 'facts' } } }] : []), ...(n ? [{ kind: 'jots', id: n.id, title: 'Writing out a voice note', sub: n.left ? `${n.left} more wait` : '', more: { pct: n.pct, go: { view: 'jots' } } }] : [])]; },
  helpers: () => helperlog.working(),
  held: () => ({ posts: !!store.getSettings().queuePaused, tasks: !!store.getSettings().tasksPaused }), lately: (n) => activity.list(n), card: () => gpu.status(),
});
handle('doing:state', () => doing.state());
handle('doing:count', () => doing.count(comfy.current(), comfy.waiting()));
handle('browse:list', () => browse.list());
handle('browse:open', ({ url }) => browse.openFor(String(url || '')));
handle('browse:show', ({ chatId, on }) => browse.showFor(String(chatId), on !== false));
handle('browse:close', ({ chatId }) => browse.close(String(chatId)));
handle('browse:forget', () => browse.forget());
handle('browse:sites', () => browse.signedIn());
// all goals on one screen, and the line of those that wait for their turn
handle('list:read', (o) => goallist.read(o)); handle('list:sample', (o) => goallist.sample(o)); handle('list:get', ({ id }) => goallist.whole(String(id))); handle('list:delete', ({ id }) => goallist.remove(String(id)));
handle('list:start', async (o) => { await goalrun.fits(o.model); autogoals.hold(false); return goallist.start(o); });
handle('list:act', ({ id, what, without }) => { if (['go', 'again'].includes(what)) autogoals.hold(false); return goallist.act({ id: String(id), what, without }); });
handle('list:open', async ({ id, what }) => { const p = goallist.where(String(id), what); if (!fs.existsSync(p)) throw new Error('It is not there any more.'); const bad = await shell.openPath(p); if (bad) throw new Error(bad); return true; });
handle('goals:all', () => autogoals.board());
handle('line:add', async (o) => { await goalrun.fits(o.model || store.getSettings().defaultModel); return autogoals.lineUp({ ...o, model: o.model || store.getSettings().defaultModel }); });
handle('line:remove', ({ id }) => autogoals.drop(String(id)));
handle('line:move', ({ id, by }) => autogoals.move(String(id), Number(by) || 1));
handle('line:now', ({ id, without }) => autogoals.now(String(id), without));
handle('line:hold', ({ on }) => { autogoals.hold(!!on); if (!on) autogoals.next().catch(() => {}); return !!on; });
handle('goaltest:get', () => goaltest.view());
handle('goaltest:start', ({ models }) => {
  if (safemode.active()) throw new Error('Safe mode is on, so every command would have to ask you. Switch it off first.'); if (goalrun.busy()) throw new Error('A goal is at work. Wait until it is done, or pause it.');
  return goaltest.start(models);
});
handle('goaltest:stop', () => goaltest.stop());
handle('goaltest:forget', ({ model }) => goaltest.forget(String(model)));
// the plan goes to “Auto”, the rest to the helpers. A helper with the same model as the plan just takes the one of the chat
handle('goaltest:use', () => {
  const s = goaltest.suggest(); if (!s.plan) throw new Error('There is no suggestion yet.'); store.setSettings({ taskModels: { ...(store.getSettings().taskModels || {}), goal: s.plan.name } });
  const set = []; for (const [role, id] of [['code', 'coder'], ['review', 'reviewer']]) { const r = helpers.list().find((x) => x.id === id); if (r && s[role]) { helpers.save({ ...r, model: s[role].name === s.plan.name ? '' : s[role].name }); set.push(r.name); } }
  return { goal: s.plan.name, helpers: set, settings: store.getSettings() };
});
handle('program:list', ({ chatId }) => programs.list(chatId ? String(chatId) : ''));
handle('program:output', ({ id }) => programs.out(id));
handle('program:stop', ({ id }) => programs.stop(id));
handle('program:again', ({ id }) => programs.again(id));
handle('program:clear', ({ chatId }) => programs.clear(chatId));
handle('tool:answer', ({ id, decision }) => {
  const p = pending.get(id);
  if (!p) return;
  pending.delete(id);
  if (decision === 'always' && !p.req.each) { if (!allowed.has(p.chatId)) allowed.set(p.chatId, new Set()); allowed.get(p.chatId).add(p.key); }
  p.resolve(decision === 'deny' ? 'deny' : 'allow');
  send('tool:done', { id });
});

// connectors
// remote services you sign in to in the browser get a Sign in / Sign out button
handle('connectors:list', () => {
  const oauth = require('./mcp-oauth');
  return tools.allConnectors().map((c) => (c.type !== 'http' ? c : { ...c, signedIn: oauth.has(c.url), signIn: !!catalog.get(c.catalogId)?.oauth || oauth.has(c.url) || /sign in/i.test(c.status?.error || '') }));
});
handle('connectors:signin', async ({ id }) => {
  const c = tools.allConnectors().find((x) => x.id === id);
  if (!c || c.type !== 'http') throw new Error('Unknown connector');
  try { await require('./mcp-oauth').signIn(c.url); }
  catch (e) { log('ERROR', `connector sign-in ${c.name}: ${e.message}`); throw e; }
  log('INFO', `connector sign-in ${c.name}: signed in`);
  return testConnector(id);
});
handle('connectors:cancelsignin', () => require('./mcp-oauth').cancel());
handle('connectors:signout', ({ id }) => { const c = tools.allConnectors().find((x) => x.id === id); if (c?.url) require('./mcp-oauth').signOut(c.url); mcp.drop(id); return true; });
handle('connectors:save', ({ connector }) => {
  const c = connector;
  const s = store.getSettings();
  if (!c.id || c.kind === 'custom' || (!c.kind && !tools.BUILTIN[c.id] && !String(c.id).startsWith('plugin:'))) {
    return saveCustom(c);
  }
  if (tools.BUILTIN[c.id]) {
    const cur = s.builtin[c.id] || {};
    store.setSettings({ builtin: { [c.id]: { enabled: c.enabled ?? cur.enabled, approval: c.approval || cur.approval, ...(c.roots ? { roots: c.roots } : {}) } } });
  } else {
    store.setSettings({ pluginConnectorsOn: { [c.id]: !!c.enabled }, builtin: { [c.id]: { approval: c.approval || 'smart' } } });
  }
  return true;
});
// on/off only (used by phone access): changes nothing else about the connector
// Holding things by hand: nothing is removed, it just does not run until resumed.
const pausedNow = () => { const s = store.getSettings(); return { queue: !!s.queuePaused, tasks: !!s.tasksPaused, until: s.queuePaused || s.tasksPaused ? Number(s.pauseUntil) || 0 : 0 }; };
handle('pause:get', pausedNow);
handle('pause:set', ({ queue, tasks, minutes }) => {
  const patch = {}, was = pausedNow(), mins = Math.min(480, Math.max(0, Math.round(Number(minutes) || 0)));
  if (mins) { queue = queue === undefined ? true : queue; tasks = tasks === undefined ? true : tasks; }
  if (queue !== undefined) patch.queuePaused = !!queue;
  if (tasks !== undefined) patch.tasksPaused = !!tasks;
  // a pause with a length ends by itself; pausing by hand has no end; resuming everything clears it
  const after = { q: patch.queuePaused ?? was.queue, t: patch.tasksPaused ?? was.tasks };
  if (mins) patch.pauseUntil = Date.now() + mins * 60000;
  else if (queue === true || tasks === true) patch.pauseUntil = 0;
  if (!after.q && !after.t) patch.pauseUntil = 0;
  store.setSettings(patch);
  if (mins) activity.add('pause', `Posting and scheduled tasks paused for ${mins >= 60 && mins % 60 === 0 ? mins / 60 + ' hour' + (mins === 60 ? '' : 's') : mins + ' minutes'}`);
  if (!mins && patch.queuePaused !== undefined && patch.queuePaused !== was.queue) activity.add('pause', patch.queuePaused ? 'Posting paused' : 'Posting resumed');
  if (!mins && patch.tasksPaused !== undefined && patch.tasksPaused !== was.tasks) activity.add('pause', patch.tasksPaused ? 'Scheduled tasks paused' : 'Scheduled tasks resumed');
  const p = pausedNow();
  log('INFO', `paused: posts ${p.queue ? 'held' : 'running'}, scheduled tasks ${p.tasks ? 'held' : 'running'}`);
  send('queue:changed'); send('schedules:changed');
  if (queue === false) postqueue.tick().catch(() => {});
  if (tasks === false) autogoals.next().catch(() => {});
  return p;
});
// a pause with a length: put everything back when it is up (also after the app was closed meanwhile)
function pauseCheck(now = Date.now()) {
  const until = Number(store.getSettings().pauseUntil) || 0;
  if (!until || now < until) return false;
  store.setSettings({ queuePaused: false, tasksPaused: false, pauseUntil: 0 });
  activity.add('pause', 'The pause ended: posting and scheduled tasks are running again');
  log('INFO', 'paused: the timed pause ended, everything is running');
  send('queue:changed'); send('schedules:changed');
  postqueue.tick().catch(() => {}); autogoals.next().catch(() => {});
  return true;
}
handle('connectors:toggle', ({ id, enabled }) => {
  const on = !!enabled;
  if (tools.BUILTIN[id]) store.setSettings({ builtin: { [id]: { enabled: on } } });
  else if (String(id).startsWith('plugin:')) store.setSettings({ pluginConnectorsOn: { [id]: on } });
  else {
    const all = store.connectors(), c = all.find((x) => x.id === id);
    if (!c) throw new Error('Unknown connector');
    c.enabled = on; store.saveConnectors(all); mcp.drop(id);
  }
  return true;
});
handle('connectors:delete', ({ id }) => { const gone = store.connectors().find((c) => c.id === id); if (gone?.url && !store.connectors().some((c) => c.id !== id && c.url === gone.url)) require('./mcp-oauth').signOut(gone.url); store.saveConnectors(store.connectors().filter((c) => c.id !== id)); mcp.drop(id); });
// ---- easier connector setup: directory, paste-to-add, prerequisite checks, readable errors ----
const NEEDS = {
  node: { label: 'Node.js', cmds: ['npx', 'node', 'npm'], url: 'https://nodejs.org/en/download', winget: 'OpenJS.NodeJS.LTS' },
  uv: { label: 'uv (Python tool runner)', cmds: ['uvx', 'uv'], url: 'https://docs.astral.sh/uv/getting-started/installation/', winget: 'astral-sh.uv' },
  docker: { label: 'Docker Desktop', cmds: ['docker'], url: 'https://www.docker.com/products/docker-desktop/' },
  python: { label: 'Python', cmds: ['python', 'python3', 'py', 'pip', 'pipx'], url: 'https://www.python.org/downloads/' },
};
const needOf = (command) => { const b = path.basename(String(command || '')).replace(/\.(exe|cmd|bat)$/i, '').toLowerCase(); return Object.entries(NEEDS).find(([, n]) => n.cmds.includes(b))?.[0] || null; };
function commandFound(command) {
  if (!command) return false;
  if (/[\\/]/.test(command)) return fs.existsSync(command);
  const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [command], { windowsHide: true });
  return r.status === 0;
}
function friendlyError(err, c) {
  const raw = String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  const need = c?.type !== 'http' ? needOf(c?.command) : null;
  if (/not recognized|ENOENT|is not recognized|command not found|exited \(9009\)|exited \(127\)/i.test(raw) && c?.type !== 'http') {
    const n = need && NEEDS[need];
    return n ? `${n.label} isn’t installed (or isn’t on PATH) — “${c.command}” wasn’t found. Install ${n.label}, restart A. I. Studio, then try again.` : `The command “${c?.command}” wasn’t found on this PC. Install it (or give its full path), then try again.`;
  }
  if (/401|403|unauthori[sz]ed|forbidden|invalid.*(token|key)|bad credentials/i.test(raw)) return 'The server rejected the credentials — check the API key or token.';
  if (/E404|404 Not Found|npm error 404|No matching distribution|package .* not found/i.test(raw) && c?.type !== 'http') return 'That package wasn’t found. Check the spelling of the package name.';
  if (/ENOTFOUND|ECONNREFUSED|fetch failed|getaddrinfo|network/i.test(raw)) return c?.type === 'http' ? 'Couldn’t reach that URL. Check the address and your internet connection.' : 'Couldn’t download or reach the server. Check your internet connection.';
  if (/Timed out/i.test(raw)) return 'The server didn’t answer in time. The first run can take a minute while packages download — press Test to try again. ' + raw.replace(/^Timed out: \w+\/?\w*\s*—?\s*/, '').slice(0, 160);
  return raw.slice(0, 300);
}
function saveCustom(c) {
  const all = store.connectors();
  const id = c.id || store.uid();
  const i = all.findIndex((x) => x.id === id);
  const prev = i >= 0 ? all[i] : {};
  const rec = { id, name: c.name, type: c.type || 'stdio', command: c.command, args: c.args || [], env: c.env || {}, url: c.url, headers: c.headers || {}, enabled: c.enabled !== false, approval: c.approval || 'smart', catalogId: c.catalogId ?? prev.catalogId, icon: c.icon ?? prev.icon, description: c.description ?? prev.description };
  i >= 0 ? (all[i] = rec) : all.push(rec);
  store.saveConnectors(all);
  mcp.drop(id);
  return rec;
}
async function testConnector(id) {
  const c = tools.allConnectors().find((x) => x.id === id);
  if (!c) throw new Error('Unknown connector');
  if (c.kind === 'builtin') return { tools: c.tools.map((t) => t.name) };
  mcp.drop(id);
  try { return { tools: (await mcp.tools(c)).map((t) => t.name) }; } catch (e) { throw new Error(friendlyError(e, c)); }
}
handle('connectors:test', ({ id }) => testConnector(id));
handle('connectors:check', ({ command }) => { const need = needOf(command); return { found: commandFound(command), need, ...(need ? { label: NEEDS[need].label, url: NEEDS[need].url } : {}) }; });
handle('connectors:catalog', () => {
  const have = new Set(store.connectors().map((c) => c.catalogId).filter(Boolean));
  const avail = Object.fromEntries(Object.entries(NEEDS).map(([k, n]) => [k, n.cmds.some(commandFound)]));
  return catalog.publicList().map((c) => ({ ...c, added: have.has(c.id), missing: c.needs && !avail[c.needs] ? { label: NEEDS[c.needs].label, url: NEEDS[c.needs].url } : null }));
});
handle('connectors:addFromCatalog', async ({ id, values }) => {
  const item = catalog.get(id);
  if (!item) throw new Error('Unknown directory entry');
  for (const f of item.fields) if (!String(values?.[f.key] || '').trim()) throw new Error(`${f.label} is required.`);
  const cfg = item.build(Object.fromEntries(Object.entries(values || {}).map(([k, v]) => [k, String(v).trim()])));
  const rec = saveCustom({ ...cfg, name: item.name, catalogId: id, icon: item.icon, description: item.description });
  if (item.oauth && !require('./mcp-oauth').has(rec.url)) return { id: rec.id, ok: false, needsSignIn: true };
  try { const r = await testConnector(rec.id); return { id: rec.id, ok: true, tools: r.tools }; } catch (e) { return { id: rec.id, ok: false, error: e.message }; }
});
handle('connectors:parse', ({ text }) => {
  const items = mcpImport.parse(text);
  return items.map((c) => ({ ...c, check: c.type === 'stdio' ? { found: commandFound(c.command), need: needOf(c.command), label: NEEDS[needOf(c.command)]?.label, url: NEEDS[needOf(c.command)]?.url } : null }));
});
handle('connectors:addMany', async ({ items }) => {
  const out = [];
  for (const it of items) {
    const rec = saveCustom({ name: String(it.name || 'Connector').slice(0, 60), type: it.type, command: it.command, args: it.args, env: it.env, url: it.url, headers: it.headers });
    try { const r = await testConnector(rec.id); out.push({ id: rec.id, name: rec.name, ok: true, tools: r.tools }); } catch (e) { out.push({ id: rec.id, name: rec.name, ok: false, error: e.message }); }
  }
  return out;
});

// skills & plugins
handle('skills:list', () => skills.list(plugins.list()).map(({ body, dir, ...s }) => ({ ...s, preview: body.slice(0, 300) })));
handle('skills:get', ({ id }) => {
  const s = skills.list(plugins.list()).find((x) => x.id === id);
  if (!s) return null;
  const f = path.join(s.dir, 'SKILL.md');
  return { id: s.id, name: s.name, text: fs.readFileSync(f, 'utf8'), readonly: s.source !== 'You' };
});
handle('skills:save', ({ id, text }) => skills.save(id, text));
const skillDef = (id) => starterSkills.find((x) => x.id === id) || pluginCatalog.EXTRA_SKILLS.find((x) => x.id === id);
handle('plugins:catalog', () => {
  const have = new Set(plugins.list().map((p) => p.name.toLowerCase()));
  return pluginCatalog.map((e) => ({
    id: e.id, name: e.name, icon: e.icon, description: e.description, installed: have.has(e.name.toLowerCase()),
    skills: e.skills.map((id) => skillDef(id)?.name).filter(Boolean),
    connectors: e.connectors.map((id) => catalog.get(id)?.name).filter(Boolean),
    needs: [...new Set(e.connectors.map((id) => catalog.get(id)?.needs).filter(Boolean))],
  }));
});
handle('plugins:installFromCatalog', ({ id }) => {
  const e = pluginCatalog.find((x) => x.id === id);
  if (!e) throw new Error('Unknown plugin');
  return plugins.installBundled(e, e.skills.map(skillDef).filter(Boolean), e.connectors.map((cid) => ({ id: cid, config: catalog.get(cid).build({}) })));
});
handle('skills:catalog', () => {
  const have = new Set(skills.list(plugins.list()).map((x) => x.name.toLowerCase()));
  return starterSkills.map((x) => ({ id: x.id, name: x.name, description: x.description, installed: have.has(x.name.toLowerCase()) }));
});
handle('skills:installStarter', ({ id }) => {
  const x = starterSkills.find((y) => y.id === id);
  if (!x) throw new Error('Unknown skill');
  return skills.create(x.name, x.description, x.body);
});
handle('skills:create', ({ name, description, body }) => skills.create(name, description, body));
handle('skills:delete', ({ id }) => skills.remove(id));
handle('skills:toggle', ({ id, enabled }) => skills.setEnabled(id, enabled));
handle('skills:scan', async ({ dir }) => {
  const d = dir || (await dialog.showOpenDialog(win, { title: 'Choose a folder that contains skills (SKILL.md)', properties: ['openDirectory'] })).filePaths?.[0];
  return d ? { dir: d, found: skills.scan(d) } : null;
});
handle('skills:import', ({ dirs }) => skills.importDirs(dirs));
handle('plugins:list', () => plugins.list().map(({ skillList, dir, ...p }) => ({ ...p, skills: skillList.map((s) => s.name) })));
handle('plugins:install', async ({ dir }) => {
  const d = dir || (await dialog.showOpenDialog(win, { title: 'Choose a plugin folder', properties: ['openDirectory'] })).filePaths?.[0];
  return d ? plugins.install(d) : null;
});
handle('plugins:remove', ({ id }) => plugins.remove(id));
handle('plugins:toggle', ({ id, enabled }) => plugins.setEnabled(id, enabled));

// document library (RAG)
handle('library:list', () => rag.list());
handle('library:create', ({ name }) => rag.create(name));
handle('library:rename', ({ id, name }) => rag.rename(id, name));
handle('library:delete', ({ id }) => rag.remove(id));
handle('library:pick', async ({ id, kind }) => {
  const r = await dialog.showOpenDialog(win, kind === 'folder'
    ? { title: 'Choose a folder of documents', properties: ['openDirectory'] }
    : { title: 'Choose documents', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Documents', extensions: ['pdf', 'docx', 'xlsx', 'pptx', 'txt', 'md', 'csv', 'json', 'html', 'js', 'py', 'ts', 'log', 'xml', 'yaml', 'yml'] }, { name: 'All files', extensions: ['*'] }] });
  if (r.canceled || !r.filePaths.length) return false;
  return rag.addSources(id, r.filePaths);
});
handle('library:addPaths', ({ id, paths }) => rag.addSources(id, paths));
handle('library:removeSource', ({ id, p }) => rag.removeSource(id, p));
handle('library:reindex', ({ id, full }) => rag.reindex(id, { full }));
handle('library:stop', ({ id }) => rag.stop(String(id)));
// new and changed files are read while nobody is at the PC (libwatch.js)
const libwatch = require('./libwatch')({
  settings: () => store.getSettings(), list: () => rag.list(), update: (id, o) => rag.update(id, o), log: (t) => log('WARN', t), free: () => require('os').freemem(),
  idle: () => { try { return require('electron').powerMonitor.getSystemIdleTime(); } catch { return 0; } }, battery: () => { try { return require('electron').powerMonitor.isOnBatteryPower(); } catch { return false; } },
  busy: () => runs.size > 0 || doing.now({ making: comfy.current(), waiting: comfy.waiting() }).some((x) => !['site', 'program', 'library', 'update'].includes(x.kind)),
  loaded: async () => ((await ollama.ps()).models || []).map((m) => m.name),
  said: (lib, r) => activity.add('task', `Library “${lib.name}”: ${[r.read ? `${r.read} new or changed file${r.read === 1 ? '' : 's'} read` : '', r.gone ? `${r.gone} removed that no longer exist${r.gone === 1 ? 's' : ''}` : ''].filter(Boolean).join(', ')}`),
});
handle('library:search', ({ ids, query }) => rag.search(ids, query));
handle('library:embedModels', async () => { try { return { models: (await ollama.listModels()).filter((m) => m.embedding).map((m) => m.name), picked: await rag.pickEmbedModel().catch(() => '') }; } catch { return { models: [], picked: '' }; } });

// voice
// what is said has to be there at once: while a Colibri reply is under way, Windows listens instead of a model that would have to wait for its turn
handle('voice:transcribe', ({ wav, engine }) => voice.transcribe({ wav, engine: turns.inReply() ? 'windows' : engine }));

// schedules
handle('schedules:list', () => scheduler.list());
handle('schedules:save', ({ schedule }) => scheduler.save(schedule.goal ? { ...schedule, goal: autogoals.settle(schedule.goal) } : schedule));
handle('schedules:delete', ({ id }) => { autogoals.forget(id); return scheduler.remove(id); });
handle('schedules:toggle', ({ id, enabled }) => { if (!enabled) autogoals.forget(id); return scheduler.setEnabled(id, enabled); });
handle('schedules:run', ({ id, without }) => { scheduler.execute(id, true, { without }); return true; });

// ---------- post queue ----------
handle('queue:list', () => postqueue.list());
handle('queue:drafts', () => postqueue.drafts());
handle('queue:dropDraft', ({ id }) => postqueue.dropDraft(String(id || '')));
handle('queue:add', ({ post }) => { const it = postqueue.add(post); log('INFO', `post queue: added ${path.basename(it.path)} for ${it.targets.map((t) => t.label).join(', ')}`); return it; });
handle('queue:remove', ({ id }) => postqueue.remove(id));
handle('queue:run', ({ id }) => postqueue.runNow(id));
handle('queue:retryFailed', () => postqueue.retryFailed());

// ---------- audit log, undo, GPU panel and background jobs ----------
handle('audit:list', (o) => audit.list(o || {}));
handle('audit:stats', () => audit.stats());
handle('audit:clear', () => { audit.clear(); return true; });
handle('undo:restore', ({ id, force }) => { const r = undo.restore(id, { force: !!force }); if (r.ok) send('chats:changed'); return r; });
handle('undo:restoreTurn', ({ turn, force }) => { const r = undo.restoreTurn(turn, { force: !!force }); send('chats:changed'); return r; });
// before and after, file by file: of the goal of a chat, or of one reply (its turn)
const touched = ({ chatId, turn }) => { const c = store.getChat(String(chatId || '')); if (!c) throw new Error('That chat no longer exists.'); if (turn && !c.messages.some((m) => m.turn === turn)) throw new Error('That reply is no longer there.'); if (!turn && !c.goal) throw new Error('This chat has no goal.'); return [turn ? [turn] : c.goal.turns, c.project || '', c]; };
handle('changes:list', (o) => { const [turns, dir] = touched(o); return changes.list(turns, dir); });
handle('changes:show', (o) => { const [turns, dir] = touched(o); return changes.show(turns, String(o.id), dir); });
handle('changes:keep', (o) => { const [turns, dir] = touched(o); return changes.keep(turns, String(o.id), !!o.on, dir); });
handle('changes:back', (o) => { const [turns, dir, c] = touched(o); if (runs.has(c.id)) throw new Error('It is at work. Pause it first.'); const r = changes.back(turns, String(o.id), !!o.force, dir); if (r.ok) send('chats:changed'); return { ok: r.ok, error: r.error, changed: r.changed }; });
handle('undo:forChat', ({ id }) => undo.forChat(id));
handle('gpu:status', async () => ({ ...(await gpu.status()), jobs: jobs.list().slice(0, 12), runningJobs: jobs.active(), budget: jobs.budget(), stallMin: Number.isFinite(+store.getSettings().jobStallMin) ? +store.getSettings().jobStallMin : 20, alertDone: store.getSettings().jobAlertDone || 'all', safe: !!store.getSettings().safeMode, safeState: safemode.state(), autoResume: !!store.getSettings().jobsAutoResume, nightHour: Number.isFinite(+store.getSettings().jobsNightHour) ? +store.getSettings().jobsNightHour : 2 }));
handle('gpu:test', () => gpu.selfTest({ chatRunning: () => runs.size > 0, notice: (t) => log('INFO', 'GPU test: ' + t) }).finally(() => send('gpu:changed')));
handle('undo:restoreGroup', ({ group, force }) => undo.restoreGroup(String(group), { force: !!force }));
handle('gpu:free', ({ force } = {}) => gpu.freeNow({ force: !!force }));
handle('gpu:set', ({ handoff, idleMin }) => { const p = {}; if (typeof handoff === 'boolean') p.gpuHandoff = handoff; if (idleMin !== undefined) p.colibriIdleMin = Math.max(0, Math.min(1440, Math.round(+idleMin || 0))); return store.setSettings(p) && true; });
handle('jobs:list', () => jobs.list());
handle('jobs:check', ({ command, cwd, start_comfyui }) => require('./preflight').check({ command, cwd, comfy: start_comfyui !== false }));
// ---- job templates: a named command that starts with one click ----
const tplList = () => store.getSettings().jobTemplates || [];
handle('jobtpl:list', () => tplList().map((t) => ({ ...t, typical: require('./jobhistory').typical(t.name), params: require('./params').names(t.command), last: t.last || {} })));
handle('jobs:timeline', () => { const b = jobs.budget(); return require('./timeline').plan({ jobs: jobs.list(), typical: (t) => require('./jobhistory').typical(t), cap: b.cap, used: b.used, morningHour: 7 }); });
handle('jobs:history', () => require('./jobhistory').list(25));
handle('jobs:typical', ({ title }) => require('./jobhistory').typical(title));
handle('jobtpl:check', async ({ id, values }) => { const t = tplList().find((x) => x.id === id); if (!t) throw new Error('That template is gone.'); const P = require('./params'); const command = P.fill(t.command, { ...Object.fromEntries(P.names(t.command).map((n) => [n, '0'])), ...(t.last || {}), ...(values || {}) }); return { name: t.name, ...(await require('./preflight').check({ command, cwd: t.cwd, comfy: t.comfy })) }; });
handle('jobtpl:save', ({ id, name, command, cwd, minutes, comfy, retries, retryWait, outDir }) => {
  name = String(name || '').trim().slice(0, 60); command = String(command || '').trim();
  if (!name) throw new Error('Give the template a name.');
  if (!command) throw new Error('Give the PowerShell command the template runs.');
  const t = { id: id || store.uid(), name, command, cwd: String(cwd || '').trim(), minutes: Math.max(1, Math.min(240, Math.round(+minutes || 60))), comfy: comfy !== false, outDir: String(outDir || '').trim(), retries: Math.max(0, Math.min(3, Math.round(+retries || 0))), retryWait: Math.max(1, Math.min(240, Math.round(+retryWait || 10))) };
  const before = tplList().find((x) => x.id === t.id); if (before && before.last) t.last = require('./params').clean(command, before.last);
  const all = tplList().filter((x) => x.id !== t.id); all.push(t);
  store.setSettings({ jobTemplates: all }); send('gpu:changed');
  return t;
});
handle('jobtpl:delete', ({ id }) => { store.setSettings({ jobTemplates: tplList().filter((x) => x.id !== id) }); send('gpu:changed'); return true; });
handle('jobtpl:run', ({ id, night, values, show }) => {
  const t = tplList().find((x) => x.id === id); if (!t) throw new Error('That template is gone.');
  const P = require('./params'), blanks = P.names(t.command);
  let command = t.command, title = t.name, used = {};
  if (blanks.length) {
    const vals = { ...(t.last || {}), ...(values || {}) };
    command = P.fill(t.command, vals); used = P.clean(t.command, vals);
    const sfx = P.suffix(show ? { ...used, ...show } : used), room = 70 - t.name.length - 3;
    if (room >= 8) title = `${t.name} (${sfx.length > room ? sfx.slice(0, room - 1) + '…' : sfx})`;
  }
  const typ = require('./jobhistory').typical(t.name), at = night ? jobs.tonight() : 0;
  const j = jobs.start({ command, cwd: t.cwd, minutes: t.minutes, start_comfyui: t.comfy, title, runAt: at, retries: t.retries || 0, retryWait: t.retryWait || 10, outDir: t.outDir || '' });
  if (blanks.length) store.setSettings({ jobTemplates: tplList().map((x) => (x.id === t.id ? { ...x, last: used } : x)) });
  // will a night run be finished by morning? (it starts at the night hour; morning is 7:00)
  let late = '';
  if (at && typ) { const end = at + typ.mins * 60000, morning = new Date(at); morning.setHours(7, 0, 0, 0); if (morning.getTime() <= at) morning.setDate(morning.getDate() + 1); if (end > morning.getTime()) late = `It usually takes about ${typ.mins} minutes, so it will probably still be running at 7:00.`; }
  return { ...j, typical: typ, late };
});
handle('jobtpl:fromJob', ({ jobId, name }) => { const j = jobs.get(jobId); if (!j) throw new Error('That job is no longer on the list.'); const cwd = (jobs.raw ? jobs.raw(jobId)?.cwd : '') || ''; return handlers.get('jobtpl:save')({ name: name || j.title.replace(/ \((?:retry|resumed) \d+\)$/, ''), command: j.command, cwd, minutes: jobs.raw ? jobs.raw(jobId)?.minutes : 60, comfy: jobs.raw ? jobs.raw(jobId)?.comfy : true }); });
// ---- pipelines: several templates in a row, each starting only if the one before finished ----
const pipeList = () => store.getSettings().pipelines || [];
handle('pipe:list', () => pipeList().map((p) => ({ ...p, names: p.steps.map((id) => (tplList().find((t) => t.id === id) || {}).name || '(deleted template)') })));
handle('pipe:save', ({ id, name, steps }) => {
  name = String(name || '').trim().slice(0, 60); steps = (Array.isArray(steps) ? steps : []).map(String).slice(0, 12);
  if (!name) throw new Error('Give the pipeline a name.');
  if (steps.length < 2) throw new Error('A pipeline needs at least two steps.');
  const have = new Set(tplList().map((t) => t.id)); const gone = steps.filter((s) => !have.has(s));
  if (gone.length) throw new Error('One of the steps is a template that no longer exists.');
  const p = { id: id || store.uid(), name, steps };
  store.setSettings({ pipelines: [...pipeList().filter((x) => x.id !== p.id), p] }); send('gpu:changed');
  return p;
});
handle('pipe:delete', ({ id }) => { store.setSettings({ pipelines: pipeList().filter((x) => x.id !== id) }); send('gpu:changed'); return true; });
handle('pipe:run', ({ id, night }) => {
  const p = pipeList().find((x) => x.id === id); if (!p) throw new Error('That pipeline is gone.');
  const tpls = p.steps.map((sid) => tplList().find((t) => t.id === sid));
  if (tpls.some((t) => !t)) throw new Error('A step of this pipeline is a template that no longer exists. Edit the pipeline.');
  const made = [];
  try {
    for (const [i, t] of tpls.entries()) made.push(jobs.start({ command: (() => { try { return require('./params').fill(t.command, t.last || {}); } catch { throw new Error(`“${t.name}” has blanks to fill in. Run it once from Job templates first so it remembers the values.`); } })(), cwd: t.cwd, minutes: t.minutes, start_comfyui: t.comfy, title: `${p.name}: ${t.name}`, outDir: t.outDir || '', retries: 0, after: i ? made[i - 1].id : '', runAt: !i && night ? jobs.tonight() : 0 }));
  } catch (e) { for (const j of made) jobs.stop(j.id); throw e; }
  return { jobs: made.map((j) => j.id), steps: made.length };
});
handle('jobs:note', ({ id, text, tags }) => jobs.annotate(id, { text, tags }));
handle('jobs:stats', ({ days } = {}) => require('./stats').build({ history: require('./jobhistory').list(300), days: +days || 7 }));

// ---- watch folders: a new file in a folder queues a template with {file} filled in ----
const watchMod = require('./watch'), paramsMod = require('./params');
const watchList = () => store.getSettings().watchRules || [];
const goalsAsked = () => watchList().some((r) => r.on && r.goal);
handle('watch:list', () => watchList().map((r) => { if (r.goal) return { ...r, tplName: r.goal.name, ok: true, waiting: autogoals.waiting().filter((j) => j.of === r.id).length }; const t = tplList().find((x) => x.id === r.tpl); return { ...r, tplName: t ? t.name : '(deleted template)', ok: !!t }; }));
handle('watch:pickDir', async () => { const r = await dialog.showOpenDialog(win, { title: 'Choose the folder to watch', properties: ['openDirectory'] }); return r.canceled ? null : r.filePaths[0]; });
handle('watch:save', ({ id, tpl, dir, exts, settle, on, goal }) => {
  if (goal) {
    if (!String(goal.text || '').trim()) throw new Error('Say what is to be done with each new file.'); if (!goal.model) throw new Error('Choose a model.');
    goal = { name: String(goal.name || '').trim().slice(0, 60) || store.oneLine(goal.text).slice(0, 40), text: String(goal.text).trim().slice(0, 6000), model: String(goal.model), set: goal };
  }
  const t = goal || tplList().find((x) => x.id === tpl); if (!t) throw new Error('Choose a job template.');
  const blanks = goal ? ['file'] : paramsMod.names(t.command);
  if (!blanks.includes('file')) throw new Error(`“${t.name}” has no {file} blank. Put {file} in its command where the file goes, for example python clip.py --in "{file}".`);
  const other = blanks.filter((n) => n !== 'file' && !(t.last || {})[n]);
  if (other.length) throw new Error(`“${t.name}” also needs ${other.map((n) => '{' + n + '}').join(', ')}. Run it once from Job templates so it remembers the value.`);
  dir = String(dir || '').trim(); let st; try { st = fs.statSync(dir); } catch {}
  if (!st || !st.isDirectory()) throw new Error('That folder does not exist.');
  if (goal) { const { set, ...rest } = goal; goal = { ...rest, ...autogoals.settle(set, dir) }; }
  const before = watchList().find((x) => x.id === id), r = watchMod.clean({ id, tpl, dir, exts, settle, on, goal });
  store.setSettings({ watchRules: [...watchList().filter((x) => x.id !== r.id), r] });
  if (!before || before.dir !== r.dir || (!before.on && r.on)) watchMod.baseline(r);
  send('gpu:changed'); send('schedules:changed'); return r;
});
handle('watch:delete', ({ id }) => { watchMod.forget(id); autogoals.forget(id); store.setSettings({ watchRules: watchList().filter((x) => x.id !== id) }); send('gpu:changed'); send('schedules:changed'); return true; });
handle('watch:toggle', ({ id, on }) => {
  const r = watchList().find((x) => x.id === id); if (!r) throw new Error('That watch rule is gone.');
  if (on && !r.dir) throw new Error('Choose the folder to watch first.');
  const next = { ...r, on: !!on }; delete next.error;
  store.setSettings({ watchRules: watchList().map((x) => (x.id === id ? next : x)) });
  if (on && !r.on) watchMod.baseline(next); // files that arrived while it was off are not queued
  if (!on) autogoals.forget(id);
  send('gpu:changed'); send('schedules:changed'); return true;
});
// look at every watched folder once; returns what was queued
function watchTick() {
  if (safemode.active()) return { queued: [], problems: [], skipped: 'safe mode' };
  const rules = watchList(); if (!rules.some((r) => r.on)) return { queued: [], problems: [] };
  const { hits, problems } = watchMod.scan(rules), queued = [], errs = new Map();
  for (const h of hits) {
    if (h.rule.goal) { const { name, text, model, folder, minutes, allow, routine } = h.rule.goal; queued.push({ rule: h.rule.id, file: h.file, goal: name }); activity.add('task', `Watch folder: ${h.name} is there for “${name}”`); autogoals.add({ from: 'watch', of: h.rule.id, name, text, model, folder, minutes, allow, routine, file: h.file }).then((r) => { if (r.error) taskOver(name, '', `${h.name}: ${r.error}`); send('schedules:changed'); }).catch((e) => log('WARN', 'watch folder: ' + (e.message || e))); continue; }
    const t = tplList().find((x) => x.id === h.rule.tpl);
    if (!t) { errs.set(h.rule.id, 'Its job template was deleted.'); continue; }
    try { handlers.get('jobtpl:run')({ id: t.id, values: { file: h.file }, show: { file: h.name } }); queued.push({ rule: h.rule.id, file: h.file, template: t.name }); activity.add('task', `Watch folder: queued “${t.name}” for ${h.name}`); log('INFO', `watch folder: queued "${t.name}" for ${h.file}`); }
    catch (e) { errs.set(h.rule.id, `${h.name}: ${String(e.message || e).slice(0, 140)}`); log('WARN', 'watch folder: ' + (e.message || e)); }
  }
  for (const p of problems) errs.set(p.rule.id, p.error);
  if (errs.size || rules.some((r) => r.error)) store.setSettings({ watchRules: watchList().map((r) => { const e = errs.get(r.id), { error, ...rest } = r; return e ? { ...rest, error: e } : rest; }) });
  if (queued.length) send('gpu:changed');
  return { queued, problems: [...errs.values()] };
}
handle('watch:scan', () => watchTick());

// ---- email and calendar: the user's own accounts, signed in only here on the PC. A certain email can start a goal ----
const mail = require('./mail'), calendar = require('./calendar');
const said = async (fn) => { try { return await fn(); } catch (e) { throw new Error(String(e.message || e).split('\n')[0].slice(0, 500)); } };
const mailRules = () => mail.rules().map((r) => ({ ...r, address: mail.list().find((a) => a.id === r.account)?.label || '', waiting: autogoals.waiting().filter((j) => j.of === r.id).length }));
mail.init({ log, add: (job) => autogoals.add(job), problem: (r, text) => { activity.add('task', `“${r.goal.name}”: ${text}`); log('WARN', 'mail rule: ' + text); }, changed: () => send('schedules:changed') });
handle('mail:status', () => ({ accounts: mail.list(), presets: mail.presets(), rules: mail.rules().length }));
handle('mail:guess', ({ address }) => mail.guess(String(address || '')));
handle('mail:add', (o) => said(async () => {
  const r = await mail.add(o), out = { account: r.account, calendar: '', note: '' }; store.setSettings({ builtin: { mail: { enabled: true } } }); // the connector switches on, so that the models can use it
  if (o.calendar && r.dav) { try { const c = await calendar.add({ kind: 'dav', preset: r.account.preset, user: r.account.address, password: r.pass, label: r.account.label }); store.setSettings({ builtin: { calendar: { enabled: true } } }); out.calendar = c.label; } catch (e) { out.note = `The email account works, but its calendar does not: ${String(e.message || e).slice(0, 300)}`; } }
  activity.add('task', `Email account added: ${r.account.label}`); send('schedules:changed'); return out;
}));
handle('mail:rename', ({ id, label, name }) => mail.rename(String(id), { label, name }));
handle('mail:remove', ({ id }) => { mail.remove(String(id)); for (const r of mail.rules()) if (!r.on) autogoals.forget(r.id); send('schedules:changed'); return true; });
handle('mail:rules', () => mailRules());
handle('mail:ruleSave', ({ rule }) => said(async () => { const g = rule?.goal || {}; const r = await mail.ruleSave({ ...rule, goal: { ...g, ...autogoals.settle({ ...g, allow: { ...g.allow, shell: false } }) } }); send('schedules:changed'); return r; }));
handle('mail:ruleToggle', ({ id, on }) => said(async () => { await mail.ruleTurn(String(id), !!on); if (!on) autogoals.forget(id); send('schedules:changed'); return true; }));
handle('mail:ruleDelete', ({ id }) => { mail.ruleDrop(String(id)); autogoals.forget(id); send('schedules:changed'); return true; });
const mailTick = async () => { if (safemode.active() || !mail.rules().some((r) => r.on)) return { started: [], skipped: [], problems: [] }; const r = await mail.tick(); for (const s of r.started) activity.add('task', `An email arrived for “${mail.rules().find((x) => x.id === s.rule)?.goal.name || 'a goal'}”`, s.chatId || undefined); if (r.started.length) send('schedules:changed'); return r; };
handle('mail:scan', () => mailTick());
handle('cal:status', () => ({ accounts: calendar.list(), presets: mail.presets().filter((p) => p.dav) }));
handle('cal:add', (o) => said(async () => { const a = await calendar.add(o); store.setSettings({ builtin: { calendar: { enabled: true } } }); activity.add('task', `Calendar added: ${a.label}`); return a; }));
handle('cal:remove', ({ id }) => calendar.remove(String(id)));

// ---- review a finished job's outputs ----
const reviewMod = require('./review');
const jobRaw = (id) => jobs.raw(String(id || ''));
const thumbOf = (f) => { try { const im = nativeImage.createFromPath(f); if (im.isEmpty()) return ''; const w = im.getSize().width; return 'data:image/jpeg;base64,' + (w > 220 ? im.resize({ width: 220 }) : im).toJPEG(70).toString('base64'); } catch { return ''; } };
handle('review:get', ({ id }) => { const r = reviewMod.get(jobRaw(id)); let n = 0; return { ...r, files: r.files.map((f) => ({ ...f, thumb: f.kind === 'image' && !f.gone && n++ < 30 ? thumbOf(f.file) : '' })) }; });
handle('review:decide', async ({ id, file, verdict }) => { const r = await reviewMod.decide(jobRaw(id), file, verdict, (f) => shell.trashItem(f)); activity.add('task', `Review: ${verdict === 'discard' ? 'discarded' : verdict === 'keep' ? 'kept' : 'cleared'} ${path.basename(r.file)}`); return r; });
handle('review:open', async ({ id, file }) => { const j = jobRaw(id); if (!j || !j.outDir || !reviewMod.inside(j.outDir, path.resolve(String(file || ''))) || !reviewMod.kindOf(String(file))) throw new Error('That file is not one of this job’s outputs.'); const e = await shell.openPath(path.resolve(file)); if (e) throw new Error(e); return true; });
handle('review:toQueue', ({ id, file }) => reviewMod.forQueue(jobRaw(id), file));

// ---- clip editor: cut, join, reshape, caption and add music; the result lands in the Gallery ----
const clips = require('./clips');
// something that took minutes is worth a word when you are doing something else
function tellPc(title, body, view) {
  if (process.env.LS_TEST || !Notification.isSupported() || (win && !win.isDestroyed() && win.isVisible() && win.isFocused()) || quietHeld('tasks', title, body)) return;
  try { const n = new Notification({ title, body, icon: appIcon() }); n.on('click', () => { showWin(); send('navigate', { view }); }); n.show(); } catch {}
}
clips.init({ tell: (e) => { send('clips:event', e); if (e.kind === 'batch' && e.result && !e.result.stopped) { const n = e.result.made?.length || 0; e.result.ok ? tellPc(`${n} clip${n === 1 ? ' is' : 's are'} ready`, 'They wait in the Post queue for your OK.', 'queue') : tellPc('Your clips could not be made', e.result.error, 'clips'); } if (e.result?.ok) { if (e.kind === 'make') activity.add('task', `Clip editor: made “${String(e.result.name).slice(0, 60)}”`); else if (e.kind === 'batch') activity.add('task', `Clip editor: made ${e.result.made.length} clip${e.result.made.length === 1 ? '' : 's'} from one video. They wait in the Post queue for your OK`); } else if (e.result && !e.result.stopped) log('ERROR', 'clip editor: ' + e.result.error); } });
// videos are shown to this window by a number, never by a path the page made up
const shown = new Map();
const showAs = (file) => { for (const [k, f] of shown) if (f === file) return 'aistudio://video/' + k; const k = crypto.randomUUID(); shown.set(k, file); if (shown.size > 300) shown.delete(shown.keys().next().value); return 'aistudio://video/' + k; };
app.whenReady().then(() => protocol.handle('aistudio', async (q) => {
  const f = shown.get(new URL(q.url).pathname.slice(1));
  let st; try { st = f && fs.statSync(f); } catch {}
  if (!st) return new Response('', { status: 404 });
  const m = /^bytes=(\d*)-(\d*)$/.exec(q.headers.get('range') || ''), from = m && m[1] ? Number(m[1]) : m && m[2] ? Math.max(0, st.size - Number(m[2])) : 0, to = m && m[1] && m[2] ? Math.min(st.size - 1, Number(m[2])) : st.size - 1;
  if (from > to) return new Response('', { status: 416, headers: { 'content-range': 'bytes */' + st.size } });
  const type = { '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.mov': 'video/quicktime', '.m4a': 'audio/mp4' }[path.extname(f).toLowerCase()] || 'video/mp4';
  return new Response(Readable.toWeb(fs.createReadStream(f, { start: from, end: to })), { status: m ? 206 : 200, headers: { 'content-type': type, 'content-length': String(to - from + 1), 'accept-ranges': 'bytes', ...(m ? { 'content-range': `bytes ${from}-${to}/${st.size}` } : {}) } });
}));
handle('clips:ready', async () => ({ ...(await clips.ready()), ...clips.state() }));
handle('clips:pick', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Choose videos to edit', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Video', extensions: ['mp4', 'mov', 'webm', 'mkv', 'm4v', 'avi'] }] });
  return r.canceled ? [] : r.filePaths.map((p) => ({ path: p, name: path.basename(p) }));
});
handle('clips:pickMusic', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Choose music', properties: ['openFile'], filters: [{ name: 'Sound', extensions: ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'wma'] }] });
  return r.canceled || !r.filePaths[0] ? null : { path: r.filePaths[0], name: path.basename(r.filePaths[0]) };
});
handle('clips:info', async ({ part }) => { const f = clips.source(part), i = await clips.probe(f); return { secs: i.secs, w: i.w, h: i.h, audio: i.audio, size: fs.statSync(f).size, url: showAs(f) }; });
handle('clips:strip', ({ part, count }) => clips.strip(part, count));
handle('clips:hear', async ({ part }) => {
  const model = await require('./video').audioModel(), voice = require('./voice');
  return clips.hear(part, (wav, signal) => voice.transcribe({ wav, engine: model || 'windows', signal, ctx: 8192 }));
});
// ---- the narrator ----
const say = require('./say');
const ownvoice = require('./ownvoice'), voicePicks = new Map(); // the user's own narrator. What was picked in the file window goes by a number
handle('voices:list', () => ownvoice.list());
handle('voices:engine', ({ again } = {}) => ownvoice.engine({ again: !!again }));
handle('voices:choose', async () => { const r = await dialog.showOpenDialog(win, { title: 'The folder of the voice program, or of its model', properties: ['openDirectory'] }); return r.canceled ? null : ownvoice.choose(r.filePaths[0]); });
handle('voices:pick', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'A recording of the voice', properties: ['openFile'], filters: [{ name: 'Sound or video', extensions: ['wav', 'mp3', 'm4a', 'flac', 'ogg', 'opus', 'aac', 'mp4', 'mov', 'mkv', 'webm'] }] }); if (r.canceled) return null;
  const l = await ownvoice.look(r.filePaths[0]), pick = require('crypto').randomUUID(); voicePicks.set(pick, r.filePaths[0]); return { ...l, pick, langs: ownvoice.LANGS };
});
const voicePick = (id) => { const f = voicePicks.get(String(id)); if (!f) throw new Error('Choose the recording again.'); return f; };
handle('voices:hear', async ({ pick }) => { const model = await require('./video').audioModel(); return ownvoice.hear(voicePick(pick), (wav) => require('./voice').transcribe({ wav, engine: model || 'windows', ctx: 8192 })); });
handle('voices:add', async ({ pick, name, text, language, mine }) => { const v = await ownvoice.add({ file: voicePick(pick), name, text, language, mine: mine === true }); voicePicks.delete(pick); activity.add('task', `Your voice “${v.name}” was added`); return v; });
handle('voices:delete', ({ id }) => ownvoice.drop(id));
handle('say:voices', () => say.voices());
handle('say:speak', async ({ text, voice, rate }) => { const { words, ...r } = await clips.work('speak', 'The narrator is speaking', (step, signal) => say.speak({ text, voice, rate }, { signal, step: (p) => step(p * 100) })); return { ...r, lines: say.lines(words, r.secs) }; });
handle('say:sound', ({ id }) => 'data:audio/wav;base64,' + fs.readFileSync(say.get(id).file).toString('base64'));
// a model writes what the narrator says over a clip. It is shown a few pictures of the clip if it can see
handle('say:write', async ({ about, secs, parts }) => {
  secs = Math.max(4, Math.min(180, Number(secs) || 20)); const words = Math.round(secs * 2.5), pics = [];
  for (const p of (Array.isArray(parts) ? parts : []).slice(0, 4)) { const f = clips.source(p), i = await clips.probe(f), n = Math.max(1, Math.floor(4 / Math.min(4, parts.length))), a = Number(p.from) || 0, b = Math.min(i.secs, Number(p.to) || i.secs); for (let k = 0; k < n; k++) { const s = await clips.still(f, a + ((k + 0.5) / n) * (b - a), 512).catch(() => null); if (s) pics.push(s); } }
  return clips.work('write', 'Writing the text', async (step, signal) => {
    const j = await askModel(`Write what a narrator says over a short video of ${Math.round(secs)} seconds: about ${words} spoken words, no more than ${Math.round(words * 1.1)}.\n\nWhat it is about: ${String(about || '').trim().slice(0, 3000) || 'what the pictures show'}\n${pics.length ? `\nThe ${pics.length} picture${pics.length === 1 ? ' is' : 's are'} from the video, in order.\n` : ''}\nThe first sentence must make people curious at once: no greeting, no question to the viewer. Speak as people talk, in short sentences. Do not describe the pictures one by one, and never mention “the video” or “the picture”. Only use facts you are given or are sure of. No emoji, hashtags or stage directions. Write in the language of the description.\n\nAnswer with JSON only: {"text":"…"}`,
      { images: pics, schema: { type: 'object', required: ['text'], properties: { text: { type: 'string' } } }, signal, notice: (m) => step(20, m) });
    const t = say.clean(j.text); if (!t) throw new Error('The model wrote nothing. Try again.'); return { text: t };
  });
});
// one question to a model that is answered in JSON. “auto” takes the model that Auto would use for writing, or one that can see
async function askModel(prompt, { model = 'auto', schema, images = [], signal, notice = () => {}, temperature = 0.7, ctx = 0, seat: theirs, still = false } = {}) { // ctx: how large the window has to be, or what finds that out for a model, theirs: the seat of the chat that asks, still: also a model that thinks without saying that it can is told not to
  if (!model || model === 'auto') model = automodel.choose({ messages: [{ role: 'user', content: images.length ? 'What is this?' : 'Write a script', images }] }, await autoFacts()).name;
  const own = backends.owns(model), seat = theirs || ollama.seat(model);
  try {
    if (own) await gpu.ready(seat, { signal, notice }); else if (!theirs) await seat.wait({ signal, notice });
    const info = await ollama.modelInfo(model), settings = store.getSettings(), sig = AbortSignal.any([signal, AbortSignal.timeout(15 * 60000)].filter(Boolean)), sees = images.length && info?.vision;
    const body = { model, messages: [{ role: 'user', content: prompt, ...(sees ? { images: images.map((b) => (Buffer.isBuffer(b) ? b.toString('base64') : b)) } : {}) }], options: { temperature, num_ctx: own ? undefined : Math.min((typeof ctx === 'function' ? await ctx(model) : ctx) || 8192, info?.ctx || 1e9) }, keep_alive: settings.keepAlive || '10m', ...(schema && !own ? { format: schema } : {}) };
    if (info?.thinking || (still && !own)) body.think = false;
    for (let go = 0; ; go++) {
      let out = ''; try { for await (const part of ollama.chat(body, sig, { seat })) out += part.message?.content || ''; } catch (e) { if (body.think === undefined || !/think/i.test(String(e.message))) throw e; delete body.think; go--; continue; }
      try { return JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1)); } catch {}
      if (go) throw Object.assign(new Error('The model did not answer in the expected form. Try again, or choose another model.'), { code: 'FORM' });
    }
  } finally { if (!theirs) seat.rest(); }
}
require('./wants').init({ log, ask: (prompt, o) => askModel(prompt, { still: true, ...o }) });
motion.init({ ask: askModel, facts: autoFacts, log });
// a model that can see, for one that cannot (pages.js). None that is too large for this PC is loaded for that
require('./pages').init({ ask: async (prompt, o) => {
  if (process.env.LS_TEST && !process.env.LS_EYES) return null; // a test copy loads no model beside those of the user
  const facts = await autoFacts(); let name = ''; try { name = automodel.choose({ messages: [{ role: 'user', content: 'What is this?', images: ['x'] }] }, facts).name; } catch {}
  const m = facts.models.find((x) => x.name === name); return m?.vision && !['nofit', 'heavy'].includes(m.fit) ? askModel(prompt, { ...o, model: name }) : null;
} });
// ---- the best moments of a long video ----
const moments = require('./moments');
const publicMoments = (m) => m && { secs: m.secs, clipped: m.clipped, silent: m.silent, failed: m.failed, spoken: m.spoken, list: m.list };
handle('moments:known', ({ part }) => publicMoments(moments.known(part)));
const momentHelp = async () => {
  const model = await require('./video').audioModel(), voice = require('./voice');
  return {
    ready: async (signal) => { await gpu.clearColibri({ signal, usedByChat: colibriInUse }).catch((e) => { if (signal.aborted) throw e; }); },
    listen: (wav, signal) => voice.transcribe({ wav, engine: model || 'windows', signal, ctx: 8192 }), // the same room as askModel below takes
    choose: (q, schema, signal) => askModel(q, { model: model || 'auto', schema, signal, temperature: 0.3 }),
  };
};
handle('moments:find', async ({ part }) => { const { done, ...r } = await moments.find(part, await momentHelp()); return r; });
// ---- finished clips in one go: the best moments, upright, with captions, following the speaker ----
const roomForVideo = () => { if (((disk.space(app.getPath('userData')) || {}).free ?? Infinity) < 1024 ** 3) throw new Error('There is less than 1 GB free on this drive. Free some space first.'); };
handle('clips:batch', async (ask) => { roomForVideo(); const { done, ...r } = await require('./batch').start(ask, await momentHelp()); return r; });
handle('clips:follow', ({ part, shape }) => clips.follow(part, shape));
// ---- a topic becomes a short ----
const shorts = require('./shorts');
shorts.init({
  tell: (e) => { send('shorts:event', e); if (e.kind === 'make' && e.result?.ok) activity.add('task', `Short: made “${String(e.result.name).slice(0, 60)}”`); else if (e.result && !e.result.ok && !e.result.stopped) log('ERROR', 'short: ' + e.result.error); },
  ask: askModel,
  draw: async ({ about, kind, asks, signal, notice, onProgress, onEach }) => {
    if (store.getSettings().comfyEnabled === false) throw new Error('Pictures are made with ComfyUI, which is turned off in Settings.');
    const over = comfy.announce({ kind, about }, { chatId: 'short' });
    try { await drawAll({ asks, chatId: 'short', label: 'a short', signal, notice, onProgress: (p, i) => onProgress(i, p), onEach: (img, i, ask) => onEach(i, img, ask) }); } finally { over(); }
  },
});
handle('shorts:state', () => shorts.state());
handle('shorts:save', ({ patch }) => shorts.save(patch));
handle('shorts:new', () => shorts.fresh());
handle('shorts:pic', ({ id, file }) => shorts.setPic(id, file));
for (const k of ['write', 'draw', 'listen', 'make']) handle('shorts:' + k, ({ id } = {}) => {
  if (k === 'make') roomForVideo();
  const { done, ...r } = shorts[k](id); return r;
});
handle('shorts:stop', () => shorts.stop());
handle('clips:make', async ({ spec }) => {
  roomForVideo();
  const { done, ...r } = await clips.make(spec);
  return r;
});
handle('clips:stop', () => clips.stop());
// ---- your own characters: saved from a picture under a name, and drawn again wherever the name is ----
const characters = require('./characters');
characters.init({ tell: (l) => send('cast:event', { list: l }), ask: (q, o) => askModel(q, o) });
const fromGallery = (file) => { const n = galleryMod.plain(file), f = path.join(galleryMod.dir(), n); if (galleryMod.KIND(n) !== 'image' || !fs.existsSync(f)) throw new Error('That picture is no longer on the PC.'); return f; };
handle('cast:list', () => characters.list());
handle('cast:add', async ({ file, box, name, what, look }) => { const c = await characters.add({ file: fromGallery(file), box, name, what, look }); activity.add('task', `Characters: saved ${c.name}`); return c; });
handle('cast:look', ({ id, file, box }) => characters.describe(id ? { file: characters.get(id).file } : { file: fromGallery(file), box }));
handle('cast:edit', ({ id, name, what, look }) => characters.edit(id, { name, what, look }));
handle('cast:delete', async ({ id }) => { const { name } = characters.get(id), l = await characters.remove(id, (f) => shell.trashItem(f)); activity.add('task', `Characters: moved ${name} to the Recycle Bin`); return l; });
handle('cast:pic', ({ id }) => 'data:image/jpeg;base64,' + fs.readFileSync(characters.get(id).file).toString('base64'));
// ---- your own music: a few words become a piece, made by ComfyUI ----
const music = require('./music');
music.init({
  tell: (s, r) => {
    send('music:event', r ? { ...s, done: r } : s);
    if (r?.ok) { activity.add('task', `Music: made “${r.name}”`); tellPc('Your music is ready', r.name, 'music'); } else if (r && !r.stopped) { log('ERROR', 'music: ' + r.error); tellPc('Your music could not be made', r.error, 'music'); }
  },
  // a quick model is enough to say what suits a text. The feeling comes first, and there is no example to copy: without that everything became sad, even a puppy in the snow
  mood: async (words, { signal, notice }) => (await askModel(`Choose background music for a video with these words.\n\nThe words of the video:\n${words}\n\nFirst say in a few words how somebody who watches it feels: amused, curious, encouraged, thrilled, touched, sad, afraid? Go by what really happens in it. A tip, a funny story or something from everyday life is light, even when something goes wrong in it. Sad is only what is about loss or grief, and dark only what is about fear or danger.\nThen describe music with that same feeling, in English in 8 to 20 words: the mood, the style, two or three instruments, and whether it is slow, medium or fast. No singing. Do not name any artist, band, song or film.\n\nAnswer only with JSON like this: {"feeling": "…", "music": "…"}`,
    { model: automodel.choose({ messages: [{ role: 'user', content: 'Hello' }] }, await autoFacts()).name, schema: { type: 'object', required: ['feeling', 'music'], properties: { feeling: { type: 'string' }, music: { type: 'string' } } }, signal, notice, temperature: 0.6 })).music,
  play: async (ask, { signal, notice, onProgress }) => {
    if (store.getSettings().comfyEnabled === false) throw new Error('Music is made with ComfyUI, which is turned off in Settings.');
    const over = comfy.announce({ kind: 'music', about: 'Making music: ' + ask.title }, { chatId: 'music' });
    try { return await gpu.withGpu({ notice, signal, needComfy: true, label: 'music', keep: true }, (d) => comfy.song(ask, { signal, onStatus: notice, keep: d.kept, chatId: 'music', onProgress })); } finally { over(); }
  },
});
handle('music:state', () => music.state());
handle('music:make', async (ask) => { roomForVideo(); const { done, ...r } = await music.make(ask); return r; });
handle('music:again', async ({ id }) => { roomForVideo(); const { done, ...r } = await music.again(id); return r; });
handle('music:stop', () => music.stop());
handle('music:name', ({ id, name }) => music.rename(id, name));
handle('music:delete', async ({ id }) => { const { name } = music.get(id), l = await music.remove(id, (f) => shell.trashItem(f)); activity.add('task', `Music: moved “${name}” to the Recycle Bin`); return l; });
handle('music:sound', ({ id }) => showAs(music.get(id).file));
handle('music:save', async ({ id }) => {
  const m = music.get(id), r = await dialog.showSaveDialog(win, { defaultPath: `${m.name.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'music'}.m4a`, filters: [{ name: 'Sound', extensions: ['m4a'] }] });
  if (r.canceled || !r.filePath) return null; fs.copyFileSync(m.file, r.filePath); return r.filePath;
});
// ---- the fact check: what a script says is looked up on the web, see facts.js ----
const facts = require('./facts')({
  tell: (s, r) => {
    send('facts:event', r ? { ...s, done: r } : s); if (!r || r.stopped) return;
    if (r.ok) { const c = r.counts; activity.add('task', `Fact check: “${String(r.name).slice(0, 60)}”: ${c.ok} confirmed, ${c.wrong} contradicted, ${c.unknown} not found`); tellPc('The fact check is done', c.wrong ? `${c.wrong} contradicted, ${c.unknown} not found.` : `${c.ok} confirmed, ${c.unknown} not found.`, 'facts'); } else { log('ERROR', 'fact check: ' + r.error); tellPc('The fact check did not finish', r.error, 'facts'); }
  },
  ask: (q, o) => askModel(q, o), pick: async () => automodel.choose({ messages: [{ role: 'user', content: 'Compare this statement with these passages' }] }, await autoFacts()).name,
  search: (q, o) => tools.searchWeb(q, o), read: (u, o) => tools.readPage(u, o),
  wiki: async (q, lang, { signal } = {}) => {
    const host = /^[a-z]{2}$/.test(lang) ? lang : 'en', r = await tools.webRequest(`https://${host}.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=3&srsearch=${encodeURIComponent(q)}`, { signal: AbortSignal.any([signal, AbortSignal.timeout(20000)].filter(Boolean)), headers: { 'user-agent': 'Mozilla/5.0 LocalStudio' } }); if (!r.ok) return [];
    return ((await r.json()).query?.search || []).map((x) => ({ title: x.title, url: `https://${host}.wikipedia.org/wiki/${encodeURIComponent(x.title.replace(/ /g, '_'))}`, snippet: '' }));
  },
});
const started = async ({ done, ...r }) => r;
handle('facts:state', () => facts.state());
handle('facts:get', ({ id }) => facts.get(id));
handle('facts:check', (a) => started(facts.check(a || {})));
handle('facts:go', ({ id }) => started(facts.go(id)));
handle('facts:again', ({ id, claim }) => started(facts.again(id, claim)));
handle('facts:stop', () => facts.stop());
handle('facts:mark', ({ id, claim, mine }) => facts.mark(id, claim, mine));
handle('facts:delete', ({ id }) => { facts.drop(id); return facts.state(); });
handle('facts:text', ({ id }) => facts.written(id));
handle('facts:short', () => { const s = shorts.state(), text = (s.scenes || []).map((x) => x.say || '').filter(Boolean).join('\n'); return { text, name: s.title || 'My short', video: '' }; });
handle('facts:file', async () => { const r = await dialog.showOpenDialog(win, { title: 'The script to check', properties: ['openFile'], filters: [{ name: 'Text', extensions: ['md', 'txt', 'srt', 'docx', 'pdf'] }] }); if (r.canceled) return null; const f = r.filePaths[0]; return { text: String(await rag.extract(f)).replace(/^\d+\s*$|^[\d:,. ]+-->.*$/gm, '').slice(0, 40000), name: path.basename(f).replace(/\.\w+$/, ''), video: '' }; });
handle('facts:saveAs', async ({ id }) => { const x = facts.get(id), r = await dialog.showSaveDialog(win, { defaultPath: `${x.name.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'script'} - fact check.md`, filters: [{ name: 'Text', extensions: ['md', 'txt'] }] }); if (r.canceled || !r.filePath) return null; fs.writeFileSync(r.filePath, facts.written(id)); return r.filePath; });
const factUndo = new Set(); // only what a fact check added can be taken back this way
handle('facts:save', async ({ id }) => { const x = facts.get(id); if (!x.video) throw new Error('This check does not belong to a video on your board.'); const text = facts.written(id), r = await videos.source(x.video, text, x.block || ''); facts.saved(id, text); factUndo.add(r.undo); return r; });
handle('facts:undo', ({ id }) => { if (!factUndo.has(id)) throw new Error('That is no longer on record.'); const r = undo.restore(id, {}); if (r.ok) factUndo.delete(id); return r; });
// ---- voice notes from the phone, written out here, see jots.js ----
const jots = require('./jots')({
  get dir() { return store.dataDir(); }, tell: () => { send('jots:changed', {}); }, log: (t) => { log('INFO', 'voice notes: ' + t); },
  write: async (f, { signal, step }) => { const model = await require('./video').audioModel(), voice = require('./voice'); return clips.words(f, (wav, s) => voice.transcribe({ wav, engine: model || 'windows', signal: s, ctx: 8192 }), { signal, step }); },
  post: (m) => remote.say(m), chat: (id) => store.listChats().find((c) => c.id === id)?.title || '',
});
handle('jots:list', () => jots.list());
handle('jots:take', (n) => jots.take(n || {}));
handle('jots:add', (n) => jots.add(n || {}));
handle('jots:edit', ({ id, text, kind, done }) => jots.edit(id, { text, kind, done }));
handle('jots:again', ({ id, anew }) => (anew ? jots.anew(id) : jots.again(id)));
handle('jots:delete', ({ id }) => { jots.drop(id); return true; });
handle('jots:clear', () => jots.clearDone());
handle('jots:sound', ({ id }) => { const f = jots.sound(id); return `data:audio/${{ '.m4a': 'mp4' }[path.extname(f)] || path.extname(f).slice(1)};base64,` + fs.readFileSync(f).toString('base64'); });
// ---- the board of your videos, see videos.js. Folders and commands are only set on this PC ----
const videos = require('./videos')({
  checked: (key, file) => filmcheck.of(key, file), checking: (key) => { const s = filmcheck.state(); return s.now?.key === key ? { pct: s.now.pct } : s.wait.includes(key) ? { pct: 0 } : null; }, made: (id) => filmcheck.check('v:' + id, { auto: true }).catch((e) => log('ERROR', 'film check: ' + e.message)),
  get file() { return store.p('videos.json'); }, tell: () => send('videos:changed', {}), log: (t) => activity.add('task', t), snap: (f) => undo.snap(f, {}), snapped: (id, f) => undo.done(id, f), convert: async (from, to) => (/\.jpe?g$/i.test(from) && /\.jpe?g$/i.test(to) ? fs.promises.copyFile(from, to, fs.constants.COPYFILE_EXCL) : clips.tool('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-n', '-i', from, '-frames:v', '1', to])),
  start: (o) => jobs.start(o), stop: (id) => jobs.stop(id), job: (id) => jobs.list().find((j) => j.id === id) || null, posts: () => postqueue.list(), drafts: () => postqueue.drafts(),
  draft: async ({ file, name, about }) => {
    const ext = path.extname(file).toLowerCase(); if (!['.mp4', '.webm'].includes(ext)) throw new Error('Only .mp4 and .webm videos can wait in the Post queue.'); const to = `video-${crypto.randomUUID()}${ext}`, abs = path.join(galleryMod.dir(), to);
    fs.mkdirSync(galleryMod.dir(), { recursive: true }); await fs.promises.copyFile(file, abs); const p = await clips.probe(abs).catch(() => ({})); galleryMod.note(to, { prompt: name, label: 'My videos', secs: p.secs }); postqueue.addDraft({ file: to, name, about, secs: p.secs, w: p.w, h: p.h, from: 'My videos' }); return to;
  },
});
// ---- real photos from free archives, see archives.js ----
const archives = require('./archives')({
  web: (u, o) => tools.webRequest(u, o), ffmpeg: (args, o) => clips.tool('ffmpeg', args, o), get file() { return store.p('archives.json'); }, dir: () => galleryMod.dir(), note: (f, i) => galleryMod.note(f, i), there: (f) => fs.existsSync(path.join(galleryMod.dir(), galleryMod.plain(f))), log: (t) => activity.add('task', t),
});
const photoUndo = new Map(); // only what was put into a video's folder here can be taken out again this way
handle('archive:search', (a) => archives.search(a || {}));
handle('archive:pic', ({ id, big }) => archives.pic(id, !!big));
handle('archive:take', ({ id }) => archives.take(id));
handle('archive:kept', () => archives.kept());
handle('archive:credits', ({ ids }) => archives.credits(Array.isArray(ids) ? ids : []));
handle('archive:lacks', ({ video }) => videos.lacks(video));
handle('archive:video', async ({ id, video, as }) => { const x = await archives.take(id), r = await videos.addPic(video, path.join(galleryMod.dir(), x.file), { as: Number.isInteger(as) ? as : -1, title: x.title, credit: x.credit }), key = store.uid(); archives.used(id, r.video); photoUndo.set(key, r.undo); return { name: r.name, video: r.video, undo: key }; });
handle('archive:undo', ({ id }) => { const l = photoUndo.get(id); if (!l) throw new Error('That is no longer on record.'); for (const u of l) { const r = undo.restore(u, {}); if (!r.ok && !/Already undone/.test(r.error)) return r; } photoUndo.delete(id); send('videos:changed', {}); return { ok: true }; });
// ---- the same video in a second language, see dub.js ----
const dub = require('./dub')({
  get file() { return store.p('dub.json'); }, ask: askModel, short: () => shorts.forDub(), video: (key) => filmOf(key), listener: () => momentHelp(), clips, assemble: shorts.assemble, note: (f, i) => galleryMod.note(f, i), there: (f) => fs.existsSync(path.join(galleryMod.dir(), galleryMod.plain(f))),
  tell: (s, r) => { send('dub:event', r ? { ...s, done: r } : s); if (r?.ok && r.kind === 'make') activity.add('task', `Second language: made “${String(s.result?.name).slice(0, 60)}” in ${s.result?.to}`); else if (r && !r.ok && !r.stopped) log('ERROR', 'second language: ' + r.error); },
});
handle('dub:state', () => dub.state()); handle('dub:take', ({ key }) => dub.take(key)); handle('dub:save', ({ patch }) => dub.save(patch || {})); handle('dub:stop', () => dub.stop()); handle('dub:both', () => dub.both()); handle('dub:picture', ({ at } = {}) => dub.picture(at));
handle('dub:short', () => { const s = shorts.forDub(); return s.scenes.length && s.scenes.every((x) => x.pic || x.clip) ? s.title || 'Short' : ''; });
handle('dub:listen', () => started(dub.listen())); handle('dub:translate', (a) => started(dub.translate(a || {}))); handle('dub:hear', ({ id }) => started(dub.hear(id))); handle('dub:make', () => { roomForVideo(); return started(dub.make()); });
// ---- what works: your numbers on YouTube and TikTok, see whatworks.js ----
const works = require('./whatworks')({ get file() { return store.p('whatworks.json'); }, accounts: () => require('./social').status().accounts.map((a) => ({ id: a.id, platform: a.platform, label: a.label })), fetch: (id) => require('./social').allVideos(id), scripts: () => videos.openings(), ask: askModel, tell: (s) => { send('works:event', s); if (s.done && !s.done.ok && !s.done.stopped) log('ERROR', 'what works: ' + s.done.error); } });
handle('works:get', (a) => works.get(a || {})); handle('works:topics', (a) => started(works.topics(a || {}))); handle('works:move', (a) => works.move(a || {})); handle('works:stop', () => works.stop());
// ---- thumbnails: three designs for a video, see thumbs.js ----
const thumbs = require('./thumbs')({
  get file() { return store.p('thumbs.json'); }, get work() { return store.p('thumbpic.jpg'); }, dir: () => galleryMod.dir(), note: (f, i) => galleryMod.note(f, i), ask: askModel,
  tell: (s, r) => { send('thumbs:event', r ? { ...s, done: r } : s); if (r && !r.ok && !r.stopped) log('ERROR', 'thumbnail: ' + r.error); },
  video: async (key) => {
    const own = String(key).startsWith('v:'), v = own ? await videos.forThumb(key.slice(2)) : { ...(await filmOf(key)), pics: [] }; if (!own) { v.film = v.file; v.real = galleryMod.isReal(path.basename(v.file)); v.text = ''; }
    const p = v.film ? await clips.probe(v.film).catch(() => null) : null, s = !p && v.pics[0] ? await sizeOf(v.pics[0]).catch(() => null) : null; return { ...v, secs: p?.secs || 0, film: p?.secs ? v.film : '', wide: p ? p.w >= p.h : s ? s.w >= s.h : true };
  },
  gallery: (file) => ({ path: fromGallery(file), real: galleryMod.isReal(file) }), still: (f, at, w) => clips.still(f, at, `'min(${w},iw)'`), glance: async (f, most) => galleryMod.glance(f, most), size: (f) => sizeOf(f),
  shrink: (from, to, most) => clips.tool('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', from, '-frames:v', '1', '-vf', `setsar=1,scale='min(${most},iw)':'min(${most},ih)':force_original_aspect_ratio=decrease,format=yuvj420p`, '-q:v', '2', to]),
  draw: async ({ about, asks, signal, notice, onProgress, onEach }) => {
    if (store.getSettings().comfyEnabled === false) throw new Error('Pictures are made with ComfyUI, which is turned off in Settings.'); const over = comfy.announce({ kind: 'image', about }, { chatId: 'thumb' });
    try { await drawAll({ asks, chatId: 'thumb', label: 'a thumbnail', signal, notice, onProgress: (p) => onProgress(p), onEach: (img, i, ask) => { galleryMod.note(img.file, { prompt: ask.prompt, w: img.width, h: img.height, label: img.label, preset: img.preset }); onEach(img); } }); } finally { over(); }
  },
  toVideo: async (id, file) => { const r = await videos.addThumb(id, file), key = store.uid(); photoUndo.set(key, r.undo); return { name: r.name, video: r.video, undo: key }; },
});
const sizeOf = async (f) => { const p = await clips.probe(f); return { w: p.w, h: p.h }; };
handle('thumbs:state', () => thumbs.state()); handle('thumbs:save', ({ patch }) => thumbs.save(patch || {})); handle('thumbs:take', ({ key }) => thumbs.take(key)); handle('thumbs:new', () => thumbs.anew()); handle('thumbs:stop', () => thumbs.stop());
handle('thumbs:ideas', () => started(thumbs.ideas())); handle('thumbs:draw', () => started(thumbs.draw())); handle('thumbs:offer', () => thumbs.offer()); handle('thumbs:look', ({ n }) => thumbs.look(n)); handle('thumbs:use', ({ n, file }) => thumbs.use({ n, file })); handle('thumbs:picture', () => thumbs.picture());
handle('thumbs:keep', (a) => thumbs.keep(a || {})); handle('thumbs:toVideo', (a) => thumbs.toVideo(a || {}));
// ---- the check before posting: a finished video is watched and listened to, see filmcheck.js ----
const filmcheck = require('./filmcheck')({
  tell: (s, r) => {
    send('check:event', r ? { ...s, done: r } : s); if (!r || r.stopped) return; send('videos:changed', {});
    if (r.ok) { const t = r.found ? `${r.found} thing${r.found === 1 ? '' : 's'} to look at` : 'nothing was found'; activity.add('task', `Check of “${String(r.name).slice(0, 60)}”: ${t}`); if (r.auto && r.found) tellPc(`“${String(r.name).slice(0, 60)}” is finished`, `The check found ${t}.`, 'videos'); } else log('ERROR', 'film check: ' + r.error);
  },
  film: (key) => filmOf(key),
});
async function filmOf(key) { if (key.startsWith('v:')) return videos.forCheck(key.slice(2)); const n = galleryMod.plain(key.slice(2)), file = path.join(galleryMod.dir(), n); if (galleryMod.KIND(n) !== 'video' || !fs.existsSync(file)) throw new Error('That video is no longer in the Gallery.'); return { file, name: String(galleryMod.about(n)?.prompt || 'Video').slice(0, 90), script: '', captions: '' }; }
handle('check:get', ({ key }) => filmcheck.get(key)); handle('check:run', ({ key }) => filmcheck.check(key).then(started)); handle('check:stop', ({ key } = {}) => filmcheck.stop(key)); handle('check:okay', ({ key, what, on }) => filmcheck.okay(key, String(what || ''), !!on)); handle('check:moment', ({ key, at }) => filmcheck.moment(key, at));
const smallOf = new Map(); // folder pictures are large; a small copy is made once
handle('videos:board', ({ fresh } = {}) => videos.board(!!fresh));
handle('videos:addFolder', async ({ dir } = {}) => { const f = dir || (await dialog.showOpenDialog(win, { title: 'Choose the folder with your videos', properties: ['openDirectory'] })).filePaths?.[0]; return f ? videos.add(f) : null; });
handle('videos:dropFolder', ({ dir }) => videos.drop(dir));
handle('videos:steps', ({ group }) => videos.steps(group));
handle('videos:setSteps', ({ group, steps }) => videos.setSteps(group, steps));
handle('videos:run', ({ id, stage }) => videos.run(id, stage));
handle('videos:rest', ({ id }) => videos.rest(id));
handle('videos:stop', ({ id }) => videos.stop(id));
handle('videos:mark', ({ id, on }) => videos.mark(id, !!on));
handle('videos:queue', ({ id }) => videos.toQueue(id));
handle('videos:script', ({ id }) => videos.script(id));
handle('videos:list', ({ all } = {}) => videos.list(!!all));
handle('videos:folder', async ({ id }) => { const v = await videos.one(id); if (!process.env.LS_TEST) await shell.openPath(v.dir); return true; });
handle('videos:watch', async ({ id }) => showAs(await videos.film(id)));
handle('videos:thumb', async ({ id }) => {
  const f = await videos.thumb(id); if (!f) return ''; const st = fs.statSync(f), k = f + st.mtimeMs; if (!smallOf.has(k)) { const im = await nativeImage.createThumbnailFromPath(f, { width: 480, height: 480 }).catch(() => nativeImage.createFromPath(f)); if (im.isEmpty()) return ''; if (smallOf.size > 200) smallOf.delete(smallOf.keys().next().value); smallOf.set(k, 'data:image/jpeg;base64,' + im.resize({ width: Math.min(360, im.getSize().width) }).toJPEG(80).toString('base64')); } return smallOf.get(k);
});
handle('clips:state', () => clips.state());
handle('clips:last', async ({ file }) => { const b = await clips.ending(galleryMod.plain(file)); return b ? 'data:image/jpeg;base64,' + b.toString('base64') : ''; });

// ---- gallery: every picture and video the models made ----
const chatFor = (chatId) => { if (chatId && store.getChat(chatId)) return chatId; const s = store.getSettings(), id = store.createChat({ model: s.defaultModel || s.recentModels?.[0] || '' }).id; send('chats:changed'); return id; };
// change, enlarge or animate a picture from the images folder; the result lands in the given chat or a new one
handle('image:edit', async ({ chatId, file, op, prompt, preset, paint, cast, full, keepOut }) => {
  if (!editsMod.CHANGES.includes(op)) throw new Error('Unknown kind of change.');
  const n = galleryMod.plain(file);
  checkSource(op, n); if (op === 'continue') await clips.canGoOn(n);
  paint = op === 'edit' ? mask.check(paint) || undefined : undefined;
  if (op === 'edit' && !paint && !String(prompt || '').trim()) throw new Error('Say what to change.');
  if (store.getSettings().comfyEnabled === false) throw new Error('ComfyUI is turned off in Settings.');
  const id = chatFor(chatId);
  await handlers.get('image:generate')({ chatId: id, prompt, op, source: n, preset, paint, cast, full, keepOut });
  return { chatId: id };
});
// a photo of your own, copied into the images folder so it can be worked on
handle('image:import', ({ data }) => galleryMod.own(data, store.uid()));
// the picture a chat is about, as a file that can be worked on; image: one that is attached but not sent yet
handle('chat:picfile', ({ chatId, image, text }) => { const r = image ? galleryMod.own(image) : galleryMod.fromChat(store.getChat(chatId), text, true); if (!r) throw new Error(text ? 'This chat has no such picture.' : 'That picture is no longer on the PC.'); return r; });
handle('gallery:list', (a) => galleryMod.list(a || {}));
const smallPic = async (file, width) => (galleryMod.KIND(galleryMod.plain(file)) === 'video' ? clips.poster(file, width).catch(() => null) : galleryMod.thumb(file, width));
handle('gallery:thumb', async ({ file, width }) => { const b = await smallPic(file, width === 480 ? 480 : 240); return b ? 'data:image/jpeg;base64,' + b.toString('base64') : null; });
handle('gallery:fav', ({ file, on }) => galleryMod.setFav(file, !!on));
handle('gallery:delete', async ({ file }) => { await galleryMod.remove(file, (f) => shell.trashItem(f)); activity.add('task', `Gallery: moved ${galleryMod.plain(file)} to the Recycle Bin`); return true; });
handle('gallery:open', ({ file }) => { const n = galleryMod.plain(file); if (!galleryMod.KIND(n)) throw new Error('Not a picture or video.'); shell.showItemInFolder(path.join(galleryMod.dir(), n)); return true; });
// "Make another": the same request again with a new random seed, in a given chat or a new one
handle('gallery:again', async ({ file, chatId, count, full }) => {
  const info = galleryMod.meta(true).get(galleryMod.plain(file));
  if (info?.op) return handlers.get('image:edit')({ chatId, file: info.source, op: info.op, prompt: info.prompt, preset: info.preset, paint: info.paint, cast: info.cast, full: String(full || '').trim() || info.full, keepOut: info.keepOut });
  if (!info || !info.prompt) throw new Error('The request for this file is not saved, so it cannot be repeated.');
  const id = chatFor(chatId);
  await handlers.get('image:generate')({ chatId: id, prompt: info.prompt, negative: info.negative, width: info.w, height: info.h, kind: galleryMod.KIND(file) === 'video' ? 'video' : 'image', preset: info.preset, count, cast: info.cast });
  return { chatId: id };
});

// ---- chat doctor ----
const doctorMod = require('./doctor');
handle('doctor:check', ({ chatId }) => { const c = store.getChat(chatId); if (!c) throw new Error('Chat not found'); return doctorMod.diagnose(c); });
handle('doctor:fix', ({ chatId, ids }) => {
  const c = store.getChat(chatId); if (!c) throw new Error('Chat not found');
  if (runs.has(chatId)) throw new Error('Wait for the reply to finish first.');
  const done = doctorMod.fix(c, (Array.isArray(ids) ? ids : []).map(String).filter((x) => ['nul', 'big', 'pics', 'dangling', 'errors'].includes(x)));
  store.saveChat(c); send('chats:changed'); send('chat:external', { chatId });
  activity.add('task', `Chat doctor repaired "${c.title}": ` + (Object.entries(done).map(([k, v]) => `${k} ${v}`).join(', ') || 'nothing to change'));
  return { done, check: doctorMod.diagnose(c) };
});

// ---- GPU guard ----
const guardMod = require('./guard');
let guardControl = guardMod.control, guardBusy = false;
const guardGet = () => guardMod.clean(store.getSettings().gpuGuard);
handle('guard:get', async () => ({ ...guardGet(), temp: await guardMod.temp(), paused: jobs.list().filter((j) => j.paused).map((j) => ({ id: j.id, title: j.title, why: j.pausedWhy })) }));
handle('guard:set', (p = {}) => { const v = guardMod.clean({ ...guardGet(), ...p }); store.setSettings({ gpuGuard: v }); send('gpu:changed'); return v; });
function guardEvent(e) {
  const word = e.kind === 'paused' ? 'paused' : 'resumed', text = `“${e.job.title}” ${word}: ${e.reason}.`;
  log('INFO', 'gpu guard: ' + text); activity.add('task', 'GPU guard: ' + text, e.job.chatId || undefined);
  if (!quietHeld('tasks', `GPU job ${word}`, text, { urgent: !!e.forced })) remote.alert('tasks', `GPU job ${word}`, text, e.job.chatId ? { chatId: e.job.chatId } : {});
}
async function guardCheck(sample) {
  const cfg = guardGet(); if (!cfg.on || guardBusy) return null;
  if (!jobs.list().some((j) => j.status === 'running')) return null;
  guardBusy = true;
  try { return await jobs.guardTick({ cfg, sample: sample || { temp: await guardMod.temp(), apps: cfg.apps.length ? await guardMod.running() : [] }, guard: guardMod, control: guardControl, onEvent: guardEvent }); }
  catch (e) { log('WARN', 'gpu guard: ' + (e.message || e)); return null; }
  finally { guardBusy = false; }
}

// ---- setup files: templates, pipelines, watch folders and job settings, to keep or move ----
const bundleMod = require('./bundle');
const clampN = (lo, hi) => (v) => Math.max(lo, Math.min(hi, Math.round(+v || 0)));
const setupCleaners = () => ({ safeSchedule: safemode.clean, morningReport: morningClean, gpuGuard: guardMod.clean, watch: watchMod.clean,
  quietHours: (v) => { const Q = require('./quiet'); return { on: !!v.on, from: Q.hm(v.from) >= 0 ? v.from : '23:00', to: Q.hm(v.to) >= 0 ? v.to : '07:00', urgent: v.urgent !== false, through: (Array.isArray(v.through) ? v.through : []).map(String).slice(0, 12) }; },
  jobBudgetMin: clampN(0, 1440), jobStallMin: clampN(0, 600), jobsNightHour: clampN(0, 23), jobAlertDone: (v) => (['all', 'failed', 'off'].includes(v) ? v : 'all'), jobsAutoResume: (v) => !!v });
const setupNow = () => { const s = store.getSettings(); return { jobTemplates: s.jobTemplates || [], pipelines: s.pipelines || [], watchRules: s.watchRules || [] }; };
handle('setup:export', async ({ path: file, portable } = {}) => {
  if (!file) { const r = await dialog.showSaveDialog(win, { defaultPath: `ai-studio-setup${portable ? '-portable' : ''}-${new Date().toISOString().slice(0, 10)}.json`, filters: [{ name: 'A. I. Studio setup', extensions: ['json'] }] }); if (r.canceled || !r.filePath) return null; file = r.filePath; }
  const b = bundleMod.exportBundle(store.getSettings(), { portable: !!portable });
  fs.writeFileSync(file, JSON.stringify(b.file, null, 2));
  return { file, portable: !!portable, counts: b.counts, warnings: b.warnings };
});
handle('setup:pick', async () => { const r = await dialog.showOpenDialog(win, { title: 'Choose a setup file', properties: ['openFile'], filters: [{ name: 'A. I. Studio setup', extensions: ['json'] }] }); return r.canceled ? null : r.filePaths[0]; });
const setupRead = (file) => { let d; try { d = JSON.parse(fs.readFileSync(String(file), 'utf8')); } catch { throw new Error('That file is not a setup file.'); } return bundleMod.read(d); };
handle('setup:preview', ({ path: file }) => ({ file, ...bundleMod.plan(setupNow(), setupRead(file)) }));
handle('setup:import', ({ path: file, only } = {}) => {
  const d = setupRead(file), r = bundleMod.apply(setupNow(), d, only || {}, { uid: store.uid, cleaners: setupCleaners() });
  store.setSettings(r.patch); send('gpu:changed'); activity.add('task', `Setup file imported: ${r.added.templates} template(s), ${r.added.pipelines} pipeline(s), ${r.added.watch} watch folder(s), ${r.added.settings} setting(s)`);
  return r.added;
});
handle('cleanup:selftest', async () => { const r = await cleanup.selfTest((f) => shell.trashItem(f)); activity.add('task', 'Recycle Bin test for cleanup rules: ' + (r.ok ? 'worked' : 'FAILED')); return r; });
// ---- job output, disk cleanup, morning report ----
const cleanup = require('./cleanup');
handle('jobs:output', ({ id }) => jobs.output(id));
handle('cleanup:list', () => cleanup.rules());
handle('cleanup:save', (r) => { const rule = cleanup.clean(r); store.setSettings({ cleanupRules: [...cleanup.rules().filter((x) => x.id !== rule.id), rule] }); return rule; });
handle('cleanup:delete', ({ id }) => { store.setSettings({ cleanupRules: cleanup.rules().filter((x) => x.id !== id) }); return true; });
handle('cleanup:preview', ({ id, dir, keep }) => { const r = id ? cleanup.rules().find((x) => x.id === id) : { dir, keep }; if (!r) throw new Error('That rule is gone.'); const p = cleanup.plan(r); return { ...p, remove: p.remove.slice(0, 200), more: Math.max(0, p.remove.length - 200), count: p.remove.length }; });
handle('cleanup:run', async ({ id }) => {
  const r = cleanup.rules().find((x) => x.id === id); if (!r) throw new Error('That rule is gone.');
  const res = await cleanup.run(r, (f) => shell.trashItem(f));
  activity.add('task', `Cleanup “${r.name}”: ${res.removed} file(s) ${res.recycled ? 'moved to the Recycle Bin' : 'deleted'}, ${(res.bytes / 1048576).toFixed(0)} MB freed${res.failed ? `, ${res.failed} could not be removed` : ''}`);
  return res;
});
const morningClean = (m = {}) => ({ on: !!m.on, time: /^([01]?\d|2[0-3]):[0-5]\d$/.test(String(m.time || '')) ? String(m.time).padStart(5, '0') : '07:30' });
const morningState = () => ({ ...morningClean(store.getSettings().morningReport), last: store.readJSON(store.p('morning-report.json'), null) });
function morningBuild() { const s = store.getSettings(); return morning.build({ since: Math.max(Number(s.morningLast) || 0, Date.now() - 24 * 3600000), pendingAsks: pending.size, held: require('./quiet').held(0) }); }
function morningCheck(now = new Date()) {
  const m = morningClean(store.getSettings().morningReport); if (!m.on) return false;
  const key = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
  if (store.getSettings().morningKey === key) return false;
  const [hh, mm] = m.time.split(':').map(Number), due = new Date(now); due.setHours(hh, mm, 0, 0);
  if (now < due) return false;
  if (now - due > 6 * 3600000) { store.setSettings({ morningKey: key }); return false; } // the PC was off at report time
  const r = morningBuild();
  require('./quiet').clear();
  store.writeJSON(store.p('morning-report.json'), r);
  remote.alert('summary', 'Morning report: ' + r.headline, r.text.split('\n').slice(0, 4).join('\n'), {});
  store.setSettings({ morningKey: key, morningLast: Date.now() });
  activity.add('summary', 'Morning report: ' + r.headline);
  return true;
}
handle('report:state', () => morningState());
const quietState = () => { const q = store.getSettings().quietHours || {}, Q = require('./quiet'); return { on: !!q.on, from: q.from || '23:00', to: q.to || '07:00', urgent: q.urgent !== false, through: q.through || [], now: Q.inWindow(q), held: Q.held(0).length }; };
handle('quiet:get', () => quietState());
handle('quiet:set', ({ on, from, to, urgent }) => {
  const Q = require('./quiet'), cur = store.getSettings().quietHours || {};
  from = from === undefined ? (cur.from || '23:00') : String(from); to = to === undefined ? (cur.to || '07:00') : String(to);
  if (Q.hm(from) < 0 || Q.hm(to) < 0) throw new Error('Times look like 23:00 and 07:00.');
  if (Q.hm(from) === Q.hm(to)) throw new Error('The two times must be different.');
  store.setSettings({ quietHours: { on: on === undefined ? !!cur.on : !!on, from, to, urgent: urgent === undefined ? cur.urgent !== false : !!urgent, through: cur.through || [] } });
  return quietState();
});
handle('report:set', ({ on, time }) => { const cur = morningClean(store.getSettings().morningReport); store.setSettings({ morningReport: morningClean({ on: on === undefined ? cur.on : on, time: time ?? cur.time }) }); return morningState(); });
handle('report:build', () => morningBuild());
const morning = require('./morning');
// ---- settings only: a small file to carry to a new PC (no chats, no connectors, no keys) ----
const LITE_KEYS = ['quietHours', 'pipelines', 'cleanupRules', 'morningReport', 'jobBudgetMin', 'jobTemplates', 'projectPresets', 'safeSchedule', 'jobStallMin', 'jobAlertDone', 'jobsNightHour', 'jobsAutoResume', 'colibriIdleMin', 'gpuHandoff', 'comfyEnabled', 'comfyDir', 'builtin'];
const stripSecrets = (v) => JSON.parse(JSON.stringify(v, (k, x) => (/key|token|secret|password/i.test(k) && typeof x === 'string' ? undefined : x)));
handle('settings:exportLite', async ({ path: file } = {}) => {
  if (!file) { const r = await dialog.showSaveDialog(win, { defaultPath: `ai-studio-settings-${new Date().toISOString().slice(0, 10)}.json`, filters: [{ name: 'A. I. Studio settings', extensions: ['json'] }] }); if (r.canceled || !r.filePath) return null; file = r.filePath; }
  const s = store.getSettings(), out = {};
  for (const k of LITE_KEYS) if (s[k] !== undefined) out[k] = stripSecrets(s[k]);
  fs.writeFileSync(file, JSON.stringify({ app: 'A. I. Studio settings', version: 1, saved: Date.now(), settings: out }, null, 2));
  return { file, keys: Object.keys(out), templates: (out.jobTemplates || []).length, presets: Object.keys(out.projectPresets || {}).length };
});
handle('settings:importLite', async ({ path: file } = {}) => {
  if (!file) { const r = await dialog.showOpenDialog(win, { title: 'Choose a settings file', properties: ['openFile'], filters: [{ name: 'A. I. Studio settings', extensions: ['json'] }] }); if (r.canceled || !r.filePaths[0]) return null; file = r.filePaths[0]; }
  let d; try { d = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw new Error('That file is not a settings file.'); }
  if (!d || d.app !== 'A. I. Studio settings' || typeof d.settings !== 'object') throw new Error('That file is not an A. I. Studio settings file.');
  const patch = {}, took = [];
  for (const k of LITE_KEYS) if (d.settings[k] !== undefined) {
    let v = stripSecrets(d.settings[k]);
    if (k === 'jobTemplates') v = (Array.isArray(v) ? v : []).filter((t) => t && t.name && t.command).map((t) => ({ id: String(t.id || store.uid()), name: String(t.name).slice(0, 60), command: String(t.command), cwd: String(t.cwd || ''), minutes: Math.max(1, Math.min(240, Math.round(+t.minutes || 60))), comfy: t.comfy !== false, outDir: String(t.outDir || ''), retries: Math.max(0, Math.min(3, Math.round(+t.retries || 0))), retryWait: Math.max(1, Math.min(240, Math.round(+t.retryWait || 10))) }));
    if (k === 'safeSchedule') v = safemode.clean(v);
    if (k === 'quietHours') { const Q = require('./quiet'); v = { on: !!v.on, from: Q.hm(v.from) >= 0 ? v.from : '23:00', to: Q.hm(v.to) >= 0 ? v.to : '07:00', urgent: v.urgent !== false, through: (Array.isArray(v.through) ? v.through : []).map(String).slice(0, 12) }; }
    if (k === 'cleanupRules') v = (Array.isArray(v) ? v : []).map((r) => { try { return cleanup.clean(r); } catch { return null; } }).filter(Boolean);
    if (k === 'morningReport') v = morningClean(v);
    if (k === 'pipelines') v = (Array.isArray(v) ? v : []).filter((p) => p && p.name && Array.isArray(p.steps) && p.steps.length).map((p) => ({ id: String(p.id || store.uid()), name: String(p.name).slice(0, 60), steps: p.steps.map(String).slice(0, 12) }));
    if (k === 'jobBudgetMin') v = Math.max(0, Math.min(1440, Math.round(+v || 0)));
    if (k === 'jobTemplates') { const have = tplList(), ids = new Set(have.map((t) => t.id)); v = [...have, ...v.filter((t) => !ids.has(t.id))]; }
    patch[k] = v; took.push(k);
  }
  if (!took.length) throw new Error('That file has no settings in it.');
  store.setSettings(patch); safeTick(true); send('gpu:changed');
  activity.add('task', `Settings loaded from a file (${took.length} groups)`);
  return { keys: took };
});
// ---- safe mode ----
const safemode = require('./safemode');
handle('safe:get', () => safemode.active());
handle('safe:state', () => safemode.state());
handle('safe:schedule', ({ on, from, to }) => {
  const cur = safemode.schedule(), next = safemode.clean({ on: on === undefined ? cur.on : on, from: from ?? cur.from, to: to ?? cur.to });
  store.setSettings({ safeSchedule: next }); safeTick(true);
  activity.add('task', next.on ? `Safe mode will switch on by itself from ${next.from} to ${next.to}` : 'Safe mode schedule turned off');
  return safemode.state();
});
let lastSafe = null;
function safeTick(force) {
  const now = safemode.active();
  if (lastSafe !== null && now !== lastSafe) activity.add('task', now ? 'Safe mode switched on (scheduled hours)' : 'Safe mode switched off (scheduled hours ended)');
  if (force || now !== lastSafe) send('safe:changed');
  lastSafe = now;
}
if (!process.env.LS_TEST) setInterval(() => safeTick(false), 30000);
handle('safe:set', ({ on }) => { store.setSettings({ safeMode: !!on }); safeTick(true); activity.add('task', on ? 'Safe mode turned on: every action asks first' : 'Safe mode turned off'); send('safe:changed'); send('goals:changed'); if (!on) autogoals.next().catch(() => {}); return !!on; });
// ---- search everything: messages, tool results, the audit log and GPU jobs ----
handle('search:all', ({ q }) => {
  q = String(q || '').trim().toLowerCase();
  const out = { chats: [], tools: [], audit: [], jobs: [] };
  if (q.length < 2) return out;
  const snip = (t) => { const i = String(t).toLowerCase().indexOf(q); return i < 0 ? '' : (i > 50 ? '…' : '') + String(t).slice(Math.max(0, i - 50), i + q.length + 90).replace(/\s+/g, ' ') + (String(t).length > i + q.length + 90 ? '…' : ''); };
  for (const meta of store.listChats()) {
    const c = store.getChat(meta.id); if (!c) continue;
    for (const m of c.messages) {
      const t = m.content || ''; if (!t) continue;
      const s = snip(t); if (!s) continue;
      const row = { chatId: c.id, chat: c.title, ts: m.ts || c.updated, snippet: s };
      if (m.role === 'tool') { if (out.tools.length < 40) out.tools.push({ ...row, tool: m.name || 'tool' }); }
      else if (m.role === 'user' || m.role === 'assistant') { if (out.chats.length < 40) out.chats.push({ ...row, role: m.role }); }
    }
  }
  for (const a of audit.list({ limit: 40, q })) out.audit.push({ chatId: a.chatId, chat: a.chat, ts: a.t, tool: a.tool, flag: a.flag || '', snippet: snip(a.args?.command || a.args?.path || JSON.stringify(a.args || {})) || snip(a.result) || String(a.args?.command || a.args?.path || '').slice(0, 120) });
  const memoHit = (m) => m && (snip(m.text) || ((m.tags || []).some((t) => t.includes(q.replace(/^#/, ''))) ? '#' + m.tags.join(' #') : ''));
  const seen = new Set();
  for (const j of jobs.list()) { const s = snip(j.title) || snip(j.command) || memoHit(j.memo) || snip(j.tail); if (s && out.jobs.length < 20) { seen.add(j.id); out.jobs.push({ id: j.id, chatId: j.chatId, title: j.title, status: j.status, ts: j.ended || j.started, snippet: s, note: j.memo ? (j.memo.text || '') : '' }); } }
  for (const h of require('./jobhistory').list(300)) { if (seen.has(h.id) || !h.memo) continue; const s = memoHit(h.memo); if (s && out.jobs.length < 20) out.jobs.push({ id: h.id, chatId: '', title: h.title, status: h.status, ts: h.ended, snippet: s, note: h.memo.text || '' }); }
  for (const k of Object.keys(out)) out[k].sort((a, b) => (b.ts || 0) - (a.ts || 0));
  return out;
});
handle('jobs:retry', ({ id, resume, night }) => jobs.retry(String(id), { resume: !!resume, runAt: night ? jobs.tonight() : 0 }));
handle('jobs:move', ({ id, dir }) => jobs.move(String(id), +dir < 0 ? -1 : 1));
handle('jobs:schedule', ({ id, at, night }) => jobs.schedule(String(id), night ? jobs.tonight() : +at || 0));
handle('jobs:set', ({ autoResume, nightHour, stallMin, alertDone, budgetMin }) => { const p = {}; if (budgetMin !== undefined) p.jobBudgetMin = Math.max(0, Math.min(1440, Math.round(+budgetMin || 0))); if (stallMin !== undefined) p.jobStallMin = Math.max(0, Math.min(600, Math.round(+stallMin || 0))); if (['all', 'failed', 'off'].includes(alertDone)) p.jobAlertDone = alertDone; if (typeof autoResume === 'boolean') p.jobsAutoResume = autoResume; if (nightHour !== undefined) p.jobsNightHour = Math.max(0, Math.min(23, Math.round(+nightHour || 0))); store.setSettings(p); send('gpu:changed'); return true; });
// ---- what each chat may do without asking ----
const ruleLabel = (key) => { const [c, t] = String(key).split(':'); return { key, connector: c, tool: t, label: String(t || key).replace(/_/g, ' ') }; };
handle('rules:list', () => {
  const out = [];
  for (const meta of store.listChats()) {
    const c = store.getChat(meta.id); if (!c) continue;
    const keys = [...(allowed.get(c.id) || [])], shell = c.shell && c.shell.mode !== 'ask' ? c.shell : null;
    if (keys.length || shell) out.push({ chatId: c.id, chat: c.title, project: c.project || '', rules: keys.map(ruleLabel), shell: shell ? { mode: shell.mode, allow: shell.allow || [] } : null });
  }
  return out;
});
handle('rules:revoke', ({ chatId, key }) => { const s = allowed.get(chatId); if (s) s.delete(key); send('chats:changed'); return true; });
handle('rules:revokeAll', ({ chatId }) => { allowed.delete(chatId); const c = store.getChat(chatId); if (c && c.shell) { c.shell = shellpolicy.clean({ mode: 'ask' }); store.saveChat(c); } send('chats:changed'); return true; });
// ---- time and tool use per chat ----
handle('stats:chats', () => {
  const rows = new Map(), row = (id, title) => { if (!rows.has(id)) rows.set(id, { chatId: id, chat: title || 'A chat', replies: 0, tokens: 0, genMs: 0, calls: 0, flagged: 0, jobs: 0, gpuMs: 0, last: 0 }); return rows.get(id); };
  for (const meta of store.listChats()) {
    const c = store.getChat(meta.id); if (!c) continue;
    const r = row(c.id, c.title);
    for (const m of c.messages) if (m.role === 'assistant' && m.stats) { r.replies++; r.tokens += m.stats.tokens || 0; r.genMs += m.stats.totalMs || 0; r.last = Math.max(r.last, m.ts || 0); }
  }
  for (const a of audit.list({ limit: 5000 })) { if (!a.chatId || !rows.has(a.chatId)) continue; const r = rows.get(a.chatId); r.calls++; if (a.flag) r.flagged++; r.last = Math.max(r.last, a.t || 0); }
  for (const j of jobs.list()) { if (!j.chatId || !rows.has(j.chatId)) continue; const r = rows.get(j.chatId); r.jobs++; if (j.begun) r.gpuMs += Math.max(0, (j.ended || Date.now()) - j.begun); }
  return [...rows.values()].filter((r) => r.replies || r.calls || r.jobs).sort((a, b) => (b.genMs + b.gpuMs) - (a.genMs + a.gpuMs)).slice(0, 40);
});
// ---- save the audit log as a file ----
const csvCell = (v) => { const s = String(v ?? '').replace(/\r?\n/g, ' '); return /[",]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
handle('audit:export', async ({ filter, q, format, file } = {}) => {
  const rows = audit.list({ limit: 5000, filter: filter || 'all', q: q || '' });
  const fmt = format === 'json' ? 'json' : 'csv';
  let target = file;
  if (!target) {
    const r = await dialog.showSaveDialog(win, { defaultPath: `ai-studio-audit-${new Date().toISOString().slice(0, 10)}.${fmt}`, filters: [{ name: fmt.toUpperCase(), extensions: [fmt] }] });
    if (r.canceled || !r.filePath) return null;
    target = r.filePath;
  }
  const body = fmt === 'json' ? JSON.stringify(rows.map((r) => ({ time: new Date(r.t).toISOString(), ...r })), null, 2)
    : ['time,chat,model,connector,tool,decision,flag,what,result', ...rows.map((r) => [new Date(r.t).toISOString(), r.chat, r.model, r.connector, r.tool, r.decision, r.flag, r.args?.command || r.args?.path || r.args?._clipped || JSON.stringify(r.args || {}), r.result].map(csvCell).join(','))].join('\r\n');
  fs.writeFileSync(target, body, 'utf8');
  return { ok: true, path: target, count: rows.length };
});
handle('jobs:stop', ({ id }) => jobs.stop(id));
handle('jobs:clear', () => { jobs.clearFinished(); return true; });

// a background GPU job ended: tell the user, and leave a note in the chat that started it
// a running job that has printed nothing for a long time
function jobStalled(j) {
  const text = `“${j.title}” has printed nothing for ${j.quiet} minutes. It may be stuck.`;
  log('WARN', 'gpu job stalled: ' + text);
  activity.add('task', 'GPU job may be stuck: ' + text, j.chatId || undefined);
  if ((store.getSettings().jobAlertDone || 'all') === 'off') return;
  if (quietHeld('tasks', 'GPU job may be stuck', text, { urgent: true })) return;
  remote.alert('tasks', 'GPU job may be stuck', text, j.chatId ? { chatId: j.chatId, failed: true, urgent: true } : { urgent: true });
  if (Notification.isSupported() && !process.env.LS_TEST) { try { const n = new Notification({ title: 'GPU job may be stuck', body: text, icon: appIcon() }); n.on('click', showWin); n.show(); } catch {} }
}
function jobFinished(j, did) {
  try { videos.over(j); } catch (e) { log('ERROR', 'videos: ' + e.message); }
  try { require('./jobhistory').record(j); } catch {}
  const word = { done: 'finished', failed: 'failed', stopped: 'was stopped', interrupted: 'was interrupted' }[j.status] || j.status;
  log(j.status === 'failed' ? 'ERROR' : 'INFO', `gpu job "${j.title}" ${word}`);
  activity.add('task', `GPU job “${j.title}” ${word}${j.retryAt ? `. Trying again at ${new Date(j.retryAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : ''}`, j.chatId || undefined);
  const tell = (store.getSettings().jobAlertDone || 'all'); // all | failed | off
  const bad = ['failed', 'interrupted'].includes(j.status);
  const wantTell = tell === 'all' || (tell === 'failed' && bad), held = wantTell && quietHeld('tasks', `GPU job ${word}`, j.title, { urgent: bad });
  if (wantTell && !held) remote.alert('tasks', `GPU job ${word}`, j.title, j.chatId ? { chatId: j.chatId, failed: j.status === 'failed', urgent: bad } : { urgent: bad });
  if (wantTell && !held && Notification.isSupported() && (!win || !win.isVisible() || !win.isFocused())) { try { const n = new Notification({ title: `GPU job ${word}`, body: j.title, icon: appIcon() }); n.on('click', showWin); n.show(); } catch {} }
  if (!j.chatId) return;
  const note = () => {
    const chat = store.getChat(j.chatId); if (!chat) return;
    if (runs.has(chat.id)) return setTimeout(note, 15000); // never into the middle of a reply, between a tool call and its result
    const mins = j.begun && j.ended ? Math.max(1, Math.round((j.ended - j.begun) / 60000)) : 0;
    chat.messages.push({ id: store.uid(), role: 'assistant', model: chat.model, ts: Date.now(), system: true,
      content: `${j.status === 'done' ? '✅' : '⚠️'} GPU job “${j.title}” ${word}${mins ? ` after about ${mins} min` : ''}${j.exit !== undefined && j.exit !== null ? ` (exit ${j.exit})` : ''}. ${did || ''}${j.tail ? '\n\nEnd of its output:\n```\n' + j.tail.slice(-900).trim() + '\n```' : ''}` });
    store.saveChat(chat); send('chats:changed');
    if (!jobs.waitsFor(chat.id)) goalrun.jobOver(chat); // a goal that waited for it goes on
  };
  note();
}

// give Colibri's memory back after it has sat idle for the time set in Settings
const colibriInUse = () => [...runs.keys()].some((id) => backends.owns(store.getChat(id)?.model));
function idleCheck() {
  const min = Math.max(0, +store.getSettings().colibriIdleMin || 0);
  gpu.idleCheck(colibriInUse).then((stopped) => {
    if (stopped) { log('INFO', `colibri: unloaded after ${min} idle minute(s)`); activity.add('colibri', `Colibri unloaded after ${min} idle minute(s), to free memory`); }
  }).catch(() => {});
}
handle('queue:check', ({ id }) => postqueue.checkNow(id));
handle('queue:pickFile', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Choose a video to post', properties: ['openFile'], filters: [{ name: 'Video', extensions: ['mp4', 'mov', 'webm', 'mkv', 'm4v'] }] });
  return r.canceled ? '' : r.filePaths[0];
});
// a model writes a title and caption for each chosen account, from your description (it cannot watch the video)
handle('queue:draft', async ({ model, about, targets }) => {
  if (!String(about || '').trim()) throw new Error('Say what is in the video first.');
  const seat = ollama.seat(model);
  try {
    await seat.wait(); if (backends.owns(model)) await backends.ensureRunning(() => {});
    const info = await ollama.modelInfo(model);
    const settings = store.getSettings();
    const ask = `Write a title and a caption for posting one short video to these accounts:\n${targets.map((t, i) => `${i}: ${t.platform} account "${t.label}"`).join('\n')}\n\nWhat is in the video: ${String(about).slice(0, 2000)}\n\nSuit each platform. Title under 90 characters. Caption of one to three sentences with a few hashtags. Do not invent facts that are not in the description. Answer with JSON only, keyed by the account number: {"0":{"title":"...","caption":"..."}}`;
    const body = { model, messages: [{ role: 'user', content: ask }], options: { temperature: 0.7, num_ctx: backends.owns(model) ? undefined : Math.min(settings.numCtx || 8192, info?.ctx || 1e9) }, keep_alive: settings.keepAlive || '10m' };
    if (info?.thinking) body.think = false;
    let out = '';
    for await (const part of ollama.chat(body, AbortSignal.timeout(6 * 60000), { seat })) out += part.message?.content || '';
    let j = null;
    try { j = JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1)); } catch {}
    if (!j) throw new Error('The model did not answer in the expected form. Try again or pick another model.');
    return targets.map((t, i) => ({ title: String(j[i]?.title || ''), caption: String(j[i]?.caption || '') }));
  } finally { seat.rest(); }
});

// ---------- phone access ----------
let awake = null;
// A sleeping PC cannot be reached, so while phone access is on it can be asked to stay awake.
function keepAwake() {
  const want = (remote.on() && store.getSettings().remoteAwake !== false) || goalrun.busy() || goaltest.busy(); // nor may it fall asleep in the middle of a goal
  if (want && awake === null) awake = powerSaveBlocker.start('prevent-app-suspension');
  else if (!want && awake !== null) { powerSaveBlocker.stop(awake); awake = null; }
}
const phonePort = () => Number(store.getSettings().remotePort) || 8765;
async function phoneStatus() {
  const s = store.getSettings();
  const login = app.getLoginItemSettings({ args: ['--hidden'] });
  return { enabled: !!s.remoteEnabled, on: remote.on(), error: remote.error(), shell: !!s.remoteShell, startup: { wanted: !!s.launchAtLogin, registered: !!(login.openAtLogin || login.executableWillLaunchAtLogin), packaged: app.isPackaged }, tray: s.trayMode !== false, awake: s.remoteAwake !== false, port: phonePort(), devices: remote.devices(), tailscale: await remote.tailscale(phonePort()) };
}
async function phoneSwitch(on) {
  if (on) await remote.start(phonePort());
  else { await remote.unserve(phonePort()); await remote.stop(); }
  keepAwake();
}
handle('remote:status', phoneStatus);
handle('remote:set', async ({ enabled, shell: allowShell, awake: stayAwake }) => {
  const patch = {};
  if (enabled !== undefined) patch.remoteEnabled = !!enabled;
  if (allowShell !== undefined) patch.remoteShell = !!allowShell;
  if (stayAwake !== undefined) patch.remoteAwake = !!stayAwake;
  store.setSettings(patch);
  if (enabled !== undefined) { await phoneSwitch(!!enabled); log('INFO', `phone access switched ${enabled ? 'on' : 'off'}`); }
  keepAwake();
  return phoneStatus();
});
handle('remote:pair', () => { if (!remote.on()) throw new Error('Switch phone access on first.'); return remote.newCode(); });
handle('remote:revoke', ({ id }) => remote.revoke(id));
handle('remote:serve', () => remote.serve(phonePort()));
function startPhoneAccess() {
  remote.init({
    userData: app.getPath('userData'), version: app.getVersion(), log,
    settings: () => store.getSettings(), chat: (id) => store.getChat(id), icon: (size) => icon.png(size),
    call: async (name, arg) => handlers.get(name)(arg || {}),
    runningIds: () => [...runs.keys()], approvals: () => [...pending.values()].map((p) => p.req),
    changed: () => send('remote:changed'),
    fetch: (u, o) => net.fetch(u, o), // not the plain one: antivirus that inspects HTTPS breaks that one
    mediaPath: (f) => comfy.filePath(f), song: (id) => music.get(id).file, film: (id) => videos.film(id), jot: (id) => jots.sound(id), thumb: (f, w) => smallPic(f, w),
    external: (chatId) => send('chat:external', { chatId }), // the window reloads a chat the phone wrote in
  });
  if (store.getSettings().remoteEnabled) phoneSwitch(true).catch((e) => log('ERROR', 'phone access: ' + e.message));
}

// ---------- lifecycle ----------
app.on('second-instance', showWin);
app.whenReady().then(() => {
  store.init(app.getPath('userData')); safeTick(false);
  activity.init(app.getPath('userData'));
  backends.setOnState(() => send('models:changed'));
  backends.setOnLoad((id, err, secs) => {
    activity.add('colibri', err ? `Colibri did not start (${String(err.message || err).slice(0, 100)})` : `Colibri is ready (${id}, ${secs}s)`);
    if (err || secs >= 20) remote.alert('colibri', err ? 'Colibri did not start' : 'Colibri is ready', err ? 'Open A. I. Studio to see why.' : 'Your model has finished loading.', { urgent: !!err });
  });
  const s = store.getSettings();
  ollama.setHost(s.host);
  nativeTheme.themeSource = s.theme === 'light' ? 'light' : 'dark';
  rag.setNotifier((e) => send('library:progress', e));
  // microphone and full screen (video player) only for the main window; writing to the clipboard (Copy buttons) for our own pages
  const allow = (wc, perm) => ((perm === 'media' || perm === 'fullscreen') && !!win && wc === win.webContents) || perm === 'clipboard-sanitized-write';
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb) => cb(allow(wc, perm)));
  session.defaultSession.setPermissionCheckHandler((wc, perm) => allow(wc, perm));
  if (app.isPackaged && s.launchAtLogin) app.setLoginItemSettings({ openAtLogin: true, args: ['--hidden'] });
  createTray();
  createWindow();
  bindQuick();
  app.on('will-quit', () => globalShortcut.unregisterAll());
  if (process.argv.includes('--hidden')) win.once('ready-to-show', () => win.hide());
  gpu.onChange(() => send('gpu:changed'));
  jobs.init({ chatRunning: (id) => runs.has(id), onChange: () => send('gpu:changed'), onFinish: jobFinished, onStall: jobStalled });
  if (!process.env.LS_TEST) { setInterval(() => libwatch.tick().catch(() => {}), 60000); setInterval(idleCheck, 30000); setInterval(() => jobs.tick(), 30000); setInterval(() => guardCheck().catch(() => {}), 15000); setInterval(() => { try { watchTick(); } catch (e) { log('WARN', 'watch: ' + (e.message || e)); } if (goalsUp) autogoals.next().catch(() => {}); }, 30000); setInterval(() => { if (goalsUp) mailTick().catch((e) => log('WARN', 'mail: ' + (e.message || e))); }, 120000); }
  try { jobs.tick(); jobs.resumeInterrupted(); } catch (e) { log('WARN', 'jobs: ' + (e.message || e)); }
  programs.leftovers().then((n) => { if (n) log('WARN', `${n} program(s) from before a crash closed`); }).catch(() => {});
  if (!process.env.LS_TEST) setTimeout(() => { try { goalrun.wake(); goallist.wake(); } catch (e) { log('WARN', 'goals: ' + (e.message || e)); } goalsUp = true; }, 15000); // those that were at work go on before a new one starts
  if (app.isPackaged || process.env.LS_BOOT_TEST) {
    try {
      const b = safety.bootStart(app.getVersion());
      setTimeout(() => { try { safety.bootHealthy(); } catch {} }, 20000);
      if (safety.shouldOffer(b.failedInARow)) setTimeout(() => offerRollback(), 4000);
    } catch (e) { log('WARN', 'boot check: ' + (e.message || e)); }
  }
  updater.init((ch, s) => { send(ch, s); if (ch === 'update:state' && s && s.status === 'ready') { try { updateReady(s); } catch {} } });
  setTimeout(() => { try { jots.start(); } catch (e) { log('ERROR', 'voice notes: ' + e.message); } }, process.env.LS_TEST ? 500 : 15000).unref?.();
  scheduler.start({ runJob: runScheduled, onChange: () => send('schedules:changed'), paused: () => !!store.getSettings().tasksPaused });
  postqueue.start(app.getPath('userData'), {
    onChange: () => send('queue:changed'),
    paused: () => !!store.getSettings().queuePaused,
    notify: (title, body, postId) => { log(/failed|missed/.test(title + body) ? 'ERROR' : 'INFO', `post queue: ${title} — ${String(body).slice(0, 200)}`); activity.add('post', title + (body ? ' — ' + body : '')); remote.alert('posts', title, '', postId ? { postId: String(postId) } : {}); if (Notification.isSupported()) { const n = new Notification({ title, body: String(body).replace(/\s+/g, ' ').slice(0, 160), icon: appIcon() }); n.on('click', () => { showWin(); send('navigate', { view: 'queue' }); }); n.show(); } },
  });
  startPhoneAccess();
  if (!process.env.LS_TEST) { setTimeout(backupCheck, 60000); setInterval(backupCheck, 3600000); setTimeout(backupWatch, 120000); setInterval(backupWatch, 3600000); setInterval(summaryCheck, 60000); setInterval(morningCheck, 60000); setTimeout(diskCheck, 30000); setInterval(diskCheck, 10 * 60000); setTimeout(tsCheck, 45000); setInterval(tsCheck, 30 * 60000); setTimeout(pauseCheck, 5000); setInterval(pauseCheck, 30000); }
  if (process.env.LS_TEST) require(path.resolve(process.env.LS_TEST))({ libwatch, app, win, store, send, runs, allowed, backupNow, backupCheck, summaryCheck, morningCheck, diskCheck, diskState, tsCheck, pauseCheck, backupWatch, backupHealth, watchTick, guardCheck, setGuardControl: (f) => { guardControl = f; }, setTakeKey: (f) => { takeKey = f; }, askScreen, trayMenu, goalrun, safety, safetyTest: T_SAFE, offerRollback, diagBuild });
});
app.on('before-quit', () => { quitting = true; goaltest.stop(); jots.end(); libwatch.quit(); ownvoice.quit(); mail.closeAll(); browse.quit(); dock.quit(); programs.quit(); try { for (const p of jobs.pausedList()) if (p.pid) guardMod.controlSync('resume', p.pid); } catch {} try { safety.bootHealthy(); } catch {} activity.flush(); scheduler.stop(); postqueue.stop(); mcp.closeAll(); for (const r of runs.values()) r.ac.abort('quit'); gpu.quit(); });
app.on('window-all-closed', () => { if (quitting || (scheduler.activeCount() === 0 && postqueue.pending() === 0 && !remote.on() && !goalrun.atWork().length && !programs.running().length && !goalsAsked() && !autogoals.waiting().length) || !store.getSettings().trayMode) app.quit(); });
