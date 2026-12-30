// Programs that keep running: a small server, an app that is being tried out, a build that takes long. run_command waits for the end
// and gives up after ten minutes. A program started here goes on beside the chat, the model looks at what it prints whenever it wants
// to, and the user sees it in the chat with a Stop button. It never outlives what it was started for: the goal, the chat or the app.
'use strict';
const { spawn, spawnSync, execFile } = require('child_process'), path = require('path'), { StringDecoder } = require('string_decoder');
const store = require('./store'), psh = require('./psh');

const FILE = () => store.p('programs.json');
const EACH = 4, ALL = 8;      // running at once: in one chat, altogether
const TAIL = 60000, KEEP = 40; // characters of what it printed, records on the disk
const live = new Map();       // id -> { ps, out, from, ended, waits }
let tell = () => {}, log = () => {};
const init = (o) => { tell = o.tell || tell; log = o.log || log; };

const rows = () => { const v = store.readJSON(FILE(), []); return Array.isArray(v) ? v : []; };
const put = (l) => store.writeJSON(FILE(), l.slice(-KEEP));
function note(id, patch) { const l = rows(), r = l.find((x) => x.id === id); if (!r) return null; Object.assign(r, patch); put(l); tell(r.chatId); return r; }
const plain = (s) => String(s).replace(/\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*\u0007/g, '').replace(/\r+\n/g, '\n').replace(/[^\n]*\r(?!\n)/g, ''); // colours, and lines that are written over again and again
const one = (s, n) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s; };

