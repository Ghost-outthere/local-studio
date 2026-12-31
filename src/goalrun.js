// Keeps goals going. goals.js decides what a goal may do and when it is over; here a reply that ended is started again: when a
// question was answered, after an error, after a GPU job and after a restart. Also what the window and the phone can ask for.
// d: what main.js lends it, see there
'use strict';
const fs = require('fs'), path = require('path');
const store = require('./store'), goals = require('./goals'), helpers = require('./helpers'), undo = require('./undo'), activity = require('./activity'), programs = require('./programs'), recipes = require('./recipes');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GO_ON = /^\W*(?:(?:please|ok(?:ay)?|yes|now)\W+)*(?:go on|go ahead|continue|carry on|keep going|resume)\b/i;
const mins = (v) => Math.max(5, Math.min(1440, Math.round(Number(v)) || 60));

module.exports = (d) => {
  const { runs, send, log } = d, timers = new Map(); // timers: chatId -> an error came in between, and it is tried again
  const atWork = () => store.listChats().filter((c) => c.goal?.state === 'working');
  const busy = () => timers.size > 0 || [...runs.keys()].some((id) => goals.active(store.getChat(id)));
  const rest = (id) => { clearTimeout(timers.get(id)); timers.delete(id); };
  // what is off because the phone set it going (its shell, see remote.js) stays off when it goes on by itself, until the user continues on the PC
  const off = (chat, without) => { if (chat.goal) { if (without?.length) chat.goal.without = without; else delete chat.goal.without; } };
  const said = (chat) => { store.saveChat(chat); send('chat:event', { chatId: chat.id, type: 'goal', goal: chat.goal }); send('chats:changed'); d.keepAwake(); };
  const short = (chat) => `“${store.oneLine(chat.title).slice(0, 60)}”`;

  // what a reply left that broke off: an error, half an answer, a tool that was asked for and never ran
  const unfinished = (m) => m.role === 'error' || (m.role === 'assistant' && !m.gen?.length && (m.stopped || m.tool_calls?.length || !String(m.content || '').trim()));
  function go(chat, by, without) {
    rest(chat.id); if (runs.has(chat.id) || !goals.resume(chat, by)) return false;
    while (chat.messages.length > 1 && unfinished(chat.messages.at(-1))) chat.messages.pop();
    if (by === 'user') off(chat, without); said(chat); d.startRun(chat, chat.goal.without); return true;
  }
  // The work has ended for now: done, or it needs the user, or it is tried again in a moment
  function after(chat) {
    const g = chat.goal; if (!g || store.getChat(chat.id) !== chat) return; // deleted meanwhile
    if (['done', 'stopped'].includes(g.state)) programs.goalOver(g.id); // while it is paused they stay, so that the user can look
    said(chat);
    if (g.state === 'working') { if (g.retryAt) { rest(chat.id); timers.set(chat.id, setTimeout(() => go(chat, 'app'), Math.max(0, g.retryAt - Date.now()))); d.keepAwake(); } return; }
    const asks = g.state === 'waiting' && g.why === 'ask', word = g.state === 'done' ? 'Goal finished' : asks ? 'A goal needs your answer' : g.state === 'paused' && g.why !== 'user' ? 'Goal paused' : '';
    activity.add('task', `${{ done: 'Goal finished', waiting: asks ? 'A goal asks you something' : 'A goal waits for a GPU job', paused: 'Goal paused', stopped: 'Goal stopped' }[g.state]} in ${short(chat)}`, chat.id);
    d.over?.(chat); // one that started by itself: the next one may begin
    if (word) d.tell(chat, word, g.state === 'done' ? 'Open the chat to see what was done.' : 'Open the chat to go on.', g.state !== 'done');
  }
  // after a start: goals that were at work when the app was closed go on, unless that is long ago or it happened again and again
  function wake() {
    const out = [];
    for (const { id } of atWork()) {
      const chat = store.getChat(id); if (!chat || runs.has(id) || timers.has(id)) continue;
      const why = goals.stale(chat.goal); out.push({ id, why });
      if (why) { goals.pause(chat, why); after(chat); } else { log('INFO', `goal in "${chat.title}": goes on after a restart`); activity.add('task', `Goal goes on after a restart in ${short(chat)}`, id); go(chat, 'start'); }
    }
    return out;
  }
  // a message in a chat with a goal: the answer it waited for, or “go on”. Any other question is just answered
  const message = (chat, text, without) => { rest(chat.id); const g = chat.goal; if (g && ((g.state === 'waiting' && g.why === 'ask') || (g.state !== 'stopped' && GO_ON.test(text || '')))) { goals.resume(chat); off(chat, without); } };
  const jobOver = (chat) => { if (chat.goal?.state === 'waiting' && chat.goal.why === 'job') go(chat, 'app'); };
  const stop = (id) => { rest(id); const chat = store.getChat(id); if (goals.active(chat)) { goals.pause(chat, 'user'); said(chat); } }; // no reply is being written: it was about to be tried again
  const cut = (chat) => { rest(chat.id); if (chat.goal && !chat.messages.some((m) => m.id === chat.goal.msg)) delete chat.goal; };

  const of = (id) => { const chat = store.getChat(id); if (!chat?.goal) throw new Error('This chat has no goal.'); return chat; };
  const inFolder = (chat, a) => (chat.project ? a : { ...a, files: false, shell: false }); // files and commands only inside a folder
  const fits = async (use) => { if (!use) throw new Error('Pick a model first.'); if (use === 'auto') return; const info = await require('./ollama').modelInfo(use).catch(() => null); if (String(use).startsWith('comfy::') || (info && !info.tools)) throw new Error(`${info?.display || use} cannot use tools, and a goal needs them. Choose another model.`); };
  const calls = {
    // What a goal may do without asking is settled here, by the user and by nobody else
    'goal:start': async ({ chatId, msgId, text, minutes, allow, folder, model, without, images, files, recipes: like, title, scheduleId, auto }) => {
      const want = String(text || '').trim(); if (want.length < 3) throw new Error('Say what is to be reached.');
      let chat = chatId ? store.getChat(chatId) : null; if (chatId && !chat) throw new Error('Chat not found');
      if (chat && runs.has(chat.id)) throw new Error('This chat is already generating.');
      if (['working', 'waiting'].includes(chat?.goal?.state)) throw new Error('This chat has a goal already. Stop that one first, or start the new one in a new chat.');
      const use = model || (chat?.auto ? 'auto' : chat?.model) || store.getSettings().defaultModel; if (!use) throw new Error('Pick a model first.');
      await fits(use);
      let dir = ''; if (folder) { dir = path.resolve(String(folder)); let st = null; try { st = fs.statSync(dir); } catch {} if (!st?.isDirectory()) throw new Error('That is not a folder.'); if (path.dirname(dir) === dir) throw new Error('Choose a folder, not a whole drive.'); }
      if (!chat) chat = store.createChat({ model: use, title: String(title || goals.title(want)).slice(0, 160), ...(scheduleId ? { scheduleId } : {}) }); else { d.useModel(chat, use); if ((!chat.title || chat.title === 'New chat') && !chat.messages.length) chat.title = goals.title(want); } // a goal can work for an hour: until then it was called “New chat” in the list
      if (dir) { chat.project = dir; d.preset(chat); }
      const id = UUID.test(msgId) ? msgId : store.uid(), recipe = recipes.take(want, like);
      chat.messages.push({ id, role: 'user', content: want, goal: true, images: images?.length ? images : undefined, files: files?.length ? files : undefined, ...(recipe ? { recipe } : {}), ts: Date.now() });
      goals.start(chat, { text: want, msg: id, minutes, allow: inFolder(chat, allow) }); if (auto) chat.goal.auto = auto; off(chat, without);
      if (!chat.auto) store.setSettings({ recentModels: [chat.model, ...store.getSettings().recentModels.filter((m) => m !== chat.model)].slice(0, 8) });
      store.saveChat(chat); log('INFO', `goal started in "${chat.title}" (${chat.model || 'auto'}), ${chat.goal.limitMin} min`);
      d.startRun(chat, without); return { chatId: chat.id, goal: chat.goal };
    },
    'goal:pause': ({ chatId }) => { const chat = of(chatId), r = runs.get(chatId); rest(chatId); d.rested?.(); if (r) r.ac.abort(); else if (['working', 'waiting'].includes(chat.goal.state)) { goals.pause(chat, 'user'); said(chat); } return true; },
    'goal:resume': ({ chatId, minutes, without }) => { const chat = of(chatId); if (minutes) chat.goal.perMin = mins(minutes); d.goesOn?.(); return go(chat, 'user', without); },
    'goal:stop': ({ chatId }) => { const chat = of(chatId); rest(chatId); if (chat.goal.state !== 'done') goals.halt(chat, 'stopped', ''); runs.get(chatId)?.ac.abort(); programs.goalOver(chat.goal.id); said(chat); return true; },
    'goal:set': ({ chatId, minutes, allow }) => {
      const chat = of(chatId), g = chat.goal; if (runs.has(chatId)) throw new Error('Pause the goal first.');
      if (allow) g.allow = goals.allowance(inFolder(chat, allow));
      if (minutes) { g.perMin = mins(minutes); g.limitMin = Math.ceil(g.spentMs / 60000) + g.perMin; if (g.why === 'time') g.why = 'user'; }
      said(chat); return g;
    },
    // the files it changed, each as it is called in its folder. fresh: it was not there before
    'goal:changes': ({ chatId }) => { const chat = of(chatId), seen = new Map(); for (const r of undo.forTurns(chat.goal.turns)) if (!r.undone && !r.kept && !seen.has(r.file)) seen.set(r.file, { file: (chat.project && path.relative(chat.project, r.file)) || r.file, fresh: !r.existed }); return [...seen.values()]; },
    'goal:undo': ({ chatId, force }) => {
      const chat = of(chatId); if (runs.has(chatId)) throw new Error('Pause the goal first.');
      const r = undo.restoreTurn(chat.goal.turns, { force: !!force }); if (r.restored) { if (!undo.forTurns(chat.goal.turns).some((x) => !x.undone)) chat.goal.undone = Date.now(); said(chat); }
      return { restored: r.restored, skipped: r.skipped.map((x) => ({ ...x, file: (chat.project && path.relative(chat.project, x.file)) || x.file })) };
    },
    // “Stop everything”: also those that wait for a GPU job or are about to be tried again
    'goal:pauseAll': () => { let n = 0; d.rested?.(); for (const c of store.listChats()) { if (!['working', 'waiting'].includes(c.goal?.state)) continue; const chat = store.getChat(c.id); if (!chat || chat.goal.why === 'ask') continue; rest(c.id); n++; const r = runs.get(c.id); if (r) r.ac.abort(); else { goals.pause(chat, 'user'); said(chat); } } for (const p of programs.running()) programs.stop(p.id, 'you stopped everything'); return n; },
    // what was learned from goals (recipes.js). A model only ever proposes one: here the user keeps it or not
    'recipe:list': () => recipes.list(), 'recipe:save': (r) => recipes.save(r), 'recipe:delete': ({ id }) => recipes.remove(id), 'recipe:match': ({ text }) => recipes.match(String(text || '').slice(0, 6000)),
    'recipe:keep': ({ chatId, change }) => { const chat = of(chatId); recipes.keep(chat, change); said(chat); return chat.goal; }, 'recipe:drop': ({ chatId }) => { const chat = of(chatId); recipes.drop(chat); said(chat); return chat.goal; },
    'helpers:list': () => helpers.list(), 'helpers:save': (r) => helpers.save(r), 'helpers:delete': ({ id }) => helpers.remove(id), 'helpers:restore': () => helpers.restore(),
  };
  return { fits, atWork, busy, rest, go, after, wake, message, jobOver, stop, cut, unfinished, calls, timers };
};
