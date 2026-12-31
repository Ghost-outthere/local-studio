/* Non-chat screens: schedules, connectors, skills, plugins, models, settings. */
'use strict';

function page(title, lead, actions, ...kids) {
  const main = clear($('#main'));
  const el = h('div', { class: 'page' }, h('div', { class: 'page-in' },
    h('div', { class: 'row pagetop' }, h('div', {}, h('h1', {}, title), lead ? h('p', { class: 'lead' }, lead) : null), actions || null), ...kids));
  main.append(el);
  return el;
}
const emptyState = (title, text, action) => h('div', { class: 'empty' }, h('h3', {}, title), h('p', {}, text), action || null);

// =============== MEMORY & PROMPTS ===============
function editPromptModal(p, done) {
  const title = h('input', { value: p?.title || '', placeholder: 'Title, e.g. “Summarise in 5 bullets”' });
  const text = h('textarea', { rows: 8, placeholder: 'The prompt text…', style: { width: '100%' } }, p?.text || '');
  text.value = p?.text || '';
  modal({ title: p ? 'Edit prompt' : 'New prompt', body: h('div', { style: { display: 'grid', gap: '10px' } }, title, text), buttons: [{ label: 'Cancel' }, { label: 'Save', primary: true, onclick: async () => { S.prompts = await api('prompts:save', { id: p?.id, title: title.value, text: text.value }); done && done(); } }] });
  setTimeout(() => title.focus(), 50);
}
function rememberModal(initial) {
  const text = h('textarea', { rows: 4, style: { width: '100%' } });
  text.value = String(initial || '').trim().slice(0, 600);
  modal({ title: 'Remember this', body: h('div', { style: { display: 'grid', gap: '8px' } }, h('p', { class: 'muted' }, 'Saved to Memory. Every chat will know it. Edit the wording first if you like.'), text),
    buttons: [{ label: 'Cancel' }, { label: 'Remember', primary: true, onclick: async () => { S.memory = await api('memory:add', { text: text.value }); toast('Saved to Memory.'); if (S.view === 'notes') viewNotes(); } }] });
  setTimeout(() => text.focus(), 50);
}
async function viewNotes() {
  S.memory = await api('memory:list'); S.prompts = await api('prompts:list'); if (S.view !== 'notes') return;
  const el = page('Memory & prompts', 'Facts every chat should know, and prompts you reuse.', null);
  const box = $('.page-in', el);
  const memIn = h('input', { placeholder: 'Something to remember, e.g. “I prefer short answers” or “My project is in D:\\Repos”', style: { flex: 1 } });
  const addMem = async () => { if (!memIn.value.trim()) return; try { S.memory = await api('memory:add', { text: memIn.value }); memIn.value = ''; drawMem(); } catch (e) { toast(cleanErr(e), 'err'); } };
  memIn.addEventListener('keydown', (e) => e.key === 'Enter' && addMem());
  const memList = h('div', { style: { display: 'grid', gap: '6px', marginTop: '10px' } });
  const drawMem = () => {
    clear(memList);
    if (!S.memory.length) memList.append(h('div', { class: 'faint' }, 'Nothing saved yet. You can also click the bulb under any message to remember it.'));
    for (const m of S.memory) memList.append(h('div', { class: 'card', style: { padding: '8px 12px' } }, h('div', { class: 'row' },
      h('div', { style: { flex: 1 } }, m.text),
      h('button', { class: 'icon-btn', title: 'Edit', onclick: () => { const t = h('textarea', { rows: 4, style: { width: '100%' } }); t.value = m.text; modal({ title: 'Edit memory', body: t, buttons: [{ label: 'Cancel' }, { label: 'Save', primary: true, onclick: async () => { S.memory = await api('memory:update', { id: m.id, text: t.value }); drawMem(); } }] }); } }, icon('edit', 14)),
      h('button', { class: 'icon-btn danger', title: 'Forget', onclick: async () => { S.memory = await api('memory:remove', { id: m.id }); drawMem(); } }, icon('trash', 14)))));
  };
  const memOn = h('input', { type: 'checkbox', checked: S.settings.memoryEnabled !== false, onchange: async () => { S.settings = await api('settings:set', { patch: { memoryEnabled: memOn.checked } }); } });
  box.append(h('div', { class: 'sect' }, h('h3', {}, 'Memory'),
    h('label', { class: 'row', style: { gap: '8px', margin: '4px 0 8px' } }, memOn, h('span', { class: 'muted' }, 'Give the model these facts in every chat')),
    h('div', { class: 'row' }, memIn, h('button', { class: 'btn primary', onclick: addMem }, icon('plus', 14), 'Remember')), memList));
  drawMem();
  const pList = h('div', { style: { display: 'grid', gap: '6px', marginTop: '10px' } });
  const drawP = () => {
    clear(pList);
    if (!S.prompts.length) pList.append(h('div', { class: 'faint' }, 'No saved prompts yet.'));
    for (const p of S.prompts) pList.append(h('div', { class: 'card', style: { padding: '8px 12px' } }, h('div', { class: 'row' },
      h('div', { style: { flex: 1, minWidth: 0 } }, h('b', {}, p.title), h('div', { class: 'faint', style: { fontSize: '12.5px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, p.text.replace(/\s+/g, ' '))),
      h('button', { class: 'icon-btn', title: 'Edit', onclick: () => editPromptModal(p, drawP) }, icon('edit', 14)),
      h('button', { class: 'icon-btn danger', title: 'Delete', onclick: async () => { S.prompts = await api('prompts:remove', { id: p.id }); drawP(); } }, icon('trash', 14)))));
  };
  box.append(h('div', { class: 'sect', style: { marginTop: '22px' } }, h('h3', {}, 'Saved prompts'),
    h('p', { class: 'muted', style: { margin: '2px 0 8px' } }, 'Insert one from the + button in the chat box.'),
    h('button', { class: 'btn primary', onclick: () => editPromptModal(null, drawP) }, icon('plus', 14), 'New prompt'), pList));
  drawP();
}

// =============== COMPARE ===============
const uid = () => Math.random().toString(36).slice(2) + Date.now().toString(36);
const Compare = { runId: '', cols: [], prompt: '', running: false };
function onCompareEvent(e) {
  if (e.runId !== Compare.runId) return;
  const c = Compare.cols[e.i];
  if (!c) return;
  if (e.type === 'delta') { c.text += e.text; if (!c.first) c.first = Date.now(); }
  else if (e.type === 'thinking') c.think += e.text;
  else if (e.type === 'notice') c.note = e.text;
  else if (e.type === 'turn') c.wait = false;
  else if (e.type === 'done') { c.state = 'done'; c.stats = e.stats; if (!c.text) c.text = e.content || ''; }
  else if (e.type === 'error') { c.state = 'error'; c.err = e.text; }
  else if (e.type === 'stopped') { c.state = 'stopped'; }
  Compare.running = Compare.cols.some((x) => x.state === 'run');
  if (S.view === 'compare') drawCompare();
}
function drawCompare() {
  const wrap = $('#cmpCols'); if (!wrap) return;
  clear(wrap);
  wrap.style.gridTemplateColumns = `repeat(${Compare.cols.length}, minmax(0, 1fr))`;
  Compare.cols.forEach((c, i) => {
    const btn = modelButton(c.model, () => openModelPicker(btn, { current: c.model, onPick: (m) => { c.model = m.name; drawCompare(); } }));
    const st = c.stats ? `${c.stats.tps ? c.stats.tps + ' tok/s · ' : ''}${c.stats.tokens} tokens · ${c.stats.loadMs > 1500 ? `model load ${(c.stats.loadMs / 1000).toFixed(1)}s · ` : ''}first token ${(c.stats.firstMs / 1000).toFixed(1)}s · total ${(c.stats.totalMs / 1000).toFixed(1)}s` : c.state === 'run' ? (c.wait ? 'Waiting for its turn…' : 'Generating…') : c.state === 'stopped' ? 'Stopped.' : '';
    wrap.append(h('div', { class: 'card cmpcol' },
      h('div', { class: 'row', style: { marginBottom: '8px' } }, btn, h('div', { class: 'spacer' }),
        Compare.cols.length > 2 ? h('button', { class: 'icon-btn', title: 'Remove this column', disabled: Compare.running, onclick: () => { Compare.cols.splice(i, 1); drawCompare(); } }, icon('x', 14)) : null),
      c.note && c.state === 'run' && !c.text ? h('div', { class: 'faint', style: { marginBottom: '6px' } }, c.note) : null,
      c.think ? h('details', { class: 'think' }, h('summary', {}, icon('bulb', 14), 'Reasoning'), h('div', { class: 'tb' }, c.think)) : null,
      c.state === 'error' ? h('div', { class: 'errbox' }, c.err) : h('div', { class: 'prose', html: c.text ? md(c.text) : (c.state === 'idle' ? '<span class="faint">The answer will appear here.</span>' : '') }),
      h('div', { class: 'row', style: { marginTop: '8px' } }, h('span', { class: 'faint', style: { fontSize: '12px', flex: 1 } }, st),
        c.state === 'done' && c.text ? h('button', { class: 'btn sm', onclick: async () => { const from = S.moves, ch = await api('chats:fromCompare', { model: c.model, prompt: Compare.prompt, answer: c.text }); await openMade(from, ch.id); } }, 'Continue in a chat') : null)));
  });
  const run = $('#cmpRun');
  if (run) { clear(run).append(Compare.running ? 'Stop' : 'Compare'); run.classList.toggle('danger', Compare.running); }
}
async function viewCompare() {
  const chat = chatModels();
  if (!Compare.cols.length) {
    const rec = (S.settings.recentModels || []).filter((n) => modelByName(n));
    const picks = [...new Set([...rec, ...chat.map((m) => m.name)])].slice(0, 2);
    Compare.cols = picks.map((model) => ({ model, text: '', think: '', state: 'idle' }));
    while (Compare.cols.length < 2) Compare.cols.push({ model: '', text: '', think: '', state: 'idle' });
  }
  const ta = h('textarea', { rows: 3, placeholder: 'Ask the same question to each model…  (Ctrl+Enter to run)', style: { width: '100%' } });
  ta.value = Compare.prompt;
  const start = async () => {
    if (Compare.running) { api('compare:stop', { runId: Compare.runId }); return; }
    const prompt = ta.value.trim();
    if (!prompt) return toast('Type a prompt first.', 'err');
    if (Compare.cols.some((c) => !c.model)) return toast('Choose a model for every column.', 'err');
    Compare.prompt = prompt; Compare.runId = uid(); Compare.running = true;
    Compare.cols.forEach((c) => Object.assign(c, { text: '', think: '', state: 'run', wait: true, stats: null, err: '', note: '', first: 0 }));
    drawCompare();
    try { await api('compare:run', { runId: Compare.runId, prompt, models: Compare.cols.map((c) => c.model) }); } catch (e) { toast(cleanErr(e), 'err'); Compare.running = false; drawCompare(); }
  };
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); start(); } });
  const el = page('Compare models', 'Send one prompt to several models and read the answers side by side — handy for picking the right model.',
    h('button', { class: 'btn', onclick: () => { if (Compare.cols.length < 3) { Compare.cols.push({ model: '', text: '', think: '', state: 'idle' }); drawCompare(); } else toast('Three columns is the maximum.'); } }, icon('plus', 14), 'Add column'));
  $('.page-in', el).append(ta, h('div', { class: 'row', style: { margin: '8px 0 14px' } }, h('button', { id: 'cmpRun', class: 'btn primary', onclick: start }, 'Compare'),
    h('span', { class: 'faint', style: { fontSize: '12px' } }, 'No tools or memory are used here, so the comparison is fair. Models on this PC take turns, so each has the graphics card to itself. Colibri can take a minute to load.')),
    h('div', { id: 'cmpCols', style: { display: 'grid', gap: '12px', alignItems: 'start' } }));
  drawCompare();
}

