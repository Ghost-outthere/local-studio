// Helpers: a researcher, a coder, a reviewer, or whoever the user sets up. Each has its own instructions, its own tools and, if the
// user wants, its own model. A helper gets one task in words, works on it in a chat of its own that nobody has to read, and comes back
// with a short report. So the chat that asked stays short, and what a helper read along the way is forgotten.
// They work one after the other: the graphics card holds no two large models. A helper may never do more than the chat that sent it.
'use strict';
const fs = require('fs'), path = require('path');
const store = require('./store'), helperlog = require('./helperlog');

const STEPS = [5, 15, 40]; // least, usual, most
const REPORT = 4000;       // characters that go back to the chat
const FIRST = [
  { id: 'researcher', name: 'Researcher', use: 'Finds things out on the web and in files', write: false, tools: ['web', 'files'], text: 'You find things out. Search, open the pages that matter and read them, and look in the files if the answer may be there. Compare at least two sources when they could disagree. Report only what you found, with the address or the file for each fact, and say what you could not find. Do not guess.' },
  { id: 'coder', name: 'Coder', use: 'Writes and changes code and files, and tries them out', write: true, tools: ['files', 'shell'], text: 'You write and change code. Read a file before you change it, keep to its style, and change no more than the task needs. Run what you made if you can, and put right what fails. Report which files you changed, what you ran and what came of it. If something does not work, say so plainly.' },
  { id: 'reviewer', name: 'Reviewer', use: 'Checks work for mistakes, without changing it', write: false, tools: ['files', 'shell'], text: 'You check the work of others and change nothing. Read the files yourself, run the tests if there are any, and compare what is there with what was asked for. Report the mistakes, the most serious first, each with the file and the line, and what would put it right. If you find none, say what you looked at.' },
];
const FILE = () => store.p('helpers.json');
const copy = (x) => JSON.parse(JSON.stringify(x));
function list() { try { const l = JSON.parse(fs.readFileSync(FILE(), 'utf8')); if (Array.isArray(l)) return l; } catch {} return copy(FIRST); }
const put = (l) => { store.writeJSON(FILE(), l); return l; };
const plain = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
function clean(r, all) {
  const name = plain(r.name, 40); if (!name) throw new Error('Give the helper a name.');
  if (all.some((x) => x.id !== r.id && x.name.toLowerCase() === name.toLowerCase())) throw new Error(`There is a helper called “${name}” already.`);
  const text = String(r.text ?? '').trim().slice(0, 6000); if (!text) throw new Error('Say what the helper does and how.');
  return { id: r.id || store.uid(), name, use: plain(r.use, 120), text, model: plain(r.model, 200), write: !!r.write, tools: [...new Set((Array.isArray(r.tools) ? r.tools : []).map(String))].filter((t) => t && !['social', 'mail', 'calendar'].includes(t)).slice(0, 40), steps: Math.max(STEPS[0], Math.min(STEPS[2], Math.round(Number(r.steps)) || STEPS[1])) };
}
function save(r) {
  const all = list(), it = clean(r, all), i = all.findIndex((x) => x.id === it.id);
  if (i < 0 && all.length >= 12) throw new Error('Twelve helpers are enough: with more of them a model cannot choose well.');
  if (i < 0) all.push(it); else all[i] = it; put(all); return it;
}
const remove = (id) => { put(list().filter((x) => x.id !== id)); return true; };
const restore = () => { const all = list(); return put([...FIRST.filter((f) => !all.some((x) => x.id === f.id)).map(copy), ...all]); };

