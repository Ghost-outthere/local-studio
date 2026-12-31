// Home: what is running, what needs you, what is coming up and what was made lately. Plus the setup guide.
let homeT = 0;
// at most two rows of pictures, and never a last row with one or two left over
function wholeRows(grid) {
  const cols = getComputedStyle(grid).gridTemplateColumns.split(' ').length, n = grid.children.length, show = n <= cols ? n : Math.min(2, Math.floor(n / cols)) * cols;
  [...grid.children].forEach((b, i) => { b.style.display = i < show ? '' : 'none'; });
}
// what waits for the user: on this page and in the panel at the side. line makes one row of it
const chatTitle = (id) => S.chats.find((c) => c.id === id)?.title || 'A chat';
function needsYou(line, { queue, drafts }) {
  const failed = queue.filter((q) => q.targets.some((t) => ['failed', 'missed', 'unknown'].includes(t.status))).length;
  return [...S.approvals.map((a) => line(Asking.question(a), chatTitle(a.chatId).slice(0, 28), () => openChat(a.chatId), 'approval')),
    failed ? line(`${failed} post${failed === 1 ? '' : 's'} did not go out`, 'Post queue', () => go('queue'), 'failed') : null,
    drafts.length ? line(`${drafts.length} clip${drafts.length === 1 ? ' waits' : 's wait'} for your OK`, 'Post queue', () => go('queue'), 'drafts') : null,
    S.auditFlagged ? line(`${S.auditFlagged} action${S.auditFlagged === 1 ? '' : 's'} worth a look`, 'Audit', () => go('audit'), 'audit') : null,
    S.update?.status === 'ready' ? line(`Update ${S.update.version} is ready`, 'Settings', () => go('settings'), 'update') : null].filter(Boolean);
}
async function viewHome() {
  const hour = new Date().getHours();
  const live = h('div', { class: 'homegrid' }), recent = h('div'), setup = h('div');
  const act = (ic, label, sub, run, key) => h('button', { class: 'homeact', dataset: { homeAct: key }, onclick: run }, icon(ic, 20), h('b', {}, label), h('span', { class: 'faint' }, sub));
  page(hour < 5 ? 'Good evening' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening', 'What is going on, and where to start.', h('button', { class: 'btn', dataset: { setupOpen: '1' }, onclick: () => setupGuide() }, 'Setup guide'),
    h('div', { class: 'homeacts' },
      act('chat', 'New chat', 'Ask your model something', () => newChat(), 'chat'),
      act('image', 'Make a picture', 'Describe it and ComfyUI draws it', () => makeModal(), 'make'),
      act('film', 'Make a short', 'A topic becomes a narrated video', () => go('shorts'), 'short'),
      act('edit', 'Edit a photo', 'Change, enlarge or animate one', () => pickPhoto(), 'photo'),
      S.settings?.screenAsk === false ? null : act('frame', 'Ask about your screen', `Draw a box around anything · ${keyName(S.settings?.screenHotkey || 'Super+Shift+Q')}`, () => api('quick:snip', { aside: true }).catch((e) => toast(cleanErr(e), 'err')), 'screen'),
      act('target', 'Work on a goal', 'Hand over a whole job, get it back done and checked', () => newGoalAnywhere(), 'goal'),
      act('clock', 'Schedule a task', 'Have a model work on its own', () => go('schedules'), 'task')),
    setup, live, recent);
  const el = live;
  const draw = async () => {
    const quiet = (p, d) => p.catch(() => d);
    const [gpu, queue, sched, gal, digest, drafts] = await Promise.all([quiet(api('gpu:status'), null), quiet(api('queue:list'), []), quiet(api('schedules:list'), []), quiet(api('gallery:list', { limit: 24 }), { items: [] }), quiet(api('digest:list'), []), quiet(api('queue:drafts'), [])]);
    if (!el.isConnected) return;
    const title = chatTitle;
    const line = (text, sub, run, key) => h('button', { class: 'homeline', dataset: { homeLine: key || '' }, onclick: run }, h('span', { class: 'grow' }, text), sub ? h('span', { class: 'faint' }, sub) : null, icon('right', 13));
    const card = (name, key, rows, none) => h('div', { class: 'card homecard', dataset: { home: key } }, h('h3', {}, name), rows.length ? rows : h('div', { class: 'faint' }, none));
    const needs = needsYou(line, { queue, drafts });
    // running now
    const making = gpu?.making, waits = gpu?.waiting || [], jobs = (gpu?.jobs || []).filter((j) => ['waiting', 'queued', 'running'].includes(j.status));
    const now = [making ? h('button', { class: 'homeline', style: { display: 'block' }, dataset: { homeLine: 'making' }, onclick: () => (making.chatId === 'short' ? go('shorts') : making.chatId === 'music' ? go('music') : making.chatId && openChat(making.chatId)) }, h('div', { class: 'one' }, making.about), progressEl(making)) : null,
      ...waits.map((w) => line(w.prompt || w.about, 'Waiting', () => (w.chatId === 'short' ? go('shorts') : w.chatId === 'music' ? go('music') : w.chatId && openChat(w.chatId)), 'waiting')),
      ...[...S.running].filter((id) => id !== making?.chatId && !waits.some((w) => w.chatId === id)).map((id) => line(title(id), 'Replying', () => openChat(id), 'reply')),
      ...jobs.slice(0, 5).map((j) => line(j.title, j.status === 'running' ? (j.progress != null ? j.progress + '%' : 'Running') : 'Waiting', () => $('#gpuChip')?.click(), 'job')),
      gpu?.session && !making ? h('div', { class: 'row', dataset: { homeLine: 'session' } }, h('span', { class: 'grow' }, 'ComfyUI is ready for the next picture'), h('button', { class: 'btn sm', onclick: async () => { await api('gpu:free', {}); draw(); } }, 'Free the card now')) : null].filter(Boolean);
    const whenAt = (t) => new Date(t).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
    const next = [...sched.filter((s) => s.enabled && s.nextRun).map((s) => ({ t: s.nextRun, el: () => line(s.name, whenAt(s.nextRun), () => go('schedules'), 'task') })),
      ...queue.filter((q) => q.targets.some((t) => t.status === 'waiting')).map((q) => ({ t: Number(q.when) || 0, el: () => line(q.name || String(q.path || '').split(/[\\/]/).pop() || 'A post', whenAt(Number(q.when)), () => go('queue'), 'post') }))].sort((a, b) => a.t - b.t).slice(0, 4).map((x) => x.el());
    const news = digest.filter((d) => !d.seen).slice(0, 3).map((d) => line(d.name, d.error ? 'Failed' : 'Finished', () => openChat(d.chatId), 'digest'));
    clear(live).append(card('Needs you', 'needs', needs, 'Nothing is waiting for you.'), card('Running now', 'now', now, 'Nothing is running.'), card('Coming up', 'next', next, 'No tasks or posts are planned.'));
    if (news.length) live.append(card('Finished tasks', 'news', news, ''));
    // latest creations: only redrawn when they changed, so pictures do not flicker
    const key = gal.items.map((g) => g.file).join(); let pics;
    if (recent._key !== key) {
      recent._key = key;
      clear(recent);
      if (gal.items.length) recent.append(h('div', { class: 'row', style: { margin: '20px 0 8px' } }, h('h3', { style: { flex: 1, margin: 0 } }, 'Latest creations'), h('button', { class: 'btn sm', onclick: () => go('gallery') }, 'Open the Gallery')),
        pics = h('div', { class: 'homepics', dataset: { homePics: '1' } }, gal.items.map((g) => { const b = h('button', { title: g.prompt, 'aria-label': g.prompt || 'Creation', dataset: { homePic: g.file }, onclick: () => galleryViewer(g, null, draw) }, g.kind === 'video' ? h('span', { 'aria-hidden': 'true' }, '▶') : null); api('gallery:thumb', { file: g.file }).then((u) => { if (u) b.prepend(h('img', { src: u, alt: '' })); }).catch(() => {}); return b; })));
      if (gal.items.length) new ResizeObserver(() => setTimeout(() => wholeRows(pics), 0)).observe(pics);
    }
  };
  await draw();
  if (S.settings.setupDone !== true) drawSetup(setup, true);
  clearInterval(homeT);
  homeT = setInterval(() => { if (!el.isConnected || S.view !== 'home') return clearInterval(homeT); if (!document.hidden) draw(); }, 3000);
}
// describe a picture or video without knowing about /image
function makeModal(start = '') {
  const say = h('textarea', { rows: 4, value: typeof start === 'string' ? start : '', placeholder: 'Describe it, for example: a red fox in fresh snow at sunrise', dataset: { makePrompt: '1' } });
  const kind = h('select', { dataset: { makeKind: '1' } }, h('option', { value: 'image' }, 'Picture'), h('option', { value: 'video' }, 'Video (takes 10 to 30 minutes)'));
  const shape = h('select', { dataset: { makeShape: '1' } }, [['1024x1024', 'Square'], ['832x1216', 'Tall'], ['1216x832', 'Wide']].map(([v, l]) => h('option', { value: v }, l)));
  const count = h('select', { dataset: { makeCount: '1' }, 'aria-label': 'How many' }, h('option', { value: '1' }, 'One'), h('option', { value: '4' }, 'Four to choose from'));
  kind.onchange = () => { shape.style.display = count.style.display = kind.value === 'video' ? 'none' : ''; };
  const who = castChips(say, castIO);
  modal({ title: 'Make a picture or video', body: h('div', { style: { display: 'grid', gap: '10px' } }, say, who.el, h('div', { class: 'row', style: { gap: '8px' } }, kind, shape, count)), buttons: [{ label: 'Cancel' }, { label: 'Make it', primary: true, onclick: async () => {
    if (!say.value.trim()) { toast('Describe it first.', 'err'); return false; }
    if (S.settings.comfyEnabled === false) { toast('ComfyUI is turned off in Settings.', 'err'); return false; }
    const from = S.moves, c = await api('chats:create', { model: S.settings.defaultModel || S.settings.recentModels?.[0] || chatModels()[0]?.name || '' }), [w, ht] = shape.value.split('x').map(Number);
    await api('image:generate', { chatId: c.id, prompt: say.value.trim(), kind: kind.value, cast: who.ids(), ...(kind.value === 'image' ? { width: w, height: ht, count: Number(count.value) } : {}) });
    await openMade(from, c.id);
  } }] });
}