// Another program has its port. A server that then takes the next free one by itself (“Port 5173 is in use, trying another one”) has no trouble
const TAKEN = /EADDRINUSE|address (?:is )?already in use|only one usage of each socket address|port \d{2,5} is (?:already |currently )?(?:in use|allocated|taken|occupied|being used)|already running on port \d/i;
const taken = (out) => { const at = String(out).search(TAKEN); return at >= 0 && !/\b(?:trying|using|switch\w*|instead|falling back)\b/i.test(String(out).slice(at, at + 200).replace(/already in use/gi, '')); };
const portOf = (out, command) => Number(/address already in use[^\n]*?:(\d{2,5})\b/i.exec(out)?.[1] || /\bport:? (\d{2,5})\b/i.exec(out)?.[1] || /(?<![\w.])(\d{4,5})(?![\w.])/.exec(command)?.[1] || 0);
// who has it. netstat names the states in the language of Windows, so what listens is told by its other end, which is nobody
const run = (file, args) => new Promise((r) => execFile(file, args, { windowsHide: true, timeout: 6000, maxBuffer: 8e6 }, (e, t) => r(String(t || ''))));
const listeners = async () => (await run('netstat', ['-ano'])).split(/\r?\n/).map((l) => /^\s*TCP\s+\S+:(\d+)\s+(?:0\.0\.0\.0|\[::\]):0\s+\S+\s+(\d+)/i.exec(l)).filter(Boolean).map((m) => ({ port: +m[1], pid: +m[2] }));
// Many a small server says nothing at all. The port that it, or something it started, has opened since then tells its address
async function silent(me) {
  if (me.ended || !me.before || Date.now() - (me.looked || 0) < 1200) return ''; me.looked = Date.now();
  const fresh = (await listeners()).filter((x) => !me.before.has(`${x.port} ${x.pid}`)); if (!fresh.length) return '';
  const up = new Map((await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }'])).split(/\r?\n/).map((l) => l.trim().split(' ').map(Number)));
  const mine = (pid) => { for (let i = 0; pid && i < 20; i++, pid = up.get(pid)) if (pid === me.ps.pid) return true; return false; };
  for (const x of fresh.sort((a, b) => a.port - b.port)) if (mine(x.pid) && await answers(`http://localhost:${x.port}/`)) return `http://localhost:${x.port}/`;
  return '';
}
async function holder(port) {
  const open = await listeners();
  const pid = open.find((x) => x.port === port)?.pid, own = running().find((r) => Number(/:(\d+)/.exec(r.url.replace(/^\w+:/, ''))?.[1]) === port); let free = port + 1; while (free < 65000 && open.some((x) => x.port === free)) free++;
  const name = pid && !own ? /^"([^"]+)"/m.exec(await run('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH']))?.[1] : ''; return { pid, own, free, name };
}
async function isTaken(r, chatId, out, goal) {
  const port = portOf(out, r.command); if (!port) return 'Another program has its port already. Starting it again will not change that: let it use another port.';
  const h = await holder(port), other = `let this one use another port, such as ${h.free}, and tell the user`;
  return h.own ? (h.own.chatId === chatId ? `Port ${port} is taken by program ${h.own.n} (${h.own.name}) of this chat. If you need it no more, stop it first: program_output with program ${h.own.n} and stop: true.` : `Port ${port} is taken by “${h.own.name}”, which another chat has started. Leave that alone and ${other}.`)
    : `Port ${port} is taken by another program on this PC${h.name ? ` (${h.name}, process ${h.pid})` : ''}, which you have not started. What answers there is that one, not yours. Starting yours again will not change it: ${other}. If it has to be ${port}, ${goal ? 'ask the user with goal__ask_user' : 'ask the user'} to close the other one.`;
}
// the address it answers at, as servers print it. Everything that means “this PC” becomes localhost
function address(out) {
  if (taken(out)) return '';
  const m = /\bhttps?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(?::\d{2,5})?(?:\/[^\s"'<>)\]]*)?/i.exec(out); if (m) return m[0].replace(/0\.0\.0\.0|127\.0\.0\.1|\[::1?\]/, 'localhost').replace(/[.,;:]+$/, '');
  const p = /\b(?:port|listening (?:on|at)|localhost)\b[\s:=]*(\d{4,5})\b/i.exec(out); return p && Number(p[1]) < 65536 ? `http://localhost:${p[1]}` : '';
}
const answers = async (url) => { try { const r = await fetch(url, { signal: AbortSignal.timeout(1500), redirect: 'manual' }); await r.body?.cancel(); return true; } catch { return false; } };
const kill = (pids, sync) => { const a = ['/F', '/T', ...pids.flatMap((p) => ['/PID', String(p)])]; if (sync) return spawnSync('taskkill', a, { windowsHide: true, timeout: 5000 }); return new Promise((r) => execFile('taskkill', a, { windowsHide: true, timeout: 8000 }, () => r())); }; // with everything it started itself

const state = (r) => (live.has(r.id) && !live.get(r.id).ended ? 'running' : r.state === 'running' ? 'closed' : r.state);
const show = (r) => ({ id: r.id, n: r.n, chatId: r.chatId, name: r.name, command: r.command, url: r.url || '', state: state(r), code: r.code, ts: r.ts, over: r.over || 0, goal: r.goal || '', why: r.why || '' });
const list = (chatId) => rows().filter((r) => !chatId || r.chatId === chatId).map(show);
const running = () => list().filter((r) => r.state === 'running');
const printed = (r) => live.get(r.id)?.out ?? r.tail ?? '';
const waited = (ms, signal, until) => new Promise((resolve, reject) => { // looks again and again until it is so, the time is up or the user presses Stop
  const end = Date.now() + ms; let t;
  const off = () => { clearTimeout(t); signal?.removeEventListener('abort', stop); }, stop = () => { off(); reject(Object.assign(new Error('Stopped'), { name: 'AbortError' })); };
  if (signal?.aborted) return stop(); signal?.addEventListener('abort', stop, { once: true });
  const look = async () => { const yes = await until(); if (signal?.aborted) return; if (yes || Date.now() >= end) { off(); return resolve(!!yes); } t = setTimeout(look, 200); }; look();
});

function open({ command, name, cwd, chatId, goal, snap }) {
  const l = rows(), id = store.uid(), n = Math.max(0, ...l.filter((r) => r.chatId === chatId).map((r) => r.n)) + 1;
  // PYTHONUNBUFFERED: or Python keeps what it prints to itself until it ends
  const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psh.ready(require('./tools').realCurl(command))], { cwd, windowsHide: true, env: psh.env({ PYTHONUNBUFFERED: '1', FORCE_COLOR: '0', BROWSER: 'none' }) });
  const me = { ps, out: '', from: 0, gone: 0, ended: false }; live.set(id, me);
  const r = { id, n, chatId, goal: goal || '', name: one(name || command, 60), command: String(command), cwd, pid: ps.pid || 0, state: 'running', ts: Date.now(), url: '' };
  put([...l, r]); tell(chatId);
  for (const s of [ps.stdout, ps.stderr]) { const d = new StringDecoder('utf8'); s.on('data', (b) => { me.out += d.write(b); if (me.out.length > TAIL * 1.5) { const cut = me.out.length - TAIL; me.out = me.out.slice(cut); me.from = Math.max(0, me.from - cut); me.gone += cut; } }); }
  const over = (code) => { if (me.ended) return; me.ended = true; me.code = code; try { snap?.finish(); } catch {} note(id, { state: me.why ? 'stopped' : 'ended', why: me.why || '', code, over: Date.now(), tail: plain(me.out).slice(-4000) }); setTimeout(() => live.delete(id), 60000).unref?.(); };
  ps.on('close', over); ps.on('exit', (c) => setTimeout(() => over(c), 1500)); ps.on('error', (e) => { me.out += 'Error: ' + e.message; over(-1); }); // exit without close: something it started holds on to its output
  return { r, me };
}

