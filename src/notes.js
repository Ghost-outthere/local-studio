// Memory (facts the model should always know), saved prompts, and full-text search across chats.
const store = require('./store');

const load = (name) => { const v = store.readJSON(store.p(name + '.json'), []); return Array.isArray(v) ? v : []; };
const save = (name, v) => store.writeJSON(store.p(name + '.json'), v);

const memory = {
  list: () => load('memory'),
  add: (text) => { text = String(text || '').trim().slice(0, 600); if (!text) throw new Error('Nothing to remember.'); const l = load('memory'); if (l.some((m) => m.text === text)) return l; l.unshift({ id: store.uid(), text, ts: Date.now() }); save('memory', l.slice(0, 200)); return l; },
  update: (id, text) => { const l = load('memory'); const m = l.find((x) => x.id === id); if (m) { m.text = String(text || '').trim().slice(0, 600) || m.text; save('memory', l); } return l; },
  remove: (id) => { const l = load('memory').filter((m) => m.id !== id); save('memory', l); return l; },
  prompt: () => {
    if (store.getSettings().memoryEnabled === false) return '';
    const l = load('memory');
    return l.length ? 'Things the user has asked you to remember (use them when relevant, never mention this list unless asked):\n' + l.slice(0, 60).map((m) => '- ' + m.text).join('\n') : '';
  },
};

const prompts = {
  list: () => load('prompts'),
  save: ({ id, title, text }) => {
    title = String(title || '').trim().slice(0, 80); text = String(text || '').trim();
    if (!title || !text) throw new Error('A prompt needs a title and some text.');
    const l = load('prompts');
    const ex = id && l.find((p) => p.id === id);
    if (ex) { ex.title = title; ex.text = text; } else l.unshift({ id: store.uid(), title, text, ts: Date.now() });
    save('prompts', l); return l;
  },
  remove: (id) => { const l = load('prompts').filter((p) => p.id !== id); save('prompts', l); return l; },
};

// Find messages containing the query in any chat.
function search(q, limit = 40) {
  q = String(q || '').trim().toLowerCase();
  if (q.length < 2) return [];
  const out = [];
  for (const meta of store.listChats()) {
    const c = store.getChat(meta.id);
    if (!c) continue;
    let count = 0, snippet = '';
    for (const m of c.messages) {
      if (m.role === 'tool' || m.role === 'error') continue;
      const t = m.content || '';
      const i = t.toLowerCase().indexOf(q);
      if (i < 0) continue;
      count++;
      if (!snippet) snippet = (i > 40 ? '…' : '') + t.slice(Math.max(0, i - 40), i + q.length + 70).replace(/\s+/g, ' ') + (t.length > i + q.length + 70 ? '…' : '');
    }
    const inTitle = String(c.title || '').toLowerCase().includes(q);
    if (count || inTitle) out.push({ id: c.id, title: c.title, updated: c.updated, count, snippet });
  }
  return out.sort((a, b) => b.updated - a.updated).slice(0, limit);
}

module.exports = { memory, prompts, search };