// ---------- setup guide ----------
async function setupSteps() {
  const quiet = (p) => p.catch(() => null);
  const [models, col, cmf, phone] = await Promise.all([quiet(api('models:list')), quiet(api('colibri:status')), quiet(api('comfy:status')), quiet(api('remote:status'))]);
  const n = (models?.models || []).filter((m) => !m.embedding && m.provider !== 'colibri').length, paired = (phone?.devices || []).length;
  return [
    { id: 'ollama', name: 'Ollama, for chatting', ok: !!models && !models.error && n > 0, text: !models || models.error ? 'Ollama is not answering. Install or start it, then check again.' : n ? `Running, with ${n} model${n === 1 ? '' : 's'}.` : 'Running, but it has no models yet. Download one on the Models screen.', go: 'models', btn: 'Models' },
    { id: 'colibri', name: 'Colibri, for very large models', optional: true, ok: !!col?.installed, text: col?.running ? 'Running.' : col?.installed ? 'Installed. It starts by itself when you use one of its models.' : 'Not installed. You only need it for models that are too big for your graphics card.', go: 'models', btn: 'Models' },
    { id: 'comfy', name: 'ComfyUI, for pictures and videos', optional: true, ok: !!(cmf?.enabled && (cmf.running || cmf.installed)), text: cmf?.running ? 'Running.' : cmf?.enabled === false ? 'Switched off in Settings.' : cmf?.installed ? 'Found. It starts by itself when you ask for a picture.' : 'Not found. Choose its folder in Settings.', go: 'settings', btn: 'Settings' },
    { id: 'phone', name: 'Your phone', optional: true, ok: paired > 0, text: paired ? `${paired} phone${paired === 1 ? '' : 's'} paired.` : phone?.enabled ? 'Phone access is on, but no phone is paired yet.' : 'Use the app from your phone. Switch on Phone access in Settings and pair it.', go: 'settings', btn: 'Settings' },
  ];
}
function stepRow(s, close) {
  return h('div', { class: 'row setupstep', dataset: { setup: s.id, ok: s.ok ? '1' : '' } }, h('span', { class: 'pill ' + (s.ok ? 'ok' : s.optional ? '' : 'err') }, s.ok ? 'Ready' : s.optional ? 'Optional' : 'Needed'),
    h('div', { class: 'grow' }, h('b', {}, s.name), h('div', { class: 'faint', style: { fontSize: '12.5px' } }, s.text)), s.ok ? null : h('button', { class: 'btn sm', onclick: () => { close?.(); go(s.go); } }, s.btn));
}
async function drawSetup(box) {
  const steps = await setupSteps(); if (!box.isConnected) return;
  const done = async () => { S.settings = await api('settings:set', { patch: { setupDone: true } }); clear(box); };
  if (steps.every((s) => s.ok)) return done();
  clear(box).append(h('div', { class: 'card', dataset: { setupCard: '1' }, style: { marginBottom: '14px' } }, h('div', { class: 'row' }, h('h3', { style: { flex: 1, margin: 0 } }, `Setup: ${steps.filter((s) => s.ok).length} of ${steps.length} ready`), h('button', { class: 'btn sm', dataset: { setupHide: '1' }, onclick: done }, 'Hide this')), steps.map((s) => stepRow(s))));
}
async function setupGuide() {
  const body = h('div', { dataset: { setupGuide: '1' } }, h('div', { class: 'faint' }, 'Checking…'));
  const m = modal({ title: 'Setup guide', body, buttons: [{ label: 'Check again', onclick: async () => { await fill(); return false; } }, { label: 'Done', primary: true }] });
  const fill = async () => { const steps = await setupSteps(); clear(body).append(...steps.map((s) => stepRow(s, m.close))); };
  await fill();
}
