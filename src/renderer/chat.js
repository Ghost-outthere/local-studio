/* Chat view: model picker, thread, composer, streaming, tool approvals. */
'use strict';

const S = {
  moves: 0, models: [], modelsErr: null, chats: [], settings: {}, connectors: [], skills: [], library: [], libProg: {},
  view: 'chat', chatId: null, chat: null,
  running: new Set(), live: {}, drafts: {}, approvals: [], attach: [], files: [], search: '', pulls: {},
};
let C = {}; // refs to the current chat view's elements

// ComfyUI video presets show up in the picker as "models"; picking one turns the chat into a video chat.
const videoModelObjs = () => (S.videoModels || []).map((v) => ({ name: 'comfy::' + v.id, display: v.label.replace(/\s*\(video\)\s*$/i, ''), chat: true, video: true, family: 'ComfyUI', params: '', quant: '', caps: ['video', 'comfyui'], tools: false, vision: false, thinking: false, size: 0, sizeGB: 0, sizeLabel: 'video', ctx: 0 }));
// "Auto" stands in the menu like a model; which one answers is decided for each message
const autoModel = () => ({ name: 'auto', display: 'Auto', auto: true, chat: true, params: '', quant: '', family: '', caps: [], tools: true, thinking: true, vision: S.models.some((m) => m.vision && m.chat), size: 0, sizeGB: 0, ctx: 0, sizeLabel: '' });
const modelOf = (chat) => (chat.auto ? 'auto' : chat.model);
const modelByName = (n) => n === 'auto' ? autoModel() : S.models.find((m) => m.name === n) || S.models.find((m) => m.name === n + ':latest') || (String(n).startsWith('comfy::') ? videoModelObjs().find((m) => m.name === n) : undefined);
const chatModels = () => S.models.filter((m) => m.chat);

function pickDefaultModel() {
  const ok = (n) => { const m = modelByName(n); return m && m.chat && !m.video && !m.auto ? m.name : null; };
  const recent = (S.settings.recentModels || []).map(ok).find(Boolean);
  if (S.settings.defaultModel && ok(S.settings.defaultModel)) return S.settings.defaultModel;
  if (recent) return recent;
  const pool = chatModels().filter((m) => m.sizeGB >= 1.5 && m.sizeGB <= 6 && !m.cloud);
  pool.sort((a, b) => (b.tools - a.tools) || (b.sizeGB - a.sizeGB));
  return (pool[0] || chatModels().sort((a, b) => a.size - b.size)[0] || {}).name || '';
}

// ---------- context meter ----------
const ctxUsed = (chat) => Math.ceil(chat.messages.reduce((n, x) => n + (x.content || '').length + (x.thinking ? 0 : 0) + (x.files || []).reduce((a, f) => a + (f.text || '').length, 0) + JSON.stringify(x.tool_calls || '').length * (x.tool_calls ? 1 : 0), 0) / 3.4)
  + S.files.reduce((n, f) => n + Math.ceil((f.text || '').length / 3.4), 0) + Math.ceil((chat.system || S.settings.systemPrompt || '').length / 3.4) + 400;
const ctxCap = (m) => (m && m.video ? 0 : m && m.provider ? m.ctx : m ? Math.min(S.settings.numCtx || 8192, m.ctx || 1e9) : 0);

// ---------- model badges + picker ----------
function badges(m) {
  const t = [];
  const add = (cls, ic, title) => { const s = h('span', { class: 'tag ' + cls, title }, icon(ic, 14)); t.push(s); };
  if (m.vision) add('', 'eye', 'Understands images');
  if (m.tools) add('', 'tool', 'Can use connectors & skills (tool calling)');
  if (m.thinking) add('', 'bulb', 'Shows its reasoning');
  if (m.cloud) add('', 'cloud', 'Runs in the cloud');
  if (m.provider) add('', 'cpu', 'Served by ' + m.providerLabel + ' (separate engine, not Ollama)');
  if (m.fit === 'nofit') add('err', 'alert', "Bigger than this PC's memory — likely to fail");
  else if (m.fit === 'heavy') add('warn', 'alert', 'Very large — expect slow loading and replies');
  return t;
}
const modelSub = (m) => [m.params, m.quant, m.ctx ? Math.round(m.ctx / 1024) + 'K ctx' : ''].filter(Boolean).join(' · ');

