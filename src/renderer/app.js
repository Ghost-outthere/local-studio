/* App shell: boot, sidebar, navigation, global events. */
'use strict';

const ACCENTS = [['', 'Terracotta (default)'], ['#4f8cff', 'Blue'], ['#7c6cf0', 'Violet'], ['#d6609b', 'Pink'], ['#e5634d', 'Red'], ['#e0933a', 'Amber'], ['#3fa96b', 'Green'], ['#1fa5a0', 'Teal'], ['#8a8f98', 'Slate']];
function applyAccent(el, hex) {
  const st = el.style;
  if (!/^#[0-9a-f]{6}$/i.test(hex || '')) { ['--accent', '--accent-d', '--accent-soft', '--on-accent'].forEach((k) => st.removeProperty(k)); return; }
  const n = parseInt(hex.slice(1), 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255;
  const dk = (v) => Math.round(v * 0.82);
  st.setProperty('--accent', hex);
  st.setProperty('--accent-d', `rgb(${dk(r)},${dk(g)},${dk(b)})`);
  st.setProperty('--accent-soft', `rgba(${r},${g},${b},.15)`);
  st.setProperty('--on-accent', (0.299 * r + 0.587 * g + 0.114 * b) > 170 ? '#1a1a1a' : '#fff');
}
function applyTheme() {
  const t = S.settings.theme;
  const dark = t === 'system' ? matchMedia('(prefers-color-scheme: dark)').matches : t !== 'light';
  document.body.dataset.theme = dark ? 'dark' : 'light';
  applyAccent(document.body, S.settings.accent);
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);

async function refreshModels() {
  const r = await api('models:list');
  S.models = r.models; S.modelsErr = r.error; S.videoModels = r.video || [];
  if (S.view === 'chat' && C.modelBtn && S.chat) syncControls();
  renderNav();
}
// One at a time. Whoever asks while it runs gets the next one, because this one may have looked too early
let chatsRun = null, chatsNext = null;
const loadChats = async () => { S.chats = await api('chats:list'); S.deleted = (await api('chats:deleted')).length; showTitle(); renderSidebar(); };
function refreshChats() {
  if (!chatsRun) return (chatsRun = loadChats().finally(() => { chatsRun = null; }));
  return (chatsNext ||= chatsRun.catch(() => {}).then(() => { chatsNext = null; return refreshChats(); }));
}
async function refreshQueueCount() {
  try { S.queued = (await api('queue:list')).filter((p) => p.targets.some((t) => t.status !== 'posted')).length; } catch { S.queued = 0; }
  renderNav();
}
async function refreshScheduleCount() {
  jotCount().catch(() => {});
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

// chat groups you folded away stay folded
const foldedGroups = () => { try { return new Set(JSON.parse(localStorage.getItem('ls-folded') || '[]')); } catch { return new Set(); } };
const saveFolded = (s) => { try { s.size ? localStorage.setItem('ls-folded', JSON.stringify([...s])) : localStorage.removeItem('ls-folded'); } catch {} };

function renderSidebar() {
  const list = clear($('#chatList'));
  const q = S.search.trim().toLowerCase();
  const chats = S.chats.filter((c) => (q ? c.title.toLowerCase().includes(q) || c.preview.toLowerCase().includes(q) : !c.list || c.id === S.chat?.id)); // the items of a list are found under Goals
  const hits = q.length >= 2 ? (S.hits || []).filter((x) => !chats.some((c) => c.id === x.id)) : [];
  const bin = !q && S.deleted ? h('button', { class: 'binlink', dataset: { deletedOpen: '1' }, onclick: deletedModal }, icon('trash', 13), ` Recently deleted (${S.deleted})`) : null;
  if (!chats.length && !hits.length) { list.append(h('div', { class: 'faint', style: { padding: '14px 10px', fontSize: '13px' } }, q ? 'No chats match.' : 'No chats yet.')); if (bin) list.append(bin); return; }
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
  const folded = foldedGroups();
  for (const g of order) {
    if (!groups.has(g)) continue;
    const shut = !q && folded.has(g);
    list.append(h('div', { class: 'group-label clickable', dataset: { group: g, shut: shut ? '1' : '' }, role: 'button', tabindex: '0', title: shut ? 'Show these chats' : 'Fold these chats away', onclick: () => { const f = foldedGroups(); f.has(g) ? f.delete(g) : f.add(g); saveFolded(f); renderSidebar(); }, onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.currentTarget.click(); } } }, icon(shut ? 'right' : 'down', 11), g, shut ? h('span', { class: 'gcount' }, String(groups.get(g).length)) : null));
    if (shut) continue;
    for (const c of groups.get(g)) {
      const m = modelByName(modelOf(c));
      const item = h('div', { class: 'chat-item' + (S.view === 'chat' && c.id === S.chatId ? ' active' : ''), onclick: () => openChat(c.id), title: c.title },
        c.scheduleId ? icon('clock', 14) : null,
        h('div', { class: 'body' }, h('div', { class: 't' }, c.title), h('div', { class: 's' }, Goals.mark(c.goal), C.of !== c.id && S.drafts[c.id]?.trim() ? h('span', { class: 'unsent', dataset: { unsent: c.id }, title: S.drafts[c.id].trim().slice(0, 300) }, 'Not sent yet · ') : null, m ? m.display : c.model || 'no model')),
        S.running.has(c.id) ? h('span', { class: 'badge-run', title: 'Generating…' }) : null,
        h('div', { class: 'acts' },
          h('button', { class: 'icon-btn', title: c.pinned ? 'Unpin' : 'Pin', onclick: async (e) => { e.stopPropagation(); await api('chats:update', { id: c.id, patch: { pinned: !c.pinned } }); refreshChats(); } }, icon('pin', 14)),
          h('button', { class: 'icon-btn danger', title: 'Delete', onclick: (e) => { e.stopPropagation(); deleteChat(c.id); } }, icon('trash', 14))));
      list.append(item);
    }
  }
  if (bin) list.append(bin);
}

// chats that were deleted in the last 30 days
async function deletedModal() {
  const list = h('div', { dataset: { deletedList: '1' }, style: { display: 'grid', gap: '6px', maxHeight: '56vh', overflow: 'auto' } });
  const all = h('button', { class: 'btn danger', dataset: { deletedAll: '1' }, onclick: async () => { if (!(await confirmBox('Remove all of these for good?', 'These chats cannot be brought back afterwards.', 'Remove all', true))) return; await api('chats:erase', { all: true }); await draw(); await refreshChats(); } }, 'Remove all for good');
  const draw = async () => {
    const items = await api('chats:deleted');
    clear(list); all.hidden = !items.length;
    if (!items.length) list.append(h('div', { class: 'muted' }, 'Nothing here. Chats you delete wait here for 30 days.'));
    for (const c of items) {
      const days = Math.max(1, Math.ceil((c.goneAt - Date.now()) / 86400000));
      const act = (fn) => async (e) => { const b = e.currentTarget; b.disabled = true; try { await fn(); } catch (er) { toast(cleanErr(er), 'err'); } await draw(); await refreshChats(); };
      list.append(h('div', { class: 'card row', dataset: { deletedChat: c.id }, style: { padding: '10px 12px', gap: '8px' } },
        h('div', { style: { flex: 1, minWidth: 0 } }, h('b', { class: 'one' }, c.title), h('div', { class: 'faint one', style: { fontSize: '12.5px' } }, `${c.count} message${c.count === 1 ? '' : 's'} · deleted ${ago(c.deletedAt)} · ${days} day${days === 1 ? '' : 's'} left`)),
        h('button', { class: 'btn', dataset: { putBack: c.id }, onclick: act(async () => { const r = await api('chats:putBack', { id: c.id }); toast(`“${r.title}” is back in your chats.`); }) }, 'Put back'),
        h('button', { class: 'btn danger', dataset: { eraseChat: c.id }, title: 'Remove for good', onclick: async (e) => { const go = act(() => api('chats:erase', { id: c.id })); const ev = { currentTarget: e.currentTarget }; if (await confirmBox('Remove this chat for good?', `“${c.title}” cannot be brought back afterwards.`, 'Remove', true)) go(ev); } }, icon('trash', 14))));
    }
  };
  await draw();
  modal({ title: 'Recently deleted', body: h('div', { style: { display: 'grid', gap: '12px' } }, list, h('div', {}, all)), wide: true, buttons: [{ label: 'Close' }] });
}

// page, icon, name, count, and the group it sits in ('' = always on show)
// goals that wait for the user
const goalsNeed = () => S.chats.filter((c) => c.aim && (c.aim.state === 'waiting' && c.aim.why === 'ask' || c.aim.state === 'paused' && c.aim.why !== 'user' && !c.list || S.approvals.some((a) => a.chatId === c.id) && c.aim.state === 'working')).length;
const NAV = [
  ['home', 'home', 'Home', () => S.approvals.length || '', ''],
  ['search', 'search', 'Search all', () => '', 'chat'],
  ['jots', 'mic', 'Voice notes', () => S.jots || '', 'chat'],
  ['notes', 'bulb', 'Memory', () => '', 'chat'],
  ['library', 'book', 'Library', () => S.library.length || '', 'chat'],
  ['compare', 'branch', 'Compare', () => '', 'chat'],
  ['gallery', 'image', 'Gallery', () => '', 'create'],
  ['videos', 'film', 'My videos', () => '', 'create'],
  ['shorts', 'sparkles', 'Make a short', () => '', 'create'],
  ['facts', 'check', 'Fact check', () => '', 'create'],
  ['photos', 'camera', 'Archive photos', () => '', 'create'],
  ['thumbs', 'image', 'Thumbnails', () => '', 'create'],
  ['music', 'music', 'Music', () => '', 'create'],
  ['clips', 'film', 'Clip editor', () => '', 'create'],
  ['queue', 'send', 'Post queue', () => S.queued || '', 'create'],
  ['dub', 'globe', 'Second language', () => '', 'create'],
  ['works', 'trend', 'What works', () => '', 'create'],
  ['goals', 'target', 'Goals', () => goalsNeed() || '', 'auto'],
  ['schedules', 'clock', 'Schedules', () => S.activeSchedules || '', 'auto'],
  ['connectors', 'plug', 'Connectors', () => S.connectors.filter((c) => c.enabled).length || '', 'auto'],
  ['skills', 'sparkles', 'Skills', () => S.skills.filter?.((s) => s.enabled).length || '', 'auto'],
  ['plugins', 'box', 'Plugins', () => '', 'auto'],
  ['models', 'cpu', 'Models', () => chatModels().length || '', 'manage'],
  ['audit', 'shield', 'Audit', () => S.auditFlagged || '', 'manage'],
  ['usage', 'bolt', 'Usage', () => '', 'manage'],
  ['settings', 'gear', 'Settings', () => '', ''],
];
const GROUPS = [['chat', 'chat', 'Chat'], ['create', 'image', 'Create'], ['auto', 'bolt', 'Automate'], ['manage', 'sliders', 'Manage']];
const ALERTS = new Set(['queue', 'audit', 'goals']); // counts that ask for attention also show on a folded group
const openGroups = () => { try { return new Set(JSON.parse(localStorage.getItem('ls-navopen') || '[]')); } catch { return new Set(); } };
// which menu items show, and in what order (Settings always shows; hidden ones are still in Ctrl+K)
const navPrefs = () => { try { const o = JSON.parse(localStorage.getItem('ls-nav') || '{}') || {}; return { order: Array.isArray(o.order) ? o.order : [], hidden: Array.isArray(o.hidden) ? o.hidden : [], flat: !!o.flat }; } catch { return { order: [], hidden: [], flat: false }; } };
function navOrdered() {
  const p = navPrefs(), by = new Map(NAV.map((x) => [x[0], x]));
  const all = [...p.order.filter((i) => by.has(i)).filter((i, k, a) => a.indexOf(i) === k), ...NAV.map((x) => x[0]).filter((i) => !p.order.includes(i))].map((i) => by.get(i));
  if (p.flat) return all[0][0] === 'home' || p.order.includes('home') ? all : [by.get('home'), ...all.filter((x) => x[0] !== 'home')];
  return [by.get('home'), ...GROUPS.flatMap(([g]) => all.filter((x) => x[4] === g)), by.get('settings')];
}
const flip = (svg) => { svg.style.transform = 'rotate(180deg)'; return svg; };
function customizeNav() {
  let flat = navPrefs().flat, rows = [], hidden = new Set(navPrefs().hidden);
  const fill = () => { rows = navOrdered().map((x) => ({ id: x[0], icon: x[1], label: x[2], group: x[4] })); };
  fill();
  const apart = (a, b) => !flat && (!a || !b || a.group !== b.group || !a.group); // grouped: things move inside their own group
  const list = h('div', { dataset: { navEditor: '1' } });
  const draw = () => {
    clear(list);
    rows.forEach((r, i) => list.append(h('div', { class: 'navrow' + (hidden.has(r.id) ? ' off' : ''), dataset: { navrow: r.id } },
      r.id === 'settings' ? h('span', { style: { width: '20px' } }) : toggle(!hidden.has(r.id), (on) => { on ? hidden.delete(r.id) : hidden.add(r.id); draw(); }),
      icon(r.icon, 16), h('span', { class: 'nm' }, r.label),
      h('button', { class: 'icon-btn', title: 'Move up', disabled: i === 0 || apart(rows[i - 1], r), dataset: { up: r.id }, onclick: () => { [rows[i - 1], rows[i]] = [rows[i], rows[i - 1]]; draw(); } }, flip(icon('down', 14))),
      h('button', { class: 'icon-btn', title: 'Move down', disabled: i === rows.length - 1 || apart(r, rows[i + 1]), dataset: { down: r.id }, onclick: () => { [rows[i + 1], rows[i]] = [rows[i], rows[i + 1]]; draw(); } }, icon('down', 14)))));
  };
  draw();
  modal({ title: 'Customize the menu', body: h('div', {}, h('div', { class: 'faint', style: { marginBottom: '8px', fontSize: '13px' } }, 'Switch items off to hide them from the side menu and move the rest into the order you like. Hidden pages are still in the Ctrl+K search.'),
    h('label', { class: 'row', style: { gap: '10px', marginBottom: '8px' }, dataset: { navFlat: '1' } }, toggle(!flat, (on) => { flat = !on; draw(); }), 'Group the menu into Chat, Create, Automate and Manage'), list),
    buttons: [{ label: 'Reset', onclick: () => { localStorage.removeItem('ls-nav'); renderNav(); } }, { label: 'Cancel' }, { label: 'Save', primary: true, onclick: () => { hidden.delete('settings'); localStorage.setItem('ls-nav', JSON.stringify({ order: rows.map((r) => r.id), hidden: [...hidden], ...(flat ? { flat: true } : {}) })); renderNav(); } }] });
}
function renderNav() {
  const nav = clear($('#nav'));
  const hide = new Set(navPrefs().hidden);
  const item = ([id, ic, label, count], sub) => {
    if (hide.has(id) && S.view !== id) return null;
    const n = count();
    return h('button', { class: 'nav-btn' + (sub ? ' sub' : '') + (S.view === id ? ' active' : ''), onclick: () => (S.view !== id ? go(id) : S.chatId ? openChat(S.chatId) : newChat()) },
      icon(ic, sub ? 15 : 17), label, n ? h('span', { class: 'n' }, n) : null);
  };
  const all = navOrdered(), put = (x) => { if (x) nav.append(x); };
  if (navPrefs().flat) return all.forEach((x) => put(item(x)));
  const open = openGroups();
  put(item(all[0]));
  for (const [g, ic, name] of GROUPS) {
    const kids = all.filter((x) => x[4] === g), shown = kids.filter((x) => !hide.has(x[0]) || S.view === x[0]);
    if (!shown.length) continue;
    const isOpen = open.has(g) || shown.some((x) => x[0] === S.view), n = isOpen ? 0 : shown.filter((x) => ALERTS.has(x[0])).reduce((a, x) => a + (Number(x[3]()) || 0), 0);
    nav.append(h('button', { class: 'nav-grp', dataset: { navgroup: g }, 'aria-expanded': String(isOpen), onclick: () => { const o = openGroups(); isOpen ? o.delete(g) : o.add(g); localStorage.setItem('ls-navopen', JSON.stringify([...o])); if (isOpen && shown.some((x) => x[0] === S.view)) return; renderNav(); } },
      icon(ic, 17), h('span', { class: 'grow' }, name), n ? h('span', { class: 'n' }, n) : null, icon(isOpen ? 'down' : 'right', 12)));
    if (isOpen) shown.forEach((x) => put(item(x, true)));
  }
  put(item(all.at(-1)));
}

const VIEWS = { home: () => viewHome(), gallery: () => viewGallery(), clips: () => viewClips(), shorts: () => viewShorts(), videos: () => viewVideos(), jots: () => viewJots(), facts: () => viewFacts(), photos: () => viewPhotos(), thumbs: () => viewThumbs(), works: () => viewWorks(), dub: () => viewDub(), music: () => viewMusic(), search: () => viewSearch(), audit: () => viewAudit(), queue: () => viewQueue(), usage: () => viewUsage(), compare: () => viewCompare(), notes: () => viewNotes(), goals: () => viewGoals(), schedules: () => viewSchedules(), library: () => viewLibrary(), connectors: () => viewConnectors(), skills: () => viewSkills(), plugins: () => viewPlugins(), models: () => viewModels(), settings: () => viewSettings() };
async function openFromSearch(id, q) {
  if (!(await openChat(id))) return;
  setTimeout(() => { if (C.of === id) try { window.getSelection().removeAllRanges(); window.find(q, false, false, true); } catch {} }, 250);
}
async function go(view) {
  closePopover();
  S.moves++; leaveChat();
  S.view = view;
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
  window.ls.on('goaltest:event', (s) => goalTestSay?.(s));
  window.ls.on('program:changed', ({ chatId }) => { if (C.of === chatId) loadPrograms(chatId); else delete progs[chatId]; });
  window.ls.on('browse:changed', () => { clearTimeout(loadSites.t); loadSites.t = setTimeout(() => loadSites(C.of), 150); });
  window.ls.on('compare:event', onCompareEvent);
  window.ls.on('clips:event', onClipEvent);
  window.ls.on('shorts:event', onShortEvent);
  window.ls.on('music:event', onMusicEvent);
  window.ls.on('facts:event', onFactEvent);
  window.ls.on('videos:changed', () => boardLive?.());
  window.ls.on('works:event', onWorksEvent);
  window.ls.on('dub:event', onDubEvent);
  window.ls.on('thumbs:event', onThumbEvent);
  window.ls.on('check:event', (e) => { filmLive?.(e); checkPct(e); if (e.done && !e.done.stopped && !$('[data-film-check]')) toast(e.done.ok ? `“${e.done.name}” is checked: ${e.done.found ? `${e.done.found} to look at` : 'nothing was found'}.` : e.done.error, e.done.ok ? '' : 'err'); });
  window.ls.on('jots:changed', () => { jotsLive?.(); jotCount(); });
  window.ls.on('cast:event', (e) => castChanged(e.list));
  window.ls.on('tool:request', onToolRequest);
  window.ls.on('models:pull', onPullEvent);
  window.ls.on('library:progress', (e) => onLibraryProgress(e));
  speechSynthesis.getVoices();
  window.ls.on('update:state', onUpdateState);
  api('update:state').then(onUpdateState).catch(() => {});
  window.ls.on('goals:changed', () => goalsChanged());
  window.ls.on('chats:changed', (e) => { refreshChats().then(goalsChanged); if (e?.deleted) chatGone(e.deleted); });
  window.ls.on('models:changed', () => refreshModels().catch(() => {}));
  // a request answered on the phone, or one that no longer matters, leaves the screen here too
  window.ls.on('tool:done', ({ id }) => { if (!S.approvals.some((a) => a.id === id)) return; S.approvals = S.approvals.filter((a) => a.id !== id); if (S.view === 'chat') renderThread(); renderNav(); goalsChanged(); });
  window.ls.on('chat:external', async ({ chatId }) => { await refreshChats(); await reloadChat(chatId); });
  window.ls.on('remote:changed', () => { const box = document.querySelector('[data-phone]'); if (box) drawPhone(box); });
  window.ls.on('schedules:changed', () => { refreshScheduleCount(); if (S.view === 'schedules') viewSchedules(); });
  window.ls.on('navigate', (n) => { if (n.view) go(n.view); else if (n.chat) { openChat(n.chat); refreshChats(); } });
  window.ls.on('queue:changed', () => { refreshQueueCount(); if (S.view === 'queue') viewQueue(true); });
  startGpuChip(); startSafeChip(); Dock.start();
  refreshAuditCount(); setInterval(refreshAuditCount, 60000);
  refreshQueueCount();

  if (S.chats.length) for (const id of Object.keys(S.drafts)) if (!S.chats.some((c) => c.id === id)) delete S.drafts[id]; // what was typed in a chat that is gone
  const first = S.chats.find((c) => !c.scheduleId && !c.list) || S.chats[0];
  if (S.settings.startView !== 'chat' && !S.chatId && S.view === 'chat') await go('home');
  else if (S.chatId) await openChat(S.chatId); // something was opened while the app was starting
  else if (S.view !== 'chat') { /* a page was opened meanwhile */ }
  else if (first) await openChat(first.id); else await newChat();
  renderNav();
})();