// =============== USAGE ===============
async function viewUsage() {
  const u = await api('stats:usage'); if (S.view !== 'usage') return;
  const el = page('Usage', 'How you use your models — measured from your own chats on this PC.', null);
  const box = $('.page-in', el);
  const tile = (n, l) => h('div', { class: 'card', style: { flex: 1, textAlign: 'center', padding: '14px' } }, h('div', { style: { fontSize: '26px', fontWeight: 650 } }, n), h('div', { class: 'faint', style: { fontSize: '12.5px' } }, l));
  const fmt = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n));
  box.append(h('div', { class: 'row', style: { gap: '10px', margin: '6px 0 14px' } }, tile(fmt(u.replies), 'replies'), tile(fmt(u.tokens), 'tokens generated'), tile(String(u.chats), 'chats'), tile(String(u.models.length), 'models used')));
  const max = Math.max(1, ...u.days.map((d) => d.n));
  box.append(h('div', { class: 'card', style: { padding: '12px 14px', marginBottom: '14px' } }, h('div', { class: 'faint', style: { fontSize: '12.5px', marginBottom: '8px' } }, 'Replies per day · last 14 days'),
    h('div', { style: { display: 'flex', alignItems: 'flex-end', gap: '6px', height: '86px' } }, u.days.map((d) => h('div', { title: `${d.day}: ${d.n}`, style: { flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', height: '100%' } },
      h('div', { style: { height: Math.max(2, Math.round((d.n / max) * 70)) + 'px', background: d.n ? 'var(--accent, #7c6cf0)' : 'var(--border)', borderRadius: '3px' } }),
      h('div', { class: 'faint', style: { fontSize: '10px', textAlign: 'center', marginTop: '3px' } }, d.day.slice(8)))))));
  const chats = await api('stats:chats');
  const hm = (ms) => (ms >= 3600000 ? (ms / 3600000).toFixed(1) + ' h' : ms >= 60000 ? Math.round(ms / 60000) + ' min' : ms >= 1000 ? Math.round(ms / 1000) + ' s' : '—');
  if (chats.length) box.append(h('h3', { style: { margin: '18px 0 8px' } }, 'By chat'), h('table', { class: 't', dataset: { chatStats: '1' } }, h('thead', {}, h('tr', {}, ['Chat', 'Replies', 'Time answering', 'Tool calls', 'GPU jobs', 'GPU time'].map((t) => h('th', {}, t)))),
    h('tbody', {}, chats.map((c) => h('tr', { style: { cursor: 'pointer' }, onclick: () => openChat(c.chatId) }, h('td', {}, h('b', {}, c.chat)), h('td', {}, String(c.replies)), h('td', {}, hm(c.genMs)), h('td', {}, String(c.calls) + (c.flagged ? ` (${c.flagged} flagged)` : '')), h('td', {}, String(c.jobs)), h('td', {}, hm(c.gpuMs)))))));
  if (!u.models.length) { box.append(h('div', { class: 'faint' }, 'No replies yet — chat with a model and the numbers will show up here.')); return; }
  const fastest = Math.max(1, ...u.models.map((m) => m.tps));
  box.append(h('table', { class: 't' }, h('thead', {}, h('tr', {}, ['Model', 'Replies', 'Tokens', 'Average speed', 'Last used'].map((t) => h('th', {}, t)))),
    h('tbody', {}, u.models.map((m) => h('tr', {}, h('td', {}, h('b', { title: m.model }, m.model.startsWith('colibri::') ? 'Colibri · ' + m.model.slice(9) : modelByName(m.model)?.display || m.model.replace(/:latest$/, ''))), h('td', {}, String(m.replies)), h('td', {}, fmt(m.tokens)),
      h('td', {}, h('div', { class: 'row', style: { gap: '8px' } }, h('span', { style: { minWidth: '70px' } }, m.tps ? m.tps + ' tok/s' : '—'), h('div', { class: 'bar', style: { flex: 1, maxWidth: '140px' } }, h('i', { style: { width: Math.round((m.tps / fastest) * 100) + '%' } })))),
      h('td', { class: 'faint' }, m.last ? new Date(m.last).toLocaleDateString() : '—'))))));
}

// =============== SCHEDULES ===============
// =============== GOALS ===============
const goalModels = () => [{ name: 'auto', display: 'Auto' }, ...chatModels().filter((m) => m.tools !== false).map((m) => ({ name: m.name, display: m.display }))];
// text: what is in the box already
// way: a routine that it is to follow
async function newGoalAnywhere(text = '', way = null) {
  const [tools, d] = await Promise.all([goalTools(), api('goals:all')]), models = goalModels(); if (!models.length) return toast('Install a model first. It has to be able to use tools.', 'err');
  const begin = (line) => async (o) => { const r = await api(line ? 'line:add' : 'goal:start', o); refreshChats(); if (line) { toast(r.waiting ? 'It is in the line. It begins when no other goal is at work.' : 'It has begun, as no other goal is at work.'); if (S.view === 'goals') drawGoals(); } else await openChat(r.chatId); };
  Goals.start({ ...aheadOf(), ...(way ? { routine: way, allow: way.allow, time: way.minutes } : {}), text: way ? way.text : text, folder: way?.folder || '', pick: () => api('pick:folder', { title: 'Choose the folder this goal may work in' }), match: (t) => api('recipe:match', { text: t }), like: (t) => api('routine:match', { text: t }), tools, sites: await sitesOff(), models, model: way && models.some((m) => m.name === way.model) ? way.model : S.settings.defaultModel, start: begin(false), line: begin(true), lineFirst: d.working || d.line.some((j) => j.from === 'line') });
}
const boardIo = { edits: true, files: true, list: async (name, l) => {
    if (name === 'look') { const w = await api('list:get', { id: l.id }); return void Goalboard.listRows(w, openChat, () => api('list:open', { id: l.id, what: 'folder' }).catch((e) => toast(cleanErr(e), 'err'))); } if (name === 'table') return api('list:open', { id: l.id, what: 'table' });
    if (name === 'stop' && !(await confirmBox('Stop this list?', 'What is done stays, and the table too. To go on later, pause it instead.', 'Stop it'))) return; if (name === 'remove' && !(await confirmBox('Delete this list?', 'The chats of its items go to the deleted ones. The table and the files stay in their folder.', 'Delete'))) return;
    await (name === 'remove' ? api('list:delete', { id: l.id }) : api('list:act', { id: l.id, what: name })); drawGoals(); },
   routine: async (name, id) => { if (name === 'remove') { if (!(await confirmBox('Delete this routine?', 'What it made before stays. Schedules that follow it find their own way then.', 'Delete'))) return; await api('routine:delete', { id }); return drawGoals(); } const r = await api('routine:get', { id }); if (name === 'run') return newGoalAnywhere('', r); routineEditor(r, async (change) => { await api('routine:change', { id, ...change }); drawGoals(); }); }, open: (id) => openChat(id), model: (n) => modelByName(n)?.display || (n === 'auto' ? 'Auto' : String(n || '').split('::').pop()), hold: async (on) => { await api('line:hold', { on }); drawGoals(); }, changes: (g) => changesOf(g.id),
  act: async (name, id) => { if (name === 'stop') await stopGoal(id); else await api('goal:' + name, { chatId: id }); drawGoals(); }, line: async (name, id, more) => { if (name === 'remove' && !(await confirmBox('Take this goal out of the line?', 'Its words are gone then.', 'Remove'))) return; await api('line:' + name, { id, ...more }); drawGoals(); } };
let goalsSoon = 0;
const goalsChanged = () => { if (S.view === 'goals' && !goalsSoon) goalsSoon = setTimeout(() => { goalsSoon = 0; drawGoals(); }, 350); };
async function drawGoals() {
  const box = document.querySelector('[data-goal-board]'); if (!box) return; const d = await api('goals:all'); if (!box.isConnected) return;
  clear(box).append(Goalboard.any(d) ? Goalboard.view(d, boardIo) : emptyState('No goals yet', 'Hand over a whole job, such as “sort these invoices and write me a summary in Excel”. The model makes a plan, does one step after the other and checks each one.', h('button', { class: 'btn primary', onclick: () => newGoalAnywhere() }, 'Start your first goal')));
}
async function viewGoals() {
  const el = page('Goals', 'You hand over a job and get back finished, checked work. Everything that is at work, needs you or waits for its turn is here.', h('div', { class: 'row' }, h('button', { class: 'btn', dataset: { newList: '1' }, onclick: () => newListJob().catch((e) => toast(cleanErr(e), 'err')) }, icon('file', 15), 'Job for a list'), h('button', { class: 'btn primary', dataset: { newGoal: '1' }, onclick: () => newGoalAnywhere().catch((e) => toast(cleanErr(e), 'err')) }, icon('plus', 15), 'New goal')));
  $('.page-in', el).append(h('div', { dataset: { goalBoard: '1' } })); await drawGoals();
}

async function viewSchedules() {
  const list = await api('schedules:list');
  const add = h('button', { class: 'btn primary', onclick: () => scheduleForm() }, icon('plus', 15), 'New schedule');
  const held = await api('pause:get'); if (S.view !== 'schedules') return;
  const holdBtn = h('button', { class: 'btn' + (held.tasks ? ' primary' : ''), title: held.tasks ? 'Let schedules run again' : 'Hold every schedule without changing any', onclick: async () => { await api('pause:set', { tasks: !held.tasks }); } }, held.tasks ? 'Resume tasks' : 'Pause all tasks');
  const el = page('Schedules', 'Run a prompt automatically — every few minutes, daily, weekly or once. Each run opens as its own separate chat, so results never mix. A. I. Studio has to be running (it keeps going in the tray when you close the window).', h('div', { class: 'row' }, holdBtn, add));
  const box = $('.page-in', el);
  if (held.tasks) box.append(h('div', { class: 'notice', dataset: { held: '1' }, style: { marginBottom: '12px' } }, 'Scheduled tasks are paused. None will start until you resume. Ones that come due meanwhile run when you resume, as after a closed app, unless set not to catch up. New files in watched folders wait too. “Run now” still works.'));
  const dg = await api('digest:list');
  if (dg.length) {
    const unseen = dg.filter((d) => !d.seen).length;
    box.append(h('div', { class: 'card', style: { marginBottom: '12px' } },
      h('div', { class: 'top' }, h('div', { class: 'em' }, '📰'),
        h('div', { style: { flex: 1 } }, h('div', { class: 'ti' }, 'Recent results ', unseen ? h('span', { class: 'pill acc' }, unseen + ' new') : null), h('div', { class: 'ds' }, 'What your scheduled runs found, newest first.')),
        h('div', { class: 'row' },
          unseen ? h('button', { class: 'btn primary', onclick: async (e) => { e.currentTarget.disabled = true; const from = S.moves; try { await openMade(from, await api('digest:summarize')); } catch (err) { toast(cleanErr(err), 'err'); viewSchedules(); } } }, icon('sparkles', 14), 'Summarize new') : null,
          unseen ? h('button', { class: 'btn', onclick: async () => { await api('digest:markSeen'); viewSchedules(); } }, 'Mark read') : null,
          h('button', { class: 'btn', onclick: async () => { await api('digest:clear'); viewSchedules(); } }, 'Clear'))),
      h('div', { style: { marginTop: '8px', display: 'grid', gap: '4px' } }, dg.slice(0, 8).map((d) => h('div', { class: 'row', style: { padding: '5px 4px', cursor: 'pointer', borderRadius: '8px', opacity: d.seen ? 0.7 : 1 }, onclick: () => d.chatId && openChat(d.chatId) },
        h('span', { style: { width: '8px', height: '8px', borderRadius: '50%', background: d.error ? 'var(--danger)' : d.seen ? 'transparent' : 'var(--accent)', flex: 'none' } }),
        h('b', { style: { flex: 'none' } }, d.name), h('span', { class: 'faint', style: { flex: 'none', fontSize: '12px' } }, new Date(d.ts).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })),
        h('span', { class: 'muted', style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, d.error ? 'Failed: ' + d.error : d.snippet))))));
  }
  if (!list.length) box.append(emptyState('Nothing scheduled yet', 'Try a daily briefing, a weekly summary of a folder, or an hourly check on a web page.', h('button', { class: 'btn primary', onclick: () => scheduleForm() }, 'Create your first schedule')));
  for (const s of list) {
    const last = s.history?.[0];
    const m = modelByName(s.model);
    const card = h('div', { class: 'card' },
      h('div', { class: 'top' }, h('div', { class: 'em' }, icon('clock', 20)),
        h('div', { style: { flex: 1, minWidth: 0 } }, h('div', { class: 'ti' }, s.name), h('div', { class: 'ds' }, `${s.describe} · ${m ? m.display : s.model}`)),
        toggle(s.enabled, async (v) => { await api('schedules:toggle', { id: s.id, enabled: v }); viewSchedules(); }),
        h('button', { class: 'btn sm', disabled: s.running, onclick: async () => { await api('schedules:run', { id: s.id }); toast('Started — it will appear as a new chat.'); setTimeout(viewSchedules, 600); } }, icon('play', 12), s.running ? 'Running…' : 'Run now'),
        h('button', { class: 'icon-btn', title: 'Edit', onclick: () => scheduleForm(s) }, icon('edit', 15)),
        h('button', { class: 'icon-btn danger', title: 'Delete', onclick: async () => { if (await confirmBox('Delete this schedule?', 'Past result chats are kept.')) { await api('schedules:delete', { id: s.id }); viewSchedules(); } } }, icon('trash', 15))),
      h('div', { class: 'ds', style: { margin: '8px 0 0 48px', whiteSpace: 'pre-wrap' } }, s.prompt.length > 200 ? s.prompt.slice(0, 200) + '…' : s.prompt),
      h('div', { class: 'meta', style: { marginLeft: '48px' } },
        s.enabled && s.nextRun ? h('span', { class: 'pill acc' }, 'Next: ' + when(s.nextRun)) : h('span', { class: 'pill' }, s.enabled || s.finished ? 'Finished' : 'Paused'),
        last ? h('span', { class: 'pill ' + (last.ok ? (last.goal ? GOAL_WAS[last.goal]?.[1] || '' : 'ok') : 'err'), dataset: { lastRun: last.goal || String(last.ok) } }, `${last.ok ? (last.goal ? GOAL_WAS[last.goal]?.[0] || 'Last goal' : 'Last run ok') : last.goal === 'paused' ? 'Last goal paused' : 'Last run failed'} · ${ago(last.ts)}`) : h('span', { class: 'pill' }, 'Never run'),
        s.goal ? h('span', { class: 'pill', dataset: { goalJob: s.id }, title: mayText(s.goal) }, icon('target', 11), s.goal.folder ? `Goal in ${Goals.base(s.goal.folder)}` : 'Goal') : null,
        s.useTools ? h('span', { class: 'pill' }, icon('plug', 11), s.allowActions ? 'Connectors + actions' : 'Connectors (read-only)') : null,
        last?.chatId ? h('button', { class: 'mini', onclick: () => openChat(last.chatId) }, 'Open last result') : null,
        last && !last.ok ? h('span', { class: 'faint', style: { fontSize: '12px' } }, (last.error || '').slice(0, 120)) : null));
    box.append(card);
  }
  const rules = (await api('watch:list')).filter((r) => r.goal); if (S.view !== 'schedules' || !box.isConnected) return;
  box.append(h('div', { class: 'row', style: { margin: '26px 0 8px' } }, h('div', { style: { flex: 1 } }, h('h3', { style: { margin: 0 } }, 'When a new file lands in a folder'), h('div', { class: 'muted' }, 'Each new file starts a goal that works on a copy of it, one after the other.')), h('button', { class: 'btn', dataset: { watchGoal: '1' }, onclick: () => watchGoalForm() }, icon('plus', 15), 'Watch a folder')),
    ...rules.map((r) => h('div', { class: 'card', dataset: { watchGoalRule: r.id } }, h('div', { class: 'top' }, h('div', { class: 'em' }, icon('folder', 20)),
      h('div', { style: { flex: 1, minWidth: 0 } }, h('div', { class: 'ti' }, r.goal.name), h('div', { class: 'ds', style: { overflowWrap: 'anywhere' } }, `${r.dir} · ${r.exts.length ? r.exts.map((x) => '.' + x).join(' ') : 'any file'} · ${modelByName(r.goal.model)?.display || r.goal.model}`)),
      toggle(!!r.on, async (v) => { try { await api('watch:toggle', { id: r.id, on: v }); } catch (e) { toast(cleanErr(e), 'err'); } viewSchedules(); }),
      h('button', { class: 'icon-btn', title: 'Edit', onclick: () => watchGoalForm(r) }, icon('edit', 15)),
      h('button', { class: 'icon-btn danger', title: 'Delete', onclick: async () => { if (await confirmBox('Stop watching this folder?', 'The files, the results and the chats stay.')) { await api('watch:delete', { id: r.id }); viewSchedules(); } } }, icon('trash', 15))),
      h('div', { class: 'ds', style: { margin: '8px 0 0 48px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, r.goal.text.length > 200 ? r.goal.text.slice(0, 200) + '…' : r.goal.text),
      h('div', { class: 'meta', style: { marginLeft: '48px' } }, h('span', { class: 'pill' + (r.on ? (held.tasks ? ' warn' : ' acc') : '') }, r.on ? (held.tasks ? 'Waits until you resume' : 'Watching') : 'Off'), r.waiting ? h('span', { class: 'pill warn' }, `${r.waiting} wait${r.waiting === 1 ? 's' : ''} for ${r.waiting === 1 ? 'its' : 'their'} turn`) : null, h('span', { class: 'faint', style: { fontSize: '12px', overflowWrap: 'anywhere' } }, `Results in ${r.goal.folder}. ${mayText(r.goal)}`)),
      r.error ? h('div', { class: 'errbox', style: { margin: '8px 0 0 48px', fontSize: '12.5px' } }, r.error) : null)));
  await mailGoals(box, held); // mailbox.js
}
const GOAL_WAS = { working: ['Goal at work', 'acc'], queued: ['Goal waits for its turn', 'warn'], waiting: ['Goal needs you', 'warn'], paused: ['Last goal paused', 'warn'], done: ['Last goal done', 'ok'], stopped: ['Last goal stopped', ''] };
const mayText = (g) => { const l = [g.allow.files ? 'change files' : '', g.allow.shell ? 'run commands' : ''].filter(Boolean).concat(g.allow.tools.length ? [`use ${g.allow.tools.length} connector${g.allow.tools.length === 1 ? '' : 's'}`] : []); return l.length ? `Without asking it may ${l.join(', ')}.` : 'It asks before it changes anything.'; };
// a goal for every new file in a folder. r: the rule that is changed
async function watchGoalForm(r) {
  const g = r?.goal || {}, tools = await goalTools(); let model = g.model || S.settings.taskModels?.goal || pickDefaultModel(), dir = r?.dir || '', out = g.folder || '';
  const name = h('input', { value: g.name || '', placeholder: 'e.g. Clips from new videos', dataset: { wgName: '1' } }), words = h('textarea', { rows: 4, value: g.text || '', placeholder: 'For example: cut three clips of 30 to 60 seconds out of {file} with ffmpeg, and write a caption for each one into captions.txt.', dataset: { wgText: '1' } });
  const exts = h('input', { value: r ? r.exts.join(', ') : '', placeholder: 'mp4, mov (empty = any file)', dataset: { wgExts: '1' } }), time = Goals.timeBox(g.minutes || 60), wrap = h('div');
  const drawModel = () => { clear(wrap).append(modelButton(model, () => openModelPicker(wrap.firstChild, { current: model, onPick: (m) => { model = m.name; drawModel(); } }))); }; drawModel();
  const place = (get, set, none, key) => { const l = h('span', { class: 'goalfolder' }), show = () => { l.textContent = get() ? Goals.base(get()) : none; l.title = get(); }; show(); return h('div', { class: 'row' }, l, h('button', { type: 'button', class: 'btn sm', dataset: { [key]: '1' }, onclick: async () => { const p = await api('pick:folder', { title: 'Choose a folder' }); if (p) { set(p); show(); } } }, icon('folder', 13), 'Choose folder')); };
  const may = Goals.allowBox({ folder: 'its own', tools, allow: r ? g.allow : { files: true, shell: false, tools: [] } }), follow = await routineField(g.routine, (w) => { if (!words.value.trim()) words.value = w.text; if (!name.value.trim()) name.value = w.name; time.value = String(w.minutes); });
  modal({ title: r ? 'Change watched folder' : 'Watch a folder', wide: true, body: h('div', { class: 'goalform' },
    h('div', { class: 'goaltwo' }, h('div', { class: 'field' }, h('span', { class: 'field-l' }, 'Folder to watch'), place(() => dir, (p) => { dir = p; }, 'No folder', 'wgDir')), field('File types', exts)),
    field('What should be there in the end, for each new file?', words, 'Write {file} where its name goes.'), h('div', { class: 'goaltwo' }, field('Name', name), field('Model', wrap)),
    h('div', { class: 'goaltwo' }, h('div', { class: 'field' }, h('span', { class: 'field-l' }, 'Where the results go'), place(() => out, (p) => { out = p; }, 'Results, in the watched folder', 'wgOut')), field('Time one file may take', time)), follow.box,
    h('div', { class: 'field' }, h('span', { class: 'field-l' }, 'What it may do without asking'), may.box),
    h('div', { class: 'hint' }, 'Every new file gets a folder of its own with a copy in it, and the goal works there. The file itself stays as it is. Files that are already there are left out. At most 10 files a day.')),
    buttons: [{ label: 'Cancel' }, { label: r ? 'Save' : 'Watch it', primary: true, onclick: async () => {
      if (!dir) { toast('Choose the folder to watch.', 'err'); return false; } if (!words.value.trim()) { toast('Say what should be there in the end.', 'err'); return false; } if (!model) { toast('Choose a model.', 'err'); return false; }
      const m = modelByName(model); if (m && m.tools === false) { toast(`${m.display} cannot use tools, and a goal needs them. Choose another model.`, 'err'); return false; }
      try { await api('watch:save', { id: r?.id, dir, exts: exts.value, settle: r?.settle || 20, on: r ? r.on : true, goal: { name: name.value, text: words.value, model, folder: out, minutes: Number(time.value), allow: may.get(), routine: follow.get() } }); } catch (e) { toast(cleanErr(e), 'err'); return false; }
      viewSchedules(); } }] });
}

async function scheduleForm(s) {
  const goalNames = await goalTools();
  const d = { kind: 'daily', everyMin: 60, time: '09:00', days: [1, 2, 3, 4, 5], useTools: false, allowActions: false, catchUp: true, enabled: true, model: S.chat?.model || pickDefaultModel(), ...(s || {}) };
  const name = h('input', { value: d.name || '', placeholder: 'e.g. Morning briefing' });
  const prompt = h('textarea', { rows: 5, placeholder: 'What should the model do each time?' });
  prompt.value = d.prompt || '';
  let model = d.model;
  const modelBtnWrap = h('div');
  const drawModel = () => { clear(modelBtnWrap).append(modelButton(model, () => openModelPicker(modelBtnWrap.firstChild, { current: model, onPick: (m) => { model = m.name; drawModel(); } }))); };
  drawModel();
  const kind = h('select', {}, [['daily', 'Every day'], ['weekly', 'Certain weekdays'], ['interval', 'Repeat every…'], ['once', 'Just once']].map(([v, l]) => h('option', { value: v, selected: v === d.kind }, l)));
  const unit = d.everyMin % 1440 === 0 ? 1440 : d.everyMin % 60 === 0 ? 60 : 1;
  const every = h('input', { type: 'number', min: 1, value: d.everyMin / unit, style: { width: '90px' } });
  const unitSel = h('select', { style: { width: '120px' } }, [[1, 'minutes'], [60, 'hours'], [1440, 'days']].map(([v, l]) => h('option', { value: v, selected: v === unit }, l)));
  const time = h('input', { type: 'time', value: d.time || '09:00', style: { width: '130px' } });
  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const days = new Set(d.days || []);
  const dayChips = h('div', { class: 'chips' }, dayNames.map((n, i) => {
    const c = h('button', { type: 'button', class: 'chip' + (days.has(i) ? ' on' : ''), onclick: () => { days.has(i) ? days.delete(i) : days.add(i); c.classList.toggle('on'); } }, n);
    return c;
  }));
  const at = h('input', { type: 'datetime-local', value: d.at ? new Date(new Date(d.at) - new Date(d.at).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '' });
  const rIntv = h('div', { class: 'row' }, 'Every', every, unitSel);
  const rTime = field('Time', time);
  const rDays = field('Days', dayChips);
  const rAt = field('Date and time', at);
  const sync = () => {
    rIntv.style.display = kind.value === 'interval' ? '' : 'none';
    rTime.style.display = kind.value === 'daily' || kind.value === 'weekly' ? '' : 'none';
    rDays.style.display = kind.value === 'weekly' ? '' : 'none';
    rAt.style.display = kind.value === 'once' ? '' : 'none';
  };
  kind.onchange = sync; sync();
  const libs = new Set(d.library || []);
  const libField = (S.library || []).length ? field('Documents', h('div', { class: 'chips' }, S.library.map((l) => {
    const c = h('button', { type: 'button', class: 'chip' + (libs.has(l.id) ? ' on' : ''), onclick: () => { libs.has(l.id) ? libs.delete(l.id) : libs.add(l.id); c.classList.toggle('on'); } }, l.name);
    return c;
  })), 'Each run can answer from the libraries you pick.') : null;
  const tools = h('input', { type: 'checkbox', checked: d.useTools });
  const acts = h('input', { type: 'checkbox', checked: d.allowActions });
  const catchUp = h('input', { type: 'checkbox', checked: d.catchUp !== false });
  const chk = (inp, label, hint) => h('label', { class: 'row', style: { alignItems: 'flex-start', margin: '8px 0' } }, inp, h('span', {}, label, hint ? h('div', { class: 'hint' }, hint) : null));
  // as a goal: with a plan and checked steps, in a folder, and with what it may do settled here
  const asGoal = h('input', { type: 'checkbox', checked: !!d.goal, dataset: { asGoal: '1' } }), goalTime = Goals.timeBox(d.goal?.minutes || 60); let folder = d.goal?.folder || '';
  const may = Goals.allowBox({ folder, pick: true, tools: goalNames, allow: d.goal?.allow || { files: false, shell: false, tools: [] } }), folderName = h('span', { class: 'goalfolder', title: folder }, folder ? Goals.base(folder) : 'No folder');
  const follow = await routineField(d.goal?.routine, (w) => { if (!prompt.value.trim()) prompt.value = w.text; if (!name.value.trim()) name.value = w.name; if (!folder && w.folder) { folder = w.folder; folderName.textContent = Goals.base(folder); folderName.title = folder; may.folder(folder); } goalTime.value = String(w.minutes); });
  const goalBox = h('div', { class: 'goalform', dataset: { goalBox: '1' }, style: { margin: '4px 0 10px' } }, h('div', { class: 'goaltwo' }, h('div', { class: 'field' }, h('span', { class: 'field-l' }, 'Folder'), h('div', { class: 'row' }, folderName, h('button', { type: 'button', class: 'btn sm', dataset: { schedFolder: '1' }, onclick: async () => { const p = await api('pick:folder', { title: 'Choose the folder this goal may work in' }); if (!p) return; folder = p; folderName.textContent = Goals.base(p); folderName.title = p; may.folder(p); } }, icon('folder', 13), 'Choose folder'))), field('Time it may take', goalTime)),
    follow.box, h('div', { class: 'field' }, h('span', { class: 'field-l' }, 'What it may do without asking'), may.box));
  const plainBox = h('div', {}, libField, chk(tools, 'Let this schedule use connectors and skills', 'Only works with models that have the wrench badge.'),
    chk(acts, 'Allow actions without asking (write files, run commands, fetch URLs)', 'Nobody is there to approve, so by default only read-only tools run. Turn this on only for prompts you trust.'));
  asGoal.onchange = () => { goalBox.style.display = asGoal.checked ? '' : 'none'; plainBox.style.display = asGoal.checked ? 'none' : ''; }; asGoal.onchange();
  modal({
    title: s ? 'Edit schedule' : 'New schedule', wide: true,
    body: [field('Name', name), field('Prompt', prompt), field('Model', modelBtnWrap, 'Runs one at a time, so a big model can’t pile up.'),
      field('When', kind), rIntv, rTime, rDays, rAt,
      chk(asGoal, 'Work on it as a goal', 'It makes a plan, does one step after the other and checks each one. You get an alert when it is done or needs you.'), goalBox, plainBox,
      chk(catchUp, 'Run once at startup if a run was missed while the app was closed')],
    buttons: [{ label: 'Cancel' }, { label: 'Save', primary: true, onclick: async () => {
      if (!name.value.trim() || !prompt.value.trim()) { toast('Give it a name and a prompt.', 'err'); return false; }
      if (!model) { toast('Choose a model.', 'err'); return false; }
      if (kind.value === 'weekly' && !days.size) { toast('Pick at least one weekday.', 'err'); return false; }
      if (kind.value === 'once' && !at.value) { toast('Pick a date and time.', 'err'); return false; }
      if (asGoal.checked && modelByName(model)?.tools === false) { toast(`${modelByName(model).display} cannot use tools, and a goal needs them. Choose another model.`, 'err'); return false; }
      try { await api('schedules:save', { schedule: {
        ...(s ? { id: s.id } : {}), name: name.value.trim(), prompt: prompt.value.trim(), model, kind: kind.value,
        everyMin: Math.max(1, Math.round(+every.value * +unitSel.value)), time: time.value || '09:00', days: [...days].sort(), at: at.value ? new Date(at.value).toISOString() : null,
        library: [...libs].filter((id) => (S.library || []).some((l) => l.id === id)),
        useTools: tools.checked, allowActions: tools.checked && acts.checked, catchUp: catchUp.checked, enabled: !s || s.enabled || !!s.finished && (kind.value !== 'once' || new Date(at.value) > new Date()), // one that has run and gets a new date is meant to run again
        goal: asGoal.checked ? { folder, minutes: Number(goalTime.value), allow: may.get(), routine: follow.get() } : null,
      } }); } catch (e) { toast(cleanErr(e), 'err'); return false; }
      viewSchedules();
    } }],
  });
}

// =============== LIBRARY ===============
const libErr = (e) => String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '').slice(0, 240);
const libBase = (p) => String(p || '').split(/[\\/]/).pop();

function drawProg(el, id) {
  const e = S.libProg?.[id];
  const lib = (S.library || []).find((l) => l.id === id);
  const finished = e && (e.phase === 'done' || e.phase === 'error');
  const busy = (e && (e.phase === 'start' || e.phase === 'embedding')) || (lib && lib.indexing && !finished);
  el.style.display = busy ? '' : 'none';
  if (!busy) return;
  const embedding = e && e.phase === 'embedding';
  const pct = embedding && e.total ? Math.min(100, Math.round((e.done / e.total) * 100)) : 0;
  const i = $('.bar > i', el); if (i) i.style.width = pct + '%';
  const t = $('.ptxt', el); if (t) t.textContent = embedding ? `Reading ${e.file || 'files'} · ${e.done || 0} of ${e.total || '?'}` : 'Indexing…';
}

async function viewLibrary() {
  S.library = await api('library:list');
  S.libProg = S.libProg || {};
  const em = await api('library:embedModels').catch(() => ({ models: [], picked: '' })); if (S.view !== 'library') return;
  const act = async (fn) => {
    try { await fn(); } catch (e) { toast(libErr(e), 'err'); }
    S.library = await api('library:list'); if (S.view === 'library') viewLibrary();
  };
  const add = h('button', { class: 'btn primary', onclick: () => {
    const name = h('input', { placeholder: 'e.g. Work notes' });
    modal({ title: 'New library', body: [field('Name', name)], buttons: [{ label: 'Cancel' }, { label: 'Create', primary: true, onclick: async () => {
      if (!name.value.trim()) { toast('Give it a name.', 'err'); return false; }
      await act(() => api('library:create', { name: name.value.trim() }));
    } }] });
  } }, icon('plus', 15), 'New library');
  const el = page('Library', 'Add documents so any model can answer from them. Files are read and indexed on this PC with an embedding model — nothing leaves your computer.', add);
  const box = $('.page-in', el);

  const s = S.settings;
  const sel = h('select', { style: { width: 'auto', minWidth: '200px' }, onchange: async (e) => { S.settings = await api('settings:set', { patch: { embedModel: e.target.value } }); toast('Saved. Use Rebuild on a library to re-index it with this model.'); } },
    [h('option', { value: '', selected: !s.embedModel }, em.picked ? `Automatic (${em.picked})` : 'Automatic'), ...em.models.map((n) => h('option', { value: n, selected: s.embedModel === n }, n))]);
  const topK = h('input', { type: 'number', min: 1, max: 12, step: 1, value: s.ragTopK || 4, style: { width: '80px' }, onchange: async (e) => {
    const v = Math.max(1, Math.min(12, Math.round(+e.target.value || 4))); e.target.value = v;
    S.settings = await api('settings:set', { patch: { ragTopK: v } }); } });
  const setRow = (label, hint, control) => h('div', { class: 'setrow' }, h('div', { class: 'l' }, h('b', {}, label), hint ? h('span', {}, hint) : null), h('div', { class: 'c' }, control));
  box.append(h('div', { class: 'card' },
    em.models.length
      ? setRow('Embedding model', 'Turns text into searchable numbers. Changing it re-indexes a library the next time you press Rebuild.', sel)
      : h('div', {},
        h('div', { class: 'notice' }, 'No embedding model is installed. Download one such as nomic-embed-text, then come back to index your documents.'),
        h('div', { style: { marginTop: '10px' } }, h('button', { class: 'btn primary', onclick: () => go('models') }, icon('download', 14), 'Go to Models'))),
    setRow('Passages per question', 'How many excerpts are given to the model (1–12).', topK),
    setRow('Keep libraries up to date', 'New and changed files are read by themselves when nobody has used the PC for 5 minutes and nothing else is at work. It stops as soon as you are back.', toggle(s.libraryAuto !== false, async (v) => { S.settings = await api('settings:set', { patch: { libraryAuto: v } }); }))));

  if (!S.library.length) { box.append(emptyState('No libraries yet', 'Create a library, add some files or a folder, and any chat can answer from them.', h('button', { class: 'btn primary', onclick: () => add.click() }, 'Create your first library'))); return; }

  for (const m of S.library) {
    const files = m.files || {};
    const bad = Object.entries(files).filter(([, f]) => f && f.error);
    const nFiles = Object.keys(files).length - bad.length;
    const prog = h('div', { dataset: { prog: m.id }, style: { margin: '8px 0 0 48px', display: 'none' } }, h('div', { class: 'bar' }, h('i', {})), h('div', { class: 'hint ptxt' }));
    const results = h('div', { style: { margin: '8px 0 0 48px', display: 'grid', gap: '6px' } });
    const q = h('input', { placeholder: 'Try a search, e.g. a phrase from one of your files', style: { flex: 1 } });
    const doSearch = async () => {
      if (!q.value.trim()) return;
      clear(results).append(h('div', { class: 'hint' }, 'Searching…'));
      try {
        const hits = await api('library:search', { ids: [m.id], query: q.value.trim() });
        clear(results);
        if (!hits.length) results.append(h('div', { class: 'hint' }, 'No matching passages found.'));
        hits.forEach((x) => results.append(h('div', { style: { padding: '8px 10px', border: '1px solid var(--border)', borderRadius: '8px', fontSize: '13px' } },
          h('div', { class: 'row' }, icon('file', 13), h('b', { style: { flex: 1 } }, x.name), h('span', { class: 'pill' }, Math.round(x.score * 100) + '% match')),
          h('div', { class: 'muted', style: { marginTop: '4px', whiteSpace: 'pre-wrap' } }, String(x.text || '').slice(0, 240) + (String(x.text || '').length > 240 ? '…' : '')))));
      } catch (e) { clear(results).append(h('div', { class: 'hint', style: { color: 'var(--danger)' } }, libErr(e))); }
    };
    q.addEventListener('keydown', (e) => e.key === 'Enter' && doSearch());
    const pick = (kind) => act(() => api('library:pick', { id: m.id, kind }));
    const card = h('div', { class: 'card' },
      h('div', { class: 'top' }, h('div', { class: 'em' }, icon('book', 20)),
        h('div', { style: { flex: 1, minWidth: 0 } }, h('div', { class: 'ti' }, m.name),
          h('div', { class: 'meta', style: { marginTop: '4px' } },
            h('span', { class: 'pill' }, `${nFiles} file${nFiles === 1 ? '' : 's'}`), h('span', { class: 'pill' }, `${m.chunkCount || 0} passages`),
            m.embedModel ? h('span', { class: 'pill' }, m.embedModel) : null, m.updated ? h('span', { class: 'pill' }, 'updated ' + ago(m.updated)) : null)),
        h('button', { class: 'icon-btn', title: 'Rename', onclick: () => {
          const name = h('input', { value: m.name });
          modal({ title: 'Rename library', body: [field('Name', name)], buttons: [{ label: 'Cancel' }, { label: 'Save', primary: true, onclick: async () => {
            if (!name.value.trim()) { toast('Give it a name.', 'err'); return false; }
            await act(() => api('library:rename', { id: m.id, name: name.value.trim() }));
          } }] });
        } }, icon('edit', 15)),
        h('button', { class: 'icon-btn danger', title: 'Delete', onclick: async () => { if (await confirmBox('Delete this library?', `${m.name} and its index will be removed. Your original files are not touched.`)) await act(() => api('library:delete', { id: m.id })); } }, icon('trash', 15))),
      h('div', { class: 'meta', style: { marginLeft: '48px' } },
        h('button', { class: 'btn sm', onclick: () => pick('files') }, icon('plus', 13), 'Add files'),
        h('button', { class: 'btn sm', onclick: () => pick('folder') }, icon('folder', 13), 'Add folder'),
        h('button', { class: 'btn sm', title: 'Only read new or changed files', onclick: () => act(() => api('library:reindex', { id: m.id })) }, icon('refresh', 13), 'Re-scan'),
        h('button', { class: 'btn sm', title: 'Throw away the index and read everything again', onclick: () => act(() => api('library:reindex', { id: m.id, full: true })) }, 'Rebuild')),
      prog);
    const srcs = m.sources || [];
    if (srcs.length) {
      const list = h('div', { style: { margin: '10px 0 0 48px', display: 'grid', gap: '4px' } });
      srcs.forEach((src) => { const p = typeof src === 'string' ? src : src.path; list.append(h('div', { class: 'row' }, icon(src.kind === 'file' || (!src.kind && /\.[a-z0-9]{1,5}$/i.test(p)) ? 'file' : 'folder', 14), h('span', { style: { flex: 1, fontSize: '13px', wordBreak: 'break-all' } }, p),
        h('button', { class: 'icon-btn', title: 'Remove from library', onclick: () => act(() => api('library:removeSource', { id: m.id, p })) }, icon('x', 14)))); });
      card.append(list);
    } else card.append(h('div', { class: 'hint', style: { margin: '8px 0 0 48px' } }, 'Nothing added yet. Use “Add files” or “Add folder”.'));
    if (bad.length) card.append(h('details', { style: { margin: '8px 0 0 48px' } }, h('summary', { class: 'muted' }, `${bad.length} file${bad.length === 1 ? '' : 's'} skipped`),
      ...bad.map(([p, f]) => h('div', { class: 'hint' }, h('b', {}, libBase(p)), ' — ' + f.error))));
    card.append(h('div', { class: 'row', style: { margin: '10px 0 0 48px' } }, q, h('button', { class: 'btn sm', onclick: doSearch }, icon('search', 13), 'Search')), results);
    box.append(card);
    drawProg(prog, m.id);
  }
}

async function onLibraryProgress(e) {
  if (!e || !e.id) return;
  S.libProg = S.libProg || {};
  S.libProg[e.id] = e;
  if (e.phase === 'embedding') {
    if (S.view === 'library') { const el = document.querySelector(`[data-prog="${e.id}"]`); if (el) drawProg(el, e.id); }
    return;
  }
  try { S.library = await api('library:list'); } catch {}
  if (e.phase === 'error') toast('Indexing failed: ' + (e.error || 'unknown error'), 'err');
  if (e.phase === 'done' && !e.auto) toast(e.stopped ? 'Stopped. “Re-scan” reads the rest.' : `Indexed ${e.chunks ?? 0} passages`); // what it reads by itself stays quiet
  if (S.view === 'library') viewLibrary();
  if (S.view === 'chat' && typeof C !== 'undefined' && C.docsBtn && typeof syncControls === 'function') syncControls();
}

// =============== CONNECTORS ===============
const PRESETS = [
  { label: 'Filesystem', name: 'Filesystem', command: 'npx', args: '-y @modelcontextprotocol/server-filesystem "C:\\Users\\you\\Documents"', note: 'Change the folder path at the end.' },
  { label: 'Memory', name: 'Memory', command: 'npx', args: '-y @modelcontextprotocol/server-memory' },
  { label: 'Sequential thinking', name: 'Sequential thinking', command: 'npx', args: '-y @modelcontextprotocol/server-sequential-thinking' },
  { label: 'Playwright browser', name: 'Playwright', command: 'npx', args: '-y @playwright/mcp@latest' },
  { label: 'Fetch (uvx)', name: 'Fetch', command: 'uvx', args: 'mcp-server-fetch' },
  { label: 'Remote URL', name: 'Remote server', type: 'http', url: 'https://' },
];
const splitArgs = (s) => [...String(s || '').matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
const joinArgs = (a) => (a || []).map((x) => (/\s/.test(x) ? `"${x}"` : x)).join(' ');
const approvalLabel = { smart: 'Ask for actions, auto for reading', ask: 'Always ask', auto: 'Never ask' };

const cleanErr = (e) => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const openLink = (url) => api('app:openExternal', { url });
const cmdLine = (c) => c.type === 'http' ? c.url : [c.command, ...(c.args || []).map((a) => (/\s/.test(a) ? `"${a}"` : a))].join(' ');

// Report the outcome of adding connectors (each is tested right away).
function reportAdded(results) {
  for (const r of results) {
    if (r.ok) toast(`${r.name ? r.name + ': ' : ''}connected — ${r.tools.length} tool${r.tools.length === 1 ? '' : 's'} ready`);
    else toast(`${r.name ? r.name + ': ' : ''}${r.error}`, 'err');
  }
}

// Paste anything from a README → preview exactly what will run → add + test.
async function pasteConnector(text) {
  let items;
  try { items = await api('connectors:parse', { text }); } catch (e) { toast(cleanErr(e), 'err'); return false; }
  const names = items.map((c) => h('input', { value: c.name }));
  const rows = items.map((c, k) => h('div', { class: 'card', style: { marginBottom: '8px' } },
    field('Name', names[k]),
    h('div', { class: 'field-l' }, c.type === 'http' ? 'Remote server — will connect to' : 'Will run this program on your PC'),
    h('pre', { class: 'cmdbox' }, cmdLine(c)),
    c.env && Object.keys(c.env).length ? h('div', { class: 'hint' }, 'With settings: ' + Object.keys(c.env).join(', ')) : null,
    c.headers && Object.keys(c.headers).length ? h('div', { class: 'hint' }, 'With headers: ' + Object.keys(c.headers).join(', ')) : null,
    c.check && !c.check.found ? h('div', { class: 'notice' }, c.check.label ? `${c.check.label} doesn’t seem to be installed, so this won’t start yet. ` : `“${c.command}” wasn’t found on this PC. `,
      c.check.url ? h('a', { href: '#', onclick: (e) => { e.preventDefault(); openLink(c.check.url); } }, 'Download it') : null) : null));
  modal({
    title: items.length > 1 ? `Add ${items.length} connectors` : 'Add connector', wide: true,
    body: [...rows, h('div', { class: 'hint' }, 'Connectors run with your user’s permissions. Only add servers from sources you trust. Actions still ask for approval.')],
    buttons: [{ label: 'Cancel' }, { label: 'Add and test', primary: true, onclick: async () => {
      const res = await api('connectors:addMany', { items: items.map((c, k) => ({ ...c, name: names[k].value.trim() || c.name })) });
      reportAdded(res); viewConnectors();
    } }],
  });
  return true;
}

// Directory entry → ask only for what's needed → add + test.
function addFromDirectory(item) {
  const run = async (values) => {
    const r = await api('connectors:addFromCatalog', { id: item.id, values });
    if (r.needsSignIn) return signInConnector(r.id, item.name);
    if (r.ok) toast(`${item.name} connected — ${r.tools.length} tool${r.tools.length === 1 ? '' : 's'} ready`); else toast(`${item.name}: ${r.error}`, 'err');
    viewConnectors();
  };
  if (!item.fields.length) { toast(`Adding ${item.name}…`); return run({}).catch((e) => toast(cleanErr(e), 'err')); }
  const values = {};
  const controls = item.fields.map((f) => {
    if (f.kind === 'folder') {
      const lab = h('span', { class: 'muted', style: { fontSize: '13px' } }, 'No folder chosen');
      const btn = h('button', { class: 'btn', onclick: async () => { const pth = await api('pick:folder', { title: f.label }); if (pth) { values[f.key] = pth; lab.textContent = pth; } } }, icon('folder', 14), 'Choose folder…');
      return field(f.label, h('div', { class: 'row' }, btn, lab), f.hint);
    }
    const inp = h('input', { type: f.kind === 'secret' ? 'password' : 'text', placeholder: f.label, autocomplete: 'off', spellcheck: 'false', oninput: (e) => (values[f.key] = e.target.value) });
    return field(f.label, h('div', { class: 'row' }, inp, f.link ? h('button', { class: 'btn sm', onclick: () => openLink(f.link) }, 'Get one') : null), f.hint);
  });
  modal({
    title: `Add ${item.name}`, wide: false,
    body: [h('p', { class: 'muted', style: { margin: '0 0 10px' } }, item.description), ...controls],
    buttons: [{ label: 'Cancel' }, { label: 'Add and test', primary: true, onclick: async () => {
      for (const f of item.fields) if (!String(values[f.key] || '').trim()) { toast(`${f.label} is required.`, 'err'); return false; }
      await run(values);
    } }],
  });
}

async function viewConnectors() {
  S.connectors = await api('connectors:list'); if (S.view !== 'connectors') return;
  const adv = h('button', { class: 'btn', onclick: () => connectorForm() }, icon('gear', 15), 'Advanced setup');
  const el = page('Connectors', 'Connectors give tool-capable models (the wrench badge) the ability to reach beyond the chat: read your files, fetch web pages, or talk to any MCP server. You approve actions as they happen.', adv);
  const box = $('.page-in', el);

  // 1) paste box
  const paste = h('input', { placeholder: 'Paste a command, web address or config from a README — e.g. npx -y @modelcontextprotocol/server-memory', spellcheck: 'false', style: { flex: 1 } });
  const go = async () => { if (!paste.value.trim()) return; if (await pasteConnector(paste.value)) paste.value = ''; };
  paste.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  box.append(h('div', { class: 'card addbox' },
    h('div', { class: 'ti' }, 'Add from anywhere'),
    h('div', { class: 'ds', style: { marginBottom: '8px' } }, 'Paste what the connector’s page tells you to run — an npx/uvx command, a “claude mcp add” line, a URL, or Claude Desktop’s JSON config.'),
    h('div', { class: 'row' }, paste, h('button', { class: 'btn primary', onclick: go }, icon('plus', 15), 'Add'))));

  // 2) directory
  box.append(h('h4', {}, 'Directory'));
  const grid = h('div', { class: 'gallery' }, h('div', { class: 'muted' }, 'Loading…'));
  box.append(grid);
  api('connectors:catalog').then((list) => {
    clear(grid);
    for (const it of list) {
      grid.append(h('div', { class: 'gcard' },
        h('div', { class: 'gtop' }, h('div', { class: 'em' }, it.icon), h('div', { style: { minWidth: 0 } }, h('div', { class: 'ti' }, it.name), h('div', { class: 'muted', style: { fontSize: '11.5px' } }, it.category))),
        h('div', { class: 'ds gdesc' }, it.description),
        it.missing ? h('div', { class: 'hint' }, `Needs ${it.missing.label} — `, h('a', { href: '#', onclick: (e) => { e.preventDefault(); openLink(it.missing.url); } }, 'download')) : null,
        it.added ? h('span', { class: 'pill ok' }, 'Added') : h('button', { class: 'btn sm primary', onclick: () => addFromDirectory(it) }, icon('plus', 13), 'Add')));
    }
  }).catch((e) => { clear(grid); grid.append(h('div', { class: 'muted' }, cleanErr(e))); });

  // 3) what's installed
  const sec = (title, items, emptyText) => {
    box.append(h('h4', {}, title));
    if (!items.length) box.append(h('div', { class: 'empty', style: { padding: '22px' } }, emptyText));
    items.forEach((c) => box.append(connectorCard(c)));
  };
  sec('Built in', S.connectors.filter((c) => c.kind === 'builtin'));
  sec('Your connectors', S.connectors.filter((c) => c.kind === 'custom'), 'Nothing added yet. Pick one from the directory above, or paste a command.');
  const pl = S.connectors.filter((c) => c.kind === 'plugin');
  if (pl.length) sec('From plugins', pl);
}

function statusPill(c) {
  const st = c.status;
  if (!st || c.kind === 'builtin' || st.state === 'idle') return null;
  if (st.state === 'connected') return h('span', { class: 'pill ok' }, `Connected · ${st.tools} tools`);
  if (st.state === 'error') return h('span', { class: 'pill err', title: st.error }, 'Error — ' + (st.error || '').slice(0, 60));
  return h('span', { class: 'pill' }, 'Connecting…');
}

// Sign in to a remote service in your browser. The reason for a failure stays on the connector until the next try.
const CONNECTOR_ERR = {}, CONNECTOR_WAIT = new Set();
async function signInConnector(id, name) {
  delete CONNECTOR_ERR[id]; CONNECTOR_WAIT.add(id);
  toast(`A browser tab opens. Sign in to ${name} there and allow access.`);
  setTimeout(() => CONNECTOR_WAIT.has(id) && viewConnectors(), 100);
  try { const r = await api('connectors:signin', { id }); toast(`${name} connected — ${r.tools.length} tools ready`); }
  catch (e) { CONNECTOR_ERR[id] = cleanErr(e).slice(0, 400); toast(CONNECTOR_ERR[id], 'err'); }
  CONNECTOR_WAIT.delete(id);
  viewConnectors();
}
// websites: signing in by hand, and forgetting it again
function sitesBox() {
  const at = h('input', { placeholder: 'Address of a website, such as example.com', style: { flex: 1, minWidth: '200px' }, dataset: { siteAddress: '1' }, onkeydown: (e) => { if (e.key === 'Enter') go.click(); } });
  const go = h('button', { class: 'btn sm', dataset: { siteOpen: '1' }, onclick: async () => { if (!at.value.trim()) return at.focus(); try { await api('browse:open', { url: at.value }); } catch (e) { toast(cleanErr(e), 'err'); } } }, 'Open it'), known = h('div', { class: 'row', style: { flexWrap: 'wrap' } });
  api('browse:sites').then((l) => { if (l.length) known.append(h('span', { class: 'faint', style: { fontSize: '12.5px' } }, `Sites that have kept something here, such as a sign-in: ${l.slice(0, 12).join(', ')}${l.length > 12 ? ` and ${l.length - 12} more` : ''}`), h('button', { class: 'btn sm ghost', dataset: { siteForget: '1' }, onclick: async () => { if (await confirmBox('Sign out everywhere and forget it all?', 'All sign-ins, cookies and settings of websites in this app are deleted. Your own browser is not touched.', 'Forget it all')) { await api('browse:forget'); known.replaceChildren(); toast('Forgotten.'); } } }, 'Forget it all')); }).catch(() => {});
  return h('div', { style: { margin: '10px 0 0 48px', display: 'grid', gap: '8px' } },
    h('div', { class: 'hint' }, 'It works in a window of its own, apart from your browser. For a site where you have an account, open it here first and sign in yourself: that stays until you forget it. A model never types passwords, codes or card numbers. Some sites, such as Google, refuse to let you sign in outside a normal browser.'),
    h('div', { class: 'row' }, at, go), known,
    h('div', { class: 'hint' }, 'A page can try to talk the model into something. That is why everything that sends, buys, deletes or agrees asks you each time, with a picture of the page, whatever you allowed before.'));
}
function connectorCard(c) {
  const save = async (patch) => { await api('connectors:save', { connector: { ...c, ...patch } }); S.connectors = await api('connectors:list'); };
  const approval = h('select', { style: { width: 'auto', padding: '3px 8px', fontSize: '12.5px' }, onchange: (e) => save({ approval: e.target.value }) },
    Object.entries(approvalLabel).map(([v, l]) => h('option', { value: v, selected: (c.approval || 'smart') === v }, l)));
  const test = h('button', { class: 'btn sm', onclick: async () => {
    test.disabled = true; test.textContent = 'Testing…';
    try { const r = await api('connectors:test', { id: c.id }); toast(`Works — ${r.tools.length} tool(s): ${r.tools.slice(0, 5).join(', ')}${r.tools.length > 5 ? '…' : ''}`); }
    catch (e) { toast(cleanErr(e).slice(0, 300), 'err'); }
    viewConnectors();
  } }, 'Test');
  const top = h('div', { class: 'top' }, h('div', { class: 'em' }, c.icon || '🔌'),
    h('div', { style: { flex: 1, minWidth: 0 } }, h('div', { class: 'ti' }, c.name), h('div', { class: 'ds' }, c.description || (c.type === 'http' ? c.url : [c.command, ...(c.args || [])].join(' ')))),
    toggle(c.enabled, async (v) => { await save({ enabled: v }); viewConnectors(); }));
  const meta = h('div', { class: 'meta', style: { marginLeft: '48px' } }, statusPill(c), c.plugin ? h('span', { class: 'pill' }, 'Plugin: ' + c.plugin) : null, approval, c.kind === 'builtin' ? null : test,
    c.kind === 'custom' ? h('button', { class: 'btn sm ghost', onclick: () => connectorForm(c) }, icon('edit', 13), 'Edit') : null,
    c.kind === 'custom' ? h('button', { class: 'btn sm ghost', onclick: async () => { if (await confirmBox('Remove this connector?', c.name)) { await api('connectors:delete', { id: c.id }); viewConnectors(); } } }, icon('trash', 13), 'Remove') : null);
  const card = h('div', { class: 'card' }, top, meta);
  if (c.signIn || CONNECTOR_WAIT.has(c.id)) {
    const waiting = CONNECTOR_WAIT.has(c.id);
    meta.append(waiting ? h('button', { class: 'btn sm ghost', onclick: () => api('connectors:cancelsignin') }, 'Cancel sign-in')
      : c.signedIn ? h('button', { class: 'btn sm ghost', onclick: async () => { if (await confirmBox(`Sign out of ${c.name}?`, 'The saved sign-in is deleted from this PC.', 'Sign out')) { await api('connectors:signout', { id: c.id }); viewConnectors(); } } }, 'Sign out')
      : h('button', { class: 'btn sm primary', onclick: () => signInConnector(c.id, c.name) }, icon('plug', 13), 'Sign in'));
    if (waiting) card.append(h('div', { class: 'hint', style: { margin: '8px 0 0 48px' } }, 'Waiting for you to finish signing in in your browser…'));
  }
  if (CONNECTOR_ERR[c.id]) card.append(h('div', { class: 'notice', style: { margin: '10px 0 0 48px', color: 'var(--danger)' } }, 'Sign-in did not finish: ' + CONNECTOR_ERR[c.id]));
  if (c.kind === 'builtin') {
    card.append(h('div', { class: 'meta', style: { marginLeft: '48px' } }, c.tools.map((t) => h('span', { class: 'pill', title: t.description }, icon(t.risk === 'read' ? 'eye' : 'bolt', 11), t.name))));
    if (c.id === 'files') {
      const roots = c.roots || [];
      const row = h('div', { style: { margin: '10px 0 0 48px', display: 'grid', gap: '6px' } }, h('div', { class: 'field-l' }, 'Shared folders (nothing else is reachable)'));
      roots.forEach((r, i) => row.append(h('div', { class: 'row' }, icon('folder', 14), h('span', { style: { flex: 1, fontSize: '13px' } }, r), h('button', { class: 'icon-btn danger', onclick: async () => { await save({ roots: roots.filter((_, j) => j !== i) }); viewConnectors(); } }, icon('x', 14)))));
      row.append(h('div', {}, h('button', { class: 'btn sm', onclick: async () => { const p = await api('pick:folder', { title: 'Share a folder with the model' }); if (p) { await save({ roots: [...roots, p], enabled: true }); viewConnectors(); } } }, icon('plus', 13), 'Share a folder')));
      card.append(row);
    }
    if (c.id === 'shell') card.append(h('div', { class: 'notice', style: { margin: '10px 0 0 48px' } }, 'Shell lets a model run commands on this PC. Every command asks first — read each one before allowing it.'));
    if (c.id === 'video') card.append(h('div', { class: 'hint', style: { margin: '8px 0 0 48px' } }, 'Paste a link and ask about it. A model that can see and use tools, such as gemma4, works best. Uses yt-dlp and ffmpeg on this PC; videos up to 30 minutes. Private or login-only videos won’t load.'));
    if (c.id === 'social') socialPanel(card);
    if (c.id === 'mail') mailPanel(card); if (c.id === 'calendar') calPanel(card); // mailbox.js
    if (c.id === 'agents') card.append(h('div', { class: 'hint', style: { margin: '8px 0 0 48px' } }, 'Try: “Ask the qwen model to review this code, then summarise its answer” or “Set up a daily 8:30 schedule that summarises AI news.” Helpers have no tools, and creating a schedule or skill asks first. Small models can be unreliable at delegating, so a larger tool-capable model works best.'));
    if (c.id === 'web') {
      const msg = h('span', { class: 'faint', style: { fontSize: '12.5px' } });
      const proxy = h('input', { value: S.settings.torProxy || '127.0.0.1:9150', style: { width: '170px' }, onchange: async (e) => { S.settings = await api('settings:set', { patch: { torProxy: e.target.value.trim() || '127.0.0.1:9150' } }); } });
      card.append(h('div', { style: { margin: '10px 0 0 48px', display: 'grid', gap: '8px' } },
        h('div', { class: 'row' }, toggle(!!S.settings.torEnabled, async (v) => { S.settings = await api('settings:set', { patch: { torEnabled: v } }); viewConnectors(); }), h('span', {}, h('b', {}, 'Send web requests through Tor'), h('div', { class: 'hint' }, 'Pages and searches go through the Tor network, so sites do not see your IP. Slower, and some sites or searches block Tor. If Tor is not running the Web tools fail instead of going out directly.'))),
        S.settings.torEnabled ? h('div', { class: 'row' }, h('span', { class: 'muted' }, 'Tor proxy'), proxy, h('button', { class: 'btn sm', onclick: async (e) => {
          const b = e.currentTarget; b.disabled = true; msg.style.color = ''; msg.textContent = 'Testing…';
          S.settings = await api('settings:set', { patch: { torProxy: proxy.value.trim() || '127.0.0.1:9150' } });
          const r = await api('tor:test'); b.disabled = false;
          msg.textContent = !r.ok ? 'Failed: ' + r.error : r.isTor ? `Connected through Tor · exit ${r.ip}` : `Reached the internet but not through Tor (${r.ip}). Check the proxy address.`;
          msg.style.color = r.ok && r.isTor ? 'var(--ok)' : 'var(--danger)';
        } }, 'Test Tor'), msg) : null,
        S.settings.torEnabled ? h('div', { class: 'hint' }, 'Start Tor Browser first (its proxy is 127.0.0.1:9150). The standalone Tor service uses 127.0.0.1:9050.') : null));
    }
    if (c.id === 'browse') card.append(sitesBox());
    if (c.id === 'web') card.append(h('div', { class: 'hint', style: { margin: '8px 0 0 48px' } }, 'Fetched pages are untrusted text. A page could try to instruct the model, so keep approvals on when combining Web with Files or Shell.'));
  }
  return card;
}

// ---- Social accounts (YouTube, TikTok, Facebook, Instagram) ----
const SOCIAL = {
  youtube: {
    name: 'YouTube', kinds: ['youtube'], id: ['Client ID', 'Client secret'], add: 'Add a YouTube channel',
    steps: ['In the Google Cloud console, make a project and switch on “YouTube Data API v3”.', 'Set up the OAuth consent screen (type External) and add your own Google account as a test user.', 'Credentials → Create credentials → OAuth client ID → application type “Desktop app”. Paste its client ID and secret here.'],
    link: ['Open Google Cloud', 'https://console.cloud.google.com/apis/library/youtube.googleapis.com'],
    limits: 'To add another channel, press the button again and pick it in Google’s account chooser. Uploads from a project that has not passed YouTube’s API audit are forced to private. While the app is in Google’s “Testing” state, Google also signs you out about every 7 days. Reading stats and comments works normally.',
  },
  tiktok: {
    name: 'TikTok', kinds: ['tiktok'], id: ['Client key', 'Client secret'], add: 'Add a TikTok account', redirect: 'tiktok',
    steps: ['At developers.tiktok.com make an app and add the products “Login Kit” and “Content Posting API” (scopes user.info.basic, user.info.stats, video.list, video.publish).', 'Register this exact sign-in address (Login Kit → Redirect URI):', 'Copy the app’s client key and secret here. While the app is unapproved, add your TikTok account as a target user in the sandbox.'],
    link: ['Open TikTok for Developers', 'https://developers.tiktok.com/apps/'],
    limits: 'To add another account, press the button again and sign in as the other account. Until TikTok approves the app, posts can only be private (visible to you only). TikTok reviews each app before it may post publicly.',
  },
  meta: {
    name: 'Facebook and Instagram', kinds: ['facebook', 'instagram'], id: ['App ID', 'App secret'], add: 'Add Pages and Instagram accounts', redirect: 'meta',
    steps: ['At developers.facebook.com make an app (type “Business”) and add the product “Facebook Login”. Add yourself under App roles if you are not the owner.', 'In Facebook Login → Settings, add this to “Valid OAuth Redirect URIs”:', 'Settings → Basic: copy the App ID and App secret here. Press the button, and tick every Page (and linked Instagram account) you want to use. Instagram accounts must be Business or Creator accounts linked to a Facebook Page.'],
    link: ['Open Meta for Developers', 'https://developers.facebook.com/apps/'],
    limits: 'One sign-in adds every Page you tick, plus the Instagram account linked to each. Sign in again to add more. While the app is in development mode it only works for people with a role on it, which is fine for your own accounts. Instagram Reels go live immediately (Instagram has no private option); Facebook videos are saved unpublished unless you ask for public.',
  },
};
const SOCIAL_ERR = {}; // the last sign-in problem per platform, kept on screen until the next try
function socialPanel(card) {
  const box = h('div', { style: { margin: '10px 0 0 48px', display: 'grid', gap: '14px' } }, h('div', { class: 'muted' }, 'Loading…'));
  card.append(box);
  const draw = (st) => {
    clear(box);
    for (const id of ['youtube', 'tiktok', 'meta']) {
      const P = SOCIAL[id], x = st.apps[id], mine = st.accounts.filter((a) => P.kinds.includes(a.platform));
      const key = h('input', { value: x.clientId, placeholder: P.id[0], style: { width: '100%' }, spellcheck: false });
      const sec = h('input', { type: 'password', placeholder: x.hasSecret ? 'saved — type to replace' : P.id[1], style: { width: '100%' }, autocomplete: 'off' });
      const msg = h('span', { class: 'faint', style: { fontSize: '12.5px' } });
      const saveKeys = async () => { try { st = await api('social:save', { platform: id, clientId: key.value, clientSecret: sec.value }); sec.value = ''; if (st.apps[id].hasSecret) sec.placeholder = 'saved — type to replace'; return true; } catch (e) { msg.style.color = 'var(--danger)'; msg.textContent = cleanErr(e); return false; } };
      const signin = h('button', { class: 'btn sm primary' }, icon('plug', 13), mine.length ? 'Add another' : 'Sign in');
      signin.title = P.add;
      signin.onclick = async () => {
        if (!(await saveKeys())) return;
        delete SOCIAL_ERR[id];
        signin.disabled = true; signin.textContent = 'Finish in your browser…'; msg.style.color = ''; msg.textContent = 'A browser tab opened. Sign in there and allow access.';
        msg.after(h('button', { class: 'btn sm ghost', onclick: () => api('social:cancel') }, 'Cancel'));
        try { const r = await api('social:signin', { platform: id }); toast('Connected: ' + r.added.map((a) => a.name).join(', ')); S.connectors = await api('connectors:list'); }
        catch (e) { SOCIAL_ERR[id] = cleanErr(e).slice(0, 500); toast(SOCIAL_ERR[id].slice(0, 300), 'err'); }
        viewConnectors();
      };
      const redirect = P.redirect && st.redirects[P.redirect];
      const steps = h('ol', { style: { margin: '6px 0 0 18px', padding: 0, display: 'grid', gap: '4px' } }, P.steps.map((t, i) => h('li', {}, t, redirect && i === 1 ? h('div', { class: 'row', style: { marginTop: '4px' } }, h('code', { style: { userSelect: 'all' } }, redirect), h('button', { class: 'btn sm', onclick: () => { navigator.clipboard.writeText(redirect); toast('Copied'); } }, 'Copy')) : null)));
      const rows = mine.map((a) => {
        const label = h('input', { value: a.label, style: { flex: 1, minWidth: '120px' }, title: 'The name the models use to pick this account. Click to rename.', onchange: async (e) => { try { await api('social:rename', { id: a.id, label: e.target.value }); } catch (er) { toast(cleanErr(er), 'err'); } } });
        const out = h('button', { class: 'btn sm ghost', onclick: async () => { if (await confirmBox(`Remove ${a.label}?`, 'The saved sign-in is deleted from this PC' + (a.platform === 'youtube' || a.platform === 'tiktok' ? ' and revoked with ' + P.name : '') + (a.platform === 'facebook' ? '. Its linked Instagram account is removed too' : '') + '.', 'Remove')) { await api('social:signout', { id: a.id }); viewConnectors(); } } }, 'Remove');
        return h('div', { class: 'row' }, h('span', { class: 'pill ok' }, { youtube: 'YouTube', tiktok: 'TikTok', facebook: 'Facebook Page', instagram: 'Instagram' }[a.platform]), label, out);
      });
      box.append(h('div', { style: { border: '1px solid var(--border)', borderRadius: '10px', padding: '12px', display: 'grid', gap: '8px' } },
        h('div', { class: 'row' }, h('b', {}, P.name), h('span', { class: 'pill' + (mine.length ? ' ok' : '') }, mine.length ? `${mine.length} connected` : 'Not connected')),
        ...rows,
        SOCIAL_ERR[id] ? h('div', { class: 'notice', style: { color: 'var(--danger)' } }, 'Sign-in did not finish: ' + SOCIAL_ERR[id]) : null,
        h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' } }, key, sec),
        h('div', { class: 'row', style: { flexWrap: 'wrap' } }, signin, h('button', { class: 'btn sm', onclick: async () => { if (await saveKeys()) { msg.style.color = 'var(--ok)'; msg.textContent = 'Saved (encrypted on this PC).'; } } }, 'Save keys'), msg),
        h('details', {}, h('summary', { style: { cursor: 'pointer' } }, `How to get the ${P.id[0].toLowerCase()} and secret`), steps, h('div', { style: { marginTop: '6px' } }, h('a', { href: '#', onclick: (e) => { e.preventDefault(); openLink(P.link[1]); } }, P.link[0]))),
        h('div', { class: 'hint' }, P.limits)));
    }
    box.append(h('div', { class: 'hint' }, 'You sign in yourself in your own browser; A. I. Studio never sees your password. The keys and sign-in tokens are stored encrypted by Windows and are not included in backups. With several accounts connected, the model asks which one you mean. Listing videos, posts and stats runs without asking; every upload or post asks you first.'));
  };
  api('social:status').then(draw).catch((e) => { clear(box); box.append(h('div', { class: 'muted' }, cleanErr(e))); });
}

function connectorForm(c, preset) {
  const d = { type: 'stdio', args: [], env: {}, headers: {}, ...(c || {}), ...(preset || {}) };
  const name = h('input', { value: d.name || '', placeholder: 'Name' });
  const type = h('select', {}, [['stdio', 'Local program (stdio)'], ['http', 'Remote URL (HTTP)']].map(([v, l]) => h('option', { value: v, selected: d.type === v }, l)));
  const cmd = h('input', { value: d.command || '', placeholder: 'npx' });
  const args = h('input', { value: typeof d.args === 'string' ? d.args : joinArgs(d.args), placeholder: '-y @modelcontextprotocol/server-memory' });
  const env = h('textarea', { rows: 3, placeholder: 'API_KEY=…  (one per line)' });
  env.value = Object.entries(d.env || {}).map(([k, v]) => `${k}=${v}`).join('\n');
  const url = h('input', { value: d.url || '', placeholder: 'https://example.com/mcp' });
  const headers = h('textarea', { rows: 3, placeholder: 'Authorization: Bearer …  (one per line)' });
  headers.value = Object.entries(d.headers || {}).map(([k, v]) => `${k}: ${v}`).join('\n');
  const fL = [field('Command', cmd, 'The program to start. It must already be installed (Node for npx, uv for uvx).'), field('Arguments', args), field('Environment variables', env, 'Stored in plain text on this PC.')];
  const fR = [field('URL', url), field('Headers', headers, 'Stored in plain text on this PC.')];
  const sync = () => { fL.forEach((f) => (f.style.display = type.value === 'stdio' ? '' : 'none')); fR.forEach((f) => (f.style.display = type.value === 'http' ? '' : 'none')); };
  type.onchange = sync; sync();
  const presetRow = c ? null : h('div', {}, h('div', { class: 'field-l', style: { marginBottom: '6px' } }, 'Start from a template'),
    h('div', { class: 'chips' }, PRESETS.map((p) => h('button', { class: 'chip', onclick: () => { cur.close(); connectorForm(null, p); if (p.note) toast(p.note); } }, p.label))));
  const cur = modal({
    title: c ? 'Edit connector' : 'Add connector', wide: true,
    body: [presetRow, field('Name', name), field('Type', type), ...fL, ...fR],
    buttons: [{ label: 'Cancel' }, { label: 'Save', primary: true, onclick: async () => {
      if (!name.value.trim()) { toast('Give it a name.', 'err'); return false; }
      const rec = { ...(c ? { id: c.id, kind: 'custom' } : { kind: 'custom' }), name: name.value.trim(), type: type.value, enabled: c ? c.enabled : true, approval: c?.approval || 'smart' };
      if (type.value === 'stdio') {
        if (!cmd.value.trim()) { toast('Enter a command.', 'err'); return false; }
        rec.command = cmd.value.trim(); rec.args = splitArgs(args.value);
        rec.env = Object.fromEntries(env.value.split('\n').map((l) => l.trim()).filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]));
      } else {
        if (!/^https?:\/\//.test(url.value.trim())) { toast('Enter a full http(s) URL.', 'err'); return false; }
        rec.url = url.value.trim();
        rec.headers = Object.fromEntries(headers.value.split('\n').map((l) => l.trim()).filter((l) => l.includes(':')).map((l) => [l.slice(0, l.indexOf(':')).trim(), l.slice(l.indexOf(':') + 1).trim()]));
      }
      await api('connectors:save', { connector: rec });
      viewConnectors();
    } }],
  });
}

// =============== SKILLS ===============
async function starterSkills() {
  const list = h('div', { style: { display: 'grid', gap: '8px', maxHeight: '58vh', overflow: 'auto' } });
  const draw = async () => {
    const items = await api('skills:catalog');
    clear(list);
    for (const it of items) list.append(h('div', { class: 'card', style: { padding: '10px 12px' } }, h('div', { class: 'row' },
      h('div', { style: { flex: 1, minWidth: 0 } }, h('b', {}, '/' + it.name), h('div', { class: 'muted', style: { fontSize: '13px' } }, it.description)),
      it.installed ? h('span', { class: 'pill ok' }, 'Installed') : h('button', { class: 'btn sm primary', onclick: async (e) => { e.target.disabled = true; try { await api('skills:installStarter', { id: it.id }); S.skills = await api('skills:list'); toast(`Installed /${it.name}`); await draw(); renderNav(); } catch (err) { toast(cleanErr(err), 'err'); e.target.disabled = false; } } }, 'Install'))));
  };
  modal({ title: 'Starter skills', wide: true, body: h('div', {}, h('p', { class: 'muted', style: { marginTop: 0 } }, 'One click adds a skill. Use it by typing / and its name in any chat — and edit it later on this screen.'), list), buttons: [{ label: 'Done', primary: true }], onClose: () => { if (S.view === 'skills') viewSkills(); } });
  await draw();
}

async function viewSkills() {
  S.skills = await api('skills:list'); if (S.view !== 'skills') return;
  const actions = h('div', { class: 'row' },
    h('button', { class: 'btn', dataset: { helpers: '1' }, onclick: helpersModal }, icon('users', 15), 'Helpers'),
    h('button', { class: 'btn', dataset: { recipes: '1' }, onclick: recipesModal }, icon('bulb', 15), 'Recipes'),
    h('button', { class: 'btn', onclick: starterSkills }, icon('sparkles', 15), 'Browse starter skills'),
    h('button', { class: 'btn', onclick: importSkills }, icon('download', 15), 'Import from folder'),
    h('button', { class: 'btn primary', onclick: () => skillEditor() }, icon('plus', 15), 'New skill'));
  const el = page('Skills', 'A skill is a reusable set of instructions (a SKILL.md file). Tool-capable models see the list and load a skill when it fits; any model can use one on demand by starting a message with /skill-name.', actions);
  const box = $('.page-in', el);
  const on = S.skills.filter((s) => s.enabled).length;
  box.append(h('div', { class: 'toolbar' }, h('span', { class: 'muted' }, `${S.skills.length} skills · ${on} enabled`), h('div', { class: 'spacer' }),
    h('button', { class: 'btn sm', onclick: () => api('app:openPath', { p: S.dataDir + '\\skills' }) }, icon('folder', 13), 'Open skills folder')));
  if (!S.skills.length) box.append(emptyState('No skills yet', 'Create one, or import a folder of existing SKILL.md skills.', h('button', { class: 'btn primary', onclick: importSkills }, 'Import skills')));
  for (const s of S.skills) {
    box.append(h('div', { class: 'card' }, h('div', { class: 'top' }, h('div', { class: 'em' }, icon('sparkles', 20)),
      h('div', { style: { flex: 1, minWidth: 0 } }, h('div', { class: 'ti' }, s.name, ' ', h('span', { class: 'pill' }, s.source)), h('div', { class: 'ds' }, s.description || s.preview.slice(0, 160))),
      h('button', { class: 'btn sm', onclick: () => skillEditor(s) }, s.source === 'You' ? 'Edit' : 'View'),
      s.source === 'You' ? h('button', { class: 'icon-btn danger', title: 'Delete', onclick: async () => { if (await confirmBox('Delete this skill?', s.name)) { await api('skills:delete', { id: s.id }); viewSkills(); } } }, icon('trash', 15)) : null,
      toggle(s.enabled, async (v) => { await api('skills:toggle', { id: s.id, enabled: v }); S.skills = await api('skills:list'); }))));
  }
}

async function skillEditor(s) {
  if (!s) {
    const name = h('input', { placeholder: 'e.g. release-notes' });
    const desc = h('input', { placeholder: 'One line: when should the model use this?' });
    const body = h('textarea', { rows: 10, placeholder: 'Write the instructions in Markdown…' });
    return modal({ title: 'New skill', wide: true, body: [field('Name', name), field('Description', desc), field('Instructions', body)],
      buttons: [{ label: 'Cancel' }, { label: 'Create', primary: true, onclick: async () => {
        if (!name.value.trim() || !body.value.trim()) { toast('Name and instructions are required.', 'err'); return false; }
        await api('skills:create', { name: name.value.trim(), description: desc.value.trim(), body: body.value });
        viewSkills();
      } }] });
  }
  const full = await api('skills:get', { id: s.id });
  const ta = h('textarea', { rows: 18, readOnly: full.readonly });
  ta.value = full.text;
  modal({ title: s.name, wide: true, body: [full.readonly ? h('p', { class: 'muted' }, 'This skill comes from a plugin, so it is read-only here.') : null, ta],
    buttons: full.readonly ? [{ label: 'Close' }] : [{ label: 'Cancel' }, { label: 'Save', primary: true, onclick: async () => { await api('skills:save', { id: s.id, text: ta.value }); S.skills = []; viewSkills(); toast('Saved'); } }] });
}

async function importSkills() {
  const r = await api('skills:scan', {});
  if (!r) return;
  if (!r.found.length) return toast('No SKILL.md files found in that folder.', 'err');
  const picked = new Set(r.found.map((f) => f.dir));
  const rows = r.found.map((f) => {
    const cb = h('input', { type: 'checkbox', checked: true, onchange: () => (cb.checked ? picked.add(f.dir) : picked.delete(f.dir)) });
    return h('label', { class: 'row', style: { padding: '6px 0', borderBottom: '1px solid var(--border)', alignItems: 'flex-start' } }, cb, h('div', {}, h('b', {}, f.name), h('div', { class: 'hint' }, (f.description || '').slice(0, 130))));
  });
  modal({ title: `Import skills (${r.found.length} found)`, wide: true,
    body: [h('div', { class: 'row', style: { marginBottom: '8px' } }, h('span', { class: 'muted', style: { flex: 1 } }, r.dir), h('button', { class: 'btn sm', onclick: () => { const all = picked.size === r.found.length; $$('input[type=checkbox]', document.body).forEach((c) => { if (c.closest('.modal')) { c.checked = !all; c.dispatchEvent(new Event('change')); } }); } }, 'Toggle all')), ...rows],
    buttons: [{ label: 'Cancel' }, { label: 'Import selected', primary: true, onclick: async () => { const n = await api('skills:import', { dirs: [...picked] }); toast(`Imported ${n} skill(s).`); viewSkills(); } }] });
}

// =============== PLUGINS ===============
async function browsePlugins() {
  const list = h('div', { style: { display: 'grid', gap: '8px', maxHeight: '60vh', overflow: 'auto' } });
  const draw = async () => {
    const items = await api('plugins:catalog');
    clear(list);
    for (const it of items) list.append(h('div', { class: 'card', style: { padding: '12px 14px' } }, h('div', { class: 'top' }, h('div', { class: 'em' }, it.icon),
      h('div', { style: { flex: 1, minWidth: 0 } }, h('div', { class: 'ti' }, it.name), h('div', { class: 'ds' }, it.description),
        h('div', { class: 'meta', style: { marginTop: '6px' } },
          h('span', { class: 'pill', title: it.skills.map((n) => '/' + n).join('  ') }, icon('sparkles', 11), `${it.skills.length} skills`),
          it.connectors.length ? h('span', { class: 'pill', title: it.connectors.join(', ') }, icon('plug', 11), it.connectors.join(', ')) : null,
          it.needs.length ? h('span', { class: 'pill warn', title: 'Needed on this PC for its connectors' }, 'needs ' + it.needs.join(' + ')) : null)),
      it.installed ? h('span', { class: 'pill ok' }, 'Installed') : h('button', { class: 'btn sm primary', onclick: async (e) => { e.target.disabled = true; try { await api('plugins:installFromCatalog', { id: it.id }); S.skills = await api('skills:list'); toast(`Installed ${it.name}.${it.connectors.length ? ' Turn its connectors on from the Connectors screen.' : ''}`); await draw(); renderNav(); } catch (err) { toast(cleanErr(err), 'err'); e.target.disabled = false; } } }, 'Install'))));
  };
  modal({ title: 'Plugin directory', wide: true, body: h('div', {}, h('p', { class: 'muted', style: { marginTop: 0 } }, 'Ready-made bundles of skills and connectors. Installing is one click; connectors start switched off until you enable them on the Connectors screen.'), list), buttons: [{ label: 'Done', primary: true }], onClose: () => { if (S.view === 'plugins') viewPlugins(); } });
  await draw();
}

async function viewPlugins() {
  const list = await api('plugins:list'); if (S.view !== 'plugins') return;
  const add = h('button', { class: 'btn primary', onclick: async () => { try { const id = await api('plugins:install', {}); if (id) { toast('Plugin installed.'); viewPlugins(); } } catch (e) { toast(String(e.message).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'err'); } } }, icon('plus', 15), 'Install from folder');
  const el = page('Plugins', 'A plugin bundles skills and connectors into one folder you can share. A. I. Studio reads its own plugin.json as well as Claude-style plugins (a .claude-plugin/plugin.json, a skills/ folder, and .mcp.json). Plugin connectors start switched off — turn them on under Connectors.', h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: browsePlugins }, icon('box', 15), 'Browse plugins'), add));
  const box = $('.page-in', el);
  if (!list.length) box.append(emptyState('No plugins installed', 'Pick a folder that contains a plugin.json, a skills/ folder or a .mcp.json file.', h('button', { class: 'btn primary', onclick: () => add.click() }, 'Install a plugin')));
  for (const p of list) {
    box.append(h('div', { class: 'card' }, h('div', { class: 'top' }, h('div', { class: 'em' }, icon('box', 20)),
      h('div', { style: { flex: 1, minWidth: 0 } }, h('div', { class: 'ti' }, p.name, p.version ? h('span', { class: 'faint', style: { fontWeight: 400, marginLeft: 8, fontSize: 12 } }, 'v' + p.version) : null), h('div', { class: 'ds' }, p.description || 'No description')),
      toggle(p.enabled, async (v) => { await api('plugins:toggle', { id: p.id, enabled: v }); viewPlugins(); }),
      h('button', { class: 'icon-btn danger', title: 'Uninstall', onclick: async () => { if (await confirmBox('Uninstall this plugin?', `${p.name} and its skills/connectors will be removed.`, 'Uninstall')) { await api('plugins:remove', { id: p.id }); viewPlugins(); } } }, icon('trash', 15))),
      h('div', { class: 'meta', style: { marginLeft: '48px' } },
        h('span', { class: 'pill' }, icon('sparkles', 11), `${p.skillCount} skill${p.skillCount === 1 ? '' : 's'}`),
        h('span', { class: 'pill' }, icon('plug', 11), `${p.connectors.length} connector${p.connectors.length === 1 ? '' : 's'}`),
        p.commands ? h('span', { class: 'pill', title: 'Slash-command files are not used by A. I. Studio' }, `${p.commands} command file(s) ignored`) : null,
        p.author ? h('span', { class: 'faint', style: { fontSize: 12 } }, 'by ' + p.author) : null)));
  }
}

