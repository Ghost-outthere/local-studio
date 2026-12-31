// A branch is a copy of a chat: up to one of its messages, or as far as it is now. The original stays as it is and can go on by itself.
// It keeps everything that shapes a reply: model, instructions, documents, tools, project, what it may do without asking, and how the chat
// is cut and dated, so that the model can go on from what it has read already
const KEPT = ['model', 'auto', 'autoKind', 'autoWhy', 'system', 'library', 'toolsOff', 'think', 'project', 'temperature', 'numCtx', 'shell', 'clock', 'short', 'summary', 'dense', 'outside'];
const copy = (x) => JSON.parse(JSON.stringify(x));

// “Branch: A trip”, then “Branch 2: A trip”, so that two of them can be told apart
function nameFor(title, titles = []) {
  const base = String(title || 'New chat').replace(/^Branch(?: \d+)?: /, '').slice(0, 100), there = new Set(titles);
  for (let n = 1; ; n++) { const t = `Branch${n > 1 ? ' ' + n : ''}: ${base}`; if (!there.has(t)) return t; }
}
// a step whose tools are not all done yet stays with the original
function settled(msgs) {
  const at = msgs.findLastIndex((m) => m.role !== 'tool'), calls = msgs[at]?.role === 'assistant' ? msgs[at].tool_calls || [] : [], done = new Set(msgs.slice(at + 1).map((m) => m.callId));
  return calls.some((t) => !done.has(t.id)) ? msgs.slice(0, at) : msgs;
}
// msgId: the message to branch from; asked: from the last question; neither: all of it. busy: a reply is being written
// From a question the branch ends before it. The question is returned as “back”, to be asked differently
function make(src, { msgId, asked, busy, name, titles } = {}) {
  const all = src.messages || []; let msgs = all, back;
  const i = msgId ? all.findIndex((m) => m.id === msgId) : asked ? all.findLastIndex((m) => m.role === 'user') : -1;
  if (msgId && i < 0) throw new Error('Message not found');
  if (i >= 0 && all[i].role === 'user') { back = copy(all[i]); msgs = all.slice(0, i); }
  else if (i >= 0) { let end = i + 1; while (all[end]?.role === 'tool') end++; msgs = all.slice(0, end); }
  if (busy) { msgs = settled(msgs); if (msgs.at(-1)?.imageRequest) msgs = msgs.slice(0, -1); } // the picture being made comes in the original
  if (!msgs.length && !back) throw new Error('There is nothing in this chat to branch yet.');
  const has = (id) => msgs.some((m) => m.id === id), init = {};
  for (const k of KEPT) if (src[k] !== undefined) init[k] = copy(src[k]);
  if (init.short && !has(init.short)) delete init.short;
  if (init.summary && !(init.summary.next ? has(init.summary.next) : msgs.length === all.length)) delete init.summary; // it tells of what came later
  return { init: { ...init, title: String(name || '').replace(/\s+/g, ' ').trim().slice(0, 120) || nameFor(src.title, titles), messages: copy(msgs), branchOf: { id: src.id, title: src.title, at: Date.now(), msg: msgs.at(-1)?.id } }, back };
}
module.exports = { make, nameFor };