// ---------- what the model calls ----------
const owner = (chat) => chat?.from || chat?.id || ''; // what a helper starts belongs to the chat that sent it
const news = (r, me, most = 12000) => { const t = plain(me.out.slice(me.from)).trim(); me.from = me.out.length; return t.length > most ? `…[${t.length - most} earlier characters left out]\n${t.slice(-most)}` : t; };
const ending = (r, code) => `\n[exit ${code}]`;
async function start({ command, name, cwd, wait_for, seconds }, ctx = {}) {
  command = String(command || '').trim(); if (!command) throw new Error('Say in “command” what to start.');
  if (/^\s*(?:start-process|saps|start|start-job|sajb)\b/i.test(command)) throw new Error('Name the program itself, without Start-Process or Start-Job. It runs beside the chat anyway, and only then can you see what it prints.');
  const { chat, signal, status } = ctx, chatId = owner(chat), dir = path.resolve(process.env.USERPROFILE, String(cwd || chat?.project || ''));
  const mine = running().filter((r) => r.chatId === chatId), same = mine.find((r) => r.command === command && (rows().find((x) => x.id === r.id)?.cwd || '').toLowerCase() === dir.toLowerCase());
  if (same) return `This runs already, as program ${same.n}${same.url ? ` at ${same.url}` : ''}. Look at it with program_output, or stop it there first if it has to start anew.`;
  if (mine.length >= EACH) throw new Error(`${EACH} programs run in this chat already: ${mine.map((r) => `${r.n} (${r.name})`).join(', ')}. Stop one with program_output and stop: true.`);
  if (running().length >= ALL) throw new Error('Too many programs run already in other chats. The user can stop them there.');
  const goal = require('./goals').active(chat?.temp && chat.from ? store.getChat(chat.from) : chat);
  const before = new Set((await listeners()).map((x) => `${x.port} ${x.pid}`));
  const snap = require('./undo').shellBefore({ chat, turn: ctx.turn, command, cwd: dir }), { r, me } = open({ command, name, cwd: dir, chatId, goal: goal?.id, snap }); me.before = before;
  log('INFO', `program ${r.n} started: ${one(command, 120)}`);
  const ms = Math.max(1, Math.min(120, Number(seconds) || (wait_for ? 60 : 12))) * 1000, want = String(wait_for || '').toLowerCase(); let url = '', up = false, shut = 0;
  status?.(`Starting ${r.name}`);
  try { await waited(ms, signal, async () => { if (me.ended) return true; const t = plain(me.out); if (taken(t)) { shut ||= Date.now(); return Date.now() - shut > 2500; } url = address(t); if (want) return t.toLowerCase().includes(want); url ||= await silent(me); return url ? (up = await answers(url)) : false; }); }
  catch (e) { await stop(r.id, 'the reply was stopped'); throw e; } finally { status?.(''); }
  if (!url && !taken(plain(me.out))) { me.looked = 0; url = await silent(me); }
  if (url && !me.ended) { up ||= await answers(url); if (up) note(r.id, { url }); }
  const no = taken(plain(me.out)) ? '\n\n' + await isTaken(r, chatId, plain(me.out), goal) : '', t = news(r, me);
  if (me.ended) return `Program ${r.n} (${r.name}) ended by itself right away.\n${t || '(It printed nothing.)'}${ending(r, me.code)}${no}`;
  if (no) return `Program ${r.n} (${r.name}) is running, but it could not open its port.\nIt printed:\n${t}${no}`;
  if (snap && url) try { snap.finish(); snap.finish = () => null; } catch {} // a server: what it made while starting is what counts
  return `Program ${r.n} (${r.name}) is running${up ? ` and answers at ${url}` : url ? `. It says ${url}, but nothing answers there yet` : ''}.${want && !t.toLowerCase().includes(want) ? ` “${one(wait_for, 60)}” did not come up within ${ms / 1000} seconds.` : ''}\n${t ? 'It printed:\n' + t : 'It has printed nothing yet.'}\n\n(It keeps running while you go on. See more with program_output.${goal ? ' It is closed when this goal ends, so say in your report how the user starts it.' : ' The user can stop it in this chat.'})`;
}
const find = (chatId, n) => { const l = rows().filter((r) => r.chatId === chatId); if (!l.length) throw new Error('No program was started in this chat. Use start_program first.'); const num = Number(String(n ?? '').match(/\d+/)?.[0]); const r = num ? l.find((x) => x.n === num) : l.findLast((x) => state(x) === 'running') || l.at(-1); if (!r) throw new Error(`There is no program ${n}. There are: ${l.map((x) => `${x.n} (${x.name}, ${state(x)})`).join(', ')}.`); return r; };
async function output({ program, wait, wait_for, stop: end }, { chat, signal, status } = {}) {
  const r = find(owner(chat), program), me = live.get(r.id), name = `Program ${r.n} (${r.name})`;
  if (!me) return `${name} is not running${r.state === 'running' ? ': it was closed with the app. Start it again if you need it' : r.why ? `: ${r.why}` : ''}.\n${r.tail ? 'The last it printed:\n' + r.tail : ''}${r.state === 'ended' ? ending(r, r.code) : ''}`;
  if (end === true || end === 'true') { const was = me.ended; if (!was) await stop(r.id, 'the model stopped it'); const t = news(r, me); return `${name} ${was ? 'had ended by itself' : 'is stopped'}.${t ? '\n' + t : ''}${was ? ending(r, me.code) : ''}`; }
  const secs = Math.max(0, Math.min(600, Number(wait) || 0)), want = String(wait_for || '').toLowerCase(), was = me.from;
  if (!me.ended && (secs || want)) { status?.(`Waiting for ${r.name}`); try { await waited((secs || 60) * 1000, signal, () => me.ended || (want && plain(me.out.slice(Math.min(was, me.from))).toLowerCase().includes(want))); } finally { status?.(''); } }
  const t = news(r, me); if (!r.url && !me.ended) { const url = address(plain(me.out)) || (taken(plain(me.out)) ? '' : await silent(me)); if (url && await answers(url)) note(r.id, { url }); }
  return `${name} ${me.ended ? 'has ended' : `is still running${rows().find((x) => x.id === r.id)?.url ? ` at ${rows().find((x) => x.id === r.id).url}` : ''}`}.\n${t ? 'New since you last looked:\n' + t : 'It has printed nothing new.'}${me.ended ? ending(r, me.code) : ''}`;
}

