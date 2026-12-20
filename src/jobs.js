// Background GPU jobs: a long PowerShell job (a batch of pictures or clips) that runs on its own while you keep
// using A. I. Studio. It waits for the chat reply that started it to finish, takes the graphics card from Colibri,
// runs, gives the card back, and tells you (and the chat) when it is done.
const fs = require('fs');
const store = require('./store');
const gpu = require('./gpu');

const FILE = () => store.p('jobs.json');
const KEEP = 40;
let jobs = [];              // newest last
const ctl = new Map();      // id -> AbortController
let hooks = { chatRunning: () => false, onChange: () => {}, onFinish: () => {} };

const save = () => { try { fs.writeFileSync(FILE(), JSON.stringify(jobs.slice(-KEEP))); } catch {} };
const changed = () => { save(); try { hooks.onChange(); } catch {} };

function init(h) {
  hooks = { ...hooks, ...h };
  try { jobs = JSON.parse(fs.readFileSync(FILE(), 'utf8')); } catch { jobs = []; }
  // jobs that were running when the app closed did not finish
  for (const j of jobs) if (['waiting', 'queued', 'running'].includes(j.status)) { j.status = 'interrupted'; j.ended = Date.now(); j.note = 'A. I. Studio closed before this finished.'; }
  save();
}

const view = (j) => ({ id: j.id, title: j.title, status: j.status, note: j.note || '', chatId: j.chatId || '', chat: j.chatTitle || '', started: j.started, begun: j.begun || 0, ended: j.ended || 0, exit: j.exit, tail: j.tail || '', command: j.command });
const list = () => jobs.map(view).reverse();
const get = (id) => { const j = jobs.find((x) => x.id === id); return j ? view(j) : null; };
const active = () => jobs.filter((j) => ['waiting', 'queued', 'running'].includes(j.status)).length;

function start({ command, cwd, minutes, start_comfyui, chatId, title }) {
  if (!String(command || '').trim()) throw new Error('Give the PowerShell command that does the job.');
  const chat = chatId ? store.getChat(chatId) : null;
  const j = {
    id: store.uid(), title: String(title || command).replace(/\s+/g, ' ').slice(0, 70), command: String(command), cwd: cwd || '', minutes: Math.max(1, Math.min(240, Math.round(+minutes || 60))),
    comfy: start_comfyui !== false && store.getSettings().comfyEnabled !== false, chatId: chatId || '', chatTitle: chat?.title || '', status: 'queued', started: Date.now(), note: '',
  };
  jobs.push(j);
  if (chatId && hooks.chatRunning(chatId)) { j.status = 'waiting'; j.note = 'Starts when the chat reply finishes, so the chat model can finish its sentence first.'; }
  changed();
  if (j.status === 'queued') go(j);
  return view(j);
}
// the reply that asked for these jobs is over: let them go
function turnEnded(chatId) { for (const j of jobs) if (j.status === 'waiting' && j.chatId === chatId) go(j); }

async function go(j) {
  const ac = new AbortController(); ctl.set(j.id, ac);
  j.status = 'queued'; j.note = 'Getting the graphics card…'; changed();
  const note = (t) => { j.note = t; changed(); };
  try {
    let res;
    await gpu.withGpu({ chat: j.chatId ? store.getChat(j.chatId) : null, notice: note, needComfy: j.comfy, label: `the job “${j.title}”`, signal: ac.signal }, async (did) => {
      j.status = 'running'; j.begun = Date.now(); j.note = 'Running…'; j.did = gpu.summary(did); changed();
      res = await gpu.runCommand({ command: j.command, cwd: j.cwd, minutes: j.minutes, signal: ac.signal });
    });
    j.tail = String(res.out || '').slice(-2500); j.exit = res.code;
    j.status = ac.signal.aborted ? 'stopped' : res.timedOut ? 'failed' : res.code === 0 ? 'done' : 'failed';
    j.note = ac.signal.aborted ? 'Stopped.' : res.timedOut ? `Stopped: it ran longer than ${res.mins} minutes.` : res.code === 0 ? 'Finished.' : `Ended with exit code ${res.code}.`;
  } catch (e) {
    j.status = ac.signal.aborted || e.name === 'AbortError' ? 'stopped' : 'failed';
    j.note = j.status === 'stopped' ? 'Stopped.' : 'Could not run: ' + String(e.message || e).slice(0, 300);
  } finally {
    ctl.delete(j.id); j.ended = Date.now(); changed();
    try { hooks.onFinish(view(j), j.did || ''); } catch {}
  }
}

function stop(id) {
  const j = jobs.find((x) => x.id === id); if (!j) return false;
  if (j.status === 'waiting') { j.status = 'stopped'; j.ended = Date.now(); j.note = 'Cancelled before it started.'; changed(); return true; }
  const ac = ctl.get(id); if (ac) { ac.abort(); return true; }
  return false;
}
function clearFinished() { jobs = jobs.filter((j) => ['waiting', 'queued', 'running'].includes(j.status)); changed(); }

module.exports = { init, start, turnEnded, stop, list, get, active, clearFinished };
