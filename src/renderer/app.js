/* App shell: boot, sidebar, navigation, global events. */
'use strict';

function applyTheme() {
  const t = S.settings.theme;
  const dark = t === 'system' ? matchMedia('(prefers-color-scheme: dark)').matches : t !== 'light';
  document.body.dataset.theme = dark ? 'dark' : 'light';
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);

async function refreshModels() {
  const r = await api('models:list');
  S.models = r.models; S.modelsErr = r.error;
  if (S.view === 'chat' && C.modelBtn && S.chat) syncControls();
  renderNav();
}
let chatsBusy = false;
async function refreshChats() {
  if (chatsBusy) return;
  chatsBusy = true;
  try { S.chats = await api('chats:list'); } finally { chatsBusy = false; }
  renderSidebar();
}
async function refreshScheduleCount() {
  try { S.activeSchedules = (await api('schedules:list')).filter((s) => s.enabled).length; } catch { S.activeSchedules = 0; }
  renderNav();
}

// ---------- sidebar ----------
function bucket(ts) {
  const d = new Date(ts), n = new Date();
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = (day(n) - day(d)) / 86400000;
  return diff < 1 ? 'Today' : diff < 2 ? 'Yesterday' : diff < 8 ? 'Previous 7 days' : 'Older';
}

function renderSidebar() {
  const list = clear($('#chatList'));
  const q = S.search.trim().toLowerCase();
  const chats = S.chats.filter((c) => !q || c.title.toLowerCase().includes(q) || c.preview.toLowerCase().includes(q));
  const hits = q.length >= 2 ? (S.hits || []).filter((x) => !chats.some((c) => c.id === x.id)) : [];
  if (!chats.length && !hits.length) { list.append(h('div', { class: 'faint', style: { padding: '14px 10px', fontSize: '13px' } }, q ? 'No chats match.' : 'No chats yet.')); return; }
  if (hits.length) {
    list.append(h('div', { class: 'group-label' }, 'Found inside messages'));
    for (const x of hits) list.append(h('div', { class: 'chat-item', onclick: () => openFromSearch(x.id, S.search.trim()), title: x.title },
      h('div', { class: 'body' }, h('div', { class: 't' }, x.title), h('div', { class: 's' }, x.snippet))));
    if (!chats.length) return;
  }
  const groups = new Map();
  for (const c of chats) {
    const g = c.pinned ? 'Pinned' : bucket(c.updated);
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(c);
  }
  const order = ['Pinned', 'Today', 'Yesterday', 'Previous 7 days', 'Older'];
  for (const g of order) {
    if (!groups.has(g)) continue;
    list.append(h('div', { class: 'group-label' }, g));
    for (const c of groups.get(g)) {
      const m = modelByName(c.model);
      const item = h('div', { class: 'chat-item' + (S.view === 'chat' && c.id === S.chatId ? ' active' : ''), onclick: () => openChat(c.id), title: c.title },
        c.scheduleId ? icon('clock', 14) : null,
        h('div', { class: 'body' }, h('div', { class: 't' }, c.title), h('div', { class: 's' }, m ? m.display : c.model || 'no model')),
        S.running.has(c.id) ? h('span', { class: 'badge-run', title: 'Generating…' }) : null,
        h('div', { class: 'acts' },
          h('button', { class: 'icon-btn', title: c.pinned ? 'Unpin' : 'Pin', onclick: async (e) => { e.stopPropagation(); await api('chats:update', { id: c.id, patch: { pinned: !c.pinned } }); refreshChats(); } }, icon('pin', 14)),
          h('button', { class: 'icon-btn danger', title: 'Delete', onclick: (e) => { e.stopPropagation(); deleteChat(c.id); } }, icon('trash', 14))));
      list.append(item);
    }
  }
}

const NAV = [
  ['compare', 'branch', 'Compare', () => ''],
  ['notes', 'bulb', 'Memory', () => ''],
  ['schedules', 'clock', 'Schedules', () => S.activeSchedules || ''],
  ['library', 'book', 'Library', () => S.library.length || ''],
  ['connectors', 'plug', 'Connectors', () => S.connectors.filter((c) => c.enabled).length || ''],
  ['skills', 'sparkles', 'Skills', () => S.skills.filter?.((s) => s.enabled).length || ''],
  ['plugins', 'box', 'Plugins', () => ''],
  ['models', 'cpu', 'Models', () => chatModels().length || ''],
  ['settings', 'gear', 'Settings', () => ''],
];
function renderNav() {
  const nav = clear($('#nav'));
  for (const [id, ic, label, count] of NAV) {
    const n = count();
    nav.append(h('button', { class: 'nav-btn' + (S.view === id ? ' active' : ''), onclick: () => (S.view === id ? openChat(S.chatId) : go(id)) },
      icon(ic, 17), label, n ? h('span', { class: 'n' }, n) : null));
  }
}

const VIEWS = { compare: () => viewCompare(), notes: () => viewNotes(), schedules: () => viewSchedules(), library: () => viewLibrary(), connectors: () => viewConnectors(), skills: () => viewSkills(), plugins: () => viewPlugins(), models: () => viewModels(), settings: () => viewSettings() };
async function openFromSearch(id, q) {
  await openChat(id);
  setTimeout(() => { try { window.getSelection().removeAllRanges(); window.find(q, false, false, true); } catch {} }, 250);
}
async function go(view) {
  closePopover();
  if (C.ta && S.chatId) S.drafts[S.chatId] = C.ta.value;
  S.view = view;
  if (Voice.rec) Voice.cancel();
  C = {};
  renderNav(); renderSidebar();
  try { await VIEWS[view](); } catch (e) { toast(String(e.message || e), 'err'); }
  if (view === 'skills' || view === 'connectors') renderNav();
}

