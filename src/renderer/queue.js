// =============== POST QUEUE ===============
const QKIND = { youtube: 'YouTube', tiktok: 'TikTok', facebook: 'Facebook Page', instagram: 'Instagram' };
const QCHECK = { pending: ['', 'Will be checked shortly'], recheck: ['', 'Will be checked again shortly'], processing: ['', 'Still processing there'], ok: ['ok', 'Confirmed on the account'], missing: ['err', 'Not found on the account'], problem: ['err', 'Rejected'], slow: ['warn', 'Still processing after a long time'], unknown: ['warn', 'Could not confirm'] };
const QSTATE = { waiting: ['', 'Waiting'], posting: ['', 'Uploading…'], posted: ['ok', 'Posted'], failed: ['err', 'Failed'], missed: ['err', 'Missed'], unknown: ['err', 'Check account'] };
const QPRIV = {
  youtube: [['private', 'Private'], ['unlisted', 'Unlisted'], ['public', 'Public']],
  tiktok: [['SELF_ONLY', 'Private (only you)'], ['MUTUAL_FOLLOW_FRIENDS', 'Friends'], ['FOLLOWER_OF_CREATOR', 'Followers'], ['PUBLIC_TO_EVERYONE', 'Everyone']],
  facebook: [['draft', 'Unpublished (Page admins only)'], ['public', 'Public']],
};
// the half-written post is kept while you look at other screens
const QForm = { open: false, path: '', when: '', about: '', model: '', sel: {}, title: '', from: '' };
let qLast = null, qFormEl = null; // the last post you approved: the next clip starts with the same accounts, a day later
// what an account's fields start with: private where that is possible, and the name of the clip when it has one
const qFresh = (a) => { const t = QForm.title; return a.platform === 'youtube' ? { privacy: 'private', title: t.slice(0, 100) } : a.platform === 'tiktok' ? { privacy: 'SELF_ONLY', title: t } : a.platform === 'facebook' ? { visibility: 'draft', title: t } : { caption: t }; };
// a finished clip becomes a post that is filled in for you. Nothing goes out before you approve it.
async function qSetUp(d, accounts) {
  if (!accounts.length) return toast('Connect YouTube, TikTok, Facebook or Instagram first, on the Connectors screen.', 'err');
  const next = qLast ? qLast.when + 86400000 : 0;
  Object.assign(QForm, { open: true, title: d.name, from: d.from, path: `${S.dataDir}\\images\\${d.file}`, about: [d.name, d.about].filter(Boolean).join('\n'), when: qLocal(next > Date.now() ? next : Date.now() + 3600000), sel: {} });
  for (const a of accounts) if (qLast?.sel[a.id]) QForm.sel[a.id] = { ...qFresh(a), ...qLast.sel[a.id], ...(d.from === qLast.from ? {} : { made_for_kids: undefined }) };
  await viewQueue(); $('[data-q-form]')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
}