// =============== MODELS ===============
let modelsTimer = null;
async function viewModels() {
  const loaded = await api('models:ps'); if (S.view !== 'models') return;
  const loadedNames = new Set(loaded.map((m) => m.name));
  const f = S.mf || (S.mf = { q: '', cap: 'all', sort: 'name' });
  f.cat ||= 'all';
  const total = S.models.reduce((n, m) => n + (m.cloud ? 0 : m.size), 0) / 1024 ** 3;
  const pullIn = h('input', { placeholder: 'Download a model, e.g. llama3.2:3b or qwen3:8b', style: { flex: 1 } });
  const doPull = () => { const n = pullIn.value.trim(); if (n) { api('models:pull', { name: n }); S.pulls[n] = { status: 'starting…' }; pullIn.value = ''; drawPulls(); } };
  pullIn.addEventListener('keydown', (e) => e.key === 'Enter' && doPull());
  const el = page('Models', `${S.models.length} models installed · ${total.toFixed(0)} GB on disk. Browse what Ollama has locally; pick any of them from the dropdown in a chat.`, h('div', { class: 'row' }, h('button', { class: 'btn', dataset: { goalTest: '1' }, onclick: goalTestModal }, icon('target', 15), 'Which one for goals?'), h('button', { class: 'btn', onclick: async () => { await refreshModels(); viewModels(); toast('Refreshed'); } }, icon('refresh', 15), 'Refresh')));
  const box = $('.page-in', el);
  const pulls = h('div');
  const drawPulls = () => {
    clear(pulls);
    for (const [n, p] of Object.entries(S.pulls)) {
      const pct = p.total ? Math.round((p.completed / p.total) * 100) : 0;
      pulls.append(h('div', { class: 'card' }, h('div', { class: 'row' }, h('b', { style: { flex: 1 } }, n), h('span', { class: 'muted' }, p.error ? p.error : p.done ? 'Done' : `${p.status}${p.total ? ' · ' + pct + '%' : ''}`),
        p.done || p.error ? h('button', { class: 'icon-btn', onclick: () => { delete S.pulls[n]; drawPulls(); } }, icon('x', 14)) : h('button', { class: 'btn sm', onclick: () => api('models:pullCancel', { name: n }) }, 'Cancel')),
        p.total && !p.done ? h('div', { class: 'bar' }, h('i', { style: { width: pct + '%' } })) : null));
    }
  };
  S.drawPulls = drawPulls;
  // Colibri (separate engine for very large models)
  const colibri = h('div', { class: 'card', style: { marginTop: '10px' } }, h('div', { class: 'muted' }, 'Checking Colibri…'));
  box.append(colibri);
  const drawColibri = async () => {
    let st; try { st = await api('colibri:status'); } catch (e) { st = { error: cleanErr(e) }; }
    clear(colibri);
    const busy = st.enabled && st.loading;
    const pill = busy ? h('span', { class: 'pill acc' }, 'Loading…') : !st.enabled ? h('span', { class: 'pill' }, 'Off in Settings') : st.running ? h('span', { class: 'pill ok' }, 'Running') : st.installed ? h('span', { class: 'pill warn' }, 'Not running') : h('span', { class: 'pill' }, 'Not installed');
    const detail = busy ? `Loading ${st.loading}. A large model takes several minutes; you can use the rest of the app meanwhile.`
      : !st.enabled ? 'Turned off. Enable it in Settings → Colibri.'
      : st.running ? `${(st.models || []).join(', ') || 'model loaded'} · ${st.health?.ctx ? Math.round(st.health.ctx / 1024) + 'K context · ' : ''}${st.health?.queued ? st.health.queued + ' queued' : st.health?.active ? 'generating' : 'idle'}${st.health?.gpu ? ' · ' + st.health.gpu.name : ''}`
      : st.installed ? `${st.install.model || 'Colibri'} is installed (${st.install.backend || 'cpu'}). Start it to use its models in any chat.`
      : 'Colibri runs very large open models from disk on a normal PC. Install it from github.com/JustVugg/colibri (run START-HERE.bat), then come back here.';
    colibri.append(h('div', { class: 'top' }, h('div', { class: 'em' }, '🐦'),
      h('div', { style: { flex: 1, minWidth: 0 } }, h('div', { class: 'ti' }, 'Colibri ', pill), h('div', { class: 'ds' }, detail)),
      h('div', { class: 'row' },
        !busy && st.enabled && st.installed && !st.running ? h('button', { class: 'btn primary', onclick: async (e) => { e.target.disabled = true; e.target.textContent = 'Starting… (loading the model takes a minute)'; try { await api('colibri:start'); await refreshModels(); toast('Colibri is running.'); } catch (err) { toast(cleanErr(err), 'err'); } viewModels(); } }, icon('play', 13), 'Start') : null,
        !busy && st.running ? h('button', { class: 'btn', onclick: async (e) => { const b = e.currentTarget; if (await confirmBox('Stop Colibri?', 'This unloads its model from memory. Any other app using Colibri stops too. You can start it again here.', 'Stop', false)) { b.disabled = true; b.textContent = 'Stopping…'; try { await api('colibri:stop'); await refreshModels(); } catch (err) { toast(cleanErr(err), 'err'); } viewModels(); } } }, 'Stop') : null,
        st.running && st.install?.browser ? h('button', { class: 'btn', onclick: () => openLink(st.install.browser) }, 'Open Colibri') : null,
        !st.installed && st.enabled ? h('button', { class: 'btn', onclick: () => openLink('https://github.com/JustVugg/colibri') }, 'Get Colibri') : null)));
    if (st.enabled && st.installed && (st.disk || []).length > 1) {
      const current = busy ? st.loading : st.running ? st.loaded : st.chosen;
      const pick = h('select', { class: 'coli-model', style: { width: 'auto' } }, st.disk.map((m) => h('option', { value: m.id, selected: m.id === current }, `${m.id} · ${m.sizeGB.toFixed(0)} GB`)));
      const load = h('button', { class: 'btn coli-load', onclick: async () => {
        const id = pick.value;
        if (st.running && id === st.loaded) return toast(`${id} is already loaded.`);
        if (st.running && !(await confirmBox('Switch Colibri’s model?', `Colibri loads one model at a time. It restarts with ${id}, and any other app using Colibri is interrupted meanwhile.`, 'Switch', false))) return;
        load.disabled = pick.disabled = true;
        load.textContent = 'Loading… (a large model takes several minutes)';
        try { await api('colibri:use', { id }); await refreshModels(); toast(`Colibri is running ${id}. Choose it in a chat’s model menu.`); } catch (err) { toast(cleanErr(err), 'err'); }
        viewModels();
      } }, busy ? 'Loading…' : 'Load');
      if (busy) load.disabled = pick.disabled = true;
      colibri.append(h('div', { class: 'row', style: { margin: '10px 0 0 48px' } }, h('span', { class: 'muted', style: { fontSize: '13px' } }, 'Model'), pick, load));
    }
    // look again until the load has finished, as long as this card is still on screen
    if (busy) setTimeout(() => { if (colibri.isConnected) drawColibri(); }, 4000);
    if (!busy && st.error && st.enabled && st.installed && !st.running) colibri.append(h('div', { class: 'hint', style: { margin: '6px 0 0 48px' } }, 'Not answering at ' + st.url));
  };
  drawColibri();

  // ComfyUI (image generation)
  const comfyCard = h('div', { class: 'card', style: { marginTop: '10px' } }, h('div', { class: 'muted' }, 'Checking ComfyUI…'));
  box.append(comfyCard);
  const drawComfy = async () => {
    let st; try { st = await api('comfy:status'); } catch (e) { st = { error: cleanErr(e) }; }
    clear(comfyCard);
    const pill = !st.enabled ? h('span', { class: 'pill' }, 'Off in Settings') : st.running ? h('span', { class: 'pill ok' }, 'Running') : st.installed ? h('span', { class: 'pill warn' }, 'Not running') : h('span', { class: 'pill' }, 'Not set up');
    const detail = !st.enabled ? 'Turned off. Enable it in Settings → ComfyUI.'
      : st.running ? `${(st.presets?.image || []).length} image and ${(st.presets?.video || []).length} video model(s)${st.gpu ? ' · ' + st.gpu.name : ''} · type /image or /video in any chat`
      : st.installed ? 'ComfyUI is set up. Start it, or just use /image in a chat — it starts automatically.'
      : 'Draw pictures from any chat with ComfyUI. Choose your ComfyUI folder in Settings → ComfyUI.';
    comfyCard.append(h('div', { class: 'top' }, h('div', { class: 'em' }, '🎨'),
      h('div', { style: { flex: 1, minWidth: 0 } }, h('div', { class: 'ti' }, 'ComfyUI ', pill), h('div', { class: 'ds' }, detail)),
      h('div', { class: 'row' },
        st.enabled && st.installed && !st.running ? h('button', { class: 'btn primary', onclick: async (e) => { e.target.disabled = true; e.target.textContent = 'Starting…'; try { await api('comfy:start'); toast('ComfyUI is running.'); } catch (err) { toast(cleanErr(err), 'err'); } viewModels(); } }, icon('play', 13), 'Start') : null,
        st.running ? h('button', { class: 'btn', onclick: () => openLink(st.url) }, 'Open ComfyUI') : null,
        st.running ? h('button', { class: 'btn', onclick: async () => { const r = await api('comfy:stop'); toast(r.stopped ? 'ComfyUI stopped.' : r.note); viewModels(); } }, 'Stop') : null,
        !st.installed && st.enabled && !st.running ? h('button', { class: 'btn', onclick: () => go('settings') }, 'Set up') : null)));
  };
  drawComfy();

  box.append(h('div', { class: 'row', style: { margin: '6px 0 4px' } }, pullIn, h('button', { class: 'btn primary', onclick: doPull }, icon('download', 15), 'Download')), pulls);
  drawPulls();
  const search = h('input', { placeholder: 'Search models…', value: f.q, style: { maxWidth: '260px' } });
  const caps = [['all', 'All'], ['chat', 'Chat'], ['vision', 'Vision'], ['tools', 'Tools'], ['thinking', 'Thinking'], ['embedding', 'Embedding'], ['loaded', 'Loaded now']];
  const capRow = h('div', { class: 'chips' }, caps.map(([v, l]) => h('button', { class: 'chip' + (f.cap === v ? ' on' : ''), onclick: () => { f.cap = v; draw(); $$('.chip', capRow).forEach((c, i) => c.classList.toggle('on', caps[i][0] === v)); } }, l)));
  const sortSel = h('select', { style: { width: 'auto' }, onchange: () => { f.sort = sortSel.value; draw(); } }, [['name', 'Name'], ['size', 'Largest first'], ['recent', 'Recently added']].map(([v, l]) => h('option', { value: v, selected: f.sort === v }, l)));
  box.append(h('div', { class: 'toolbar' }, search, capRow, h('div', { class: 'spacer' }), sortSel));
  const catNames = Object.fromEntries(CATEGORIES);
  const cats = [['all', 'All purposes'], ...CATEGORIES].filter(([k]) => k === 'all' || S.models.some((m) => modelCategories(m).includes(k)));
  const catRow = h('div', { class: 'chips', style: { margin: '0 0 10px' } }, cats.map(([v, l]) => h('button', { class: 'chip' + (f.cat === v ? ' on' : ''), onclick: () => { f.cat = v; draw(); $$('.chip', catRow).forEach((c, i) => c.classList.toggle('on', cats[i][0] === v)); } },
    v === 'all' ? l : `${l} (${S.models.filter((m) => modelCategories(m).includes(v)).length})`)));
  box.append(catRow);
  const body = h('tbody');
  box.append(h('table', { class: 't' }, h('thead', {}, h('tr', {}, ['Model', 'Size', 'Context', 'Abilities', ''].map((t) => h('th', {}, t)))), body));
  const draw = () => {
    f.q = search.value;
    const q = f.q.toLowerCase().split(/\s+/).filter(Boolean);
    let rows = S.models.filter((m) => q.every((t) => (m.display + ' ' + m.name + ' ' + m.family + ' ' + m.params).toLowerCase().includes(t)))
      .filter((m) => f.cap === 'all' || (f.cap === 'chat' ? m.chat : f.cap === 'loaded' ? loadedNames.has(m.name) : m[f.cap]))
      .filter((m) => f.cat === 'all' || modelCategories(m).includes(f.cat));
    rows.sort((a, b) => f.sort === 'size' ? b.size - a.size : f.sort === 'recent' ? new Date(b.modified) - new Date(a.modified) : a.display.localeCompare(b.display));
    clear(body);
    if (!rows.length) body.append(h('tr', {}, h('td', { colspan: 5, class: 'muted', style: { textAlign: 'center', padding: '28px' } }, 'No models match.')));
    for (const m of rows) {
      body.append(h('tr', {},
        h('td', {}, h('b', { title: m.name }, m.display), loadedNames.has(m.name) ? h('span', { class: 'pill ok', style: { marginLeft: 8 } }, 'loaded') : null, h('div', { class: 'faint', style: { fontSize: 12 } }, [m.params, m.quant, m.family].filter(Boolean).join(' · ')), h('div', { class: 'faint', style: { fontSize: 12 } }, modelCategories(m).map((c) => catNames[c]).join(', '))),
        h('td', {}, m.sizeLabel || (m.cloud ? 'cloud' : fmtSize(m.sizeGB))), h('td', {}, m.ctx ? Math.round(m.ctx / 1024) + 'K' : '—'), h('td', {}, h('div', { class: 'tags', style: { display: 'flex', gap: 6 } }, badges(m), m.embedding ? h('span', { class: 'pill' }, 'embedding') : null)),
        h('td', { style: { textAlign: 'right', whiteSpace: 'nowrap' } },
          loadedNames.has(m.name) && !m.provider ? h('button', { class: 'btn sm', onclick: async () => { await api('models:unload', { name: m.name }); viewModels(); } }, 'Unload') : null, ' ',
          m.chat ? h('button', { class: 'btn sm primary', onclick: async () => { const from = S.moves, c = await api('chats:create', { model: m.name }); await openMade(from, c.id); } }, icon('chat', 13), 'Chat') : null, ' ',
          m.provider ? null : h('button', { class: 'icon-btn danger', title: 'Delete from disk', onclick: async () => { if (await confirmBox('Delete this model from disk?', `${m.name.replace(/:latest$/, '')} (${fmtSize(m.sizeGB)}) will be removed. You can download it again later.`)) { await api('models:delete', { name: m.name }); await refreshModels(); viewModels(); } } }, icon('trash', 15)))));
    }
  };
  search.addEventListener('input', debounce(draw, 120));
  draw();
  clearInterval(modelsTimer);
  modelsTimer = setInterval(() => { if (S.view !== 'models') return clearInterval(modelsTimer); }, 5000);
}