// ---------- global interactions ----------
document.addEventListener('click', (e) => {
  const run = e.target.closest('[data-run]');
  if (run) {
    const box = run.closest('.code');
    const code = box?.querySelector('code')?.textContent || '', lang = box?.querySelector('.code-h span')?.textContent || '';
    confirmBox('Run this code on your PC?', 'It runs with your own user permissions in a temporary folder and stops after 30 seconds, but it can still read and change your files. Only run code you understand.', 'Run it', false).then(async (yes) => {
      if (!yes) return;
      run.disabled = true; run.textContent = 'Running…';
      box.nextElementSibling?.classList.contains('code-out') && box.nextElementSibling.remove();
      try {
        const r = await api('code:run', { lang, code });
        box.after(h('div', { class: 'code-out' }, h('div', { class: 'faint', style: { fontSize: '12px', marginBottom: '4px' } }, `Output · ${r.code === 0 ? 'finished' : r.code === null ? 'stopped' : 'exit code ' + r.code} · ${(r.ms / 1000).toFixed(1)}s`), h('pre', {}, r.out || '(no output)')));
      } catch (err) { toast(cleanErr(err), 'err'); }
      run.disabled = false; run.textContent = 'Run';
    });
    return;
  }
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
  if (a) { e.preventDefault(); const url = a.getAttribute('href'), here = !!S.settings.linksInPanel !== (e.ctrlKey || e.metaKey); if (here && /^https?:/i.test(url)) Dock.visit(url, true); else api('app:openExternal', { url }); }
});