const qLocal = (ms) => { const d = new Date(ms); return new Date(ms - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
const qWhen = (ms) => new Date(ms).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const qName = (p) => String(p).split(/[\\/]/).pop();
const qSelect = (options, value, onchange) => { const s = h('select', { style: { width: 'auto', maxWidth: '100%' }, onchange: (e) => onchange(e.target.value) }, options.map(([v, l]) => h('option', { value: v }, l))); s.value = value; return s; };

function qAccountBox(a) {
  const f = QForm.sel[a.id];
  const box = h('div', { style: { border: '1px solid var(--border)', borderRadius: '10px', padding: '10px 12px', display: 'grid', gap: '8px' } });
  const head = h('label', { class: 'row', style: { cursor: 'pointer' } },
    h('input', { type: 'checkbox', checked: f ? true : false, onchange: (e) => { if (e.target.checked) QForm.sel[a.id] = qFresh(a); else delete QForm.sel[a.id]; viewQueue(); } }),
    h('span', { class: 'pill' }, QKIND[a.platform]), h('b', {}, a.label));
  box.append(head);
  if (!f) return box;
  const input = (key, placeholder, max) => h('input', { value: f[key] || '', placeholder, maxlength: max, style: { width: '100%' }, oninput: (e) => (f[key] = e.target.value) });
  const area = (key, placeholder) => { const t = h('textarea', { rows: 3, placeholder, style: { width: '100%' }, oninput: (e) => (f[key] = e.target.value) }); t.value = f[key] || ''; return t; };
  const who = (key) => h('div', { class: 'row' }, h('span', { class: 'faint', style: { whiteSpace: 'nowrap', minWidth: '110px' } }, 'Who can see it'), qSelect(QPRIV[a.platform], f[key], (v) => (f[key] = v)));
  if (a.platform === 'youtube') {
    box.append(input('title', 'Title', 100), area('description', 'Description'), who('privacy'),
      h('div', { class: 'row' }, h('span', { class: 'faint', style: { whiteSpace: 'nowrap', minWidth: '110px' } }, 'Made for kids?'), qSelect([['', 'Choose…'], ['no', 'No, not made for kids'], ['yes', 'Yes, made for kids']], f.made_for_kids === true ? 'yes' : f.made_for_kids === false ? 'no' : '', (v) => (f.made_for_kids = v ? v === 'yes' : undefined))));
  } else if (a.platform === 'tiktok') box.append(area('title', 'Caption and hashtags'), who('privacy'));
  else if (a.platform === 'facebook') box.append(input('title', 'Title', 250), area('description', 'Description'), who('visibility'));
  else box.append(area('caption', 'Caption and hashtags'), h('div', { class: 'faint', style: { fontSize: '12.5px' } }, 'Instagram Reels are public as soon as they post.'));
  return box;
}

function qForm(accounts) {
  const models = chatModels().filter((m) => !String(m.name).startsWith('comfy::'));
  if (!models.some((m) => m.name === QForm.model)) QForm.model = (models.find((m) => m.name === pickDefaultModel()) || models[0])?.name || ''; // your usual model, as for a new chat
  const pick = h('button', { class: 'btn', onclick: async () => { const p = await api('queue:pickFile'); if (p) { Object.assign(QForm, { path: p, title: '', from: '' }); viewQueue(); } } }, icon('folder', 13), QForm.path ? 'Change video' : 'Choose a video');
  const about = h('textarea', { rows: 2, placeholder: 'What happens in this video? The model writes titles and captions from this (it cannot watch the file).', style: { width: '100%' }, oninput: (e) => (QForm.about = e.target.value) });
  about.value = QForm.about;
  const chosen = () => accounts.filter((a) => QForm.sel[a.id]);
  const draft = h('button', { class: 'btn sm' }, icon('sparkles', 13), 'Draft titles and captions');
  draft.onclick = async () => {
    const list = chosen();
    if (!list.length) return toast('Tick at least one account first.', 'err');
    draft.disabled = true; draft.textContent = 'Writing…';
    try {
      const r = await api('queue:draft', { model: QForm.model, about: QForm.about, targets: list.map((a) => ({ platform: a.platform, label: a.label })) });
      list.forEach((a, i) => {
        const f = QForm.sel[a.id], d = r[i];
        if (!f) return;
        if (a.platform === 'instagram') f.caption = d.caption;
        else if (a.platform === 'tiktok') f.title = d.caption || d.title;
        else { f.title = d.title; f.description = d.caption; }
      });
    } catch (e) { toast(cleanErr(e).slice(0, 300), 'err'); }
    if (S.view === 'queue') viewQueue();
  };
  const when = h('input', { type: 'datetime-local', style: { width: 'auto' }, value: QForm.when, oninput: (e) => (QForm.when = e.target.value) });
  const submit = async (now) => {
    const list = chosen();
    if (!QForm.path) return toast('Choose a video first.', 'err');
    if (!list.length) return toast('Tick at least one account.', 'err');
    const at = now ? Date.now() : new Date(QForm.when).getTime();
    if (!at) return toast('Choose a date and time.', 'err');
    const vis = (a) => (a.platform === 'instagram' ? 'public' : QPRIV[a.platform].find((o) => o[0] === (QForm.sel[a.id].privacy || QForm.sel[a.id].visibility))?.[1]);
    const summary = `${QForm.title ? `“${QForm.title}”` : qName(QForm.path)} will be uploaded ${now ? 'now' : 'on ' + qWhen(at)} to: ${list.map((a) => `${QKIND[a.platform]} “${a.label}” (${vis(a)})`).join('; ')}.`;
    if (!(await confirmBox(now ? 'Post this now?' : 'Approve this post?', summary, now ? 'Post now' : 'Approve and queue', false))) return;
    try {
      await api('queue:add', { post: { path: QForm.path, when: at, targets: list.map((a) => ({ accountId: a.id, fields: QForm.sel[a.id] })) } });
      qLast = { when: at, from: QForm.from, sel: Object.fromEntries(list.map((a) => { const { privacy, visibility, made_for_kids } = QForm.sel[a.id]; return [a.id, JSON.parse(JSON.stringify({ privacy, visibility, made_for_kids }))]; })) };
      Object.assign(QForm, { open: false, path: '', when: '', about: '', sel: {}, title: '', from: '' });
      toast(now ? 'Uploading. This can take a few minutes.' : 'Queued.');
    } catch (e) { toast(cleanErr(e), 'err'); }
    viewQueue();
  };
  return h('div', { class: 'card', dataset: { qForm: '1' }, style: { display: 'grid', gap: '12px' } },
    h('div', { class: 'row' }, pick, h('span', { class: 'faint', title: QForm.path }, QForm.path ? QForm.title || qName(QForm.path) : 'No video chosen')),
    h('b', {}, 'Accounts'), ...accounts.map(qAccountBox),
    about, h('div', { class: 'row', style: { flexWrap: 'wrap' } }, qSelect(models.map((m) => [m.name, m.name]), QForm.model, (v) => (QForm.model = v)), draft),
    h('div', { class: 'row', style: { flexWrap: 'wrap' } }, h('span', { class: 'faint', style: { whiteSpace: 'nowrap' } }, 'Post at'), when,
      accounts.some((a) => a.platform === 'youtube') ? h('button', { class: 'btn', dataset: { besttimes: '1' }, title: 'Suggest a day and time from how your recent YouTube videos did', onclick: () => qBestTimes(accounts, chosen, when) }, 'Best times') : null,
      h('button', { class: 'btn primary', onclick: () => submit(false) }, 'Approve and queue'),
      h('button', { class: 'btn', onclick: () => submit(true) }, 'Post now'),
      h('button', { class: 'btn ghost', onclick: () => { QForm.open = false; viewQueue(); } }, 'Cancel')));
}

// best times to post, from how the account's recent videos did (YouTube accounts)
async function qBestTimes(accounts, chosen, whenInput) {
  const yts = (chosen().filter((a) => a.platform === 'youtube').length ? chosen() : accounts).filter((a) => a.platform === 'youtube');
  if (!yts.length) return toast('Connect a YouTube account to get suggestions.', 'err');
  const body = h('div', { style: { display: 'grid', gap: '12px' }, dataset: { bestBody: '1' } }, h('div', { class: 'muted' }, 'Looking at your recent videos…'));
  const m = modal({ title: 'Best times to post', wide: true, body, buttons: [{ label: 'Close' }] });
  clear(body);
  for (const a of yts) {
    const box = h('div', { style: { display: 'grid', gap: '6px' } }, h('b', {}, `YouTube · ${a.label}`), h('div', { class: 'muted' }, 'Reading…'));
    body.append(box);
    let r; try { r = await api('social:bestTimes', { accountId: a.id }); } catch (e) { r = { ok: false, reason: cleanErr(e) }; }
    clear(box).append(h('b', {}, `YouTube · ${a.label}`));
    if (!r.ok) { box.append(h('div', { class: 'muted' }, r.reason)); continue; }
    if (!r.slots.length) box.append(h('div', { class: 'muted' }, r.note));
    for (const s of r.slots) box.append(h('button', { class: 'btn', dataset: { slot: String(s.at) }, style: { justifyContent: 'flex-start', textAlign: 'left' }, onclick: () => { QForm.when = qLocal(s.at); whenInput.value = QForm.when; m.close(); } },
      `${s.dayName} ${s.part}, about ${new Date(2000, 0, 1, s.hour).toLocaleTimeString([], { hour: 'numeric' })} · about ${s.score}× the views of the videos around it (${s.n} videos) · next: ${qWhen(s.at)}`));
    box.append(h('div', { class: 'faint', style: { fontSize: '12.5px' } }, `Based on your last ${r.used} videos. It is a hint, not a promise.`));
  }
}

function qCard(it) {
  const busy = it.targets.some((t) => t.status === 'posting');
  const again = it.targets.filter((t) => ['failed', 'missed', 'unknown', 'waiting'].includes(t.status));
  const run = async () => {
    const tried = again.some((t) => t.status === 'failed' || t.status === 'unknown');
    if (!(await confirmBox('Post now?', `${it.name || qName(it.path)} will be uploaded now to: ${again.map((t) => `${QKIND[t.platform]} “${t.label}”`).join('; ')}.${tried ? ' A try has already failed or been cut off: check those accounts first so it does not post twice.' : ''}`, 'Post now', false))) return;
    try { await api('queue:run', { id: it.id }); } catch (e) { toast(cleanErr(e), 'err'); }
  };
  return h('div', { class: 'card qitem', style: { display: 'grid', gap: '8px' } },
    h('div', { class: 'row' }, h('div', { style: { flex: 1, minWidth: 0 } }, h('b', { title: it.path }, it.name || qName(it.path)), h('div', { class: 'faint', style: { fontSize: '12.5px' } }, qWhen(it.when))),
      again.length && !busy ? h('button', { class: 'btn sm', onclick: run }, 'Post now') : null,
      it.targets.some((t) => t.status === 'posted' && t.check) ? h('button', { class: 'btn sm ghost', title: 'Look the post up on the account again', onclick: async () => { try { await api('queue:check', { id: it.id }); } catch (e) { toast(cleanErr(e), 'err'); } } }, 'Check again') : null,
      busy ? null : h('button', { class: 'btn sm ghost', onclick: async () => { if (await confirmBox('Remove from the queue?', 'The video file stays on your PC, and anything already posted stays posted.', 'Remove')) { await api('queue:remove', { id: it.id }); viewQueue(); } } }, 'Remove')),
    ...it.targets.map((t) => h('div', {},
      h('div', { class: 'row' }, h('span', { class: 'pill ' + QSTATE[t.status][0] }, QSTATE[t.status][1]), h('span', {}, `${QKIND[t.platform]} · ${t.label}`), h('span', { class: 'faint', style: { fontSize: '12.5px' } }, t.fields.title || t.fields.caption || '')),
      t.result ? h('div', { class: 'faint', style: { fontSize: '12.5px', whiteSpace: 'pre-wrap', margin: '2px 0 0 4px' } }, t.result) : null,
      t.status === 'posted' && t.check && QCHECK[t.check.state] ? h('div', { class: 'row', 'data-check': t.check.state, style: { margin: '2px 0 0 4px' } }, h('span', { class: 'pill ' + QCHECK[t.check.state][0] }, QCHECK[t.check.state][1]), t.check.note ? h('span', { class: 'faint', style: { fontSize: '12.5px' } }, t.check.note) : null) : null)));
}

let qDraw = 0;
// live: something changed by itself, so the form you may be typing in stays the same one
async function viewQueue(live) {
  const mine = ++qDraw;
  const [items, social, held, drafts] = await Promise.all([api('queue:list'), api('social:status'), api('pause:get'), api('queue:drafts')]);
  if (mine !== qDraw || S.view !== 'queue') return;
  const scroll = $('#main .page')?.scrollTop || 0;
  const accounts = social.accounts, kept = live && QForm.open && qFormEl?.isConnected ? qFormEl : null, typing = kept?.contains(document.activeElement) ? document.activeElement : null;
  const holdBtn = h('button', { class: 'btn' + (held.queue ? ' primary' : ''), title: held.queue ? 'Let waiting posts go out again' : 'Hold every waiting post without removing any', onclick: async () => { await api('pause:set', { queue: !held.queue }); } }, held.queue ? 'Resume posting' : 'Pause posting');
  const el = page('Post queue', 'Choose a video, approve what will be posted and when, and A. I. Studio uploads it.',
    h('div', { class: 'row' }, items.some((it) => it.targets.some((t) => t.status === 'failed')) ? h('button', { class: 'btn', dataset: { retryfailed: '1' }, title: 'Post every failed one again', onclick: async () => {
      const n = items.filter((it) => it.targets.some((t) => t.status === 'failed')).length;
      if (!(await confirmBox('Retry every failed post?', `${n} post${n === 1 ? '' : 's'} with a failed account will be uploaded again now. A post that also has something waiting, or that may already be up, is left alone.`, 'Retry failed', false))) return;
      try { const r = await api('queue:retryFailed'); toast(r.retried ? `Retrying ${r.retried} post${r.retried === 1 ? '' : 's'}.` + (r.skipped ? ` ${r.skipped} left for you to look at.` : '') : `Nothing was retried. ${r.skipped} need a look first.`); } catch (e) { toast(cleanErr(e), 'err'); }
      viewQueue();
    } }, 'Retry failed') : null, accounts.length ? holdBtn : null, accounts.length && !held.queue ? h('button', { class: 'btn', dataset: { pausehour: '1' }, title: 'Hold posting and scheduled tasks for an hour, then carry on by themselves', onclick: async () => { await api('pause:set', { minutes: 60 }); } }, 'Pause for an hour') : null, !QForm.open && accounts.length ? h('button', { class: 'btn primary', onclick: () => { QForm.open = true; if (!QForm.when) QForm.when = qLocal(Date.now() + 3600000); viewQueue(); } }, icon('plus', 14), 'Add a post') : null));
  const body = $('.page-in', el);
  if (held.queue) body.append(h('div', { class: 'notice', dataset: { held: '1' }, style: { margin: '0 0 12px' } }, 'Posting is paused' + (held.until ? ` until ${new Date(held.until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}, then it resumes by itself` : '') + '. Nothing goes out until ' + (held.until ? 'then or until ' : '') + 'you resume. A post that comes due meanwhile goes out when you resume, unless it is then more than an hour late. Then it is held for you to choose. An upload that had already started will finish.'));
  body.append(h('div', { class: 'hint', style: { margin: '0 0 12px' } }, S.settings.trayMode
    ? 'Posts go out only while this PC is on and A. I. Studio is running. Closing the window keeps it running in the tray while posts are waiting. A post more than an hour late is held for you instead.'
    : 'Posts go out only while A. I. Studio is open: “Keep running in the tray” is off in Settings. A post more than an hour late is held for you instead.'));
  if (!accounts.length) body.append(emptyState('No accounts connected', 'Connect YouTube, TikTok, Facebook or Instagram first.', h('button', { class: 'btn primary', onclick: () => go('connectors') }, 'Open Connectors')));
  else if (QForm.open) { body.append(qFormEl = kept || qForm(accounts)); typing?.focus({ preventScroll: true }); }
  if (drafts.length) body.append(h('h3', {}, 'Waiting for your OK'), h('div', { class: 'hint', style: { margin: '0 0 10px' } }, 'Clips that were made for you. Nothing is posted until you set up a post and approve it.'),
    clipsWaiting(drafts, clipIO, { setUp: (d) => qSetUp(d, accounts), drop: async (d) => { try { await api('queue:dropDraft', { id: d.id }); toast('Taken off this list. The clip stays in your Gallery.'); } catch (e) { toast(cleanErr(e), 'err'); } } }));
  const later = items.filter((it) => it.targets.some((t) => t.status !== 'posted'));
  const done = items.filter((it) => it.targets.every((t) => t.status === 'posted')).reverse();
  if (later.length) body.append(h('h3', {}, 'Queue'), ...later.map(qCard));
  if (done.length) body.append(h('h3', {}, 'Posted'), ...done.slice(0, 30).map(qCard));
  if (accounts.length && !items.length && !drafts.length && !QForm.open) body.append(emptyState('Nothing queued', 'Press “Add a post” to schedule your first video.'));
  el.scrollTop = scroll;
}