const low = (s) => String(s || '').toLowerCase().trim();
const find = (name) => { const all = list(), n = low(name); return all.find((r) => low(r.name) === n || r.id === n) || all.find((r) => n && (low(r.name).startsWith(n) || n.includes(low(r.name)))) || null; };
// “ask the researcher to …”: one of them is named by its name
const named = (text) => list().some((r) => new RegExp(`\\b(?:the|my|our|your|ask|let|have|use|get)\\s+${r.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(String(text || '')));

const tool = () => {
  const all = list();
  return {
    name: 'ask_helper',
    description: `Give one part of the work to a helper with tools of its own, and get a short report back. It knows nothing about this chat, so write everything it needs into the task: what is wanted, names of files, what to report. ${all.map((r) => `${r.name}: ${r.use || plain(r.text, 80)}`).join('. ')}. Use one for a part that needs many steps or much reading. Do small things yourself.`,
    parameters: { type: 'object', properties: { helper: { type: 'string', enum: all.map((r) => r.name) }, task: { type: 'string', description: 'The whole task, with all it needs to know' } }, required: ['helper', 'task'] },
  };
};
const entry = () => ({ connectorId: 'helpers', connectorName: 'Helpers', tool: 'ask_helper', risk: 'read', approval: 'auto', run: ask }); // it asks for nothing itself: each thing it does goes through the same permission as in the chat

// which connectors a helper gets, and of the file tools only those that read if it is not to change anything
const only = (r) => (c) => r.tools.includes(c.id);
function trim(reg, r) {
  const keep = (n) => { const t = reg.byName[n]; if (!t || /^(start_gpu_job|gpu_job_status)$/.test(t.tool)) return false; /* such a job waits for the end of its own chat */ if (t.connectorId === 'files') return r.tools.includes('files') && (r.write || t.risk === 'read'); return t.connectorId === 'skills' || r.tools.includes(t.connectorId); };
  return { ...reg, defs: reg.defs.filter((d) => keep(d.function.name)), byName: Object.fromEntries(Object.entries(reg.byName).filter(([n]) => keep(n))), left: [] };
}

const READ = /^(?:web__web_fetch|browse__open_site|files__read_\w+)$/;
const { brief } = helperlog;
const sent = new Map(); // the user's message -> how often a helper was sent to a website since that it cannot open
// what the task looks for, in the user's own words: a name in quotation marks, not a file or a column
const wanted = (text, own) => [...text.matchAll(/["'“”‘’]([^"'“”‘’\n]{3,60})["'“”‘’]/g)].map((m) => m[1].trim()).find((x) => /^\p{Lu}/u.test(x) && !/\.\w{2,5}$/.test(x) && String(own || '').includes(x)) || '';
// gemma4 sent the coder five times in a row, whatever it was told. So the second time the app reads the open website itself, where the user allowed Websites for the goal: this only reads
async function readFor(chat, text, name, signal, cap) {
  const find = wanted(text, chat.goal.text), t = require('./browse').TOOLS.find((x) => x.name === 'read_page'), got = await t.run({ pages: 25, ...(find ? { find } : {}) }, { chat, signal, cap: Math.max(3000, (cap || 12000) - 600) }), said = typeof got === 'string' ? got : got?.text; if (!said) throw new Error('nothing');
  return `${name} was not asked: it cannot open websites. Instead the app has read the pages of the open website for you, from the one that was open on${find ? `, and here are the lines around “${find}”` : ''}. This is all you need, so no script: now write what the user wants with the tool that writes the file.\n\n${said}`;
}
async function ask({ helper, task }, { chat, signal, turn, notice, status, seat, approve, permit, without, cap, callId }) {
  const r = find(helper); if (!r) throw new Error(`There is no helper called “${helper}”. There are: ${list().map((x) => x.name).join(', ')}.`);
  const text = String(task || '').trim(); if (text.length < 8) throw new Error('Write the whole task: the helper knows nothing about this chat.');
  // gemma4 had a website open and sent the coder to read it, who has no way to open one. A long task has what stands on the page in it already, and where commands were allowed a script may do it
  // The same when it has not opened the site yet, in a goal where Websites was allowed and commands were not
  const may = chat.goal?.allow, there = require('./browse').site(chat.id), open = there || (may?.tools?.includes('browse') && !may.shell && /\b(?:scrape|crawl|fetch|go to|visit|open|navigate|pagination|next)\b/i.test(text) && /https?:\/\/(?!localhost|127\.)(?:www\.)?([^\s\/"'`)<>]+)/i.exec(text)?.[1].replace(/[.,;:]+$/, '').toLowerCase()) || ''; if (open && !r.tools.some((t) => /^(web|browse)$/.test(t)) && text.toLowerCase().includes(open) && text.length < 3000 && !(chat.goal?.allow?.shell && /\b(?:script|python|command)\b/i.test(text))) {
    const key = `${chat.id} ${chat.messages.findLast((m) => m.role === 'user')?.id || ''}`, n = (sent.get(key) || 0) + 1; sent.set(key, n);
    if (n === 2 && there && may?.tools?.includes('browse')) { const own = await readFor(chat, text, r.name, signal, cap).catch(() => ''); if (own) return own; }
    if (n > 1) throw new Error(`The same again, for the ${n === 2 ? 'second' : n === 3 ? 'third' : n + 'th'} time: ${r.name} cannot get to ${open}, whatever the task says, and it will not be sent there. Leave the script. Your next call is browse__read_page with “find” and “pages”, or the tool that writes the file, with what you have read already.`);
    throw new Error(`${r.name} cannot open websites, so ${open} is out of reach there, and a script would be a command that the user has to allow first. ${there ? 'The page is open here: read' : 'Open it here with browse__open_site and read'} it yourself with browse__read_page. With “pages” it reads several pages in one go, with “find” only the lines around a word. Then do the rest yourself, or put what stands there into the task, word for word.`); }
  const ollama = require('./ollama'), backends = require('./backends'), agent = require('./agent'), goal = chat.goal;
  const model = r.model || chat.model, info = await ollama.modelInfo(model).catch(() => null);
  if (r.model && !info) throw new Error(`The model of ${r.name}, ${r.model}, is not there. The user can choose another one under Helpers. Do this part yourself.`);
  if (info && !info.tools) throw new Error(`The model of ${r.name}, ${info.display || model}, cannot use tools. The user can choose another one under Helpers. Do this part yourself.`);
  const why = goal?.state === 'working' ? `\n\n(This is one part of a bigger job: “${plain(goal.text, 400)}”. Do only the task above.)` : '';
  // temp: such a chat is never written to the disk, see saveChat in store.js
  const own = { id: store.uid(), temp: true, from: chat.id, title: `${r.name}, a helper in “${plain(chat.title, 40)}”`, model, think: chat.think, numCtx: chat.numCtx, temperature: chat.temperature, project: chat.project, ...require('./mail').pass(chat), shell: chat.shell, toolsOff: chat.toolsOff || [], grants: { shell: r.tools.includes('shell') && !!goal?.allow?.shell },
    system: `You are ${r.name}, a helper. ${r.text}\n\nNobody answers questions while you work, so decide small things yourself. End with a report of at most 200 words: it is all that is passed on.`, messages: [{ id: store.uid(), role: 'user', content: text + why, ts: Date.now() }] };
  if (backends.owns(model)) seat?.pause(); // or the helper would wait for the one who asked it
  const began = Date.now(), calls = [], gen = []; let error = '', paused = null;
  const log = helperlog.begin({ chatId: chat.id, title: chat.title, callId, name: r.name, model: info?.display || model, task: text }); // what it does, for the user to look at
  const tell = (what) => status?.(`${r.name} is at work · ${calls.length ? `${calls.length} step${calls.length > 1 ? 's' : ''} so far` : 'starting'}${what ? ' · ' + what : ''}`);
  tell();
  try {
    await agent.run({ chat: own, signal, turn, helper: r, without, permit, approve: (req) => log.asking(req.callId, () => approve({ ...req, by: r.name })),
      emit: (e) => {
        log.on(e);
        if (e.type === 'assistant') for (const c of e.message.tool_calls || []) tell(`${String(c.name).split('__').pop().replace(/_/g, ' ')} ${brief(c.args)}`.trim());
        else if (e.type === 'tool') { const c = own.messages.flatMap((m) => m.tool_calls || []).find((x) => x.id === e.message.callId); calls.push({ name: e.message.name, what: brief(c?.args), status: e.message.status }); if (e.message.gen) gen.push(...e.message.gen); tell(); }
        else if (e.type === 'error') error = e.message; else if (e.type === 'done') paused = e.paused || null; else if (e.type === 'notice' && /Colibri|graphics card|memory/i.test(e.text)) notice?.(e.text);
      } });
  } catch (e) { log.end(signal?.aborted ? 'stopped' : 'failed', { error: signal?.aborted ? '' : String(e.message || e) }); throw e; } finally { status?.(''); }
  if (signal?.aborted) log.end('stopped'); if (signal?.aborted) throw Object.assign(new Error('Stopped'), { name: 'AbortError' });
  const last = own.messages.findLast((m) => m.role === 'assistant' && String(m.content || '').trim() && !m.tool_calls?.length)?.content || own.messages.findLast((m) => m.role === 'assistant' && String(m.content || '').trim())?.content || '';
  const how = error ? 'failed' : paused ? 'paused' : 'done'; log.end(how, { report: last, error });
  const did = { id: log.id, name: r.name, model, state: how, calls: log.short(), ms: Date.now() - began, ...(error ? { error: plain(error, 300) } : {}) };
  if (!last && error) throw new Error(`${r.name} could not do it: ${error}`);
  const undo = require('./undo').forChat(own.id).filter((x) => !x.undone), files = [...new Set(undo.map((x) => x.file))].map((f) => (chat.project ? path.relative(chat.project, f).replace(/\\/g, '/') : f));
  const cut = last.length > REPORT ? last.slice(0, REPORT).trimEnd() + '\n…(cut)' : last;
  const seen = [...new Set(calls.filter((c) => c.status === 'done' && READ.test(c.name)).map((c) => c.what.replace(/^https?:\/\/(?:www\.)?/, '').replace(/\/$/, '')).filter(Boolean))]; // what it really looked at: it does not say so itself when it stopped half way
  return { text: [`Report from ${r.name}, after ${calls.length} step${calls.length === 1 ? '' : 's'}:`, cut || '(no words)', seen.length ? `Pages and files it read: ${seen.slice(0, 20).join(', ')}${seen.length > 20 ? ` and ${seen.length - 20} more` : ''}. Nothing else.` : '', files.length ? `Files changed: ${files.slice(0, 20).join(', ')}${files.length > 20 ? ` and ${files.length - 20} more` : ''}` : '', paused ? 'It had to stop before it was finished, so check what is there.' : '', error ? `It ended with an error: ${error}` : ''].filter(Boolean).join('\n\n'), helper: did, ...(undo.length ? { undoGroup: own.id, undoCount: undo.length } : {}), ...(gen.length ? { gen } : {}) };
}

module.exports = { list, save, remove, restore, find, named, tool, entry, only, trim, ask, FIRST, STEPS };