// ---------- boot ----------
(async function boot() {
  $('#newChat').append(icon('plus', 16), 'New chat');
  $('#newChat').onclick = newChat;
  $('#searchIcon').append(icon('search', 14));
  let searchT = 0;
  $('#chatSearch').addEventListener('input', (e) => {
    S.search = e.target.value; renderSidebar();
    clearTimeout(searchT);
    if (S.search.trim().length < 2) { S.hits = []; return; }
    searchT = setTimeout(async () => { const q = S.search.trim(); const r = await api('chats:searchText', { q }); if (q === S.search.trim()) { S.hits = r; renderSidebar(); } }, 220);
  });

  S.settings = await api('settings:get');
  applyTheme();
  const info = await api('app:info');
  S.dataDir = info.dataDir;
  await Promise.all([refreshModels(), refreshChats(), api('connectors:list').then((c) => (S.connectors = c)), api('skills:list').then((s) => (S.skills = s)), api('library:list').then((l) => (S.library = l)), refreshScheduleCount()]);
  (await api('chat:running')).forEach((id) => S.running.add(id));

  window.ls.on('chat:event', onChatEvent);
  window.ls.on('compare:event', onCompareEvent);
  window.ls.on('tool:request', onToolRequest);
  window.ls.on('models:pull', onPullEvent);
  window.ls.on('library:progress', (e) => onLibraryProgress(e));
  speechSynthesis.getVoices();
  window.ls.on('update:state', onUpdateState);
  api('update:state').then(onUpdateState).catch(() => {});
  window.ls.on('chats:changed', () => refreshChats());
  window.ls.on('schedules:changed', () => { refreshScheduleCount(); if (S.view === 'schedules') viewSchedules(); });
  window.ls.on('navigate', (n) => n.chat && refreshChats().then(() => openChat(n.chat)));

  const first = S.chats.find((c) => !c.scheduleId) || S.chats[0];
  if (first) await openChat(first.id); else await newChat();
  renderNav();
})();

// ---------- global interactions ----------
document.addEventListener('click', (e) => {
  const save = e.target.closest('[data-save]');
  if (save) {
    const box = save.closest('.code');
    const text = box?.querySelector('code')?.textContent || '', lang = box?.querySelector('.code-h span')?.textContent || '';
    api('code:save', { text, lang }).then((f) => { if (f) { save.textContent = 'Saved'; setTimeout(() => (save.textContent = 'Save'), 1600); toast('Saved ' + f); } }).catch((err) => toast(cleanErr(err), 'err'));
    return;
  }
  const copy = e.target.closest('[data-copy]');
  if (copy) {
    const code = copy.closest('.code')?.querySelector('code')?.textContent || '';
    navigator.clipboard.writeText(code);
    copy.textContent = 'Copied';
    setTimeout(() => (copy.textContent = 'Copy'), 1400);
    return;
  }
  const a = e.target.closest('a[data-ext]');
  if (a) { e.preventDefault(); api('app:openExternal', { url: a.getAttribute('href') }); }
});

document.addEventListener('keydown', (e) => {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'n') { e.preventDefault(); newChat(); }
  else if (mod && e.key.toLowerCase() === 'm' && S.view === 'chat' && C.modelBtn) { e.preventDefault(); C.modelBtn.click(); }
  else if (mod && e.key === ',') { e.preventDefault(); go('settings'); }
  else if (mod && e.key.toLowerCase() === 'f' && S.view === 'chat') { e.preventDefault(); openFind(); }
  else if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); $('#chatSearch').focus(); }
});

// drag & drop images onto the chat
const dz = h('div', { class: 'dropzone' }, 'Drop files, folders or photos to add them');
document.body.append(dz);
let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
window.addEventListener('dragenter', (e) => { if (hasFiles(e) && S.view === 'chat') { dragDepth++; dz.classList.add('on'); } });
window.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) dz.classList.remove('on'); });
window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
window.addEventListener('drop', (e) => {
  e.preventDefault(); dragDepth = 0; dz.classList.remove('on');
  if (S.view !== 'chat' || !S.chat) return;
  dropFiles([...(e.dataTransfer?.files || [])]);
});

// ---------- auto-update ----------
function updateText(u) {
  if (!u) return '';
  const v = u.version && u.version !== u.current ? ' ' + u.version : '';
  return { checking: 'Checking for updates…', downloading: `Downloading update${v}${u.percent != null ? ' — ' + u.percent + '%' : ''}`, ready: `Update${v} is ready to install.`, none: 'You are on the latest version.', error: 'Update check failed: ' + (u.error || 'unknown error'), dev: 'Updates only work in the installed app.', idle: '' }[u.status] || '';
}
function onUpdateState(u) {
  S.update = u;
  const bar = $('#updateBar'); if (!bar) return;
  clear(bar);
  if (u && (u.status === 'ready' || u.status === 'downloading')) {
    bar.append(h('div', { class: 'update-card' },
      h('div', {}, u.status === 'ready' ? `Update ${u.version} ready` : updateText(u)),
      u.status === 'ready' ? h('button', { class: 'btn primary sm', onclick: () => api('update:install').catch((e) => toast(String(e.message || e), 'err')) }, 'Restart to update') : null));
  }
  const st = document.querySelector('[data-update-status]');
  if (st) { st.textContent = updateText(u); st.classList.toggle('err', u?.status === 'error'); }
  const rb = document.querySelector('[data-update-restart]'); if (rb) rb.hidden = u?.status !== 'ready';
}