function onPullEvent(p) {
  const cur = S.pulls[p.name] || (S.pulls[p.name] = {});
  Object.assign(cur, p);
  if (p.done) { refreshModels(); toast(`${p.name} downloaded.`); }
  if (p.error) toast(`${p.name}: ${p.error}`, 'err');
  if (S.view === 'models' && S.drawPulls) S.drawPulls();
}

// =============== SETTINGS ===============
// Settings → Phone access
let phoneRow = null, phoneCode = null;
// bring back a single chat from a backup
async function restoreChatDialog() {
  const files = await api('backup:files').catch(() => []);
  const sel = h('select', { dataset: { rcFile: '1' }, style: { width: '100%' } });
  for (const f of files) sel.append(h('option', { value: f.file }, `${f.day} (automatic backup)`));
  sel.append(h('option', { value: '::pick' }, 'Choose another backup file…'));
  const q = h('input', { type: 'text', placeholder: 'Search these chats', dataset: { rcQ: '1' }, style: { width: '100%' } });
  const list = h('div', { dataset: { rcList: '1' }, style: { display: 'grid', gap: '6px', maxHeight: '46vh', overflow: 'auto' } });
  let chats = [], file = files[0]?.file || '';
  const draw = () => {
    clear(list);
    const w = q.value.trim().toLowerCase();
    const shown = chats.filter((c) => !w || (c.title + ' ' + c.preview).toLowerCase().includes(w));
    if (!shown.length) list.append(h('div', { class: 'muted' }, chats.length ? 'No chat matches.' : file ? 'This backup has no chats.' : 'There are no automatic backups yet. Use “Choose another backup file…”.'));
    for (const c of shown.slice(0, 200)) {
      const go = h('button', { class: 'btn', dataset: { rcGo: c.id }, onclick: async () => {
        go.disabled = true;
        try { const r = await api('backup:restoreChat', { file, id: c.id }); go.textContent = r.copy ? 'Restored as a copy ✓' : 'Restored ✓'; toast(r.copy ? 'You still have that chat, so the old one came back as a copy.' : 'Chat restored.'); await refreshChats(); renderNav(); }
        catch (e) { toast(cleanErr(e), 'err'); go.disabled = false; }
      } }, c.exists ? 'Restore a copy' : 'Restore');
      list.append(h('div', { class: 'setrow', dataset: { rcRow: c.id } }, h('div', { class: 'l' }, h('b', {}, c.title), h('span', {}, `${c.updated ? new Date(c.updated).toLocaleDateString([], { dateStyle: 'medium' }) + ' · ' : ''}${c.count} message${c.count === 1 ? '' : 's'}${c.model ? ' · ' + c.model : ''}${c.exists ? ' · you still have it' : ''}`), c.preview ? h('span', { class: 'muted', style: { display: 'block', marginTop: '2px' } }, '“' + c.preview + '”') : null), h('div', { class: 'c' }, go)));
    }
  };
  const load = async () => { clear(list).append(h('div', { class: 'muted' }, 'Reading the backup…')); try { chats = file ? await api('backup:chats', { file }) : []; } catch (e) { chats = []; toast(cleanErr(e), 'err'); } draw(); };
  sel.addEventListener('change', async () => {
    if (sel.value === '::pick') {
      try { const r = await api('backup:pick'); if (r) { file = r.file; sel.insertBefore(h('option', { value: '::picked' }, r.name), sel.lastChild); sel.value = '::picked'; } else sel.value = file || (files[0]?.file || ''); } catch (e) { toast(cleanErr(e), 'err'); sel.value = file || (files[0]?.file || ''); }
    } else file = sel.value;
    await load();
  });
  q.addEventListener('input', draw);
  modal({ title: 'Restore one chat', wide: true, body: h('div', { style: { display: 'grid', gap: '10px' } }, sel, q, list), buttons: [{ label: 'Close' }] });
  await load();
}
async function drawPhone(box, row = phoneRow) {
  phoneRow = row;
  let p; try { p = await api('remote:status'); } catch (e) { box.textContent = cleanErr(e); return; }
  const change = async (patch) => { try { await api('remote:set', patch); } catch (e) { toast(cleanErr(e), 'err'); } drawPhone(box); };
  clear(box).append(row('Use A. I. Studio from your phone', 'Chat, approve actions, post videos and check tasks while you are away. Your PC does the work, so it has to be on with A. I. Studio running.', toggle(p.enabled, (v) => change({ enabled: v }))));
  if (!p.enabled) return;
  // not listening (its port is taken): no address or pairing to offer, but paired phones can still be removed
  if (!p.on) box.append(h('div', { class: 'notice' }, p.error || 'Phone access did not start.'), row('Try again', 'Close the other program first, then try again.', h('button', { class: 'btn', onclick: () => change({ enabled: true }) }, 'Try again')));
  const t = p.tailscale;
  let address;
  if (t.url) address = row('Address for your phone', 'Open this in Chrome on your phone, with Tailscale on there too. Then choose “Add to Home screen” in Chrome’s menu.', h('div', { class: 'row' }, h('code', { dataset: { address: '1' } }, t.url), h('button', { class: 'btn', onclick: () => { navigator.clipboard.writeText(t.url); toast('Address copied.'); } }, 'Copy')));
  else if (t.state === 'missing') address = row('Step 1: install Tailscale', 'A free private network between your own devices, so nothing is opened to the internet. Install it on this PC and your phone and sign in to both with the same account. Then come back to this screen.', h('button', { class: 'btn', onclick: () => api('app:openExternal', { url: 'https://tailscale.com/download' }) }, 'Get Tailscale'));
  else if (t.state === 'stopped') address = row('Step 2: sign in to Tailscale', 'Tailscale is installed but not connected. Open it from the Windows tray and sign in.', h('button', { class: 'btn', onclick: () => drawPhone(box) }, 'Check again'));
  else address = row('Step 3: make the address', t.taken ? 'Tailscale is already serving something else on this PC, so it is left alone.' : 'Gives this PC a private HTTPS address that only your own Tailscale devices can open.', h('button', { class: 'btn primary', disabled: t.taken, onclick: async (e) => {
    e.target.disabled = true;
    try { const r = await api('remote:serve'); if (r.enable) { api('app:openExternal', { url: r.enable }); toast('Turn on HTTPS on the Tailscale page that opened, then press the button again.'); } } catch (err) { toast(cleanErr(err), 'err'); }
    drawPhone(box);
  } }, 'Create address'));
  if (p.on) box.append(address);
  if (p.on && t.state === 'ready') {
    const left = t.expires ? Math.ceil((t.expires - Date.now()) / 86400000) : null;
    box.append(row('Tailscale sign-in', 'When it ends, your phone cannot reach this PC until you sign in to Tailscale again. To stop that for good, turn off key expiry for this PC in the Tailscale admin page.',
      h('div', { class: 'row', dataset: { tsExpiry: '1' } }, h('span', { class: left != null && left <= 7 ? 'pill err' : 'muted' }, t.expires ? `Ends ${new Date(t.expires).toLocaleDateString([], { dateStyle: 'medium' })} · ${left <= 0 ? 'now' : 'in ' + left + ' day' + (left === 1 ? '' : 's')}` : 'Does not end'),
        h('button', { class: 'btn', onclick: () => api('app:openExternal', { url: 'https://login.tailscale.com/admin/machines' }) }, 'Open admin page'))));
  }
  const code = phoneCode && phoneCode.expires > Date.now() && !p.devices.some((d) => d.created > phoneCode.made) ? phoneCode : null;
  if (p.on) box.append(row('Pair a phone', code ? 'Type this on your phone. It works once, for 10 minutes.' : 'Makes a one-time code to type on your phone.', code
    ? h('code', { dataset: { code: '1' }, style: { fontSize: '22px', letterSpacing: '2px' } }, code.code)
    : h('button', { class: 'btn', onclick: async () => { try { phoneCode = { ...(await api('remote:pair')), made: Date.now() - 1000 }; } catch (e) { toast(cleanErr(e), 'err'); } drawPhone(box); } }, 'Pair a phone')));
  if (p.on) {
    const hr = Number((await api('settings:get')).summaryHour ?? 8);
    const sel = h('select', { dataset: { summaryHour: '1' }, onchange: async () => { try { await api('settings:set', { patch: { summaryHour: Number(sel.value) } }); toast('Saved.'); } catch (e) { toast(cleanErr(e), 'err'); } } },
      [...Array(24).keys()].map((i) => h('option', { value: i, selected: i === hr }, new Date(2000, 0, 1, i).toLocaleTimeString([], { hour: 'numeric' }))));
    box.append(row('Daily summary time', 'A phone with “Daily summary” switched on under its Alerts gets a short note about the last day at this time: posts, failures, tasks, backup and anything left paused. If the PC is off then, it is skipped that day.', sel));
  }
  for (const d of p.devices) box.append(row(d.name, `Paired ${ago(d.created)} · last used ${ago(d.seen)}${d.alerts ? ' · alerts on' : ''}`, h('button', { class: 'btn', onclick: async () => { if (await confirmBox(`Unpair ${d.name}?`, 'It will need a new code to use A. I. Studio again.', 'Unpair')) { await api('remote:revoke', { id: d.id }); drawPhone(box); } } }, 'Unpair')));
  box.append(
    row('Let the phone run Shell commands', 'Off: replies started from the phone have no Shell connector, and Shell requests can only be approved here. Other connectors work as they do on this PC.', toggle(p.shell, (v) => change({ shell: v }))),
    row('Keep this PC awake', 'A sleeping PC cannot be reached. The screen can still switch off.', toggle(p.awake, (v) => change({ awake: v }))));
  // The phone can only reach A. I. Studio while it is running: closing the window or restarting the PC would cut it off.
  const setApp = async (patch) => { try { S.settings = await api('settings:set', { patch }); } catch (e) { toast(cleanErr(e), 'err'); } drawPhone(box); };
  box.append(
    row('Start with Windows', 'A. I. Studio starts hidden in the tray when you sign in, so the phone works again after a restart.', toggle(p.startup.wanted, (v) => setApp({ launchAtLogin: v }))),
    row('Keep running in the tray', 'Closing the window leaves phone access running. Off: closing the window quits A. I. Studio and the phone loses it.', toggle(p.tray, (v) => setApp({ trayMode: v }))));
  const gaps = [];
  if (!p.startup.wanted) gaps.push('After a restart, phone access stays off until you open A. I. Studio here.');
  else if (p.startup.packaged && !p.startup.registered) gaps.push('Windows has A. I. Studio switched off in Task Manager → Startup apps, so it will not start by itself.');
  if (!p.tray) gaps.push('Closing the window will quit A. I. Studio and cut off your phone.');
  if (gaps.length) box.append(h('div', { class: 'notice', dataset: { startup: '1' } }, gaps.join(' ')));
}