function openModelPicker(anchor, { current, onPick, video = false, auto = false }) {
  const input = h('input', { placeholder: `Search ${chatModels().length} models… (try "vision" or "tools")`, autocomplete: 'off', spellcheck: false });
  const list = h('div', { class: 'picker-list' });
  const TASKS = [['coding', 'Coding'], ['writing', 'Writing'], ['vision', 'Vision'], ['fast', 'Quick'], ['hard', 'Hard questions']];
  const tm = S.settings.taskModels || {};
  const taskRow = TASKS.some(([k]) => tm[k] && modelByName(tm[k])) ? h('div', { class: 'picker-tasks' }, TASKS.filter(([k]) => tm[k] && modelByName(tm[k])).map(([k, lbl]) => h('button', { class: 'chip', title: modelByName(tm[k]).display, onclick: () => pick(modelByName(tm[k])) }, lbl))) : null;
  const catRow = h('div', { class: 'picker-cats' });
  const pop = popover(anchor, [h('div', { class: 'picker-search' }, input), taskRow, catRow, list].filter(Boolean), { width: 460, cls: 'picker' });
  let rows = [], sel = 0, cat = 'all';
  const pick = (m) => { closePopover(); onPick(m); };
  const render = () => {
    const q = input.value.trim().toLowerCase();
    const terms = q.split(/\s+/).filter(Boolean);
    const match = (m) => terms.every((t) => (m.display + ' ' + m.family + ' ' + m.params + ' ' + m.quant + ' ' + m.caps.join(' ') + ' ' + modelCategories(m).map((c) => Object.fromEntries(CATEGORIES)[c]).join(' ')).toLowerCase().includes(t));
    clear(list);
    rows = [];
    const row = (m) => {
      const pinned = (S.settings.pinnedModels || []).includes(m.name);
      const star = h('span', { class: 'pinstar' + (pinned ? ' on' : ''), title: pinned ? 'Unpin from the top' : 'Pin to the top', onclick: async (e) => {
        e.stopPropagation(); e.preventDefault();
        const cur = S.settings.pinnedModels || [];
        S.settings = await api('settings:set', { patch: { pinnedModels: pinned ? cur.filter((x) => x !== m.name) : [...cur, m.name] } });
        const keep = input.value; render(); input.value = keep;
      } }, icon('star', 13));
      const b = h('button', { class: 'pick' + (m.name === current ? ' cur' : ''), disabled: !m.chat, onclick: () => m.chat && pick(m) },
        h('div', { class: 'main' }, h('div', { class: 'nm' }, m.display), h('div', { class: 'sub' }, modelSub(m))),
        h('div', { class: 'tags' }, badges(m)), h('div', { class: 'sz' }, m.sizeLabel || (m.cloud ? 'cloud' : fmtSize(m.sizeGB))), m.chat ? star : null);
      if (m.chat) rows.push({ el: b, m });
      return b;
    };
    const pins = (S.settings.pinnedModels || []).map(modelByName).filter((m) => m && m.chat && match(m));
    const all = S.models.filter(match).sort((a, b) => a.display.localeCompare(b.display));
    const groups = CATEGORIES.map(([k, label]) => [k, label, all.filter((m) => modelCategories(m).includes(k))]).filter((g) => g[2].length);
    if (cat !== 'all' && !groups.some((g) => g[0] === cat)) cat = 'all';
    clear(catRow).append(...[['all', 'All'], ...groups].map(([k, label]) => h('button', { class: 'chip' + (cat === k ? ' on' : ''), onclick: () => { cat = k; render(); sel = 0; hi(); input.focus(); } }, label)));
    if (auto && cat === 'all' && terms.every((t) => 'auto automatic choose'.includes(t))) {
      const m = autoModel(), b = h('button', { class: 'pick' + (current === 'auto' ? ' cur' : ''), dataset: { pickAuto: '1' }, onclick: () => pick(m) }, h('div', { class: 'main' }, h('div', { class: 'nm' }, 'Auto'), h('div', { class: 'sub' }, 'Picks a model for each message: quick, one that can see, or your big one')), h('div', { class: 'tags' }, h('span', { class: 'tag' }, icon('sparkles', 14))));
      rows.push({ el: b, m }); list.append(b);
    }
    if (cat === 'all' && pins.length) list.append(h('div', { class: 'picker-group' }, 'Pinned'), ...pins.map(row));
    if (!q && cat === 'all') {
      const rec = (S.settings.recentModels || []).map(modelByName).filter((m) => m && m.chat);
      if (rec.length) { list.append(h('div', { class: 'picker-group' }, 'Recent'), ...rec.slice(0, 4).map(row)); }
    }
    const vids = video && cat === 'all' ? videoModelObjs().filter((m) => terms.every((t) => (m.display + ' video comfyui ' + m.family).toLowerCase().includes(t))) : [];
    if (vids.length) list.append(h('div', { class: 'picker-group' }, 'Video models (ComfyUI) — each message makes a video'), ...vids.map((m) => {
      const b = h('button', { class: 'pick' + (m.name === current ? ' cur' : ''), onclick: () => pick(m) },
        h('div', { class: 'main' }, h('div', { class: 'nm' }, m.display), h('div', { class: 'sub' }, 'Makes a short clip from your description · 10–30 min')),
        h('div', { class: 'tags' }, h('span', { class: 'tag', title: 'Video model' }, icon('play', 14))), h('div', { class: 'sz' }, 'video'));
      rows.push({ el: b, m }); return b;
    }));
    for (const [k, label, models] of groups) {
      if (cat === 'all' || cat === k) list.append(h('div', { class: 'picker-group' }, `${label} (${models.length})${k === 'embed' ? ' — not for chat' : ''}`), ...models.map(row));
    }
    if (!all.length && !vids.length) list.append(h('div', { class: 'muted', style: { padding: '18px', textAlign: 'center' } }, S.models.length ? 'No models match.' : 'No models found. Is Ollama running?'));
    sel = Math.max(0, rows.findIndex((r) => r.m.name === current));
    hi();
  };
  const hi = () => { rows.forEach((r, i) => r.el.classList.toggle('sel', i === sel)); rows[sel]?.el.scrollIntoView({ block: 'nearest' }); };
  input.addEventListener('input', () => { render(); sel = 0; hi(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { sel = Math.min(rows.length - 1, sel + 1); hi(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { sel = Math.max(0, sel - 1); hi(); e.preventDefault(); }
    else if (e.key === 'Enter' && rows[sel]) { pick(rows[sel].m); }
  });
  render();
  input.focus();
  const cur = rows.find((r) => r.m.name === current);
  if (cur) cur.el.scrollIntoView({ block: 'center' });
  return pop;
}

function modelButton(model, onclick) {
  const m = modelByName(model);
  const label = m ? m.display : model || 'Choose a model';
  return h('button', { class: 'model-btn', onclick, title: m ? `${m.display} — ${modelSub(m)}` : 'Choose a model' },
    icon('cpu', 16), h('span', { class: 'nm' }, label),
    m ? h('span', { class: 'muted', style: { fontSize: '12px' } }, m.params) : null,
    model && !m && S.models.length ? h('span', { class: 'pill warn' }, 'not installed') : null,
    icon('down', 14));
}

// ---------- chat view ----------
// What was opened last counts (S.moves): on a busy PC an answer can come late, and must not be drawn over a newer page or chat
const keepDraft = () => { if (C.ta && S.chatId) S.drafts[C.of] = C.ta.value; };
async function openChat(id) {
  const mine = ++S.moves; keepDraft();
  S.view = 'chat';
  S.chatId = id;
  const chat = await api('chats:get', { id });
  if (mine !== S.moves) return;
  S.chat = chat;
  if (!S.chat) { S.chatId = null; return newChat(); }
  S.attach = []; S.files = [];
  renderChat();
  renderSidebar();
  renderNav();
}

// the open chat as it is on the PC now. Nothing happens if another one was opened meanwhile
async function reloadChat(id) {
  const chat = await api('chats:get', { id });
  if (!chat || S.chatId !== id) return;
  S.chat = chat; if (S.view === 'chat') { renderThread(); syncControls(); }
}

async function newChat() {
  const mine = ++S.moves;
  const reuse = S.chats.find((c) => c.count === 0 && !c.scheduleId);
  if (reuse) return openChat(reuse.id);
  const c = await api('chats:create', { model: S.settings.defaultModel === 'auto' ? 'auto' : pickDefaultModel() });
  await refreshChats();
  if (mine === S.moves) return openChat(c.id);
}

function renderChat() {
  if (Voice.rec) Voice.cancel();
  Speech.stop();
  const main = clear($('#main'));
  const chat = S.chat;
  C = { of: chat.id };
  C.title = h('input', { class: 'title-edit', value: chat.title, title: 'Rename chat', spellcheck: false });
  C.title.addEventListener('change', async () => { const t = C.title.value.trim() || 'New chat'; chat.title = t; await api('chats:update', { id: chat.id, patch: { title: t } }); refreshChats(); });
  C.title.addEventListener('keydown', (e) => { if (e.key === 'Enter') C.title.blur(); });
  C.modelBtn = modelButton(modelOf(chat), () => openModelPicker(C.modelBtn, { current: modelOf(chat), onPick: setModel, video: true, auto: true }));
  C.toolsBtn = h('button', { class: 'tool-chip', onclick: () => toolsPopover(C.toolsBtn) });
  C.docsBtn = h('button', { class: 'tool-chip', onclick: () => docsPopover(C.docsBtn) });
  C.projBtn = h('button', { class: 'tool-chip', title: 'Project folder for this chat', onclick: () => menu(C.projBtn, [
    { label: 'Change folder…', icon: 'folder', onclick: pickProject },
    { label: 'Stop working in this folder', icon: 'x', onclick: async () => { await api('chats:update', { id: chat.id, patch: { project: null } }); delete chat.project; syncControls(); } },
  ]) });
  C.tuneBtn = h('button', { class: 'icon-btn', title: 'Settings for this chat (temperature, context, thinking)', onclick: () => tunePopover(C.tuneBtn) }, icon('gear', 17));
  C.starNav = h('button', { class: 'tool-chip', title: 'Jump through starred messages', onclick: jumpStar });
  C.sysBtn = h('button', { class: 'icon-btn', title: 'System prompt for this chat', onclick: editSystem }, icon('edit'));
  const more = h('button', { class: 'icon-btn', title: 'More' }, icon('dots'));
  more.onclick = () => menu(more, [
    { label: chat.pinned ? 'Unpin' : 'Pin chat', icon: 'pin', onclick: async () => { chat.pinned = !chat.pinned; await api('chats:update', { id: chat.id, patch: { pinned: chat.pinned } }); refreshChats(); } },
    { label: 'Export as Markdown', icon: 'download', onclick: () => api('chats:export', { id: chat.id }).then((ok) => ok && toast('Exported')) },
    { label: 'Export as PDF', icon: 'download', onclick: () => exportDoc('pdf') },
    { label: 'Export as web page (HTML)', icon: 'download', onclick: () => exportDoc('html') },
    '-',
    { label: 'Delete chat', icon: 'trash', danger: true, onclick: () => deleteChat(chat.id) },
  ]);
  main.append(h('div', { class: 'head' }, C.title, C.modelBtn, h('div', { class: 'spacer' }), C.projBtn, C.starNav, C.docsBtn, C.toolsBtn, C.sysBtn, C.tuneBtn, more));

  C.thread = h('div', { class: 'thread' });
  C.scroller = h('div', { class: 'scroller' }, C.thread);
  C.stick = true;
  keepAtBottom();

  C.ta = h('textarea', { rows: 1, placeholder: 'Message your local model…   (Enter to send, Shift+Enter for a new line, / for commands, + to add files)', spellcheck: true });
  C.ta.addEventListener('input', () => { autosize(); slashCheck(); });
  C.ta.addEventListener('keydown', onComposerKey);
  C.ta.addEventListener('paste', (e) => { for (const it of e.clipboardData?.items || []) if (it.type.startsWith('image/')) { addImage(it.getAsFile()); e.preventDefault(); } });
  C.ta.value = S.drafts[chat.id] || '';
  C.att = h('div', { class: 'attachments' });
  C.attachBtn = h('button', { class: 'icon-btn', title: 'Add files, folders, photos, commands or plugins', onclick: openAddMenu }, icon('plus', 18));
  C.micBtn = h('button', { class: 'icon-btn', title: 'Dictate with your microphone', onclick: toggleMic }, icon('mic', 18));
  C.convoBtn = h('button', { class: 'icon-btn', title: 'Voice conversation: talk, hear the answer, talk again', onclick: toggleConvo }, icon('speaker', 18));
  C.micStatus = h('span', { class: 'mic-status' });
  C.thinkBtn = h('button', { class: 'tool-chip', onclick: toggleThink });
  C.send = h('button', { class: 'send', onclick: onSendClick, title: 'Send' }, icon('send', 18));
  C.info = h('span', { class: 'faint', style: { fontSize: '12px' } });
  const composerBox = h('div', { class: 'composer' }, C.att, C.ta, h('div', { class: 'bar2' }, C.attachBtn, C.micBtn, C.convoBtn, C.thinkBtn, C.micStatus, h('div', { class: 'spacer' }), C.info, C.send));
  main.append(C.scroller, h('div', { class: 'composer-wrap' }, h('div', { class: 'composer-in' },
    composerBox,
    C.foot = h('div', { class: 'foot-hint' }))));

  renderThread(true);
  renderAttachments();
  syncControls();
  autosize();
  C.ta.focus();
}

// The chat follows new content until you scroll up. Pictures and videos load after the messages are drawn and then
// grow, so it follows on every change of size, not only when a message arrives.
function keepAtBottom() {
  const s = C.scroller;
  const near = () => s.scrollTop + s.clientHeight >= s.scrollHeight - 90;
  C.lastTop = 0;
  s.addEventListener('scroll', () => { if (near()) C.stick = true; else if (s.scrollTop < C.lastTop) C.stick = false; C.lastTop = s.scrollTop; });
  // opening reasoning or a tool step should show what was opened, not jump past it
  C.thread.addEventListener('click', (e) => { if (e.target.closest('summary')) { C.stick = false; setTimeout(() => { C.stick = near(); }, 60); } });
  const watch = new ResizeObserver(() => { if (C.stick) toBottom(); });
  watch.observe(C.thread); watch.observe(s);
}
function toBottom() { C.scroller.scrollTop = C.scroller.scrollHeight; C.lastTop = C.scroller.scrollTop; }
function autosize() { C.ta.style.height = 'auto'; C.ta.style.height = Math.min(C.ta.scrollHeight, 240) + 'px'; }

// the open chat gets its name while it is on screen (after its first reply): show it at the top too, but never over a name being typed
function showTitle() {
  const now = S.chat && S.chats.find((c) => c.id === S.chat.id)?.title;
  if (!now || !C.title || now === C.title.value || document.activeElement === C.title) return;
  S.chat.title = now; C.title.value = now;
}

function syncControls() {
  if (!C.send) return;
  const chat = S.chat, m = modelByName(modelOf(chat));
  const busy = S.running.has(chat.id);
  clear(C.send).append(icon(busy ? 'stop' : 'send', 18));
  C.send.classList.toggle('stop', busy);
  C.send.title = busy ? 'Stop generating' : 'Send';
  // tools chip
  const conns = S.connectors.filter((c) => c.enabled);
  const active = conns.filter((c) => !(chat.toolsOff || []).includes(c.id)).length;
  const supports = !m || m.tools;
  clear(C.toolsBtn).append(icon('plug', 14), supports ? (active ? `Connectors · ${active}` : 'Connectors') : 'No tool support');
  C.toolsBtn.classList.toggle('on', supports && active > 0);
  C.toolsBtn.style.display = m && m.video ? 'none' : '';
  C.toolsBtn.title = supports ? 'Choose which connectors this chat can use' : `${m.display} can't call tools, so connectors are unavailable. Pick a model with the wrench badge.`;
  const attached = (chat.library || []).filter((id) => S.library.some((l) => l.id === id)).length;
  clear(C.projBtn).append(icon('folder', 14), chat.project ? chat.project.split(/[\\/]/).filter(Boolean).pop() : '');
  C.projBtn.style.display = chat.project ? '' : 'none';
  C.projBtn.title = chat.project ? 'Working in ' + chat.project : '';
  C.tuneBtn.classList.toggle('on', chat.temperature != null || !!chat.numCtx);
  const stars = chat.messages.filter((x) => x.starred).length;
  clear(C.starNav).append(icon('star', 13), String(stars));
  C.starNav.style.display = stars ? '' : 'none';
  clear(C.docsBtn).append(icon('book', 14), attached ? `Docs · ${attached}` : 'Docs');
  C.docsBtn.classList.toggle('on', attached > 0);
  C.docsBtn.title = 'Attach document libraries so the model can answer from your files';
  C.foot.textContent = (m?.cloud ? 'This model runs in the cloud, not on your PC.' : 'Runs locally on your PC.') + ' Replies can be wrong — check anything important.';
  // thinking chip
  C.thinkBtn.style.display = m && m.thinking ? '' : 'none';
  const th = chat.think ?? S.settings.think;
  clear(C.thinkBtn).append(icon('bulb', 14), th ? 'Thinking on' : 'Thinking off');
  C.thinkBtn.classList.toggle('on', !!th);
    C.info.textContent = m && m.cloud ? '' : m?.auto ? (chat.model ? 'Last answer: ' + (modelByName(chat.model)?.display || chat.model) : 'Picks a model for each message') : m ? `${m.display} · ${m.sizeLabel || fmtSize(m.sizeGB)}` : '';
  const used = ctxUsed(chat), cap = ctxCap(m);
  if (cap && used > 200) {
    const pct = used / cap;
    C.info.append(' · ', h('span', { title: `About ${used.toLocaleString()} of ${cap.toLocaleString()} tokens of context used. When it's full, older messages are summarised.`, style: { color: pct > 0.85 ? 'var(--danger)' : pct > 0.6 ? 'var(--warn, #c98a00)' : '' } }, `${used >= 1000 ? (used / 1000).toFixed(1) + 'k' : used} / ${cap >= 1000 ? Math.round(cap / 1000) + 'k' : cap} ctx`));
  }
  clear(C.modelBtn).append(...modelButton(modelOf(chat), () => {}).childNodes);
}

async function setModel(m) {
  S.chat.auto = !!m.auto; if (!m.auto) S.chat.model = m.name; else if (String(S.chat.model).startsWith('comfy::')) S.chat.model = '';
  await api('chats:update', { id: S.chat.id, patch: { model: m.name } });
  if (!m.video && !m.auto) { const r = (S.settings.recentModels || []).filter((x) => x !== m.name); S.settings.recentModels = [m.name, ...r].slice(0, 8); }
  syncControls();
  refreshChats();
  if (m.fit === 'nofit') toast(`${m.display} is bigger than your memory — it will probably fail to load.`, 'err');
  else if (S.chat.messages.some((x) => x.images?.length) && !m.vision) toast(`${m.display} can't see images; earlier pictures will be ignored.`);
  C.ta?.focus();
}

async function toggleThink() {
  const th = !(S.chat.think ?? S.settings.think);
  S.chat.think = th;
  await api('chats:update', { id: S.chat.id, patch: { think: th } });
  syncControls();
}

function editSystem() {
  const ta = h('textarea', { rows: 8, placeholder: 'e.g. You are a concise assistant who answers in plain English.' });
  ta.value = S.chat.system || '';
  modal({
    title: 'System prompt for this chat', body: [h('p', { class: 'muted' }, 'Added to the global system prompt. Applies only to this chat.'), ta],
    buttons: [{ label: 'Cancel' }, { label: 'Save', primary: true, onclick: async () => { S.chat.system = ta.value; await api('chats:update', { id: S.chat.id, patch: { system: ta.value } }); toast('Saved'); } }],
  });
}

async function toolsPopover(anchor) {
  S.connectors = await api('connectors:list');
  const m = modelByName(modelOf(S.chat));
  const off = new Set(S.chat.toolsOff || []);
  const body = h('div', { style: { padding: '12px 14px', width: '330px' } });
  if (m && !m.tools) body.append(h('p', { class: 'notice' }, `${m.display} can't use tools. Switch to a model with the wrench badge to use connectors and skills.`));
  const on = S.connectors.filter((c) => c.enabled);
  body.append(h('div', { class: 'field-l', style: { marginBottom: '8px' } }, 'Connectors in this chat'));
  if (!on.length) body.append(h('p', { class: 'muted' }, 'No connectors are turned on yet.'));
  for (const c of on) {
    body.append(h('div', { class: 'row', style: { padding: '5px 0' } }, h('span', {}, c.icon || '🔌'), h('span', { style: { flex: 1 } }, c.name), toggle(!off.has(c.id), async (v) => {
      v ? off.delete(c.id) : off.add(c.id);
      S.chat.toolsOff = [...off];
      await api('chats:update', { id: S.chat.id, patch: { toolsOff: S.chat.toolsOff } });
      syncControls();
    })));
  }
  if (on.some((c) => c.id === 'shell') && !off.has('shell')) body.append(shellLimitsSection(S.chat));
  if (S.chat.project) body.append(presetSection(S.chat));
  body.append(rulesSection(S.chat));
  body.append(h('div', { class: 'row', style: { marginTop: '10px' } },
    h('button', { class: 'btn sm', onclick: () => { closePopover(); go('connectors'); } }, 'Manage connectors'),
    h('button', { class: 'btn sm', onclick: () => { closePopover(); go('skills'); } }, 'Skills')));
  popover(anchor, body, { align: 'right', up: false });
}

async function docsPopover(anchor) {
  S.library = await api('library:list');
  const on = new Set(S.chat.library || []);
  const body = h('div', { style: { padding: '12px 14px', width: '340px' } });
  body.append(h('div', { class: 'field-l', style: { marginBottom: '8px' } }, 'Documents this chat can search'));
  if (!S.library.length) body.append(h('p', { class: 'muted' }, 'You have no libraries yet. Add a folder of notes, PDFs or code and every model can answer from it.'));
  for (const l of S.library) {
    body.append(h('div', { class: 'row', style: { padding: '5px 0' } }, icon('book', 14),
      h('span', { style: { flex: 1 } }, l.name, h('div', { class: 'hint' }, l.chunkCount ? `${Object.keys(l.files).length} files · ${l.chunkCount} passages` : l.indexing ? 'Indexing…' : 'Empty')),
      toggle(on.has(l.id), async (v) => {
        v ? on.add(l.id) : on.delete(l.id);
        S.chat.library = [...on];
        await api('chats:update', { id: S.chat.id, patch: { library: S.chat.library } });
        syncControls();
      })));
  }
  body.append(h('div', { class: 'row', style: { marginTop: '10px' } }, h('button', { class: 'btn sm', onclick: () => { closePopover(); go('library'); } }, S.library.length ? 'Manage library' : 'Create a library')));
  popover(anchor, body, { align: 'right' });
}

// ---------- voice: dictation + read aloud ----------
function micLabel(ms) { const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; }
async function toggleMic() {
  if (C.recording) return stopMic();
  Speech.stop();
  try { await Voice.start((p) => { if (C.meter) C.meter.style.width = Math.min(100, Math.round(p * 220)) + '%'; }); }
  catch (e) { return toast(Voice.explain(e), 'err'); }
  C.recording = true;
  C.micBtn.classList.add('rec');
  clear(C.micStatus).append(h('i', { class: 'recdot' }), h('span', { class: 't' }, 'Listening 0:00 — click the mic to finish'), (C.meter = h('span', { class: 'meter' })));
  C.meter = h('i'); C.micStatus.lastChild.append(C.meter);
  const t0 = Date.now();
  C.micTimer = setInterval(() => {
    const t = $('.t', C.micStatus);
    if (t) t.textContent = `Listening ${micLabel(Date.now() - t0)} — click the mic to finish`;
    if (Date.now() - t0 > 120000) stopMic();
  }, 500);
}
async function stopMic() {
  clearInterval(C.micTimer);
  C.recording = false;
  C.micBtn.classList.remove('rec');
  const r = await Voice.stop();
  if (!r) return clear(C.micStatus);
  if (r.peak < 0.012) { clear(C.micStatus); return toast('No sound was picked up. Check your microphone (Settings → Voice).', 'err'); }
  clear(C.micStatus).append(h('span', { class: 't' }, 'Transcribing…'));
  try {
    const text = await api('voice:transcribe', { wav: r.wav, engine: S.settings.voiceEngine });
    clear(C.micStatus);
    if (!text) return toast('Could not make out any words. Try speaking closer to the mic.', 'err');
    C.ta.value = (C.ta.value ? C.ta.value.trimEnd() + ' ' : '') + text;
    autosize(); C.ta.focus();
    if (S.settings.autoSend) sendMessage();
  } catch (e) {
    clear(C.micStatus);
    toast(String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'err');
  }
}

// ---------- voice conversation: listen -> answer -> speak -> listen ----------
async function toggleConvo() {
  if (C.convo) return stopConvo();
  if (C.recording) await stopMic();
  C.convo = true; C.convoBtn.classList.add('on');
  toast('Voice conversation on. Just talk; say “stop listening” or click the speaker button to end.');
  convoLoop();
}
function stopConvo() {
  C.convo = false; C.convoBtn.classList.remove('on');
  Voice.cancel(); Speech.stop();
  if (C.micStatus) clear(C.micStatus);
}
async function convoLoop() {
  const say = (t) => { if (C.micStatus) clear(C.micStatus).append(h('i', { class: 'recdot' }), h('span', { class: 't' }, t)); };
  while (C.convo) {
    let spoke = false, last = Date.now();
    try { await Voice.start((p) => { if (p > 0.03) { spoke = true; last = Date.now(); } }); }
    catch (e) { toast(Voice.explain(e), 'err'); break; }
    say('Listening… just talk');
    const t0 = Date.now();
    while (C.convo && Date.now() - t0 < 90000 && !(spoke && Date.now() - last > 1500)) await new Promise((r) => setTimeout(r, 150));
    if (!C.convo) { Voice.cancel(); break; }
    const rec = await Voice.stop();
    if (!spoke || !rec || rec.peak < 0.012) continue;
    say('Transcribing…');
    let text = '';
    try { text = await api('voice:transcribe', { wav: rec.wav, engine: S.settings.voiceEngine }); } catch (e) { toast(cleanErr(e), 'err'); break; }
    if (!text) continue;
    if (/^\W*(stop|end)( listening| conversation)?\W*$/i.test(text.trim())) break;
    C.ta.value = text; autosize();
    say('Thinking…');
    await sendMessage();
    const id = S.chatId;
    while (C.convo && S.running.has(id)) await new Promise((r) => setTimeout(r, 300));
    if (!C.convo) break;
    await new Promise((r) => setTimeout(r, 500));
    const c = await api('chats:get', { id });
    const reply = [...c.messages].reverse().find((m) => m.role === 'assistant' && m.content);
    if (reply) { say('Speaking… (click the speaker button to stop)'); await new Promise((res) => Speech.speak(reply.content, res)); }
  }
  if (C.convo) stopConvo();
}

// ---------- add menu (+) ----------
function openAddMenu() {
  const item = (ic, label, sub, fn, extra) => h('button', { class: 'pick', onclick: () => { closePopover(); fn(); } },
    h('div', { style: { width: '22px', display: 'flex', justifyContent: 'center', color: 'var(--muted)' } }, icon(ic, 17)),
    h('div', { class: 'main' }, h('div', { class: 'nm' }, label), sub ? h('div', { class: 'sub' }, sub) : null), extra || null);
  const m = modelByName(modelOf(S.chat));
  const list = h('div', { class: 'picker-list', style: { width: '300px' } },
    item('file', 'Add files', 'Text, code, PDF, Word…', () => pickFiles('files')),
    item('folder', 'Add folder', S.chat.project ? 'Now: ' + S.chat.project.split(/[\\/]/).pop() + ' · click to change' : 'The model can read, search and edit everything in it', () => pickProject()),
    item('image', 'Add photos', m && !m.vision ? `${m.display} can’t see images` : 'Images for vision models', pickImages),
    item('frame', 'Part of your screen', m && !m.vision ? `${m.display} can’t see images` : 'Draw a box around something you see', pickScreen),
    h('div', { style: { height: '1px', background: 'var(--border)', margin: '4px 0' } }),
    item('speaker', 'Voice conversation', 'Talk to the model and hear it answer, hands-free', () => toggleConvo()),
    item('image', 'Generate a video', 'Short clip with Wan or LTX (type /video and a description)', () => { C.ta.value = '/video '; autosize(); C.ta.focus(); }),
    item('image', 'Generate an image', 'Draw with ComfyUI (type /image and a description)', () => { C.ta.value = '/image '; autosize(); C.ta.focus(); }),
    item('folder', 'Work in a folder', S.chat.project ? 'Now: ' + S.chat.project.split(/[\\/]/).pop() : 'Let the model read, search and edit a project', () => pickProject()),
    item('book', 'Saved prompts', 'Insert one of your prompts', () => openPromptsMenu()),
    item('slash', 'Slash commands', 'Skills you can run with /name', () => { C.ta.value = '/'; autosize(); C.ta.focus(); slashCheck(); }),
    item('plug', 'Plugins', 'Turn plugins on or off', () => openPluginsMenu()));
  popover(C.attachBtn, list, { up: true });
}
async function openPromptsMenu() {
  let list = [];
  try { list = S.prompts = await api('prompts:list'); } catch {}
  const box = h('div', { class: 'picker-list', style: { width: '360px' } });
  if (C.ta.value.trim()) box.append(h('button', { class: 'pick', onclick: () => { closePopover(); editPromptModal({ title: '', text: C.ta.value.trim() }, null); } }, h('div', { class: 'main' }, h('div', { class: 'nm' }, '+ Save the text in the box as a prompt'))));
  if (!list.length) box.append(h('div', { class: 'muted', style: { padding: '12px', fontSize: '13px' } }, 'No saved prompts yet.'));
  for (const p of list) box.append(h('button', { class: 'pick', onclick: () => { closePopover(); C.ta.value = (C.ta.value ? C.ta.value + '\n' : '') + p.text; autosize(); C.ta.focus(); } },
    h('div', { class: 'main' }, h('div', { class: 'nm' }, p.title), h('div', { class: 'sub' }, p.text.replace(/\s+/g, ' ').slice(0, 100)))));
  box.append(h('button', { class: 'pick', onclick: () => { closePopover(); go('notes'); } }, h('div', { class: 'main' }, h('div', { class: 'nm' }, 'Manage prompts and memory…'))));
  popover(C.attachBtn, box, { up: true });
}
async function openPluginsMenu() {
  let plugins = [];
  try { plugins = await api('plugins:list'); } catch {}
  const list = h('div', { class: 'picker-list', style: { width: '340px' } });
  if (!plugins.length) list.append(h('div', { class: 'muted', style: { padding: '12px', fontSize: '13px' } }, 'No plugins installed yet.'));
  for (const p of plugins) {
    const cb = h('input', { type: 'checkbox', checked: !!p.enabled, onclick: async (e) => { e.stopPropagation(); await api('plugins:toggle', { id: p.id, enabled: cb.checked }); S.skills = []; toast(`${p.name} ${cb.checked ? 'on' : 'off'}`); } });
    list.append(h('label', { class: 'pick', style: { cursor: 'pointer' } }, cb,
      h('div', { class: 'main' }, h('div', { class: 'nm' }, p.name), h('div', { class: 'sub' }, `${(p.skills || []).length} skill(s)${p.description ? ' · ' + p.description.slice(0, 60) : ''}`))));
  }
  list.append(h('button', { class: 'pick', onclick: () => { closePopover(); go('plugins'); } }, h('div', { class: 'main' }, h('div', { class: 'nm' }, 'Manage plugins…'))));
  popover(C.attachBtn, list, { up: true });
}

// a sent message shows each attached folder once (with its file count), not every file inside it
function msgFileChips(files) {
  const groups = new Map(), out = [];
  for (const f of files) {
    if (!f.group) { out.push(h('span', { class: 'pill', title: f.name }, icon('file', 11), f.name)); continue; }
    groups.set(f.group, [...(groups.get(f.group) || []), f]);
  }
  for (const [g, fs] of groups) out.unshift(h('span', { class: 'pill', dataset: { folderpill: g }, title: fs.map((f) => f.name).slice(0, 25).join('\n') + (fs.length > 25 ? '\n…' : '') }, icon('folder', 11), `${g} · ${fs.length} ${fs.length === 1 ? 'file' : 'files'}`));
  return out;
}

// ---------- files & folders ----------
async function pickFiles(kind) {
  let r;
  try { r = await api('files:pick', { kind }); }
  catch (e) { return toast(String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'err'); }
  if (!r) return;
  takeFiles(r, kind === 'folder');
}
function takeFiles(r, folder) {
  const good = r.files.filter((f) => f.text), bad = r.files.filter((f) => f.error);
  // a folder is shown as one chip; its files are still all sent to the model
  S.files.push(...good.map(({ name, text, chars, truncated }) => ({ name, text, chars, truncated, group: (folder && r.folder) || (/\//.test(name) && !folder ? name.split('/')[0] : '') })));
  if (!r.files.length) toast(folder ? 'No readable text files in that folder.' : 'Nothing readable was dropped.', 'err');
  else if (bad.length) toast(`Couldn’t read ${bad.length} file(s): ${bad.slice(0, 2).map((f) => f.name + ' (' + f.error + ')').join(', ')}`, 'err');
  if (r.skipped) toast(`Added the first ${good.length} files; ${r.skipped} more were left out to keep the message a sensible size.`);
  renderAttachments();
}

// files/folders dropped anywhere on the chat window (the window-level handler in app.js calls this)
async function dropFiles(files) {
  const paths = [];
  for (const f of files) {
    if (f.type.startsWith('image/')) addImage(f);
    else { const p = window.ls.pathForFile(f); if (p) paths.push(p); }
  }
  if (!paths.length) return;
  try {
    const r = await api('files:read', { paths });
    if (r.dirs?.length && S.chat) { const c = await api('chats:setProject', { id: S.chat.id, dir: r.dirs[0] }); S.chat.project = c.project; adoptPreset(c); syncControls(); toast('Working in ' + c.project + '. The model can now read, search and (with your OK) edit files there.'); }
    if (r.files.length) takeFiles(r, false);
  }
  catch (err) { toast(String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'err'); }
}

// ---------- images ----------
function pickImages() {
  const i = h('input', { type: 'file', accept: 'image/*', multiple: true });
  i.onchange = () => [...i.files].forEach(addImage);
  i.click();
}
// a part of the screen, drawn a box around; this window steps aside meanwhile
async function pickScreen() {
  try {
    const got = await api('snip:chat'), m = modelByName(modelOf(S.chat)); if (!got) return;
    S.attach.push({ url: `data:${got.type};base64,${got.data}`, b64: got.data }); renderAttachments(); C.ta.focus();
    if (m && !m.vision) toast(`${m.display} can't see images. Pick a model with the eye badge.`, 'err');
  } catch (e) { toast(cleanErr(e), 'err'); }
}
// Models only read PNG and JPEG, so anything else (AVIF, WebP, GIF, BMP…) is converted when it is attached.
async function addImage(file) {
  if (!file) return;
  if (file.size > 12 * 1024 * 1024) return toast('Image is larger than 12 MB.', 'err');
  const m = modelByName(modelOf(S.chat));
  if (m && !m.vision) toast(`${m.display} can't see images. Pick a model with the eye badge.`, 'err');
  let blob = file;
  if (!/^image\/(png|jpeg)$/.test(file.type)) {
    try {
      const bmp = await createImageBitmap(file);
      const c = h('canvas', { width: bmp.width, height: bmp.height });
      c.getContext('2d').drawImage(bmp, 0, 0);
      blob = await new Promise((res) => c.toBlob(res, 'image/png'));
    } catch { blob = null; }
    if (!blob) return toast(`${file.name || 'That picture'} couldn't be read. Save it as PNG or JPEG and attach it again.`, 'err');
  }
  const r = new FileReader();
  r.onload = () => { S.attach.push({ url: r.result, b64: String(r.result).split(',')[1] }); renderAttachments(); };
  r.readAsDataURL(blob);
}
function renderAttachments() {
  if (!C.att) return;
  clear(C.att);
  S.attach.forEach((a, i) => C.att.append(h('div', { class: 'att' }, h('img', { src: a.url }), h('button', { onclick: () => { S.attach.splice(i, 1); renderAttachments(); }, title: 'Remove' }, '×'))));
  const groups = new Map();
  S.files.forEach((f) => { if (f.group) groups.set(f.group, [...(groups.get(f.group) || []), f]); });
  for (const [g, fs] of groups) C.att.append(h('div', { class: 'att filechip', dataset: { folderchip: g }, title: fs.map((f) => f.name).slice(0, 25).join('\n') + (fs.length > 25 ? '\n…' : '') }, icon('folder', 14),
    h('span', { class: 'fn' }, g), h('span', { class: 'faint' }, fs.length + (fs.length === 1 ? ' file' : ' files') + (fs.some((f) => f.truncated) ? ' · some trimmed' : '')),
    h('button', { onclick: () => { S.files = S.files.filter((f) => f.group !== g); renderAttachments(); }, title: 'Remove this folder' }, '×')));
  S.files.forEach((f, i) => f.group ? null : C.att.append(h('div', { class: 'att filechip', title: f.name + (f.truncated ? ' (truncated to fit)' : '') }, icon('file', 14),
    h('span', { class: 'fn' }, f.name), h('span', { class: 'faint' }, f.truncated ? 'truncated' : Math.max(1, Math.round(f.chars / 1000)) + 'k chars'),
    h('button', { onclick: () => { S.files.splice(i, 1); renderAttachments(); }, title: 'Remove' }, '×'))));
  if (S.files.filter((f) => !f.group).length > 3) C.att.prepend(h('div', { class: 'att filechip', style: { padding: '0 10px', cursor: 'pointer' }, dataset: { clearfiles: '1' }, onclick: () => { S.files = []; renderAttachments(); }, title: 'Remove every attached file' },
    h('b', {}, S.files.length + ' files'), h('span', { class: 'faint' }, 'Remove all')));
  C.att.style.display = S.attach.length || S.files.length ? 'flex' : 'none';
  if (S.chat && C.info) syncControls();
}

// ---------- slash skills ----------
async function slashCheck() {
  const m = C.ta.value.match(/^\/(\S*)$/);
  if (!m) { if (openPop?.el.classList.contains('slashpop')) closePopover(); return; }
  if (!S.skills.length) S.skills = await api('skills:list');
  const q = m[1].toLowerCase();
  const found = [{ name: 'image', description: 'Draw a picture with ComfyUI: /image a red fox in snow. For four to choose from: /image x4 a red fox in snow', enabled: true }, { name: 'video', description: 'Make a short video with ComfyUI — /video a fox running through snow', enabled: true }, ...S.skills].filter((s) => s.enabled && s.name.toLowerCase().includes(q)).slice(0, 30);
  if (!found.length) return closePopover();
  const list = h('div', { class: 'picker-list', style: { width: '420px' } }, found.map((s, i) => h('button', { class: 'pick' + (i === 0 ? ' sel' : ''), onclick: () => insertSkill(s.name) },
    h('div', { class: 'main' }, h('div', { class: 'nm' }, '/' + s.name), h('div', { class: 'sub' }, (s.description || '').slice(0, 110))))));
  popover(C.ta.closest('.composer'), list, { up: true, cls: 'slashpop' });
  C.slash = { found, i: 0, list };
}
function insertSkill(name) { closePopover(); C.slash = null; C.ta.value = `/${name} `; autosize(); C.ta.focus(); }

function onComposerKey(e) {
  if (C.slash && openPop?.el.classList.contains('slashpop')) {
    const items = $$('.pick', C.slash.list);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      C.slash.i = (C.slash.i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items.forEach((b, i) => b.classList.toggle('sel', i === C.slash.i)); items[C.slash.i].scrollIntoView({ block: 'nearest' }); e.preventDefault(); return;
    }
    if (e.key === 'Enter' || e.key === 'Tab') { insertSkill(C.slash.found[C.slash.i].name); e.preventDefault(); return; }
  }
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); onSendClick(); }
  else if (e.key === 'Escape' && S.running.has(S.chatId)) stopChat();
}

// ---------- sending ----------
async function onSendClick() {
  if (S.running.has(S.chat.id)) return stopChat();
  return sendMessage();
}
const stopChat = () => api('chat:stop', { chatId: S.chat.id });

async function sendMessage() {
  const chat = S.chat;
  let text = C.ta.value.trim();
  if (!text && !S.attach.length && !S.files.length) return;
  if (!modelOf(chat)) { toast('Choose a model first.', 'err'); return openModelPicker(C.modelBtn, { current: '', onPick: setModel, video: true }); }
  const isVideoChat = String(modelOf(chat)).startsWith('comfy::');
  if (isVideoChat && !/^\//.test(text)) { if (S.settings.comfyEnabled === false) { toast('ComfyUI is turned off in Settings.', 'err'); return; } text = '/video ' + text; C.ta.value = text; }
  if (!isVideoChat && !modelByName(modelOf(chat)) && S.models.length && !/^\/(image|video)\s+\S/i.test(text)) { toast(chat.model.startsWith('colibri::') ? `Colibri isn't running (or doesn't serve "${chat.model.slice(9)}"). Start it from the Models screen, or choose another model.` : `"${chat.model}" isn't installed. Choose another model.`, 'err'); return openModelPicker(C.modelBtn, { current: '', onPick: setModel }); }
  // a plain-English request to draw something: offer to send it to ComfyUI (works with any model, tools or not)
  if (!/^\//.test(text) && !S.attach.length && !S.files.length && S.settings.comfyEnabled !== false && S.settings.comfyDir
      && (/^\s*(please\s+)?(can you\s+|could you\s+)?(draw|paint|sketch)\b/i.test(text) || /\b(generate|create|make|render|design|draw|paint|animate)\b[^.\n]{0,40}\b(image|picture|photo|illustration|artwork|drawing|painting|wallpaper|video|clip|animation)\b/i.test(text))) {
    const isVid = /\b(video|clip|animation|animate)\b/i.test(text);
    const yes = await confirmBox(isVid ? 'Make this video with ComfyUI?' : 'Draw this with ComfyUI?', isVid ? 'This sounds like a request for a video. Language models can’t make one, but ComfyUI can (it takes 10–30 minutes). You can also type /video and a description any time.' : 'This sounds like a request for a picture. Language models can’t draw, but ComfyUI can. (You can also type /image and a description any time.)', isVid ? 'Make it' : 'Draw it', false, 'Ask the model instead');
    if (yes) { text = (isVid ? '/video ' : '/image ') + text.replace(/^\s*(please\s+)?(can you\s+|could you\s+)?(draw|paint|sketch|generate|create|make|render|animate)( me)?( an?| the)?( image| picture| photo| illustration| drawing| video| clip| animation)?( of)?\s*/i, '').trim(); C.ta.value = text; }
  }
  // /image <prompt>: draw with ComfyUI instead of asking the language model
  const im = text.match(/^\/(image|video)\s+([\s\S]+)$/i), four = !!im && /^image$/i.test(im[1]) && /^(x4|4x)\s+\S/i.test(im[2]); // “/image x4 a red fox”: four to choose from
  if (four) im[2] = im[2].replace(/^\S+\s+/, '');
  if (im) {
    const kind = im[1].toLowerCase(); im[1] = im[2];
    C.ta.value = ''; S.drafts[chat.id] = ''; autosize(); closePopover();
    chat.messages.push({ id: 'tmp' + Date.now(), role: 'user', content: im[1].trim(), imageRequest: true, videoRequest: kind === 'video', ts: Date.now() });
    S.running.add(chat.id); S.live[chat.id] = { content: '', thinking: '', t0: Date.now(), notices: [] }; C.stick = true;
    renderThread(); syncControls(); renderSidebar();
    try { await api('image:generate', { chatId: chat.id, prompt: im[1], kind, ...(four ? { count: 4 } : {}), ...(kind === 'video' && isVideoChat ? { preset: chat.model.slice(7) } : {}) }); }
    catch (e) { toast(cleanErr(e), 'err'); S.running.delete(chat.id); delete S.live[chat.id]; await reloadChat(chat.id); renderSidebar(); }
    return;
  }
  // leading /skill-name tokens force-load that skill
  if (!S.skills.length) S.skills = await api('skills:list');
  const skills = [];
  for (;;) {
    const m = text.match(/^\/(\S+)\s*/);
    const s = m && S.skills.find((x) => x.enabled && x.name.toLowerCase() === m[1].toLowerCase());
    if (!s) break;
    skills.push(s.name); text = text.slice(m[0].length);
  }
  const images = S.attach.map((a) => a.b64);
  const shown = S.attach.map((a) => a.url);
  const files = S.files;
  C.ta.value = ''; S.drafts[chat.id] = ''; S.attach = []; S.files = [];
  autosize(); renderAttachments(); closePopover();
  chat.messages.push({ id: 'tmp' + Date.now(), role: 'user', content: text, images: images.length ? images : undefined, files: files.length ? files : undefined, _shown: shown, skills: skills.length ? skills : undefined, ts: Date.now() });
  S.running.add(chat.id);
  S.live[chat.id] = { content: '', thinking: '', t0: Date.now(), notices: [] };
  C.stick = true;
  renderThread(); syncControls(); renderSidebar();
  try { await api('chat:send', { chatId: chat.id, text, images, files, model: modelOf(chat), skills }); }
  catch (e) {
    toast(String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'err');
    S.running.delete(chat.id); delete S.live[chat.id];
    await reloadChat(chat.id); renderSidebar();
  }
}

// ---------- edit a reply ----------
function editReply(m) {
  const ta = h('textarea', { style: { width: '100%', minHeight: '260px', fontFamily: 'inherit', fontSize: '14px' } });
  ta.value = m.content;
  const body = h('div', { style: { display: 'grid', gap: '10px', width: 'min(720px, 80vw)' } }, h('div', { class: 'faint' }, 'Change the reply however you like. The model will see your version from now on.'), ta);
  const save = async (andContinue) => {
    const c = await api('chats:editMessage', { chatId: S.chat.id, msgId: m.id, content: ta.value });
    S.chat.messages = c.messages; renderThread();
    if (andContinue) { C.ta.value = 'Please continue from where my edited reply ends.'; sendMessage(); }
  };
  modal({ title: 'Edit reply', body, wide: true, buttons: [{ label: 'Cancel' }, { label: 'Save', onclick: () => save(false) }, { label: 'Save and continue', primary: true, onclick: () => save(true) }] });
  setTimeout(() => ta.focus(), 50);
}

// ---------- export as HTML / PDF ----------
async function exportDoc(format) {
  const c = S.chat;
  const esc = (t) => String(t).replace(/[&<>]/g, (x) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[x]));
  const parts = [];
  for (const x of c.messages) {
    if (x.role === 'user') parts.push(`<section class="u"><div class="w">You</div>${md(x.content || '')}</section>`);
    else if (x.role === 'assistant' && (x.content || x.gen?.length)) {
      let imgs = '';
      for (const g of (x.gen || []).filter((q) => q.kind !== 'video')) imgs += `<img src="${await api('image:get', { file: g.file })}" alt="${esc(g.prompt)}">`;
      parts.push(`<section class="a"><div class="w">${esc(x.model || 'Assistant')}</div>${md(x.content || '')}${imgs}</section>`);
    }
  }
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(c.title)}</title><style>
body{font:15px/1.6 'Segoe UI',system-ui,sans-serif;max-width:820px;margin:32px auto;padding:0 20px;color:#1c1c22}
h1{font-size:24px;margin:0 0 4px}.meta{color:#777;font-size:13px;margin-bottom:24px}
section{margin:0 0 18px;padding:12px 16px;border-radius:12px;page-break-inside:avoid}
.u{background:#f1f1f6}.a{border:1px solid #e3e3ea}.w{font-size:12px;font-weight:600;color:#6b5be0;margin-bottom:4px}
pre{background:#14141a;color:#eee;padding:10px 12px;border-radius:8px;overflow:auto;white-space:pre-wrap;font-size:13px}
code{font-family:Consolas,monospace}img{max-width:100%;border-radius:10px}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:4px 8px}
.code-h,.mini,button{display:none}
</style></head><body><h1>${esc(c.title)}</h1><div class="meta">${esc(c.model)} · exported ${new Date().toLocaleString()}</div>${parts.join('')}</body></html>`;
  try { const f = await api('chats:exportDoc', { id: c.id, format, html }); if (f) toast('Saved ' + f); } catch (e) { toast(cleanErr(e), 'err'); }
}

// ---------- project folder & per-chat settings ----------
async function pickProject() {
  try { const c = await api('chats:pickProject', { id: S.chat.id }); if (c) { S.chat.project = c.project; adoptPreset(c); syncControls(); toast('Working in ' + c.project + '. The model can now read, search and (with your OK) edit files there.'); } }
  catch (e) { toast(cleanErr(e), 'err'); }
}
function tunePopover(anchor) {
  const chat = S.chat, m = modelByName(modelOf(chat));
  const g = S.settings;
  const tVal = chat.temperature ?? g.temperature;
  const tOut = h('span', { class: 'faint', style: { minWidth: '34px', textAlign: 'right' } }, String(tVal));
  const t = h('input', { type: 'range', min: 0, max: 2, step: 0.1, value: tVal, style: { flex: 1 }, oninput: () => { tOut.textContent = t.value; }, onchange: async () => { chat.temperature = +t.value; await api('chats:update', { id: chat.id, patch: { temperature: +t.value } }); syncControls(); } });
  const ctxSel = h('select', { onchange: async () => { const v = +ctxSel.value || null; if (v) chat.numCtx = v; else delete chat.numCtx; await api('chats:update', { id: chat.id, patch: { numCtx: v } }); syncControls(); } },
    h('option', { value: '' }, `Default (${Math.round((g.numCtx || 8192) / 1024)}K)`), [2048, 4096, 8192, 16384, 32768, 65536, 131072].map((n) => h('option', { value: n, selected: chat.numCtx === n }, Math.round(n / 1024) + 'K')));
  const thSel = h('select', { disabled: !m?.thinking, onchange: async () => { const v = thSel.value === '' ? null : thSel.value === 'on'; await api('chats:update', { id: chat.id, patch: { think: v } }); if (v === null) delete chat.think; else chat.think = v; syncControls(); } },
    h('option', { value: '' }, `Default (${g.think ? 'on' : 'off'})`), h('option', { value: 'on', selected: chat.think === true }, 'On'), h('option', { value: 'off', selected: chat.think === false }, 'Off'));
  const box = h('div', { style: { width: '300px', padding: '12px', display: 'grid', gap: '12px' } },
    h('div', { class: 'faint', style: { fontSize: '12px' } }, 'Only for this chat. Everything else uses your global Settings.'),
    h('label', { style: { display: 'grid', gap: '4px' } }, h('span', {}, 'Creativity (temperature)'), h('div', { class: 'row' }, t, tOut)),
    h('label', { style: { display: 'grid', gap: '4px' } }, h('span', {}, 'Context length'), ctxSel),
    h('label', { style: { display: 'grid', gap: '4px' } }, h('span', {}, 'Thinking'), thSel, m && !m.thinking ? h('span', { class: 'faint', style: { fontSize: '12px' } }, 'This model has no thinking mode.') : null),
    h('div', { class: 'row' }, h('button', { class: 'btn sm', onclick: async () => { await api('chats:update', { id: chat.id, patch: { temperature: null, numCtx: null, think: null } }); delete chat.temperature; delete chat.numCtx; delete chat.think; closePopover(); syncControls(); toast('Back to global settings.'); } }, 'Reset to defaults')));
  popover(anchor, box, { align: 'right', width: 300 });
}

// ---------- generated images ----------
const imgCache = {};
const openGen = (g) => galleryViewer({ ...g, w: g.width, h: g.height, when: g.when || Date.now(), chatId: S.chat?.id }, null, () => {});
// four versions made together: small, side by side. A click opens one, with everything you can do with it
function genFour(list, regen) {
  const g0 = list[0], busy = S.running.has(S.chat?.id);
  return h('div', { class: 'genimgs' }, h('div', { class: 'gen' }, h('div', { class: 'genfour', dataset: { genFour: String(list.length) } }, list.map((g, i) => {
    const im = h('img', { alt: `Version ${i + 1}: ${g.prompt}` }), b = h('button', { title: `Version ${i + 1}. Open it to change, enlarge or save it`, dataset: { version: String(i + 1) }, onclick: () => openGen(g) }, im);
    const gone = () => { b.disabled = true; clear(b).append(h('span', { class: 'faint' }, 'This picture is no longer on the PC.')); };
    api('gallery:thumb', { file: g.file, width: 480 }).then((u) => { if (u) im.src = u; else gone(); }).catch(gone); return b;
  })), h('div', { class: 'cap' }, h('span', { class: 'faint' }, `${g0.width}×${g0.height} · ${(g0.label || g0.checkpoint || '').replace(/\.(safetensors|ckpt)$/i, '')} · ${Math.round(list.reduce((n, g) => n + (g.ms || 0), 0) / 1000)}s. Click the one you like.`), h('span', { class: 'brk' }),
    regen ? h('button', { class: 'mini', dataset: { fourMore: '1' }, disabled: busy, onclick: () => regen(g0, 4) }, 'Four more') : null)));
}
function genImages(list, regen) {
  if (list?.length > 1) return genFour(list, regen);
  return h('div', { class: 'genimgs' }, (list || []).map((g) => {
    const vid = g.kind === 'video';
    const el = vid ? h('video', { class: 'genimg', controls: true, loop: true, muted: true, title: g.prompt }) : h('img', { class: 'genimg open', alt: g.prompt, title: 'Open it large', role: 'button', tabIndex: 0, dataset: { genOpen: g.file }, onclick: () => openGen(g), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openGen(g); } } });
    const load = async () => { imgCache[g.file] ||= await api('image:get', { file: g.file }); el.src = imgCache[g.file]; };
    load();
    const lbl = (g.label || g.checkpoint || '').replace(/\.(safetensors|ckpt)$/i, '');
    return h('div', { class: 'gen' }, el,
      h('div', { class: 'cap' }, h('span', { class: 'faint' }, `${g.width}×${g.height}${vid ? ' · ' + g.secs + 's' : ''} · ${lbl} · seed ${g.seed} · ${Math.round(g.ms / 1000)}s`),
        h('span', { class: 'brk' }),
        h('button', { class: 'mini', onclick: async () => { const f = await api('image:save', { file: g.file }); if (f) toast('Saved ' + f); } }, 'Save'),
        ...(vid ? videoButtons(g, { chatId: S.chat?.id, cls: 'mini' }) : [...editButtons(g.file, { chatId: S.chat?.id, cls: 'mini' }), castButton(g.file, 'mini')]),
        regen && g.op !== 'upscale' ? h('button', { class: 'mini', disabled: S.running.has(S.chat.id), title: 'Make another with a new random seed', onclick: () => regen(g) }, 'Another') : null,
        regen && !vid && !g.op ? h('button', { class: 'mini', dataset: { four: '1' }, disabled: S.running.has(S.chat.id), title: 'Make four versions and choose the best', onclick: () => regen(g, 4) }, 'Four versions') : null));
  }));
}
const regenImage = async (g, count) => {
  const said = g.paint ? (g.prompt ? 'Change the painted part: ' + g.prompt : 'Remove the painted part') : g.prompt, id = S.chat.id; // the same words the finished request gets
  try { S.chat.messages.push({ id: 'tmp' + Date.now(), role: 'user', content: said, imageRequest: true, videoRequest: g.kind === 'video', ts: Date.now() }); S.running.add(S.chat.id); S.live[S.chat.id] = { content: '', thinking: '', t0: Date.now(), notices: [] }; renderThread(); syncControls();
    await api('image:generate', { chatId: S.chat.id, prompt: g.prompt, negative: g.negative, width: g.width, height: g.height, kind: g.kind, preset: g.preset, op: g.op, source: g.source, paint: g.paint, count }); }
  catch (e) { toast(cleanErr(e), 'err'); S.running.delete(id); delete S.live[id]; await reloadChat(id); }
};

// a question without an answer: nothing came yet, or the model only got as far as thinking or using a tool
const noAnswer = (m) => (m?.role === 'user' ? 'No reply yet.' : m?.role === 'tool' || (m?.role === 'assistant' && m.tool_calls?.length) ? 'Stopped before it was finished.' : m?.role !== 'assistant' || String(m.content || '').trim() || m.gen?.length || !(m.thinking || m.stopped) ? '' : m.stopped ? 'Stopped before it answered.' : 'The model stopped thinking without an answer.');

// beside the last failure: ask for the same thing again
function againBtn(m) {
  const chat = S.chat, q = [...chat.messages].reverse().find((x) => x.role === 'user');
  if (m !== chat.messages.at(-1) || S.running.has(chat.id) || !q || (q.imageRequest && !q.ask)) return null;
  return h('button', { class: 'mini', dataset: { again: '1' }, onclick: () => (q.imageRequest ? retryImage(q) : regenerate(true)) }, 'Try again');
}
async function retryImage(m) {
  const id = S.chat.id, at = S.chat.messages.indexOf(m);
  if (at >= 0 && S.chat.messages.slice(at + 1).every((x) => x.role === 'error')) S.chat.messages.length = at + 1;
  try { await api('image:generate', { chatId: id, ...m.ask, retry: m.id }); } catch (e) { toast(cleanErr(e), 'err'); }
}

// ---------- branch & star ----------
async function branchFrom(m) {
  if (!m.id || String(m.id).startsWith('tmp')) return toast('Wait for the reply to finish first.', 'err');
  try { const c = await api('chats:branch', { id: S.chat.id, msgId: m.id }); await refreshChats(); openChat(c.id); toast('Branched into a new chat.'); }
  catch (e) { toast(cleanErr(e), 'err'); }
}
async function toggleStar(m, btn) {
  if (!m.id || String(m.id).startsWith('tmp')) return;
  m.starred = !m.starred;
  await api('chat:star', { chatId: S.chat.id, msgId: m.id, starred: m.starred });
  btn.classList.toggle('on', !!m.starred);
  btn.closest('.msg')?.classList.toggle('starred', !!m.starred);
  syncControls();
}
const starBtn = (m) => h('button', { class: 'icon-btn star' + (m.starred ? ' on' : ''), title: 'Star this message', onclick: (e) => toggleStar(m, e.currentTarget) }, icon('star', 14));
const branchBtn = (m) => h('button', { class: 'icon-btn', title: 'Branch: continue from here in a new chat', onclick: () => branchFrom(m) }, icon('branch', 14));
let starIdx = -1;
function jumpStar() {
  const els = $$('.msg.starred', C.thread);
  if (!els.length) return toast('No starred messages in this chat. Hover a message and click the star.');
  starIdx = (starIdx + 1) % els.length;
  const el = els[starIdx];
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1400);
}

// ---------- thread rendering ----------
const prettyTool = (n) => n.replace(/__/g, ' › ').replace(/_/g, ' ');
function argPreview(a) {
  const s = Object.entries(a || {}).map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`).join(', ');
  return s.length > 140 ? s.slice(0, 140) + '…' : s;
}

function thinkEl(text, open, label) {
  const d = h('details', { class: 'think' }, h('summary', {}, icon('bulb', 14), document.createTextNode(label || 'Reasoning')), h('div', { class: 'tb' }, text));
  if (open) d.open = true;
  return d;
}

function toolCard(tc, res, live, active) {
  const status = res ? res.status : !active ? 'stopped' : live === tc.id ? 'running' : 'waiting'; // no result and no reply under way: it was stopped
  const pill = { done: ['ok', 'done'], error: ['err', 'error'], denied: ['warn', 'denied'], running: ['acc', 'running…'], waiting: ['', 'waiting'], stopped: ['warn', 'stopped'] }[status];
  const d = h('details', { class: 'tool' },
    h('summary', {}, icon('tool', 14), h('span', { class: 'nm' }, prettyTool(tc.name)), h('span', { class: 'ar' }, argPreview(tc.args)), h('span', { class: 'pill ' + pill[0] }, pill[1])),
    h('div', { class: 'lbl' }, 'Arguments'), h('pre', {}, JSON.stringify(tc.args || {}, null, 2)));
  if (res) d.append(h('div', { class: 'lbl' }, 'Result'), h('pre', {}, res.content || '(empty)'));
  const undoRow = res?.undo || res?.undoGroup ? (() => {
    const same = (S.chat?.messages || []).filter((m) => m.role === 'tool' && (m.undo || m.undoGroup) && m.turn && m.turn === res.turn);
    const total = same.reduce((n, m) => n + (m.undoCount || 1), 0);
    return h('div', { class: 'row', style: { gap: '8px', margin: '2px 0 6px 4px', flexWrap: 'wrap' } }, res.undo ? undoButton(res.undo) : undoGroupButton(res.undoGroup, res.undoCount), total > 1 && same[same.length - 1].id === res.id && same.length > 1 ? undoTurnButton(res.turn, total) : null);
  })() : null;
  if (res?.gen?.length) return h('div', {}, d, genImages(res.gen, null), undoRow);
  return undoRow ? h('div', {}, d, undoRow) : d;
}

// when a message was written, e.g. "Dec 14, 2026, 10:41 PM"
const msgTime = (ts) => (ts ? new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');

function renderMsg(m, i, results, isLastAsst) {
  if (m.role === 'user') {
    const shown = m._shown || (m.images || []).map((b) => 'data:image/png;base64,' + b);
    const el = h('div', { class: 'msg user' + (m.starred ? ' starred' : '') },
      shown.length ? h('div', { class: 'imgs' }, shown.map((u) => h('img', { src: u }))) : null,
      m.source ? (() => { const im = h('img', { alt: 'The picture being worked on', dataset: { sourcePic: m.source } }); api('gallery:thumb', { file: m.source }).then((u) => { if (u) im.src = u; else im.remove(); }).catch(() => im.remove()); return h('div', { class: 'imgs' }, im); })() : null,
      m.imageRequest ? h('div', { class: 'chips', style: { justifyContent: 'flex-end', marginBottom: '4px' } }, h('span', { class: 'pill acc' }, icon('image', 11), m.videoRequest ? 'video request' : 'image request')) : null,
      m.files?.length ? h('div', { class: 'chips', style: { justifyContent: 'flex-end', marginBottom: '4px' } }, msgFileChips(m.files)) : null,
      m.skills?.length ? h('div', { class: 'chips', style: { justifyContent: 'flex-end', marginBottom: '4px' } }, m.skills.map((s) => h('span', { class: 'pill acc' }, icon('sparkles', 11), s))) : null,
      m.content ? h('div', { class: 'bubble' }, m.content) : null,
      m.ts ? h('div', { class: 'stats' }, msgTime(m.ts)) : null,
      h('div', { class: 'acts' },
        h('button', { class: 'icon-btn', title: 'Copy', onclick: () => { navigator.clipboard.writeText(m.content || ''); toast('Copied'); } }, icon('copy', 14)),
        starBtn(m), branchBtn(m),
        h('button', { class: 'icon-btn', title: 'Remember this (adds it to Memory)', onclick: () => rememberModal(m.content) }, icon('bulb', 14)),
        h('button', { class: 'icon-btn', title: 'Edit and resend', onclick: () => editFrom(i) }, icon('edit', 14))));
    return el;
  }
  if (m.role === 'error') return h('div', {}, h('div', { class: 'errbox' }, m.content), h('div', { class: 'row', style: { margin: '4px 0', gap: '8px' } }, againBtn(m), h('button', { class: 'mini', dataset: { doctor: '1' }, title: 'Find out why this chat fails and repair it', onclick: () => doctorModal(S.chat.id) }, 'Check this chat')), m.ts ? h('div', { class: 'stats' }, msgTime(m.ts)) : null);
  if (m.role !== 'assistant') return null;
  const mm = modelByName(m.model);
  const el = h('div', { class: 'msg assistant' + (m.starred ? ' starred' : '') }, h('div', { class: 'who' }, icon('cpu', 12), mm ? mm.display : m.model || 'Assistant', m.auto ? h('span', { class: 'faint', dataset: { autoWhy: '1' }, style: { fontWeight: 400 }, title: 'Auto chose this model for your message' }, ' · ' + m.auto) : null));
  if (m.thinking) el.append(thinkEl(m.thinking, false, m.stats?.thinkMs ? `Thought for ${m.stats.thinkMs < 1000 ? '<1' : Math.round(m.stats.thinkMs / 1000)}s` : 'Reasoning'));
  if (m.content) el.append(h('div', { class: 'prose', html: md(m.content) }));
  if (m.gen?.length) el.append(genImages(m.gen, regenImage));
  if (m.warning) el.append(h('div', { class: 'errbox' }, m.warning));
  if (m.sources?.length) {
    el.append(h('details', { class: 'tool srcs' },
      h('summary', {}, icon('book', 14), h('span', { class: 'nm' }, `Sources (${m.sources.length})`), h('span', { class: 'ar' }, m.sources.map((s, i) => `[${i + 1}] ${s.name}`).join('  ')), h('span', { class: 'pill' }, 'from your documents')),
      m.sources.map((s, i) => h('div', {}, h('div', { class: 'lbl' }, `[${i + 1}] ${s.name} · match ${Math.round(s.score * 100)}%`), h('pre', {}, s.text)))));
  }
  const active = S.running.has(S.chat.id) && !S.chat.messages.slice(i + 1).some((x) => x.role === 'user');
  for (const tc of m.tool_calls || []) el.append(toolCard(tc, results.get(tc.id), S.live[S.chat.id]?.callId, active));
  const st = m.stats;
  const bits = [];
  if (m.ts) bits.push(msgTime(m.ts));
  if (st?.tps) bits.push(`${st.tps} tok/s`);
  if (st?.tokens) bits.push(`${st.tokens} tokens`);
  if (st?.totalMs) bits.push(`${(st.totalMs / 1000).toFixed(1)}s`);
  if (st?.loadMs > 1500) bits.push(`model load ${(st.loadMs / 1000).toFixed(1)}s`);
  if (m.stopped) bits.push('stopped');
  if (bits.length) el.append(h('div', { class: 'stats' }, bits.join(' · ')));
  if (m.content) el.append(h('div', { class: 'acts' },
    h('button', { class: 'icon-btn', title: 'Copy', onclick: () => { navigator.clipboard.writeText(m.content); toast('Copied'); } }, icon('copy', 14)),
    !S.running.has(S.chat.id) ? h('button', { class: 'icon-btn', title: 'Edit this reply', onclick: () => editReply(m) }, icon('edit', 14)) : null,
    starBtn(m), branchBtn(m),
    h('button', { class: 'icon-btn', title: 'Remember this (adds it to Memory)', onclick: () => rememberModal((window.getSelection().toString() || m.content).slice(0, 600)) }, icon('bulb', 14)),
    h('button', { class: 'icon-btn', title: 'Read aloud', onclick: () => (Speech.speakingText === m.content ? Speech.stop() : Speech.speak(m.content)) }, icon('speaker', 14)),
    isLastAsst && !S.running.has(S.chat.id) ? h('button', { class: 'icon-btn', title: 'Regenerate', onclick: regenerate }, icon('refresh', 14)) : null));
  return el;
}

function renderThread(forceBottom) {
  if (!C.thread || !S.chat) return;
  const chat = S.chat, msgs = chat.messages;
  clear(C.thread);
  const results = new Map(msgs.filter((m) => m.role === 'tool').map((m) => [m.callId, m]));
  const lastAsst = [...msgs].map((m, i) => (m.role === 'assistant' && m.content ? i : -1)).filter((i) => i >= 0).pop();
  const running = S.running.has(chat.id);
  if (!msgs.length && !running) { C.thread.append(welcome()); }
  msgs.forEach((m, i) => { const el = renderMsg(m, i, results, i === lastAsst); if (el) C.thread.append(el); });
  for (const a of S.approvals.filter((x) => x.chatId === chat.id)) C.thread.append(approvalCard(a));
  const last = msgs.at(-1);
  if (!running && last?.imageRequest) C.thread.append(h('div', { class: 'row', dataset: { unfinished: '1' }, style: { justifyContent: 'flex-end', gap: '8px', marginTop: '4px' } }, h('span', { class: 'faint' }, 'Stopped before it was finished.'), last.ask ? h('button', { class: 'mini', dataset: { retry: '1' }, onclick: () => retryImage(last) }, 'Try again') : null));
  else if (!running && noAnswer(last)) C.thread.append(h('div', { class: 'row', dataset: { unanswered: '1' }, style: { justifyContent: last.role === 'user' ? 'flex-end' : 'flex-start', gap: '8px', marginTop: '4px' } }, h('span', { class: 'faint' }, noAnswer(last)), h('button', { class: 'mini', dataset: { getReply: '1' }, onclick: () => regenerate(true) }, 'Get a reply')));
  if (running) { C.live = buildLive(); C.thread.append(C.live.el); updateLive(); } else C.live = null;
  if (forceBottom || C.stick) toBottom();
}

function welcome() {
  const n = chatModels().length;
  if (S.modelsErr) {
    return h('div', { class: 'welcome' }, h('h1', {}, "Can't reach Ollama"), h('p', {}, S.modelsErr), h('button', { class: 'btn primary', onclick: async () => { await refreshModels(); renderChat(); } }, 'Try again'), ' ', h('button', { class: 'btn', onclick: () => go('settings') }, 'Settings'));
  }
  const sug = [
    ['Explain something', 'Explain how transformers work, like I’m new to machine learning.'],
    ['Write code', 'Write a Python script that renames all files in a folder by their creation date.'],
    ['Summarize', 'Give me a plan to learn guitar in 30 days, with 20 minutes a day.'],
    ['Brainstorm', 'Brainstorm 10 names for a short-video channel about gaming highlights.'],
  ];
  return h('div', { class: 'welcome' }, h('h1', {}, 'What are we working on?'),
    h('p', {}, `${n} local model${n === 1 ? '' : 's'} ready. Pick any of them from the menu at the top — every chat remembers its own.`),
    h('div', { class: 'suggest' }, sug.map(([t, p]) => h('button', { onclick: () => { C.ta.value = p; autosize(); C.ta.focus(); } }, h('b', {}, t), h('span', {}, p)))));
}

function approvalCard(a) {
  const btn = (label, decision, cls) => h('button', { class: 'btn sm ' + (cls || ''), onclick: async () => {
    S.approvals = S.approvals.filter((x) => x.id !== a.id);
    renderThread();
    await api('tool:answer', { id: a.id, decision });
  } }, label);
  return h('div', { class: 'approval' },
    h('div', { style: { fontWeight: 600 } }, `Allow “${Asking.title(a)}”?`),
    h('div', { class: 'muted', style: { fontSize: '12.5px' } }, `${a.connector} wants to ${a.risk === 'read' ? 'read data' : 'take an action'} on your behalf.`),
    a.why ? h('div', { class: 'notice', style: { margin: '6px 0' } }, a.safe ? a.why : 'This chat\'s shell limits want you to look at this one: ' + a.why) : null,
    Asking.box(a.args),
    h('div', { class: 'row' }, btn('Allow once', 'once', 'primary'), btn('Allow for this chat', 'always'), btn('Deny', 'deny', 'danger')));
}

// live (streaming) block
function buildLive() {
  const el = h('div', { class: 'msg assistant live' });
  const who = h('div', { class: 'who' }, icon('cpu', 12), '');
  const think = h('div');
  const prose = h('div', { class: 'prose' });
  const notes = h('div', { style: { display: 'grid', gap: '6px' } });
  const typing = h('div', { class: 'typing' }, h('span', { class: 'dots' }, h('i'), h('i'), h('i')), h('span', { class: 't' }));
  const prog = h('div');
  el.append(who, notes, think, prose, prog, typing);
  return { el, prog, who, think, prose, notes, typing, tl: $('.t', typing), thinkOpen: false, lastHtml: '' };
}
let liveRaf = 0;
function scheduleLive() { if (!liveRaf) liveRaf = requestAnimationFrame(() => { liveRaf = 0; updateLive(); }); }
function updateLive() {
  const L = S.live[S.chatId], V = C.live;
  if (!L || !V) return;
  const m = modelByName(S.chat.model);
  V.who.lastChild.textContent = m ? m.display : S.chat.model || 'Auto';
  if (L.notices.length && V.notes.childElementCount !== L.notices.length) { clear(V.notes); L.notices.forEach((t) => V.notes.append(h('div', { class: 'notice' }, t))); }
  if (L.thinking) {
    if (!V.thinkEl) { V.thinkEl = thinkEl('', !L.content, 'Thinking…'); V.think.append(V.thinkEl); V.tb = $('.tb', V.thinkEl); V.tl0 = L.tTh || Date.now(); }
    V.tb.textContent = L.thinking; V.tb.scrollTop = V.tb.scrollHeight;
    if (L.content && !V.autoClosed) { V.thinkEl.open = false; V.autoClosed = true; V.thinkSecs = Math.max(1, Math.round((Date.now() - V.tl0) / 1000)); }
    $('summary', V.thinkEl).lastChild.textContent = V.autoClosed ? `Thought for ${V.thinkSecs}s` : `Thinking… ${Math.round((Date.now() - V.tl0) / 1000)}s`;
  }
  if (L.progress !== V.shownProg) { V.shownProg = L.progress; clear(V.prog); if (L.progress) V.prog.append(progressEl(L.progress)); }
  if (L.content) { V.prose.innerHTML = md(L.content); V.prose.classList.add('cursor'); } else V.prose.classList.remove('cursor');
  const secs = Math.floor((Date.now() - L.t0) / 1000);
  const waitingApproval = S.approvals.some((a) => a.chatId === S.chatId);
  V.typing.style.display = (L.content || L.progress) && !L.status && !waitingApproval ? 'none' : '';
  V.tl.textContent = waitingApproval ? 'Waiting for your approval…' : L.status ? L.status :L.callId && !L.content ? 'Running tool…' : L.thinking ? 'Thinking…' : secs >= 3 ? `Waiting for ${m ? m.display : 'the model'}${secs >= 8 ? ' (large models take a while to load)' : ''}… ${secs}s` : 'Thinking…';
  if (C.stick) toBottom();
}
setInterval(() => { if (C.live) updateLive(); }, 1000);

async function editFrom(i) {
  const m = S.chat.messages[i], id = S.chat.id;
  if (S.running.has(id)) return toast('Stop the current reply first.');
  if (i < S.chat.messages.length - 1 && !(await confirmBox('Edit this message?', 'Everything after it will be removed so you can resend an edited version.', 'Edit', false))) return;
  await api('chat:truncate', { chatId: id, index: i });
  await reloadChat(id); if (S.chatId !== id || !C.ta) return;
  S.attach = []; S.files = [];
  renderThread(true);
  C.ta.value = m.content || ''; autosize(); C.ta.focus();
}

// resume: go on after a failure or a stop, keeping the tools that already ran (the app does the same with the saved chat)
async function regenerate(resume) {
  const chat = S.chat;
  let i = chat.messages.length;
  if (resume === true) while (i > 0 && (chat.messages[i - 1].role === 'error' || (chat.messages[i - 1].role === 'assistant' && !chat.messages[i - 1].gen?.length))) i--;
  else while (i > 0 && chat.messages[i - 1].role !== 'user') i--;
  chat.messages.length = i;
  S.running.add(chat.id);
  S.live[chat.id] = { content: '', thinking: '', t0: Date.now(), notices: [] };
  C.stick = true;
  renderThread(); syncControls(); renderSidebar();
  let ok = false; try { ok = await api('chat:regenerate', { chatId: chat.id, resume: resume === true }); } catch (e) { toast(String(e.message || e), 'err'); }
  if (ok || (await api('chat:running')).includes(chat.id)) return;
  // nothing was started, e.g. the phone got the answer first: show the chat as it is
  S.running.delete(chat.id); delete S.live[chat.id];
  await reloadChat(chat.id); renderSidebar();
}

// the open chat was deleted from somewhere else, such as the phone: say so, and keep what was being typed
async function chatGone(id) {
  delete S.drafts[id];
  if (S.chatId !== id || S.deleting === id) return;
  S.chats = S.chats.filter((c) => c.id !== id);
  const typed = C.ta?.value || '', here = S.view === 'chat';
  if (!here) { S.chatId = null; return; } // opening the chats again starts with a new one
  S.chatId = null; await newChat(); if (typed.trim() && C.ta) { C.ta.value = typed; autosize(); }
  toast('This chat was deleted from another device. It is in Recently deleted, at the bottom of your chats.');
}
async function deleteChat(id) {
  if (!(await confirmBox('Delete this chat?', 'It moves to Recently deleted, at the bottom of your chats. You can put it back for 30 days. After that it is removed for good.'))) return;
  S.deleting = id; try { await api('chats:delete', { id }); } finally { S.deleting = null; }
  delete S.drafts[id];
  await refreshChats();
  if (S.chatId === id) { S.chatId = null; S.chat = null; await newChat(); } else renderSidebar();
}

// ---------- events from the main process ----------
function onChatEvent(e) {
  const id = e.chatId;
  const viewing = S.view === 'chat' && S.chatId === id && S.chat;
  const L = () => (S.live[id] ||= { content: '', thinking: '', t0: Date.now(), notices: [] });
  switch (e.type) {
    case 'start': S.running.add(id); S.live[id] = { content: '', thinking: '', t0: Date.now(), notices: [] }; renderSidebar(); break;
    case 'auto': if (viewing) { S.chat.model = e.model; syncControls(); scheduleLive(); } return;
    case 'delta': { const l = L(); if (e.content) l.content += e.content; if (e.thinking) l.thinking += e.thinking; if (viewing) scheduleLive(); return; }
    case 'sources': L().notices.push(`Using ${e.sources.length} passage(s) from your documents: ` + [...new Set(e.sources.map((s) => s.name))].join(', ')); if (viewing) scheduleLive(); return;
    case 'progress': L().progress = { pct: e.pct, eta: e.eta, stage: e.stage }; if (viewing) scheduleLive(); return; // the window may have opened after it began
    case 'notice': L().notices.push(e.text); if (viewing) scheduleLive(); return;
    case 'status': if (S.live[id]) { S.live[id].status = e.text; if (viewing) scheduleLive(); } return;
    case 'toolRunning': L().callId = e.callId; if (viewing) renderThread(); return;
    case 'assistant': case 'tool':
      if (viewing && !S.chat.messages.some((m) => m.id === e.message.id)) S.chat.messages.push(e.message);
      if (S.live[id]?.progress && S.view === 'gallery') GalleryState.fresh?.();
      if (S.live[id]) { const l = S.live[id]; S.live[id] = { content: '', thinking: '', t0: Date.now(), notices: l.notices, callId: null }; }
      if (viewing) renderThread();
      return;
    case 'stopped': case 'done':
      if (S.live[id]?.progress) setTimeout(refreshGpuChip, 600); // the label under the chats follows at once
      S.running.delete(id); delete S.live[id];
      S.approvals = S.approvals.filter((a) => a.chatId !== id);
      refreshChats();
      if (viewing) api('chats:get', { id }).then((c) => { if (c && S.chatId === id) { S.chat = c; renderThread(); syncControls(); if (S.settings.autoRead && e.type === 'done') { const la = [...c.messages].reverse().find((m) => m.role === 'assistant' && m.content); if (la) Speech.speak(la.content); } } });
      return;
    case 'error': if (viewing && !C.stick) toast(e.message.slice(0, 180), 'err'); return; // it shows at the end of the chat; say it here only to someone reading further up
  }
  if (viewing) { renderThread(); syncControls(); }
}

function onToolRequest(r) {
  S.approvals.push(r); renderNav();
  if (S.view === 'chat' && S.chatId === r.chatId) { renderThread(); }
  else toast(`A chat is waiting for your approval: ${Asking.title(r)}`);
}

// ---------- find in chat (Ctrl+F) ----------
function openFind() {
  if (S.view !== 'chat' || !C.scroller) return;
  let bar = $('#findbar');
  if (bar) { $('input', bar).focus(); $('input', bar).select(); return; }
  const inp = h('input', { placeholder: 'Find in this chat', style: { width: '220px' } });
  const go = (back) => { if (inp.value) { const ok = window.find(inp.value, false, back, true); cnt.textContent = ok ? '' : 'No matches'; } };
  const cnt = h('span', { class: 'faint', style: { fontSize: '12px', minWidth: '62px' } });
  const close = () => { bar.remove(); window.getSelection().removeAllRanges(); C.ta && C.ta.focus(); };
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(e.shiftKey); } else if (e.key === 'Escape') close(); });
  bar = h('div', { id: 'findbar', class: 'findbar' }, inp, cnt,
    h('button', { class: 'icon-btn', title: 'Previous (Shift+Enter)', onclick: () => go(true) }, icon('down', 14)),
    h('button', { class: 'icon-btn', title: 'Next (Enter)', onclick: () => go(false) }, icon('down', 14)),
    h('button', { class: 'icon-btn', title: 'Close (Esc)', onclick: close }, icon('x', 14)));
  bar.children[2].firstChild.style.transform = 'rotate(180deg)';
  $('#main').append(bar);
  inp.focus();
}
