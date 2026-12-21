// Auto-update via electron-updater against a plain static feed (latest.yml + installer).
// Off until a feed URL is set (Settings → Updates, or "updateFeed" in package.json for a baked-in default).
const { app } = require('electron');
const store = require('./store');

let au = null, notify = () => {}, timer = null;
const T = { install: null }; // tests only: stands in for quitting and installing
let state = { status: 'idle', version: app.getVersion() };

const skipped = (v) => !!v && (store.getSettings().updateSkip || '') === v;
const feedUrl = () => (store.getSettings().updateUrl || require('../package.json').updateFeed || '').trim();
const set = (patch) => { state = { ...state, current: app.getVersion(), ...patch }; notify(state); };

function init(send) {
  notify = (s) => send('update:state', s);
  state.current = app.getVersion();
  // Only a packaged app can replace itself (a dev checkout has no installer); LS_UPDATE_TEST lets tests exercise it.
  if (!app.isPackaged && !process.env.LS_UPDATE_TEST) { state.status = 'dev'; return; }
  au = require('electron-updater').autoUpdater;
  au.autoDownload = false; // decided below: a version the user went back from is not fetched again
  au.autoInstallOnAppQuit = true;
  au.allowPrerelease = false;
  au.logger = null;
  au.on('checking-for-update', () => set({ status: 'checking', error: undefined }));
  au.on('update-available', (i) => {
    if (skipped(i.version)) { set({ status: 'none', checked: Date.now(), skipped: i.version }); return; }
    set({ status: 'downloading', version: i.version, percent: 0, skipped: undefined });
    au.downloadUpdate().catch((e) => set({ status: 'error', error: String(e?.message || e).split('\n')[0].slice(0, 200) }));
  });
  au.on('update-not-available', () => set({ status: 'none', checked: Date.now() }));
  au.on('download-progress', (p) => set({ status: 'downloading', percent: Math.round(p.percent) }));
  au.on('update-downloaded', (i) => { try { require('./safety').archive(i.downloadedFile, i.version); } catch {} set({ status: 'ready', version: i.version, percent: 100 }); });
  au.on('error', (e) => set({ status: 'error', error: String(e?.message || e).split('\n')[0].slice(0, 200) }));
  schedule();
}

function schedule() {
  clearTimeout(timer);
  const run = () => { if (store.getSettings().autoUpdate !== false && feedUrl()) check().catch(() => {}); timer = setTimeout(run, 6 * 3600e3); };
  timer = setTimeout(run, 20000);
}

async function check() {
  if (!au) throw new Error('Updates only work in the installed app.');
  const url = feedUrl();
  if (!url) throw new Error('Set an update feed URL first.');
  if (!/^https:\/\//i.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1)(:|\/)/i.test(url)) throw new Error('The update feed must use https://.');
  if (state.status === 'downloading' || state.status === 'ready') return state;
  au.setFeedURL({ provider: 'generic', url });
  set({ status: 'checking', error: undefined });
  try { await au.checkForUpdates(); } catch (e) { set({ status: 'error', error: String(e.message || e).split('\n')[0].slice(0, 200) }); }
  return state;
}

function install(beforeQuit) {
  if (state.status !== 'ready') throw new Error('No update is ready.');
  if (T.install) { T.install(); return true; }
  if (!au) throw new Error('No update is ready.');
  beforeQuit();
  setImmediate(() => au.quitAndInstall(true, true));
  return true;
}

module.exports = { skipped, init, check, install, getState: () => state, reschedule: schedule, ...(process.env.LS_TEST ? { test: { set, onInstall: (fn) => { T.install = fn; } } } : {}) };