async function viewSettings() {
  const s = S.settings, keyNote = h('span', { class: 'hint', dataset: { keyNote: '1' } });
  const drawKeys = (r) => { keyNote.textContent = r?.screen?.ok === false ? 'Another program uses this shortcut, so it does nothing now. Choose a different one.' : ''; }; api('quick:keys').then(drawKeys).catch(() => {});
  const info = await api('app:info'); if (S.view !== 'settings') return;
  const set = async (patch) => { S.settings = await api('settings:set', { patch }); applyTheme(); };
  const row = (label, hint, control) => h('div', { class: 'setrow' }, h('div', { class: 'l' }, h('b', {}, label), hint ? h('span', {}, hint) : null), h('div', { class: 'c' }, control));
  const num = (key, min, max, step = 1) => h('input', { type: 'number', min, max, step, value: s[key], onchange: (e) => set({ [key]: +e.target.value }) });
  const host = h('input', { value: s.host, spellcheck: false });
  const hostMsg = h('span', { class: 'hint' });
  host.onchange = async () => { await set({ host: host.value.trim() }); await refreshModels(); };
  const defModel = h('div');
  const drawDef = () => clear(defModel).append(modelButton(s.defaultModel, () => openModelPicker(defModel.firstChild, { current: s.defaultModel, auto: true, onPick: async (m) => { await set({ defaultModel: m.name }); drawDef(); } })));
  drawDef();
  const sys = h('textarea', { rows: 4, placeholder: 'Applies to every chat…', onchange: (e) => set({ systemPrompt: e.target.value }) });
  sys.value = s.systemPrompt || '';
  // ---- Voice ----
  const audioModels = S.models.filter((m) => m.chat && (m.caps || []).includes('audio'));
  const engineSel = h('select', { onchange: (e) => set({ voiceEngine: e.target.value }) },
    [h('option', { value: 'windows', selected: !s.voiceEngine || s.voiceEngine === 'windows' }, 'Windows (offline, fast)'),
      ...audioModels.map((m) => h('option', { value: m.name, selected: s.voiceEngine === m.name }, `${m.display} (more accurate, uses the model)`))]);
  const micSel = h('select', { onchange: (e) => set({ micDevice: e.target.value }) }, h('option', { value: '' }, 'System default'));
  Voice.devices().then((devs) => {
    devs.forEach((d, i) => micSel.append(h('option', { value: d.deviceId, selected: s.micDevice === d.deviceId }, d.label || `Microphone ${i + 1}`)));
    if (s.micDevice && !devs.some((d) => d.deviceId === s.micDevice)) micSel.append(h('option', { value: s.micDevice, selected: true }, 'Saved microphone (not connected)'));
  });
  const meterI = h('i', {});
  const meter = h('span', { class: 'meter' }, meterI);
  const micOut = h('div', { class: 'hint', style: { marginTop: '6px' } });
  const micBtn = h('button', { class: 'btn', onclick: async () => {
    micBtn.disabled = true; micOut.style.color = ''; micOut.textContent = 'Listening for 4 seconds — say something…';
    try {
      await Voice.start((p) => { meterI.style.width = Math.min(100, Math.round(p * 140)) + '%'; });
    } catch (e) { micOut.textContent = Voice.explain(e); micOut.style.color = 'var(--danger)'; micBtn.disabled = false; return; }
    await new Promise((r) => setTimeout(r, 4000));
    meterI.style.width = '0';
    try {
      const rec = await Voice.stop();
      if (!rec || rec.peak < 0.012) { micOut.textContent = 'Nothing was heard. Check the microphone choice above and that it isn’t muted.'; micOut.style.color = 'var(--danger)'; }
      else {
        micOut.textContent = 'Working out what you said…';
        const r = await api('voice:transcribe', { wav: rec.wav, engine: S.settings.voiceEngine });
        const text = typeof r === 'string' ? r : (r && r.text) || '';
        micOut.textContent = text.trim() ? 'Heard: “' + text.trim() + '”' : 'The microphone works, but no words were recognised.';
      }
    } catch (e) { micOut.textContent = libErr(e); micOut.style.color = 'var(--danger)'; }
    micBtn.disabled = false;
  } }, icon('mic', 15), 'Test microphone');
  const voiceSel = h('select', { onchange: (e) => set({ ttsVoice: e.target.value }) });
  const fillVoices = () => {
    clear(voiceSel).append(h('option', { value: '' }, 'System default'));
    Speech.voices().forEach((v) => voiceSel.append(h('option', { value: v.name, selected: S.settings.ttsVoice === v.name }, `${v.name} (${v.lang})`)));
    voiceSel.value = S.settings.ttsVoice || '';
  };
  fillVoices();
  if (typeof speechSynthesis !== 'undefined') speechSynthesis.onvoiceschanged = () => { if (S.view === 'settings') fillVoices(); };
  const rate = h('input', { type: 'number', min: 0.5, max: 2, step: 0.1, value: s.ttsRate || 1, style: { width: '90px' }, onchange: (e) => { const v = Math.max(0.5, Math.min(2, +e.target.value || 1)); e.target.value = v; set({ ttsRate: v }); } });

  const el = page('Settings', null, null,
    h('div', { class: 'sect' }, h('h3', {}, 'Ollama'),
      row('Server address', 'Where Ollama is listening.', h('div', {}, host, hostMsg)),
      row('Connection', `${S.models.length} models found${S.modelsErr ? ' — ' + S.modelsErr : ''}`, h('button', { class: 'btn', onclick: async () => { const r = await api('models:ping', { host: host.value.trim() }); hostMsg.textContent = r.ok ? `Connected · Ollama ${r.version}` : 'Failed: ' + r.error; hostMsg.style.color = r.ok ? 'var(--ok)' : 'var(--danger)'; } }, 'Test connection'))),
    h('div', { class: 'sect' }, h('h3', {}, 'Generation'),
      row('Default model', 'Used for new chats.', defModel),
      row('Temperature', 'Lower is more focused, higher is more creative.', num('temperature', 0, 2, 0.1)),
      row('Context length', 'Tokens the model remembers per chat. Higher uses much more memory.', num('numCtx', 512, 262144, 512)),
      row('Keep model loaded', 'How long Ollama keeps a model in memory after use (e.g. 5m, 1h, -1 = forever).', h('input', { value: s.keepAlive, onchange: (e) => set({ keepAlive: e.target.value.trim() || '10m' }) })),
      row('Offer to work on a goal', 'When a message asks for a job with several steps, a line above the box offers it. Your messages go out as always.', h('div', { dataset: { goalOffer: '1' } }, toggle(s.goalOffer !== false, (v) => set({ goalOffer: v })))),
      row('Ask before a goal starts', 'The model reads your request once, asks up to three questions and says what it will need. You answer once and can leave. If it has no question, the goal starts right away.', h('div', { dataset: { goalAhead: '1' } }, toggle(s.goalAhead !== false, (v) => set({ goalAhead: v })))),
      row('Compare the result with your request', 'When a goal is finished, a fresh look that did not do the work compares it with what you asked for, point by point. What is missing goes back to be put right, twice at most.', h('div', { dataset: { goalCheck: '1' } }, toggle(s.goalCheck !== false, (v) => set({ goalCheck: v })))),
      row('Show reasoning', 'For models that think before answering.', toggle(s.think, (v) => set({ think: v }))),
      h('div', { class: 'field', style: { margin: '10px 0' } }, h('span', { class: 'field-l' }, 'Global system prompt'), sys)),
    h('div', { class: 'sect' }, h('h3', {}, 'App'),
      row('Theme', null, h('select', { onchange: (e) => set({ theme: e.target.value }) }, [['dark', 'Dark'], ['light', 'Light'], ['system', 'Match Windows']].map(([v, l]) => h('option', { value: v, selected: s.theme === v }, l)))),
      row('Accent color', 'Buttons, highlights and links. Changes apply right away.', (() => {
        const wrap = h('div', { style: { display: 'flex', gap: '7px', alignItems: 'center', flexWrap: 'nowrap', justifyContent: 'flex-end' } });
        const pick = async (hex) => { await set({ accent: hex }); applyTheme(); draw(); };
        const custom = h('input', { type: 'color', title: 'Custom color', value: /^#[0-9a-f]{6}$/i.test(s.accent || '') ? s.accent : '#d97757', style: { width: '26px', height: '26px', flex: 'none', padding: '0', border: '1px solid var(--border)', borderRadius: '50%', background: 'none' }, onchange: (e) => pick(e.target.value) });
        const draw = () => {
          clear(wrap);
          const cur = S.settings.accent || '';
          ACCENTS.forEach(([hex, name]) => wrap.append(h('button', { class: 'swatch', title: name, 'aria-label': name, onclick: () => pick(hex), style: { width: '22px', height: '22px', flex: 'none', borderRadius: '50%', padding: '0', background: hex || '#d97757', border: (cur === hex ? '2px solid var(--text)' : '1px solid var(--border)'), outline: cur === hex ? '2px solid var(--bg)' : 'none', outlineOffset: '-4px' } })));
          wrap.append(custom);
        };
        draw();
        return wrap;
      })()),
      row('When the app opens', 'What you see first.', h('select', { dataset: { startView: '1' }, onchange: (e) => set({ startView: e.target.value }) }, [['home', 'Home'], ['chat', 'Your latest chat']].map(([v, l]) => h('option', { value: v, selected: v === (s.startView || 'home') }, l)))),
      row('Keep running in the tray', 'Closing the window keeps schedules running, and queued posts going out, while there are any.', toggle(s.trayMode, (v) => set({ trayMode: v }))),
      row('Start with Windows', 'Starts hidden in the tray so schedules run after a reboot.', toggle(s.launchAtLogin, (v) => set({ launchAtLogin: v })))),
    h('div', { class: 'sect' }, h('h3', {}, 'Phone access'), (() => { const box = h('div', { dataset: { phone: '1' } }); drawPhone(box, row); return box; })()),
    h('div', { class: 'sect' }, h('h3', {}, 'Quick ask'),
      row('Quick-ask hotkey', 'Press it anywhere in Windows to open a small box, ask a question and get an answer with your default model. The chat is saved here.', toggle(s.quickEnabled !== false, async (v) => { await set({ quickEnabled: v }); const r = await api('quick:rebind'); if (v && !r.ok) toast('That hotkey is taken by another program. Pick a different one.', 'err'); })),
      row('Shortcut', 'For example Control+Shift+Space or Control+Alt+K.', h('input', { value: s.quickHotkey || 'Control+Shift+Space', style: { width: '200px' }, onchange: async (e) => { await set({ quickHotkey: e.target.value.trim() || 'Control+Shift+Space' }); const r = await api('quick:rebind'); toast(r.ok ? 'Hotkey updated.' : 'Could not use that shortcut — it may be taken or mistyped.', r.ok ? undefined : 'err'); } })),
      row('Ask about your screen', 'Press the shortcut anywhere in Windows and draw a box around something: an error message, a chart, a text in another language. Then ask about it. Your screen is looked at only when you press it, and only what is in the box is kept. The small window says which model will look at it.', toggle(s.screenAsk !== false, async (v) => { await set({ screenAsk: v }); const r = await api('quick:rebind'); if (v && !r.screen.ok) toast('That shortcut is taken by another program. Pick a different one.', 'err'); drawKeys(r); })),
      row('Shortcut for your screen', 'For example Win+Shift+Q or Ctrl+Alt+Q.', h('div', { style: { display: 'grid', gap: '4px', justifyItems: 'start' } }, h('input', { value: keyName(s.screenHotkey || 'Super+Shift+Q'), dataset: { screenKey: '1' }, style: { width: '200px' }, onchange: async (e) => { await set({ screenHotkey: e.target.value.trim() || 'Super+Shift+Q' }); const r = await api('quick:rebind'); drawKeys(r); toast(r.screen.ok ? 'Shortcut updated.' : 'Could not use that shortcut — it may be taken or mistyped.', r.screen.ok ? undefined : 'err'); } }), keyNote))),
    h('div', { class: 'sect' }, h('h3', {}, 'Diagnostics'),
      row('Error log', 'Errors from chats, schedules and the app itself are kept here, which helps when something goes wrong.', h('button', { class: 'btn', onclick: showLog }, 'View log'))),
    h('div', { class: 'sect' }, h('h3', {}, 'Models for tasks'),
      h('div', { class: 'faint', style: { marginBottom: '8px' } }, 'Pick a model for each kind of work. They show up as one-click chips at the top of the model picker, and “Auto” uses them too. Star models in the picker to pin them to the top.'),
      (() => { const box = h('div', { class: 'faint', dataset: { autoNow: '1' }, style: { marginBottom: '8px' } }); api('auto:preview').then((p) => { box.textContent = `Auto would use now: ${p.quick || 'nothing'} for quick questions, ${p.see || 'nothing'} for pictures, ${p.hard || 'nothing'} for hard questions${p.code && p.code !== p.hard ? `, ${p.code} for code` : ''}. It prefers what is loaded already.`; }).catch(() => {}); return box; })(),
      ...[['coding', 'Coding'], ['writing', 'Writing'], ['vision', 'Looking at images'], ['fast', 'Quick answers'], ['hard', 'Hard questions'], ['goal', 'Goals']].map(([k, lbl]) => {
        const sel = h('select', { style: { minWidth: '240px' }, onchange: async () => { const tm = { ...(S.settings.taskModels || {}) }; if (sel.value) tm[k] = sel.value; else delete tm[k]; await set({ taskModels: tm }); } }, h('option', { value: '' }, 'Not set'));
        chatModels().forEach((m) => sel.append(h('option', { value: m.name, selected: (s.taskModels || {})[k] === m.name }, m.display)));
        return row(lbl, '', sel);
      })),
    h('div', { class: 'sect' }, h('h3', {}, 'ComfyUI (images)'),
      row('Longest tool result', 'How much of one tool result (a file read, a search, a web page) goes to the model. Longer results use up its memory. Anything cut says how much was left out.', (() => { const sel = h('select', { dataset: { toolCap: '1' } }, [[6000, 'Short (6,000 characters)'], [12000, 'Normal (12,000)'], [24000, 'Long (24,000)'], [50000, 'Very long (50,000)']].map(([v, l]) => h('option', { value: v, selected: v === (s.toolResultCap || 12000) }, l))); sel.addEventListener('change', () => set({ toolResultCap: Number(sel.value) })); return sel; })()),
      row('Use ComfyUI', 'Lets you draw pictures with /image and make clips with /video in any chat, and lets tool-capable models do it for you once “Images (ComfyUI)” is switched on under Connectors.', toggle(s.comfyEnabled !== false, (v) => set({ comfyEnabled: v }))),
      row('Address', 'Where ComfyUI listens. The default is ComfyUI’s own.', h('input', { value: s.comfyUrl || 'http://127.0.0.1:8188', onchange: (e) => set({ comfyUrl: e.target.value.trim() || 'http://127.0.0.1:8188' }) })),
      row('ComfyUI folder', 'The portable install folder (the one with run_nvidia_gpu.bat). Lets A. I. Studio start ComfyUI for you.', h('div', { class: 'row' },
        h('input', { value: s.comfyDir || '', placeholder: 'not set', readonly: true, style: { flex: 1 } }),
        h('button', { class: 'btn', onclick: async () => { try { const d = await api('comfy:browse'); if (d) { await set({ comfyDir: d }); viewSettings(); } } catch (e) { toast(cleanErr(e), 'err'); } } }, 'Browse…'),
        h('button', { class: 'btn', onclick: async (e) => { const b = e.currentTarget; b.disabled = true; b.textContent = 'Searching…'; const found = await api('comfy:find'); b.disabled = false; b.textContent = 'Find'; if (!found.length) return toast('No ComfyUI install found nearby. Use Browse.', 'err');
          if (found.length === 1 || await confirmBox('Use this ComfyUI?', found[0] + (found.length > 1 ? `\n(${found.length - 1} more found — use Browse to pick another)` : ''), 'Use it', false)) { await set({ comfyDir: found[0] }); viewSettings(); } } }, 'Find'))),
      row('Image style', 'Which model draws your pictures. Automatic picks the best one this ComfyUI has.', h('div', { class: 'row' },
        (() => { const sel = h('select', { style: { minWidth: '240px' }, onchange: () => set({ comfyImagePreset: sel.value }) }, h('option', { value: '' }, 'Automatic')); ((S.comfyPre || {}).image || []).forEach((p) => sel.append(h('option', { value: p.id, selected: p.id === s.comfyImagePreset }, p.label))); if (s.comfyImagePreset && !((S.comfyPre || {}).image || []).some((p) => p.id === s.comfyImagePreset)) sel.append(h('option', { value: s.comfyImagePreset, selected: true }, s.comfyImagePreset)); return sel; })(),
        h('button', { class: 'btn', onclick: async (e) => { const b = e.currentTarget; b.disabled = true; try { const st = await api('comfy:status'); S.comfyPre = st.presets || { image: [], video: [] }; toast(st.running ? `Connected — ${S.comfyPre.image.length} image and ${S.comfyPre.video.length} video model(s).` : st.installed ? 'ComfyUI is set up but not running; start it on the Models screen.' : 'Not reachable at ' + st.url); viewSettings(); } catch (err) { toast(cleanErr(err), 'err'); } b.disabled = false; } }, icon('refresh', 14), 'Test'))),
      row('Video style', 'Which model makes /video clips. Wan 2.2 and LTX-Video are used when this ComfyUI has them.', (() => { const sel = h('select', { style: { minWidth: '240px' }, onchange: () => set({ comfyVideoPreset: sel.value }) }, h('option', { value: '' }, 'Automatic')); ((S.comfyPre || {}).video || []).forEach((p) => sel.append(h('option', { value: p.id, selected: p.id === s.comfyVideoPreset }, p.label))); if (s.comfyVideoPreset && !((S.comfyPre || {}).video || []).some((p) => p.id === s.comfyVideoPreset)) sel.append(h('option', { value: s.comfyVideoPreset, selected: true }, s.comfyVideoPreset)); return sel; })()),
      row('Image size', 'Width and height of new images, in pixels.', (() => { const sel = h('select', { onchange: () => set({ comfySize: +sel.value }) }); [512, 768, 1024, 1280].forEach((n) => sel.append(h('option', { value: n, selected: n === (s.comfySize || 1024) }, `${n} × ${n}`))); return sel; })()),
      row('Free GPU memory', 'Unloads language models before drawing, and ComfyUI’s model afterwards, so a graphics card with limited memory can do both. Also unloads an Ollama model before Colibri loads, because sharing the card makes Colibri several times slower.', toggle(s.comfyFree !== false, (v) => set({ comfyFree: v }))),
      row('Keep ComfyUI ready', 'How long ComfyUI stays loaded after a picture, so the next one starts right away. A chat model that needs the graphics card ends it early.', (() => { const cur = s.comfyKeepMin ?? 5, sel = h('select', { dataset: { keepMin: '1' }, onchange: () => set({ comfyKeepMin: +sel.value }) }); [[0, 'Close it right away'], [2, '2 minutes'], [5, '5 minutes'], [15, '15 minutes'], [30, '30 minutes']].forEach(([v, l]) => sel.append(h('option', { value: v, selected: v === cur }, l))); return sel; })()),
      row('Safe mode', 'Every action asks first, in every chat: shell commands, file changes and connector actions. Saved limits and “allow for this chat” are paused, and scheduled runs cannot take actions. Reading stays free. Turn it on when you leave the PC running unattended.', toggle(!!S.safeOn, async (v) => { await api('safe:set', { on: v }); S.safeOn = v; refreshSafeChip(); })),
      row('Switch Colibri and ComfyUI for me', 'When a chat makes a picture or video, or runs a ComfyUI job, Colibri is unloaded first, ComfyUI runs, then ComfyUI closes and Colibri comes back for the next step. Ollama models take turns with Colibri as well: their chats wait for the step Colibri is on, then Colibri makes room until they are answered. Off means you stop Colibri yourself, and both at once can be very slow.', toggle(s.gpuHandoff !== false, (v) => set({ gpuHandoff: v })))),
    h('div', { class: 'sect' }, h('h3', {}, 'Disk space'),
      (() => {
        const box = h('div', { 'data-disk': '1' });
        const gbf = (b) => (b / 1024 ** 3).toFixed(1) + ' GB';
        const draw = async (use) => {
          const [d, s] = await Promise.all([api('disk:state'), api('settings:get')]);
          const sel = h('select', { 'data-disk-min': '1', onchange: async () => { try { await api('settings:set', { patch: { diskMinGb: Number(sel.value) } }); draw(); } catch (e) { toast(cleanErr(e), 'err'); } } },
            [2, 5, 10, 20, 50, 100].map((g) => h('option', { value: g, selected: g === Number(s.diskMinGb || 5) }, g + ' GB')));
          box.replaceChildren(
            ...d.drives.map((x) => row(x.drive + ' drive', `${x.freeGb} GB free of ${x.totalGb} GB`, h('span', { class: 'pill ' + (x.low ? 'err' : 'ok'), 'data-drive': x.drive }, x.low ? 'Low' : 'OK'))),
            row('Warn me below', 'A. I. Studio warns you here and on your phone when a drive it uses (its own data, the backup folder, or a video waiting to post) has less free space than this. A video from your phone is refused if it would not fit.', sel),
            row('What takes space', 'A. I. Studio’s own folders and the videos waiting in the post queue.', h('button', { class: 'btn', onclick: async (e) => { e.target.disabled = true; try { draw(await api('disk:use')); } catch (err) { toast(cleanErr(err), 'err'); e.target.disabled = false; } } }, 'Show')),
            ...(use ? [...use.items.map((i) => row(i.name, i.path, h('span', {}, gbf(i.bytes) + (i.partial ? '+' : '')))), ...use.queued.map((i) => row('Waiting to post', i.path, h('span', {}, gbf(i.bytes))))] : []));
        };
        draw(); return box;
      })()),
    h('div', { class: 'sect' }, h('h3', {}, 'Backup'),
      (() => {
        const box = h('div', { 'data-autobackup': '1' });
        const draw = async () => {
          const b = await api('backup:state');
          box.replaceChildren(
            row('Back up automatically', 'Once a day, A. I. Studio saves your chats, memory, prompts, schedules, connectors, skills and characters to a file and keeps the newest ' + b.keep + '. Connector keys and tokens are left out of these files, so you re-enter them after a restore.', toggle(b.auto, async (v) => { await api('settings:set', { patch: { backupAuto: v } }); S.settings = await api('settings:get'); draw(); })),
            row('Saved in', b.dir, h('div', { class: 'row', style: { gap: '8px' } },
              h('button', { class: 'btn', onclick: async () => { try { await api('backup:open'); } catch (e) { toast(cleanErr(e), 'err'); } } }, 'Open folder'),
              h('button', { class: 'btn', onclick: async () => { try { if (await api('backup:folder')) draw(); } catch (e) { toast(cleanErr(e), 'err'); } } }, 'Change…'))),
            row('Last backup', (b.last ? new Date(b.last).toLocaleString() : 'None yet') + (b.count ? ` · ${b.count} kept` : '') + (b.error ? ' · last try failed: ' + b.error : ''), h('button', { class: 'btn', onclick: async (e) => { const bt = e.currentTarget; bt.disabled = true; try { const r = await api('backup:now'); toast(`Saved ${r.chats} chats.`); } catch (err) { toast(cleanErr(err), 'err'); } draw(); } }, icon('download', 14), 'Back up now')));
        };
        draw(); return box;
      })(),
      row('Save my settings to a file', 'Job templates, project presets, safe mode hours, GPU and alert choices and shell limits, in one small file for a new PC or a reinstall. No chats, connectors or keys are in it.', h('div', { class: 'row', style: { gap: '6px' } },
        h('button', { class: 'btn', dataset: { exportLite: '1' }, onclick: async () => { try { const r = await api('settings:exportLite'); if (r) toast(`Saved ${r.templates} template(s) and ${r.presets} project preset(s).`); } catch (e) { toast(cleanErr(e), 'err'); } } }, icon('download', 14), 'Save…'),
        h('button', { class: 'btn', dataset: { importLite: '1' }, onclick: async () => { try { const r = await api('settings:importLite'); if (r) { toast(`Loaded ${r.keys.length} groups of settings.`); refreshSafeChip(); } } catch (e) { toast(cleanErr(e), 'err'); } } }, 'Load…'))),
      row('Share my job setup', 'Job templates, pipelines, watch folders and job settings in one file to keep or move to another PC. “Portable” leaves out every folder and remembered value. No keys or tokens are written. Importing shows what it would add first, and never overwrites what you have.', h('div', { class: 'row', style: { gap: '6px', flexWrap: 'wrap' } },
        h('button', { class: 'btn', dataset: { setupExport: '1' }, onclick: async () => { try { const r = await api('setup:export', { portable: false }); if (r) toast(`Saved ${r.counts.templates} template(s), ${r.counts.pipelines} pipeline(s), ${r.counts.watch} watch folder(s).`); } catch (e) { toast(cleanErr(e), 'err'); } } }, icon('download', 14), 'Save…'),
        h('button', { class: 'btn', dataset: { setupExportPortable: '1' }, onclick: async () => { try { const r = await api('setup:export', { portable: true }); if (r) toast(r.warnings.length ? r.warnings[0] : `Saved a portable file with ${r.counts.templates} template(s).`); } catch (e) { toast(cleanErr(e), 'err'); } } }, 'Save portable…'),
        h('button', { class: 'btn', dataset: { setupImport: '1' }, onclick: () => setupImport().catch((e) => toast(cleanErr(e), 'err')) }, 'Import…'))),
      row('Save a diagnostics bundle', 'Gathers recent logs, version details, graphics card and job state and your settings (keys, tokens and your user name removed) into one file you can look at or send to someone. It is only saved where you choose; nothing is sent.', h('button', { class: 'btn', dataset: { diagSave: '1' }, onclick: async () => { try { const r = await api('diag:save'); if (r) toast(`Saved ${r.lines} log lines and ${r.jobs} job(s).`); } catch (e) { toast(cleanErr(e), 'err'); } } }, icon('download', 14), 'Save…')),
      row('Export a backup', 'Saves your chats, memory, prompts, connectors, schedules, skills and characters to one file. It contains your connector keys, so keep it private. Library indexes and plugins are not included.', h('button', { class: 'btn', onclick: async () => { try { const r = await api('backup:export'); if (r) toast(`Saved ${r.chats} chats, ${r.skills} skills and ${r.connectors} connectors.`); } catch (e) { toast(cleanErr(e), 'err'); } } }, icon('download', 14), 'Export…')),
      row('Restore one chat', 'Pick a chat from one of the daily backups, or from a backup file, and bring just that chat back. A chat you still have is kept, and the old one comes back as a copy.', h('button', { class: 'btn', onclick: restoreChatDialog }, icon('refresh', 14), 'Choose a chat…')),
      row('Restore from a backup', 'Adds what is missing; nothing you already have is overwritten or deleted.', h('button', { class: 'btn', onclick: async () => {
        const withSettings = await confirmBox('Restore settings too?', 'Your chats, connectors, skills, memory and prompts are added either way. Choose “Restore settings” to also replace your current settings with the backup’s; Cancel keeps your current settings and goes on to pick the file.', 'Restore settings', false);
        try { const r = await api('backup:import', { withSettings }); if (!r) return; toast(`Restored ${r.chats} chats, ${r.connectors} connectors, ${r.skills} skills, ${r.memory} memories, ${r.prompts} prompts, ${r.characters} characters${r.settings ? ' and settings' : ''}.`);
          await refreshChats(); S.connectors = await api('connectors:list'); S.skills = await api('skills:list'); if (r.settings) { S.settings = await api('settings:get'); applyTheme(); } renderNav(); }
        catch (e) { toast(cleanErr(e), 'err'); } } }, icon('refresh', 14), 'Restore…'))),
    h('div', { class: 'sect' }, h('h3', {}, 'Colibri'),
      row('Use Colibri models', 'Shows the models served by a running Colibri (github.com/JustVugg/colibri) in the model menu, next to your Ollama models.', toggle(s.colibriEnabled !== false, (v) => set({ colibriEnabled: v }))),
      row('Colibri address', 'Where its OpenAI-compatible server listens. The default matches Colibri’s own setup.', h('input', { value: s.colibriUrl || 'http://127.0.0.1:8000', placeholder: 'http://127.0.0.1:8000', onchange: (e) => set({ colibriUrl: e.target.value.trim() || 'http://127.0.0.1:8000' }) })),
      row('API key', 'Only needed if you started Colibri with COLI_API_KEY. Stored in plain text on this PC.', h('input', { type: 'password', value: s.colibriKey || '', placeholder: 'optional', autocomplete: 'off', onchange: (e) => set({ colibriKey: e.target.value.trim() }) })),
      row('Check connection', null, h('div', { class: 'row' }, h('button', { class: 'btn', onclick: async (e) => { const b = e.currentTarget, out = b.nextSibling; b.disabled = true; try { const st = await api('colibri:status'); out.textContent = st.running ? `Connected — ${(st.models || []).join(', ')}` : st.installed ? 'Installed but not running (start it on the Models screen).' : 'Not reachable at ' + st.url; await refreshModels(); } catch (err) { out.textContent = cleanErr(err); } b.disabled = false; } }, icon('refresh', 14), 'Test'), h('span', { class: 'muted', style: { fontSize: '13px' } })))),
    h('div', { class: 'sect' }, h('h3', {}, 'Voice'),
      row('Speech-to-text engine', 'What turns your voice into text when you use the microphone in a chat.', engineSel),
      row('Microphone', 'Names appear after microphone access has been granted once (use Test microphone).', micSel),
      row('Test microphone', 'Records 4 seconds and shows what was understood.', h('div', {}, h('div', { class: 'row' }, micBtn, meter), micOut)),
      row('Read-aloud voice', 'Used when a reply is read out loud.', voiceSel),
      row('Speaking speed', '1 is normal.', rate),
      row('Test voice', null, h('button', { class: 'btn', onclick: () => Speech.speak('This is how replies will sound.') }, icon('play', 13), 'Test voice')),
      row('Read replies aloud automatically', 'Each new reply is spoken when it finishes.', toggle(s.autoRead, (v) => set({ autoRead: v }))),
      row('Send right after dictation', 'Sends your message as soon as you stop speaking, without waiting for Enter.', toggle(s.autoSend, (v) => set({ autoSend: v })))),
    h('div', { class: 'sect' }, h('h3', {}, 'Updates'),
      row('Version', 'Installed: ' + info.version, h('div', { class: 'row' },
        h('button', { class: 'btn', onclick: async () => { try { onUpdateState(await api('update:check')); } catch (e) { toast(String(e.message || e), 'err'); } } }, icon('refresh', 14), 'Check now'),
        h('button', { class: 'btn primary', 'data-update-restart': '', hidden: S.update?.status !== 'ready', onclick: () => api('update:install').catch((e) => toast(String(e.message || e), 'err')) }, 'Restart to update'))),
      h('div', { class: 'hint', 'data-update-status': '', style: { margin: '0 0 8px' } }, updateText(S.update)),
      (() => { const box = h('div', { dataset: { rollbackBox: '1' } }); fillRollback(box).catch(() => {}); return box; })(),
      row('Update feed URL', 'An https:// folder holding latest.yml and the installer (a GitHub release folder or any static host). Empty = no update checks, nothing is sent anywhere.', h('input', { value: s.updateUrl || '', placeholder: 'https://example.com/local-studio/', onchange: (e) => set({ updateUrl: e.target.value.trim() }) })),
      row('Check automatically', 'Looks at startup and every 6 hours, downloads in the background, installs when you restart.', toggle(s.autoUpdate !== false, (v) => set({ autoUpdate: v })))),
    h('div', { class: 'sect' }, h('h3', {}, 'Your data'),
      h('dl', { class: 'kv', style: { margin: '10px 0' } }, h('dt', {}, 'Version'), h('dd', {}, info.version), h('dt', {}, 'Stored in'), h('dd', {}, info.dataDir), h('dt', {}, 'Privacy'), h('dd', {}, 'Chats, skills and settings stay on this PC. The only network calls are to your Ollama server, to connectors you turn on, and to your update feed if you set one.')),
      h('button', { class: 'btn', onclick: () => api('app:openPath', { p: info.dataDir }) }, icon('folder', 15), 'Open data folder')));
  S.dataDir = info.dataDir;
}

async function showLog() {
  const pre = h('pre', { style: { maxHeight: '55vh', overflow: 'auto', whiteSpace: 'pre-wrap', fontSize: '12px', margin: 0 } });
  const load = async () => { const t = await api('logs:get'); pre.textContent = t || 'Nothing logged yet — no errors so far.'; pre.scrollTop = pre.scrollHeight; };
  await load();
  modal({ title: 'Error log', wide: true, body: pre, buttons: [{ label: 'Close' }, { label: 'Copy', onclick: () => { navigator.clipboard.writeText(pre.textContent); toast('Copied'); return false; } }, { label: 'Clear', danger: true, onclick: async () => { await api('logs:clear'); await load(); return false; } }] });
}