// the chat list: drag its edge to resize (remembered), hide it with the button or Ctrl+B
(function sidebarControls() {
  const side = $('#sidebar'), bar = $('#resizer'), KEY = 'ls-sidebar', DEFAULT = 280;
  let st = {}; try { st = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch {}
  let w = Number(st.w) || DEFAULT, closed = !!st.closed;
  const clamp = (v) => Math.round(Math.max(200, Math.min(560, v, window.innerWidth - 380)));
  const apply = () => { side.style.width = clamp(w) + 'px'; document.body.classList.toggle('side-closed', closed); };
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ w: clamp(w), closed })); } catch {} };
  $('#sideToggle').append(icon('sidebar', 17)); $('#sideOpen').append(icon('sidebar', 17));
  $('#navEdit').append(icon('sliders', 16)); $('#navEdit').onclick = () => customizeNav(); $('#nav').addEventListener('contextmenu', (e) => { e.preventDefault(); customizeNav(); });
  const setClosed = (v) => { closed = v; apply(); save(); };
  $('#sideToggle').onclick = () => setClosed(true);
  $('#sideOpen').onclick = () => setClosed(false);
  bar.addEventListener('pointerdown', (e) => {
    e.preventDefault(); try { bar.setPointerCapture(e.pointerId); } catch {} document.body.classList.add('resizing');
    const move = (ev) => { w = ev.clientX - side.getBoundingClientRect().left; apply(); };
    const up = () => { for (const [t, f] of [['pointermove', move], ['pointerup', up], ['pointercancel', up]]) window.removeEventListener(t, f); document.body.classList.remove('resizing'); save(); };
    for (const [t, f] of [['pointermove', move], ['pointerup', up], ['pointercancel', up]]) window.addEventListener(t, f);
  });
  bar.addEventListener('dblclick', () => { w = DEFAULT; apply(); save(); });
  bar.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); w = clamp(w) + (e.key === 'ArrowRight' ? 20 : -20); apply(); save(); }
    else if (e.key === 'Home') { e.preventDefault(); w = DEFAULT; apply(); save(); }
  });
  document.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') { e.preventDefault(); setClosed(!closed); } });
  window.addEventListener('resize', apply);
  apply();

  // the line above the menu: drag it to give the chats or the menu more room
  const nav = $('#nav'), split = $('#navSplit'), HKEY = 'ls-navh';
  let nh = Number(localStorage.getItem(HKEY)) || 0;
  const maxH = () => Math.max(80, side.clientHeight - 390);
  const applyH = () => { if (!nh) { nav.classList.remove('sized'); nav.style.maxHeight = ''; } else { nav.classList.add('sized'); nav.style.maxHeight = Math.round(Math.max(60, Math.min(nh, maxH()))) + 'px'; } };
  const saveH = () => { try { nh ? localStorage.setItem(HKEY, String(Math.round(nh))) : localStorage.removeItem(HKEY); } catch {} };
  split.addEventListener('pointerdown', (e) => {
    e.preventDefault(); try { split.setPointerCapture(e.pointerId); } catch {} document.body.classList.add('resizing-v');
    const move = (ev) => { nh = nav.getBoundingClientRect().bottom - ev.clientY; applyH(); };
    const up = () => { for (const [t, f] of [['pointermove', move], ['pointerup', up], ['pointercancel', up]]) window.removeEventListener(t, f); document.body.classList.remove('resizing-v'); saveH(); };
    for (const [t, f] of [['pointermove', move], ['pointerup', up], ['pointercancel', up]]) window.addEventListener(t, f);
  });
  split.addEventListener('dblclick', () => { nh = 0; applyH(); saveH(); });
  split.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); nh = Math.round(nav.getBoundingClientRect().height) + (e.key === 'ArrowUp' ? 30 : -30); applyH(); saveH(); }
    else if (e.key === 'Home') { e.preventDefault(); nh = 0; applyH(); saveH(); }
  });
  window.addEventListener('resize', applyH);
  applyH();
})();

