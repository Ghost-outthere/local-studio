/* Chat view: model picker, thread, composer, streaming, tool approvals. */
'use strict';

const S = {
  models: [], modelsErr: null, chats: [], settings: {}, connectors: [], skills: [], library: [], libProg: {},
  view: 'chat', chatId: null, chat: null,
  running: new Set(), live: {}, drafts: {}, approvals: [], attach: [], files: [], search: '', pulls: {},
};
let C = {}; // refs to the current chat view's elements

const modelByName = (n) => S.models.find((m) => m.name === n) || S.models.find((m) => m.name === n + ':latest');
const chatModels = () => S.models.filter((m) => m.chat);

function pickDefaultModel() {
  const ok = (n) => { const m = modelByName(n); return m && m.chat ? m.name : null; };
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
const ctxCap = (m) => (m && m.provider ? m.ctx : m ? Math.min(S.settings.numCtx || 8192, m.ctx || 1e9) : 0);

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

function openModelPicker(anchor, { current, onPick }) {
  const input = h('input', { placeholder: `Search ${chatModels().length} models… (try "vision" or "tools")`, autocomplete: 'off', spellcheck: false });
  const list = h('div', { class: 'picker-list' });
  const pop = popover(anchor, [h('div', { class: 'picker-search' }, input), list], { width: 460, cls: 'picker' });
  let rows = [], sel = 0, showEmb = false;
  const pick = (m) => { closePopover(); onPick(m); };
  const render = () => {
    const q = input.value.trim().toLowerCase();
    const terms = q.split(/\s+/).filter(Boolean);
    const match = (m) => terms.every((t) => (m.display + ' ' + m.family + ' ' + m.params + ' ' + m.quant + ' ' + m.caps.join(' ')).toLowerCase().includes(t));
    clear(list);
    rows = [];
    const row = (m) => {
      const b = h('button', { class: 'pick' + (m.name === current ? ' cur' : ''), disabled: !m.chat, onclick: () => m.chat && pick(m) },
        h('div', { class: 'main' }, h('div', { class: 'nm' }, m.display), h('div', { class: 'sub' }, modelSub(m))),
        h('div', { class: 'tags' }, badges(m)), h('div', { class: 'sz' }, m.sizeLabel || (m.cloud ? 'cloud' : fmtSize(m.sizeGB))));
      if (m.chat) rows.push({ el: b, m });
      return b;
    };
    const chats = chatModels().filter(match).sort((a, b) => a.display.localeCompare(b.display));
    if (!q) {
      const rec = (S.settings.recentModels || []).map(modelByName).filter((m) => m && m.chat);
      if (rec.length) { list.append(h('div', { class: 'picker-group' }, 'Recent'), ...rec.slice(0, 4).map(row)); }
    }
    list.append(h('div', { class: 'picker-group' }, q ? `${chats.length} matching` : `All chat models (${chats.length})`), ...chats.map(row));
    const emb = S.models.filter((m) => !m.chat && match(m));
    if (emb.length) {
      list.append(h('div', { class: 'picker-group click', onclick: () => { showEmb = !showEmb; render(); } }, icon(showEmb ? 'down' : 'right', 12), `Embedding models (${emb.length}) — not for chat`));
      if (showEmb || q) list.append(...emb.map(row));
    }
    if (!chats.length && !emb.length) list.append(h('div', { class: 'muted', style: { padding: '18px', textAlign: 'center' } }, S.models.length ? 'No models match.' : 'No models found. Is Ollama running?'));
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
async function openChat(id) {
  if (C.ta && S.chatId) S.drafts[S.chatId] = C.ta.value;
  S.view = 'chat';
  S.chatId = id;
  S.chat = await api('chats:get', { id });
  if (!S.chat) { S.chatId = null; return newChat(); }
  S.attach = []; S.files = [];
  renderChat();
  renderSidebar();
  renderNav();
}

async function newChat() {
  const reuse = S.chats.find((c) => c.count === 0 && !c.scheduleId);
  if (reuse) return openChat(reuse.id);
  const c = await api('chats:create', { model: pickDefaultModel() });
  await refreshChats();
  return openChat(c.id);
}

function renderChat() {
  if (Voice.rec) Voice.cancel();
  Speech.stop();
  const main = clear($('#main'));
  const chat = S.chat;
  C = {};
  C.title = h('input', { class: 'title-edit', value: chat.title, title: 'Rename chat', spellcheck: false });
  C.title.addEventListener('change', async () => { const t = C.title.value.trim() || 'New chat'; chat.title = t; await api('chats:update', { id: chat.id, patch: { title: t } }); refreshChats(); });
  C.title.addEventListener('keydown', (e) => { if (e.key === 'Enter') C.title.blur(); });
  C.modelBtn = modelButton(chat.model, () => openModelPicker(C.modelBtn, { current: chat.model, onPick: setModel }));
  C.toolsBtn = h('button', { class: 'tool-chip', onclick: () => toolsPopover(C.toolsBtn) });
  C.docsBtn = h('button', { class: 'tool-chip', onclick: () => docsPopover(C.docsBtn) });
  C.starNav = h('button', { class: 'tool-chip', title: 'Jump through starred messages', onclick: jumpStar });
  C.sysBtn = h('button', { class: 'icon-btn', title: 'System prompt for this chat', onclick: editSystem }, icon('edit'));
  const more = h('button', { class: 'icon-btn', title: 'More' }, icon('dots'));
  more.onclick = () => menu(more, [
    { label: chat.pinned ? 'Unpin' : 'Pin chat', icon: 'pin', onclick: async () => { chat.pinned = !chat.pinned; await api('chats:update', { id: chat.id, patch: { pinned: chat.pinned } }); refreshChats(); } },
    { label: 'Export as Markdown', icon: 'download', onclick: () => api('chats:export', { id: chat.id }).then((ok) => ok && toast('Exported')) },
    '-',
    { label: 'Delete chat', icon: 'trash', danger: true, onclick: () => deleteChat(chat.id) },
  ]);
  main.append(h('div', { class: 'head' }, C.title, C.modelBtn, h('div', { class: 'spacer' }), C.starNav, C.docsBtn, C.toolsBtn, C.sysBtn, more));

  C.thread = h('div', { class: 'thread' });
  C.scroller = h('div', { class: 'scroller' }, C.thread);
  C.stick = true;
  C.scroller.addEventListener('scroll', () => { C.stick = C.scroller.scrollTop + C.scroller.clientHeight >= C.scroller.scrollHeight - 90; });

  C.ta = h('textarea', { rows: 1, placeholder: 'Message your local model…   (Enter to send, Shift+Enter for a new line, / for commands, + to add files)', spellcheck: true });
  C.ta.addEventListener('input', () => { autosize(); slashCheck(); });
  C.ta.addEventListener('keydown', onComposerKey);
  C.ta.addEventListener('paste', (e) => { for (const it of e.clipboardData?.items || []) if (it.type.startsWith('image/')) { addImage(it.getAsFile()); e.preventDefault(); } });
  C.ta.value = S.drafts[chat.id] || '';
  C.att = h('div', { class: 'attachments' });
  C.attachBtn = h('button', { class: 'icon-btn', title: 'Add files, folders, photos, commands or plugins', onclick: openAddMenu }, icon('plus', 18));
  C.micBtn = h('button', { class: 'icon-btn', title: 'Dictate with your microphone', onclick: toggleMic }, icon('mic', 18));
  C.micStatus = h('span', { class: 'mic-status' });
  C.thinkBtn = h('button', { class: 'tool-chip', onclick: toggleThink });
  C.send = h('button', { class: 'send', onclick: onSendClick, title: 'Send' }, icon('send', 18));
  C.info = h('span', { class: 'faint', style: { fontSize: '12px' } });
  const composerBox = h('div', { class: 'composer' }, C.att, C.ta, h('div', { class: 'bar2' }, C.attachBtn, C.micBtn, C.thinkBtn, C.micStatus, h('div', { class: 'spacer' }), C.info, C.send));
  main.append(C.scroller, h('div', { class: 'composer-wrap' }, h('div', { class: 'composer-in' },
    composerBox,
    h('div', { class: 'foot-hint' }, 'Runs locally on your PC through Ollama. Replies can be wrong — check anything important.'))));

  renderThread(true);
  renderAttachments();
  syncControls();
  autosize();
  C.ta.focus();
}

function autosize() { C.ta.style.height = 'auto'; C.ta.style.height = Math.min(C.ta.scrollHeight, 240) + 'px'; }

function syncControls() {
  if (!C.send) return;
  const chat = S.chat, m = modelByName(chat.model);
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
  C.toolsBtn.title = supports ? 'Choose which connectors this chat can use' : `${m.display} can't call tools, so connectors are unavailable. Pick a model with the wrench badge.`;
  const attached = (chat.library || []).filter((id) => S.library.some((l) => l.id === id)).length;
  const stars = chat.messages.filter((x) => x.starred).length;
  clear(C.starNav).append(icon('star', 13), String(stars));
  C.starNav.style.display = stars ? '' : 'none';
  clear(C.docsBtn).append(icon('book', 14), attached ? `Docs · ${attached}` : 'Docs');
  C.docsBtn.classList.toggle('on', attached > 0);
  C.docsBtn.title = 'Attach document libraries so the model can answer from your files';
  // thinking chip
  C.thinkBtn.style.display = m && m.thinking ? '' : 'none';
  const th = chat.think ?? S.settings.think;
  clear(C.thinkBtn).append(icon('bulb', 14), th ? 'Thinking on' : 'Thinking off');
  C.thinkBtn.classList.toggle('on', !!th);
    C.info.textContent = m && m.cloud ? '' : m ? `${m.display} · ${m.sizeLabel || fmtSize(m.sizeGB)}` : '';
  const used = ctxUsed(chat), cap = ctxCap(m);
  if (cap && used > 200) {
    const pct = used / cap;
    C.info.append(' · ', h('span', { title: `About ${used.toLocaleString()} of ${cap.toLocaleString()} tokens of context used. When it's full, older messages are summarised.`, style: { color: pct > 0.85 ? 'var(--danger)' : pct > 0.6 ? 'var(--warn, #c98a00)' : '' } }, `${used >= 1000 ? (used / 1000).toFixed(1) + 'k' : used} / ${cap >= 1000 ? Math.round(cap / 1000) + 'k' : cap} ctx`));
  }
  clear(C.modelBtn).append(...modelButton(chat.model, () => {}).childNodes);
}

async function setModel(m) {
  S.chat.model = m.name;
  await api('chats:update', { id: S.chat.id, patch: { model: m.name } });
  const r = (S.settings.recentModels || []).filter((x) => x !== m.name);
  S.settings.recentModels = [m.name, ...r].slice(0, 8);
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
  const m = modelByName(S.chat.model);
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

// ---------- add menu (+) ----------
function openAddMenu() {
  const item = (ic, label, sub, fn, extra) => h('button', { class: 'pick', onclick: () => { closePopover(); fn(); } },
    h('div', { style: { width: '22px', display: 'flex', justifyContent: 'center', color: 'var(--muted)' } }, icon(ic, 17)),
    h('div', { class: 'main' }, h('div', { class: 'nm' }, label), sub ? h('div', { class: 'sub' }, sub) : null), extra || null);
  const m = modelByName(S.chat.model);
  const list = h('div', { class: 'picker-list', style: { width: '300px' } },
    item('file', 'Add files', 'Text, code, PDF, Word…', () => pickFiles('files')),
    item('folder', 'Add folder', 'Reads the text files inside', () => pickFiles('folder')),
    item('image', 'Add photos', m && !m.vision ? `${m.display} can’t see images` : 'Images for vision models', pickImages),
    h('div', { style: { height: '1px', background: 'var(--border)', margin: '4px 0' } }),
    item('image', 'Generate an image', 'Draw with ComfyUI (type /image and a description)', () => { C.ta.value = '/image '; autosize(); C.ta.focus(); }),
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
  S.files.push(...good.map(({ name, text, chars, truncated }) => ({ name, text, chars, truncated })));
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
  try { takeFiles(await api('files:read', { paths }), false); }
  catch (err) { toast(String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'err'); }
}

// ---------- images ----------
function pickImages() {
  const i = h('input', { type: 'file', accept: 'image/*', multiple: true });
  i.onchange = () => [...i.files].forEach(addImage);
  i.click();
}
function addImage(file) {
  if (!file) return;
  if (file.size > 12 * 1024 * 1024) return toast('Image is larger than 12 MB.', 'err');
  const m = modelByName(S.chat.model);
  if (m && !m.vision) toast(`${m.display} can't see images. Pick a model with the eye badge.`, 'err');
  const r = new FileReader();
  r.onload = () => { S.attach.push({ url: r.result, b64: String(r.result).split(',')[1] }); renderAttachments(); };
  r.readAsDataURL(file);
}
function renderAttachments() {
  if (!C.att) return;
  clear(C.att);
  S.attach.forEach((a, i) => C.att.append(h('div', { class: 'att' }, h('img', { src: a.url }), h('button', { onclick: () => { S.attach.splice(i, 1); renderAttachments(); }, title: 'Remove' }, '×'))));
  S.files.forEach((f, i) => C.att.append(h('div', { class: 'att filechip', title: f.name + (f.truncated ? ' (truncated to fit)' : '') }, icon('file', 14),
    h('span', { class: 'fn' }, f.name), h('span', { class: 'faint' }, f.truncated ? 'truncated' : Math.max(1, Math.round(f.chars / 1000)) + 'k chars'),
    h('button', { onclick: () => { S.files.splice(i, 1); renderAttachments(); }, title: 'Remove' }, '×'))));
  C.att.style.display = S.attach.length || S.files.length ? 'flex' : 'none';
  if (S.chat && C.info) syncControls();
}

// ---------- slash skills ----------
async function slashCheck() {
  const m = C.ta.value.match(/^\/(\S*)$/);
  if (!m) { if (openPop?.el.classList.contains('slashpop')) closePopover(); return; }
  if (!S.skills.length) S.skills = await api('skills:list');
  const q = m[1].toLowerCase();
  const found = [{ name: 'image', description: 'Draw a picture with ComfyUI — /image a red fox in snow', enabled: true }, ...S.skills].filter((s) => s.enabled && s.name.toLowerCase().includes(q)).slice(0, 30);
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
  if (!chat.model) { toast('Choose a model first.', 'err'); return openModelPicker(C.modelBtn, { current: '', onPick: setModel }); }
  if (!modelByName(chat.model) && S.models.length) { toast(chat.model.startsWith('colibri::') ? `Colibri isn't running (or doesn't serve "${chat.model.slice(9)}"). Start it from the Models screen, or choose another model.` : `"${chat.model}" isn't installed. Choose another model.`, 'err'); return openModelPicker(C.modelBtn, { current: '', onPick: setModel }); }
  // /image <prompt>: draw with ComfyUI instead of asking the language model
  const im = text.match(/^\/image\s+([\s\S]+)$/i);
  if (im) {
    C.ta.value = ''; S.drafts[chat.id] = ''; autosize(); closePopover();
    chat.messages.push({ id: 'tmp' + Date.now(), role: 'user', content: im[1].trim(), imageRequest: true, ts: Date.now() });
    S.running.add(chat.id); S.live[chat.id] = { content: '', thinking: '', t0: Date.now(), notices: [] }; C.stick = true;
    renderThread(); syncControls(); renderSidebar();
    try { await api('image:generate', { chatId: chat.id, prompt: im[1] }); }
    catch (e) { toast(cleanErr(e), 'err'); S.running.delete(chat.id); delete S.live[chat.id]; S.chat = await api('chats:get', { id: chat.id }); renderThread(); syncControls(); renderSidebar(); }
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
  try { await api('chat:send', { chatId: chat.id, text, images, files, model: chat.model, skills }); }
  catch (e) {
    toast(String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'err');
    S.running.delete(chat.id); delete S.live[chat.id];
    S.chat = await api('chats:get', { id: chat.id }); renderThread(); syncControls(); renderSidebar();
  }
}

// ---------- generated images ----------
const imgCache = {};
function genImages(list, regen) {
  return h('div', { class: 'genimgs' }, (list || []).map((g) => {
    const img = h('img', { class: 'genimg', alt: g.prompt, title: g.prompt });
    const load = async () => { imgCache[g.file] ||= await api('image:get', { file: g.file }); img.src = imgCache[g.file]; };
    load();
    return h('div', { class: 'gen' }, img,
      h('div', { class: 'cap' }, h('span', { class: 'faint' }, `${g.width}×${g.height} · ${g.checkpoint.replace(/\.(safetensors|ckpt)$/i, '')} · seed ${g.seed} · ${Math.round(g.ms / 1000)}s`),
        h('span', { class: 'spacer' }),
        h('button', { class: 'mini', onclick: async () => { const f = await api('image:save', { file: g.file }); if (f) toast('Saved ' + f); } }, 'Save'),
        regen ? h('button', { class: 'mini', disabled: S.running.has(S.chat.id), title: 'Make another with a new random seed', onclick: () => regen(g) }, 'Another') : null));
  }));
}
const regenImage = async (g) => {
  try { S.chat.messages.push({ id: 'tmp' + Date.now(), role: 'user', content: g.prompt, imageRequest: true, ts: Date.now() }); S.running.add(S.chat.id); S.live[S.chat.id] = { content: '', thinking: '', t0: Date.now(), notices: [] }; renderThread(); syncControls();
    await api('image:generate', { chatId: S.chat.id, prompt: g.prompt, negative: g.negative, width: g.width, height: g.height }); }
  catch (e) { toast(cleanErr(e), 'err'); S.running.delete(S.chat.id); delete S.live[S.chat.id]; S.chat = await api('chats:get', { id: S.chat.id }); renderThread(); syncControls(); }
};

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
  const d = h('details', { class: 'think' }, h('summary', {}, icon('bulb', 14), label || 'Reasoning'), h('div', { class: 'tb' }, text));
  if (open) d.open = true;
  return d;
}

function toolCard(tc, res, live) {
  const status = res ? res.status : live === tc.id ? 'running' : 'waiting';
  const pill = { done: ['ok', 'done'], error: ['err', 'error'], denied: ['warn', 'denied'], running: ['acc', 'running…'], waiting: ['', 'waiting'] }[status];
  const d = h('details', { class: 'tool' },
    h('summary', {}, icon('tool', 14), h('span', { class: 'nm' }, prettyTool(tc.name)), h('span', { class: 'ar' }, argPreview(tc.args)), h('span', { class: 'pill ' + pill[0] }, pill[1])),
    h('div', { class: 'lbl' }, 'Arguments'), h('pre', {}, JSON.stringify(tc.args || {}, null, 2)));
  if (res) d.append(h('div', { class: 'lbl' }, 'Result'), h('pre', {}, res.content || '(empty)'));
  if (res?.gen?.length) return h('div', {}, d, genImages(res.gen, null));
  return d;
}

function renderMsg(m, i, results, isLastAsst) {
  if (m.role === 'user') {
    const shown = m._shown || (m.images || []).map((b) => 'data:image/png;base64,' + b);
    const el = h('div', { class: 'msg user' + (m.starred ? ' starred' : '') },
      shown.length ? h('div', { class: 'imgs' }, shown.map((u) => h('img', { src: u }))) : null,
      m.imageRequest ? h('div', { class: 'chips', style: { justifyContent: 'flex-end', marginBottom: '4px' } }, h('span', { class: 'pill acc' }, icon('image', 11), 'image request')) : null,
      m.files?.length ? h('div', { class: 'chips', style: { justifyContent: 'flex-end', marginBottom: '4px' } }, m.files.map((f) => h('span', { class: 'pill', title: f.name }, icon('file', 11), f.name))) : null,
      m.skills?.length ? h('div', { class: 'chips', style: { justifyContent: 'flex-end', marginBottom: '4px' } }, m.skills.map((s) => h('span', { class: 'pill acc' }, icon('sparkles', 11), s))) : null,
      m.content ? h('div', { class: 'bubble' }, m.content) : null,
      h('div', { class: 'acts' },
        h('button', { class: 'icon-btn', title: 'Copy', onclick: () => { navigator.clipboard.writeText(m.content || ''); toast('Copied'); } }, icon('copy', 14)),
        starBtn(m), branchBtn(m),
        h('button', { class: 'icon-btn', title: 'Remember this (adds it to Memory)', onclick: () => rememberModal(m.content) }, icon('bulb', 14)),
        h('button', { class: 'icon-btn', title: 'Edit and resend', onclick: () => editFrom(i) }, icon('edit', 14))));
    return el;
  }
  if (m.role === 'error') return h('div', { class: 'errbox' }, m.content);
  if (m.role !== 'assistant') return null;
  const mm = modelByName(m.model);
  const el = h('div', { class: 'msg assistant' + (m.starred ? ' starred' : '') }, h('div', { class: 'who' }, icon('cpu', 12), mm ? mm.display : m.model || 'Assistant'));
  if (m.thinking) el.append(thinkEl(m.thinking, false));
  if (m.content) el.append(h('div', { class: 'prose', html: md(m.content) }));
  if (m.gen?.length) el.append(genImages(m.gen, regenImage));
  if (m.sources?.length) {
    el.append(h('details', { class: 'tool srcs' },
      h('summary', {}, icon('book', 14), h('span', { class: 'nm' }, `Sources (${m.sources.length})`), h('span', { class: 'ar' }, m.sources.map((s, i) => `[${i + 1}] ${s.name}`).join('  ')), h('span', { class: 'pill' }, 'from your documents')),
      m.sources.map((s, i) => h('div', {}, h('div', { class: 'lbl' }, `[${i + 1}] ${s.name} · match ${Math.round(s.score * 100)}%`), h('pre', {}, s.text)))));
  }
  for (const tc of m.tool_calls || []) el.append(toolCard(tc, results.get(tc.id), S.live[S.chat.id]?.callId));
  const st = m.stats;
  const bits = [];
  if (st?.tps) bits.push(`${st.tps} tok/s`);
  if (st?.tokens) bits.push(`${st.tokens} tokens`);
  if (st?.totalMs) bits.push(`${(st.totalMs / 1000).toFixed(1)}s`);
  if (st?.loadMs > 1500) bits.push(`model load ${(st.loadMs / 1000).toFixed(1)}s`);
  if (m.stopped) bits.push('stopped');
  if (bits.length) el.append(h('div', { class: 'stats' }, bits.join(' · ')));
  if (m.content) el.append(h('div', { class: 'acts' },
    h('button', { class: 'icon-btn', title: 'Copy', onclick: () => { navigator.clipboard.writeText(m.content); toast('Copied'); } }, icon('copy', 14)),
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
  if (running) { C.live = buildLive(); C.thread.append(C.live.el); updateLive(); } else C.live = null;
  if (forceBottom || C.stick) C.scroller.scrollTop = C.scroller.scrollHeight;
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
    h('div', { style: { fontWeight: 600 } }, `Allow “${prettyTool(a.name)}”?`),
    h('div', { class: 'muted', style: { fontSize: '12.5px' } }, `${a.connector} wants to ${a.risk === 'read' ? 'read data' : 'take an action'} on your behalf.`),
    h('pre', {}, JSON.stringify(a.args || {}, null, 2)),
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
  el.append(who, notes, think, prose, typing);
  return { el, who, think, prose, notes, typing, tl: $('.t', typing), thinkOpen: false, lastHtml: '' };
}
let liveRaf = 0;
function scheduleLive() { if (!liveRaf) liveRaf = requestAnimationFrame(() => { liveRaf = 0; updateLive(); }); }
function updateLive() {
  const L = S.live[S.chatId], V = C.live;
  if (!L || !V) return;
  const m = modelByName(S.chat.model);
  V.who.lastChild.textContent = m ? m.display : S.chat.model;
  if (L.notices.length && V.notes.childElementCount !== L.notices.length) { clear(V.notes); L.notices.forEach((t) => V.notes.append(h('div', { class: 'notice' }, t))); }
  if (L.thinking) {
    if (!V.thinkEl) { V.thinkEl = thinkEl('', !L.content, 'Thinking…'); V.think.append(V.thinkEl); V.tb = $('.tb', V.thinkEl); }
    V.tb.textContent = L.thinking; V.tb.scrollTop = V.tb.scrollHeight;
    if (L.content && V.thinkEl.open && !V.autoClosed) { V.thinkEl.open = false; V.autoClosed = true; }
  }
  if (L.content) { V.prose.innerHTML = md(L.content); V.prose.classList.add('cursor'); } else V.prose.classList.remove('cursor');
  const secs = Math.floor((Date.now() - L.t0) / 1000);
  const waitingApproval = S.approvals.some((a) => a.chatId === S.chatId);
  V.typing.style.display = L.content ? 'none' : '';
  V.tl.textContent = waitingApproval ? 'Waiting for your approval…' : L.callId && !L.content ? 'Running tool…' : L.thinking ? 'Thinking…' : secs >= 3 ? `Waiting for ${m ? m.display : 'the model'}${secs >= 8 ? ' (large models take a while to load)' : ''}… ${secs}s` : 'Thinking…';
  if (C.stick) C.scroller.scrollTop = C.scroller.scrollHeight;
}
setInterval(() => { if (C.live) updateLive(); }, 1000);

async function editFrom(i) {
  const m = S.chat.messages[i];
  if (S.running.has(S.chat.id)) return toast('Stop the current reply first.');
  if (i < S.chat.messages.length - 1 && !(await confirmBox('Edit this message?', 'Everything after it will be removed so you can resend an edited version.', 'Edit', false))) return;
  await api('chat:truncate', { chatId: S.chat.id, index: i });
  S.chat = await api('chats:get', { id: S.chat.id });
  S.attach = []; S.files = [];
  renderThread(true);
  C.ta.value = m.content || ''; autosize(); C.ta.focus();
}

async function regenerate() {
  const chat = S.chat;
  let i = chat.messages.length;
  while (i > 0 && chat.messages[i - 1].role !== 'user') i--;
  chat.messages.length = i;
  S.running.add(chat.id);
  S.live[chat.id] = { content: '', thinking: '', t0: Date.now(), notices: [] };
  C.stick = true;
  renderThread(); syncControls(); renderSidebar();
  try { await api('chat:regenerate', { chatId: chat.id }); } catch (e) { toast(String(e.message || e), 'err'); }
}

async function deleteChat(id) {
  if (!(await confirmBox('Delete this chat?', 'The conversation will be permanently removed from this PC.'))) return;
  await api('chats:delete', { id });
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
    case 'delta': { const l = L(); if (e.content) l.content += e.content; if (e.thinking) l.thinking += e.thinking; if (viewing) scheduleLive(); return; }
    case 'sources': L().notices.push(`Using ${e.sources.length} passage(s) from your documents: ` + [...new Set(e.sources.map((s) => s.name))].join(', ')); if (viewing) scheduleLive(); return;
    case 'notice': L().notices.push(e.text); if (viewing) scheduleLive(); return;
    case 'toolRunning': L().callId = e.callId; if (viewing) renderThread(); return;
    case 'assistant': case 'tool':
      if (viewing && !S.chat.messages.some((m) => m.id === e.message.id)) S.chat.messages.push(e.message);
      if (S.live[id]) { const l = S.live[id]; S.live[id] = { content: '', thinking: '', t0: Date.now(), notices: l.notices, callId: null }; }
      if (viewing) renderThread();
      return;
    case 'stopped': case 'done':
      S.running.delete(id); delete S.live[id];
      S.approvals = S.approvals.filter((a) => a.chatId !== id);
      refreshChats();
      if (viewing) api('chats:get', { id }).then((c) => { if (S.chatId === id) { S.chat = c; renderThread(); syncControls(); if (S.settings.autoRead && e.type === 'done') { const la = [...c.messages].reverse().find((m) => m.role === 'assistant' && m.content); if (la) Speech.speak(la.content); } } });
      return;
    case 'error': if (viewing) toast(e.message.slice(0, 180), 'err'); return;
  }
  if (viewing) { renderThread(); syncControls(); }
}

function onToolRequest(r) {
  S.approvals.push(r);
  if (S.view === 'chat' && S.chatId === r.chatId) { renderThread(); }
  else toast(`A chat is waiting for your approval: ${prettyTool(r.name)}`);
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