// ---------- what the user and the app do ----------
async function stop(id, why = 'you stopped it') { const me = live.get(id); if (!me || me.ended) return false; me.why = why; await kill([me.ps.pid]); for (let i = 0; i < 25 && !me.ended; i++) await new Promise((r) => setTimeout(r, 100)); return true; }
// pressed by the user: the same command in the same folder once more
async function again(id) {
  const r = rows().find((x) => x.id === id); if (!r) throw new Error('That program is not on the list any more.'); if (state(r) === 'running') return show(r);
  if (running().length >= ALL) throw new Error('Too many programs are running already.');
  const { r: now, me } = open({ command: r.command, name: r.name, cwd: r.cwd, chatId: r.chatId }); put(rows().filter((x) => x.id !== id)); let url = '';
  await waited(10000, null, async () => me.ended || ((url = address(plain(me.out))) && await answers(url))); if (url && !me.ended) note(now.id, { url });
  return show(rows().find((x) => x.id === now.id) || now);
}
const out = (id) => { const r = rows().find((x) => x.id === id); if (!r) throw new Error('That program is not on the list any more.'); return { ...show(r), text: plain(printed(r)).slice(-20000) }; };
const over = (test, why) => Promise.all(running().filter(test).map((r) => stop(r.id, why)));
const goalOver = (goal) => over((r) => r.goal && r.goal === goal, 'the goal is over');
const forget = async (chatId) => { await over((r) => r.chatId === chatId, 'its chat was deleted'); put(rows().filter((r) => r.chatId !== chatId)); };
const clear = (chatId) => { put(rows().filter((r) => r.chatId !== chatId || state(r) === 'running')); tell(chatId); return true; };
// what was open in this chat when the app was closed, for a goal that goes on afterwards
function lost(goal) { const l = rows(), gone = l.filter((r) => r.goal && r.goal === goal && !r.told && state(r) === 'closed'); if (gone.length) { for (const r of gone) r.told = true; put(l); } return gone.map((r) => `${r.name} (${r.command})`); } // said once
function quit() { const l = [...live.entries()].filter(([, me]) => !me.ended); if (!l.length) return; const all = rows(); for (const [id, me] of l) { me.ended = true; const r = all.find((x) => x.id === id); if (r) Object.assign(r, { over: Date.now(), tail: plain(me.out).slice(-4000), pid: 0 }); } kill(l.map(([, me]) => me.ps.pid), true); try { put(all); } catch {} }
// After a crash the PowerShell is gone, but what it had started goes on. Windows gives a number out again, so the time has to fit as well
function leftovers() {
  const l = rows().filter((r) => r.state === 'running' && r.pid && !live.has(r.id)); if (!l.length) return Promise.resolve(0);
  return new Promise((done) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process | Where-Object CreationDate | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $([DateTimeOffset]::new($_.CreationDate).ToUnixTimeMilliseconds())" }'], { windowsHide: true, timeout: 20000, maxBuffer: 4e6 }, async (e, text) => {
    const all = String(text || '').split(/\r?\n/).map((x) => x.trim().split(' ').map(Number)).filter((x) => x.length === 3), at = new Map(all.map(([pid, , t]) => [pid, t]));
    const mine = l.flatMap((r) => (at.has(r.pid) ? (Math.abs(at.get(r.pid) - r.ts) < 5000 ? [r.pid] : []) : all.filter(([, up, t]) => up === r.pid && t > r.ts - 5000 && t < r.ts + 60000).map(([pid]) => pid)));
    if (mine.length) await kill(mine);
    const now = rows(); for (const r of now) if (l.some((x) => x.id === r.id)) r.pid = 0; put(now); done(mine.length);
  }));
}

module.exports = { init, start, output, list, running, stop, again, out, goalOver, forget, clear, lost, quit, leftovers, address, taken, plain, EACH, ALL };