document.addEventListener('keydown', (e) => {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'n') { e.preventDefault(); newChat(); }
  else if (mod && e.key.toLowerCase() === 'm' && S.view === 'chat' && C.modelBtn) { e.preventDefault(); C.modelBtn.click(); }
  else if (mod && e.key === ',') { e.preventDefault(); go('settings'); }
  else if (mod && e.key.toLowerCase() === 'f' && S.view === 'chat') { e.preventDefault(); openFind(); }
  else if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); }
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
  if (!C.of) return;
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


// ---------- command palette (Ctrl+K) ----------
async function openPalette() {
  if ($('#palette')) { $('#palette').remove(); return; }
  let prompts = []; try { prompts = await api('prompts:list'); } catch {}
  const items = [];
  const add = (group, label, sub, run) => items.push({ group, label, sub, run, hay: (group + ' ' + label + ' ' + (sub || '')).toLowerCase() });
  add('Action', 'New chat', 'Start a fresh conversation', () => newChat());
  add('Action', 'Search inside chats', 'Focus the sidebar search box', () => $('#chatSearch').focus());
  add('Action', 'Find in this chat', 'Ctrl+F', () => { if (S.view !== 'chat') return toast('Open a chat first.'); openFind(); });
  add('Action', 'In the background', 'Ctrl+Shift+B: what is at work right now, beside the chat', () => Dock.show('bg'));
  add('Action', 'What the helpers do', 'Each step of a researcher, coder or reviewer, beside the chat', () => Dock.show('helpers'));
  add('Action', 'Browser beside the chat', 'Open a website in the side panel', () => Dock.show('web'));
  add('Action', 'Customize the menu', 'Choose which side menu items show, and their order', () => customizeNav());
  add('Action', 'Toggle light / dark theme', '', async () => { S.settings = await api('settings:set', { patch: { theme: S.settings.theme === 'dark' ? 'light' : 'dark' } }); applyTheme(); });
  for (const [id, , label] of NAV) add('Go to', label, '', () => go(id));
  for (const m of chatModels()) add('Model', m.display, m.provider ? 'Colibri' : [m.params, m.quant].filter(Boolean).join(' · '), async () => {
    if (C.of) return setModel(m);
    const from = S.moves, c = await api('chats:create', { model: m.name }); await openMade(from, c.id);
  });
  for (const p of prompts) add('Prompt', p.title, p.text.replace(/\s+/g, ' ').slice(0, 80), async () => {
    if (!C.of && !(await (S.chatId ? openChat(S.chatId) : newChat()))) return;
    C.ta.value = (C.ta.value ? C.ta.value + '\n' : '') + p.text; autosize(); C.ta.focus();
  });
  for (const c of S.chats) add('Chat', c.title, (modelByName(modelOf(c))?.display || c.model || ''), () => openChat(c.id));
  const input = h('input', { placeholder: 'Type a command, chat, model or prompt…', spellcheck: false, autocomplete: 'off' });
  const list = h('div', { class: 'pal-list' });
  const back = h('div', { id: 'palette', class: 'backdrop', style: { alignItems: 'flex-start', paddingTop: '14vh' } }, h('div', { class: 'palette' }, input, list));
  let sel = 0, shown = [];
  const draw = () => {
    const q = input.value.toLowerCase().split(/\s+/).filter(Boolean);
    shown = items.filter((it) => q.every((t) => it.hay.includes(t))).slice(0, 40);
    sel = Math.min(sel, Math.max(0, shown.length - 1));
    clear(list);
    if (!shown.length) list.append(h('div', { class: 'faint', style: { padding: '14px' } }, 'Nothing matches.'));
    let last = '';
    shown.forEach((it, i) => {
      if (it.group !== last) { list.append(h('div', { class: 'group-label' }, it.group)); last = it.group; }
      list.append(h('button', { class: 'pick' + (i === sel ? ' sel' : ''), onclick: () => run(it), onmousemove: () => { sel = i; $$('.pick', list).forEach((b, j) => b.classList.toggle('sel', shown[j] === it)); } },
        h('div', { class: 'main' }, h('div', { class: 'nm' }, it.label), it.sub ? h('div', { class: 'sub' }, it.sub) : null)));
    });
  };
  const close = () => { back.remove(); };
  const run = (it) => { close(); it.run(); };
  input.addEventListener('input', () => { sel = 0; draw(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault(); if (!shown.length) return;
      sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length;
      const btns = $$('.pick', list); btns.forEach((b, i) => b.classList.toggle('sel', i === sel)); btns[sel]?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') { e.preventDefault(); if (shown[sel]) run(shown[sel]); }
  });
  back.addEventListener('mousedown', (e) => { if (e.target === back) close(); });
  document.body.append(back);
  draw(); input.focus();
}

window.addEventListener('error', (e) => { try { window.ls.call('logs:add', { msg: `${e.message} (${(e.filename || '').split('/').pop()}:${e.lineno})` }); } catch {} });
window.addEventListener('unhandledrejection', (e) => { try { window.ls.call('logs:add', { msg: 'unhandled: ' + (e.reason?.message || e.reason) }); } catch {} });
