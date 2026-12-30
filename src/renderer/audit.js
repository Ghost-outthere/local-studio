// Audit screen (what the models did through tools), the GPU chip and panel, undo buttons and per-chat shell limits.

const auditWhen = (t) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' });
const AUDIT = { filter: 'flagged', q: '' };

// one line that says what a call did, in plain words
function auditSummary(r) {
  const a = r.args || {};
  if (a._clipped) return a._clipped.slice(0, 160);
  if (a.command) return a.command;
  if (a.path) return (r.tool === 'write_file' || r.tool === 'write_document' ? 'write ' : r.tool === 'edit_file' ? 'edit ' : r.tool === 'read_file' ? 'read ' : '') + a.path;
  const first = Object.values(a).find((v) => typeof v === 'string' && v);
  return first ? String(first) : '';
}

async function viewAudit() {
  const rows = AUDIT.filter === 'rules' ? [] : await api('audit:list', { limit: 400, filter: AUDIT.filter, q: AUDIT.q });
  const st = await api('audit:stats'); if (S.view !== 'audit') return;
  const el = page('Audit', 'Everything the models did through tools: shell commands, file changes and connector calls. Risky ones are flagged so you can look at them. Kept on this PC only.', h('div', { class: 'row', style: { gap: '8px' } }, h('button', { class: 'btn', dataset: { auditExport: '1' }, onclick: (e) => menu(e.currentTarget, [{ label: 'Save as CSV (opens in Excel)', onclick: () => exportAudit('csv') }, { label: 'Save as JSON', onclick: () => exportAudit('json') }]) }, icon('download', 14), 'Export'), h('button', { class: 'btn', onclick: async () => { if (await confirmBox('Clear the audit log?', 'This only removes the record. It does not undo anything the models did.', 'Clear')) { await api('audit:clear'); viewAudit(); } } }, icon('trash', 14), 'Clear')));
  const box = $('.page-in', el);
  const tile = (n, l, bad) => h('div', { class: 'card', style: { flex: 1, textAlign: 'center', padding: '12px' } }, h('div', { style: { fontSize: '24px', fontWeight: 650, color: bad && n ? 'var(--danger)' : '' } }, String(n)), h('div', { class: 'faint', style: { fontSize: '12.5px' } }, l));
  box.append(h('div', { class: 'row', style: { gap: '10px', margin: '6px 0 12px' } }, tile(st.total, 'calls in the last 24 hours'), tile(st.flagged, 'flagged', true), tile(st.denied, 'you said no')));
  const chips = [['flagged', 'Flagged'], ['all', 'Everything'], ['shell', 'Shell'], ['files', 'Files'], ['denied', 'Denied'], ['rules', 'Permissions']];
  const search = h('input', { placeholder: 'Search commands, files, chats', value: AUDIT.q, style: { flex: 1, minWidth: '160px' }, dataset: { auditSearch: '1' } });
  search.addEventListener('input', debounce(() => { AUDIT.q = search.value; viewAudit(); }, 350));
  if (AUDIT.q) setTimeout(() => { search.focus(); search.setSelectionRange(search.value.length, search.value.length); }, 0); // keep typing after the list redraws
  box.append(h('div', { class: 'row', style: { gap: '8px', marginBottom: '12px', flexWrap: 'wrap' } },
    ...chips.map(([k, l]) => h('button', { class: 'btn sm' + (AUDIT.filter === k ? ' primary' : ''), dataset: { auditFilter: k }, onclick: () => { AUDIT.filter = k; viewAudit(); } }, l)), search));
  if (AUDIT.filter === 'rules') { await auditRules(box); return; }
  if (!rows.length) { box.append(emptyState(AUDIT.filter === 'flagged' && !AUDIT.q ? 'Nothing flagged' : 'Nothing here', AUDIT.filter === 'flagged' && !AUDIT.q ? 'No model has done anything that looks risky. Choose Everything to see every call.' : 'No calls match.')); return; }
  const list = h('div', { style: { display: 'grid', gap: '6px' }, dataset: { auditList: '1' } });
  for (const r of rows) {
    const d = h('details', { class: 'tool', dataset: { audit: r.tool } },
      h('summary', {}, icon(/^(run_command|start_program|program_output|run_gpu_job|start_gpu_job)$/.test(r.tool) ? 'tool' : /file|dir|text/.test(r.tool) ? 'file' : 'plug', 14),
        h('span', { class: 'nm' }, r.tool.replace(/_/g, ' ')), h('span', { class: 'ar' }, auditSummary(r).replace(/\s+/g, ' ').slice(0, 160)),
        r.flag ? h('span', { class: 'pill err', title: 'Flagged because it ' + r.flag }, 'flagged: ' + r.flag.split(',')[0]) : null,
        r.decision === 'deny' ? h('span', { class: 'pill warn' }, 'denied') : r.decision === 'auto' ? h('span', { class: 'pill' }, 'allowed by chat limits') : null,
        h('span', { class: 'faint', style: { fontSize: '11.5px', flex: 'none' } }, auditWhen(r.t))),
      r.flag ? h('div', { class: 'errbox', style: { margin: '6px 0' } }, 'Flagged because it ' + r.flag + '.') : null,
      h('div', { class: 'lbl' }, `${r.connector || 'Connector'} · ${r.chat || 'a chat'}${r.model ? ' · ' + r.model.replace(/^colibri::/, 'Colibri ') : ''}${r.unattended ? ' · scheduled run' : ''}`),
      h('div', { class: 'lbl' }, 'What it asked for'), h('pre', {}, JSON.stringify(r.args || {}, null, 2)),
      r.result ? h('div', { class: 'lbl' }, 'What came back') : null, r.result ? h('pre', {}, r.result) : null,
      h('div', { class: 'row', style: { gap: '8px', marginTop: '6px' } },
        r.chatId ? h('button', { class: 'btn sm', onclick: () => openChat(r.chatId) }, 'Open the chat') : null,
        r.undo ? undoButton(r.undo) : null));
    list.append(d);
  }
  box.append(list);
}

// what has been saved to a file
async function exportAudit(format) {
  try {
    const r = await api('audit:export', { filter: AUDIT.filter === 'rules' ? 'all' : AUDIT.filter, q: AUDIT.q, format });
    if (r) toast(`Saved ${r.count} calls to ${r.path}`);
  } catch (e) { toast(cleanErr(e), 'err'); }
}
// what each chat may do without asking, with a way to take it back
async function auditRules(box) {
  const list = await api('rules:list');
  if (!list.length) { box.append(emptyState('Nothing is allowed without asking', 'No chat has been given standing permission. Every tool call that changes something still asks you first.')); return; }
  box.append(h('p', { class: 'faint', style: { margin: '0 0 10px' } }, 'These chats can use these tools without asking you each time. Allowed tools reset when A. I. Studio closes; shell limits stay until you change them.'));
  const wrap = h('div', { style: { display: 'grid', gap: '8px' }, dataset: { rulesList: '1' } });
  for (const c of list) {
    const card = h('div', { class: 'card', dataset: { ruleChat: c.chatId }, style: { padding: '10px 12px' } },
      h('div', { class: 'row' }, h('b', { style: { flex: 1 } }, c.chat), c.project ? h('span', { class: 'faint', style: { fontSize: '12px' } }, c.project) : null,
        h('button', { class: 'btn sm', dataset: { ruleResetAll: c.chatId }, onclick: async () => { await api('rules:revokeAll', { chatId: c.chatId }); viewAudit(); } }, 'Ask every time again')),
      c.shell ? h('div', { style: { marginTop: '6px', fontSize: '13px' } }, 'Shell: ', c.shell.mode === 'project' ? 'runs plain commands inside the project folder without asking' : `runs ${c.shell.allow.length} listed command start(s) without asking`) : null,
      ...c.rules.map((r) => h('div', { class: 'row', style: { padding: '3px 0', fontSize: '13px' } }, h('span', { style: { flex: 1 } }, h('b', {}, r.label), h('span', { class: 'faint' }, ' · ' + r.connector)), h('button', { class: 'btn sm ghost', dataset: { ruleRevoke: r.key }, onclick: async () => { await api('rules:revoke', { chatId: c.chatId, key: r.key }); viewAudit(); } }, 'Revoke'))));
    wrap.append(card);
  }
  box.append(wrap);
}

// ---------- undo ----------
function undoButton(id, label = 'Undo this change') {
  const b = h('button', { class: 'btn sm', dataset: { undo: id }, title: 'Put the file back as it was before the model changed it' }, icon('refresh', 13), label);
  b.onclick = async (e) => {
    e.stopPropagation();
    let r = await api('undo:restore', { id });
    if (r.changed && await confirmBox('The file changed since', r.error + '\n\nUndo anyway?', 'Undo anyway', true)) r = await api('undo:restore', { id, force: true });
    if (r.ok) { b.disabled = true; clear(b).append(icon('check', 13), r.removed ? 'Removed' : 'Restored'); toast(r.removed ? 'The new file was removed' : 'The file was put back as it was'); }
    else if (!r.changed) { toast(r.error || 'Could not undo', 'err'); if (/already/i.test(r.error || '')) { b.disabled = true; b.textContent = 'Already undone'; } }
  };
  return b;
}
function undoGroupButton(group, n, who) { // who: the helper whose changes they are; otherwise a command's
  const b = h('button', { class: 'btn sm', dataset: { undoGroup: group }, title: `Put back the files ${who || 'this command'} changed or removed, and remove the files it created` }, icon('refresh', 13), `Undo ${who ? `what ${who} changed` : "this command's changes"} (${n} file${n === 1 ? '' : 's'})`);
  b.onclick = async () => {
    let r = await api('undo:restoreGroup', { group });
    const stuck = r.skipped.filter((s) => s.changed);
    if (stuck.length && await confirmBox('Files changed since', `${stuck.length} file(s) were changed after ${who ? `${who} was done` : 'the command ran'}. Undo them anyway and lose those later changes?`, 'Undo anyway', true)) r = await api('undo:restoreGroup', { group, force: true });
    toast(`${r.restored} file(s) put back` + (r.skipped.length && !stuck.length ? `, ${r.skipped.length} left alone (${r.skipped[0].error})` : ''), r.skipped.length && !stuck.length ? 'err' : '');
    if (r.restored) { b.disabled = true; b.textContent = 'Undone'; }
  };
  return b;
}
function undoTurnButton(turn, n) {
  const b = h('button', { class: 'btn sm', dataset: { undoTurn: turn }, title: 'Undo every file change this reply made' }, icon('refresh', 13), `Undo all ${n} changes from this reply`);
  b.onclick = async () => {
    if (!(await confirmBox('Undo this whole reply?', `This puts back ${n} file change(s) the model made in this reply.`, 'Undo all', false))) return;
    const r = await api('undo:restoreTurn', { turn });
    const stuck = r.skipped.filter((s) => s.changed);
    toast(`${r.restored} change(s) undone` + (r.skipped.length ? `, ${r.skipped.length} left alone (${r.skipped[0].error})` : ''), r.skipped.length ? 'err' : '');
    if (stuck.length && await confirmBox('Files changed since', `${stuck.length} file(s) were changed after the model wrote them. Undo them anyway and lose those later changes?`, 'Undo anyway', true)) { await api('undo:restoreTurn', { turn, force: true }); toast('Undone'); }
    b.disabled = true;
  };
  return b;
}

// ---------- GPU chip and panel ----------
const GPU = { st: null, timer: 0 };
const mb = (n) => (n >= 1024 ? (n / 1024).toFixed(1) + ' GB' : n + ' MB');
function gpuLine(st) {
  if (!st) return 'GPU';
  const who = st.busy ? 'job running' : st.colibri.running ? 'Colibri' : st.comfy.running ? 'ComfyUI' : st.vram?.usedMB > 2048 ? 'GPU in use' : 'GPU free'; // a chat model or another program holds it
  return `GPU · ${who}${st.vram ? ` · ${(st.vram.usedMB / 1024).toFixed(1)}/${(st.vram.totalMB / 1024).toFixed(0)} GB` : ''}`;
}
async function refreshGpuChip() {
  const chip = $('#gpuChip'); if (!chip) return;
  try {
    GPU.st = await api('gpu:status');
    const st = GPU.st, pct = st.vram ? st.vram.usedMB / st.vram.totalMB : 0;
    clear(chip).append(icon('cpu', 13), h('span', {}, gpuLine(st).replace(/^GPU · /, '')));
    chip.classList.toggle('busy', st.busy || st.runningJobs > 0);
    chip.classList.toggle('hot', pct > 0.9);
    chip.title = 'Who has the graphics card, and background jobs. Click for details.';
  } catch { /* the app is closing */ }
}
function startGpuChip() {
  const chip = $('#gpuChip'); if (!chip) return;
  chip.onclick = () => gpuPanel(chip);
  refreshGpuChip();
  clearInterval(GPU.timer); GPU.timer = setInterval(() => { if (!document.hidden) refreshGpuChip(); }, 6000);
  window.ls.on('gpu:changed', debounce(() => { refreshGpuChip(); if ($('[data-gpu-panel]')) gpuPanel(chip, true); }, 300));
}
async function gpuPanel(anchor, refresh) {
  const st = await api('gpu:status'); GPU.st = st;
  const body = h('div', { dataset: { gpuPanel: '1' }, style: { padding: '12px 14px', width: '370px', maxHeight: '70vh', overflowY: 'auto' } });
  const pct = st.vram ? Math.round((st.vram.usedMB / st.vram.totalMB) * 100) : 0;
  body.append(h('div', { style: { fontWeight: 650, marginBottom: '6px' } }, st.vram ? st.vram.name : 'Graphics card'));
  if (st.vram) body.append(h('div', { class: 'bar', style: { height: '8px', marginBottom: '4px' } }, h('i', { style: { width: pct + '%', background: pct > 90 ? 'var(--danger)' : '' } })), h('div', { class: 'faint', style: { fontSize: '12px', marginBottom: '8px' } }, `${mb(st.vram.usedMB)} used of ${mb(st.vram.totalMB)} (${pct}%)`));
  else body.append(h('div', { class: 'faint', style: { fontSize: '12px', marginBottom: '8px' } }, 'Memory use is not available (needs an NVIDIA card).'));
  const line = (name, on, extra) => h('div', { class: 'row', style: { padding: '3px 0' } }, h('span', { style: { width: '8px', height: '8px', borderRadius: '50%', flex: 'none', background: on ? 'var(--ok, #3fb950)' : 'var(--border)' } }), h('span', { style: { flex: 1 } }, name), h('span', { class: 'faint', style: { fontSize: '12px' } }, extra));
  body.append(line('Colibri (chat model)', st.colibri.running, st.colibri.running ? (st.colibri.left ? 'reading a stopped question' : st.colibri.active ? 'answering' : 'idle') : 'not loaded'), line('ComfyUI (pictures and video)', st.comfy.running, st.comfy.running ? 'running' : 'not running'));
  if (st.busy) body.append(h('div', { class: 'notice', style: { margin: '8px 0' } }, `${st.holder} is using the card. Colibri chats wait until it finishes.`));
  body.append(h('div', { class: 'row', style: { gap: '8px', margin: '10px 0' } },
    h('button', { class: 'btn sm', dataset: { gpuFree: '1' }, title: 'Unload Colibri, ComfyUI’s models and any loaded Ollama models', onclick: async (e) => {
      const b = e.currentTarget; b.disabled = true;
      try { const r = await api('gpu:free', {}); if (r.ok) toast(r.did.length ? r.did.join(', ') : 'Nothing was loaded'); else toast(r.error, 'err'); } catch (err) { toast(cleanErr(err), 'err'); }
      closePopover(); refreshGpuChip();
    } }, 'Free the GPU now'),
    h('button', { class: 'btn sm', dataset: { gpuTest: '1' }, title: 'Unloads Colibri, starts and closes ComfyUI, and brings Colibri back, with timings', onclick: async (e) => {
      const b = e.currentTarget; b.disabled = true; b.textContent = 'Testing… this can take a minute or two';
      let r; try { r = await api('gpu:test'); } catch (err) { r = { ok: false, error: cleanErr(err), steps: [] }; }
      GPU.test = r; gpuPanel(anchor, true); refreshGpuChip();
    } }, 'Test the handoff'),
    h('button', { class: 'btn sm', onclick: () => { closePopover(); go('models'); } }, 'Models')));
  if (GPU.test) {
    const t = GPU.test;
    body.append(h('div', { class: 'card', dataset: { gpuTestResult: '1' }, style: { padding: '8px 10px', marginBottom: '8px' } },
      h('div', { class: 'row' }, h('b', { style: { flex: 1 } }, t.error ? 'Could not run the test' : t.ok ? 'Handoff works' : 'Handoff has a problem'), h('button', { class: 'btn sm ghost', onclick: () => { GPU.test = null; gpuPanel(anchor, true); } }, 'Hide')),
      t.error ? h('div', { class: 'errbox', style: { margin: '4px 0' } }, t.error) : null,
      ...(t.steps || []).map((s) => h('div', { class: 'row', style: { padding: '2px 0', fontSize: '12.5px', alignItems: 'flex-start' } }, h('span', { style: { width: '16px', flex: 'none', color: s.ok === false ? 'var(--danger)' : s.ok ? 'var(--ok, #3fb950)' : 'var(--muted)' } }, s.ok === false ? '✗' : s.ok ? '✓' : '–'), h('span', { style: { flex: 1 } }, h('b', {}, s.name), h('span', { class: 'faint' }, ' ' + s.detail)), h('span', { class: 'faint' }, s.ms ? (s.ms / 1000).toFixed(1) + ' s' : '')))));
  }
  // background jobs
  body.append(h('div', { class: 'row', style: { margin: '10px 0 4px' } }, h('div', { class: 'field-l', style: { flex: 1, margin: 0 } }, 'Background GPU jobs'),
    h('button', { class: 'btn sm ghost', dataset: { statsOpen: '1' }, title: 'Card time, success rate and slow or failing templates', onclick: () => showStats() }, 'Stats'),
    st.jobs.some((j) => ['waiting', 'queued', 'running'].includes(j.status)) ? h('button', { class: 'btn sm', dataset: { tlOpen: '1' }, title: 'When each job should start and finish', onclick: () => showTimeline(anchor) }, 'Queue timeline') : null));
  if (!st.jobs.length) body.append(h('div', { class: 'faint', style: { fontSize: '12.5px' } }, 'None yet. When a model starts one, it shows here with a Stop button, and you get a message when it finishes.'));
  // running first, then the queue in the order it will run, then what has finished (newest first)
  const ordered = [...st.jobs.filter((j) => j.status === 'running'), ...st.jobs.filter((j) => j.movable).reverse(), ...st.jobs.filter((j) => j.status !== 'running' && !j.movable)];
  const queue = ordered.filter((j) => j.movable);
  for (const j of ordered) {
    const live = ['waiting', 'queued', 'running'].includes(j.status);
    const qi = queue.indexOf(j);
    body.append(h('div', { class: 'card', dataset: { job: j.id }, style: { padding: '8px 10px', marginBottom: '6px' } },
      h('div', { class: 'row' }, h('b', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, j.title),
        h('span', { class: 'pill ' + ({ done: 'ok', failed: 'err', running: 'acc' }[j.status] || 'warn') }, j.status),
        live ? h('button', { class: 'btn sm danger', onclick: async () => { await api('jobs:stop', { id: j.id }); gpuPanel(anchor, true); } }, 'Stop') : null),
      j.movable ? h('div', { class: 'row', style: { gap: '6px', margin: '4px 0', flexWrap: 'wrap' } },
        h('span', { class: 'faint', style: { fontSize: '12px' } }, `#${qi + 1} in line`),
        h('button', { class: 'btn sm ghost', dataset: { jobUp: j.id }, disabled: qi === 0, title: 'Run earlier', onclick: async () => { await api('jobs:move', { id: j.id, dir: -1 }); gpuPanel(anchor, true); } }, '↑'),
        h('button', { class: 'btn sm ghost', dataset: { jobDown: j.id }, disabled: qi === queue.length - 1, title: 'Run later', onclick: async () => { await api('jobs:move', { id: j.id, dir: 1 }); gpuPanel(anchor, true); } }, '↓'),
        j.runAt ? h('button', { class: 'btn sm', dataset: { jobNow: j.id }, onclick: async () => { await api('jobs:schedule', { id: j.id, at: 0 }); gpuPanel(anchor, true); } }, 'Run now')
          : h('button', { class: 'btn sm', dataset: { jobTonight: j.id }, title: `Hold it until ${st.nightHour}:00`, onclick: async () => { await api('jobs:schedule', { id: j.id, night: true }); gpuPanel(anchor, true); } }, 'Run tonight')) : null,
      !live && j.status !== 'done' ? h('div', { class: 'row', style: { gap: '6px', margin: '4px 0' } },
        h('button', { class: 'btn sm', dataset: { jobRetry: j.id }, onclick: async () => { await api('jobs:retry', { id: j.id, resume: j.status === 'interrupted' }); gpuPanel(anchor, true); } }, j.status === 'interrupted' ? 'Resume' : 'Retry'),
        j.status === 'failed' || j.status === 'stopped' ? h('button', { class: 'btn sm ghost', dataset: { jobResume: j.id }, title: 'Run it again with LS_JOB_RESUME=1 set, for scripts that skip finished work', onclick: async () => { await api('jobs:retry', { id: j.id, resume: true }); gpuPanel(anchor, true); } }, 'Resume where it stopped') : null) : null,
      (j.warnings || []).length ? h('div', { class: 'notice', dataset: { jobWarn: j.id }, style: { margin: '4px 0', fontSize: '12px' } }, j.warnings.join(' ')) : null,
      j.paused ? h('div', { class: 'notice', dataset: { jobPaused: j.id }, style: { margin: '4px 0', fontSize: '12px' } }, `Paused: ${j.pausedWhy}. It carries on by itself.`) : null,
      j.stalled ? h('div', { class: 'errbox', dataset: { jobStalled: j.id }, style: { margin: '4px 0', fontSize: '12px' } }, `Nothing printed for ${j.quiet} minutes. It may be stuck.`) : null,
      j.why ? h('div', { class: 'errbox', dataset: { jobWhy: j.id }, style: { margin: '4px 0', fontSize: '12px' } }, h('b', {}, j.why.reason), h('div', {}, j.why.fix)) : null,
      j.bytes ? h('div', { class: 'faint', dataset: { jobBytes: j.id }, style: { fontSize: '12px' } }, `Wrote ${fmtBytes(j.bytes)}`) : null,
      j.memo ? h('div', { class: 'notice', dataset: { jobMemo: j.id }, style: { margin: '4px 0', fontSize: '12px' } }, [j.memo.text, ...(j.memo.tags || []).map((t) => '#' + t)].filter(Boolean).join(' ')) : null,
      j.status === 'running' && j.progress != null ? h('div', { class: 'bar', dataset: { jobBar: j.id }, style: { height: '6px', margin: '6px 0 2px' } }, h('i', { style: { width: j.progress + '%' } })) : null,
      h('div', { class: 'faint', style: { fontSize: '12px' } }, `${j.status === 'running' && j.progress != null ? j.progress + '%' + (j.eta ? ' · about ' + (j.eta >= 90 ? Math.round(j.eta / 60) + ' min' : j.eta + ' s') + ' left' : '') + ' · ' : ''}${j.note} ${j.ended ? ago(j.ended) : j.begun ? 'running ' + Math.max(1, Math.round((Date.now() - j.begun) / 60000)) + ' min' : ''}`.trim()),
      !live && j.tail ? h('details', {}, h('summary', { class: 'faint', style: { fontSize: '12px', cursor: 'pointer' } }, 'End of its output'), h('pre', { style: { maxHeight: '140px', overflow: 'auto', fontSize: '11.5px' } }, j.tail.slice(-1200))) : null,
      h('div', { class: 'row', style: { gap: '6px', marginTop: '4px' } },
        j.chatId ? h('button', { class: 'btn sm ghost', onclick: () => { closePopover(); openChat(j.chatId); } }, 'Open the chat') : null,
        h('button', { class: 'btn sm ghost', dataset: { jobNote: j.id }, title: 'Add a note or tags to this run', onclick: () => noteForm(j) }, j.memo ? 'Edit note' : 'Note'),
        j.hasLog ? h('button', { class: 'btn sm ghost', dataset: { jobOut: j.id }, title: 'Read everything the job printed', onclick: () => showJobOutput(j.id) }, 'Output') : null,
        j.outDir && !live ? h('button', { class: 'btn sm', dataset: { jobReview: j.id }, title: 'Look at the files it made: keep, discard or send a video to the post queue', onclick: () => showReview(j.id) }, 'Review outputs') : null,
        h('button', { class: 'btn sm ghost', dataset: { jobTpl: j.id }, title: 'Keep this command as a template you can start with one click', onclick: async () => { await api('jobtpl:fromJob', { jobId: j.id }); toast('Saved as a template'); gpuPanel(anchor, true); } }, 'Save as template'))));
  }
  if (st.jobs.some((j) => !['waiting', 'queued', 'running'].includes(j.status))) body.append(h('button', { class: 'btn sm ghost', onclick: async () => { await api('jobs:clear'); gpuPanel(anchor, true); } }, 'Clear finished'));
  // settings that belong here
  body.append(h('div', { class: 'field-l', style: { margin: '12px 0 4px' } }, 'Sharing'),
    h('div', { class: 'row', style: { padding: '3px 0' } }, h('span', { style: { flex: 1 } }, 'Switch Colibri and ComfyUI for me'), toggle(st.handoff, async (v) => { await api('gpu:set', { handoff: v }); refreshGpuChip(); })),
    h('div', { class: 'row', style: { padding: '3px 0' } }, h('span', { style: { flex: 1 } }, 'Unload Colibri when idle for'),
      (() => { const sel = h('select', { dataset: { idleSel: '1' }, onchange: async () => { await api('gpu:set', { idleMin: +sel.value }); toast(+sel.value ? `Colibri will unload after ${sel.value} idle minutes. It starts again when you use it.` : 'Colibri stays loaded'); } }); [[0, 'Never'], [5, '5 minutes'], [10, '10 minutes'], [15, '15 minutes'], [30, '30 minutes'], [60, '1 hour']].forEach(([v, l]) => sel.append(h('option', { value: v, selected: v === st.idleMin }, l))); return sel; })()));
  body.append(await templatesSection(anchor, st));
  body.append(await pipelinesSection(anchor));
  body.append(await watchSection(anchor));
  body.append(await historySection());
  body.append(safeScheduleRow(st.safeState), budgetRow(st.budget), await morningRow(), await quietRow(), await guardRow(), await cleanupSection());
  body.append(h('div', { class: 'row', style: { padding: '3px 0' } }, h('span', { style: { flex: 1 } }, 'Tell me about a job that'),
      (() => { const sel = h('select', { dataset: { alertSel: '1' }, onchange: async () => { await api('jobs:set', { alertDone: sel.value }); } }); [['all', 'finishes or fails'], ['failed', 'fails or stops'], ['off', 'never']].forEach(([v, l]) => sel.append(h('option', { value: v, selected: v === st.alertDone }, l))); return sel; })()),
    h('div', { class: 'row', style: { padding: '3px 0' } }, h('span', { style: { flex: 1 } }, 'Warn when a job prints nothing for'),
      (() => { const sel = h('select', { dataset: { stallSel: '1' }, onchange: async () => { await api('jobs:set', { stallMin: +sel.value }); } }); [[0, 'never'], [10, '10 minutes'], [20, '20 minutes'], [30, '30 minutes'], [60, '1 hour']].forEach(([v, l]) => sel.append(h('option', { value: v, selected: v === st.stallMin }, l))); return sel; })()),
    h('div', { class: 'row', style: { padding: '3px 0' } }, h('span', { style: { flex: 1 } }, 'Safe mode: every action asks first'), toggle(!!st.safe, async (v) => { await api('safe:set', { on: v }); S.safeOn = v; refreshSafeChip(); })));
  body.append(h('div', { class: 'row', style: { padding: '3px 0' } }, h('span', { style: { flex: 1 } }, 'Resume jobs that were running when the app closed'), toggle(st.autoResume, async (v) => { await api('jobs:set', { autoResume: v }); })),
    h('div', { class: 'row', style: { padding: '3px 0' } }, h('span', { style: { flex: 1 } }, '“Run tonight” starts at'),
      (() => { const sel = h('select', { dataset: { nightSel: '1' }, onchange: async () => { await api('jobs:set', { nightHour: +sel.value }); gpuPanel(anchor, true); } }); for (let hr = 0; hr < 24; hr++) sel.append(h('option', { value: hr, selected: hr === st.nightHour }, hr === 0 ? '12 AM' : hr < 12 ? hr + ' AM' : hr === 12 ? '12 PM' : (hr - 12) + ' PM')); return sel; })()));
  if (refresh && $('[data-gpu-panel]')) { const old = $('[data-gpu-panel]'); old.replaceWith(body); return; }
  popover(anchor, body, { align: 'left', up: true });
}

// ---------- project presets (shown in the Connectors popover when the chat has a project folder) ----------
function adoptPreset(c) {
  if (!c?.presetApplied) return;
  Object.assign(S.chat, { shell: c.shell, toolsOff: c.toolsOff, system: c.system, temperature: c.temperature, think: c.think });
  toast('Applied this folder\'s saved setup: ' + c.presetApplied.join(', '));
}
function presetSection(chat) {
  const wrap = h('div', { dataset: { presetBox: '1' }, style: { marginTop: '12px', paddingTop: '10px', borderTop: '1px solid var(--border)' } });
  const draw = async () => {
    const cur = await api('presets:get', { project: chat.project });
    clear(wrap).append(h('div', { class: 'field-l', style: { marginBottom: '4px' } }, 'Project setup'),
      h('p', { class: 'faint', style: { fontSize: '12px', margin: '0 0 6px' } }, cur ? `Saved for this folder: shell ${cur.shell.mode === 'ask' ? 'asks every time' : cur.shell.mode === 'project' ? 'runs inside the project' : 'runs listed commands'}${(cur.toolsOff || []).length ? ', ' + cur.toolsOff.length + ' connector(s) off' : ''}${cur.system ? ', your instructions' : ''}. New chats in this folder start with it.` : 'Save this chat\'s shell limits, switched-off connectors and instructions so new chats in this folder start the same way.'),
      h('div', { class: 'row', style: { gap: '6px', flexWrap: 'wrap' } },
        h('button', { class: 'btn sm', dataset: { presetSave: '1' }, onclick: async () => { await api('presets:save', { chatId: chat.id }); toast('Saved for ' + chat.project); draw(); } }, cur ? 'Update the saved setup' : 'Save this setup for the folder'),
        cur ? h('button', { class: 'btn sm', dataset: { presetApply: '1' }, onclick: async () => { const r = await api('presets:apply', { chatId: chat.id }); Object.assign(chat, { shell: r.chat.shell, toolsOff: r.chat.toolsOff, system: r.chat.system, temperature: r.chat.temperature, think: r.chat.think }); toast(r.did.length ? 'Applied: ' + r.did.join(', ') : 'The saved setup is all defaults'); closePopover(); } }, 'Apply it to this chat') : null,
        cur ? h('button', { class: 'btn sm ghost', dataset: { presetForget: '1' }, onclick: async () => { await api('presets:forget', { project: chat.project }); draw(); } }, 'Forget it') : null));
  };
  draw();
  return wrap;
}

// the tools this chat was allowed to use without asking, in the Connectors popover
function rulesSection(chat) {
  const wrap = h('div', { dataset: { rulesBox: '1' } });
  (async () => {
    const mine = (await api('rules:list')).find((c) => c.chatId === chat.id);
    if (!mine || !mine.rules.length) return;
    wrap.append(h('div', { style: { marginTop: '12px', paddingTop: '10px', borderTop: '1px solid var(--border)' } }, h('div', { class: 'field-l', style: { marginBottom: '4px' } }, 'Allowed without asking in this chat'),
      ...mine.rules.map((r) => h('div', { class: 'row', style: { padding: '2px 0', fontSize: '13px' } }, h('span', { style: { flex: 1 } }, r.label, h('span', { class: 'faint' }, ' · ' + r.connector)), h('button', { class: 'btn sm ghost', dataset: { ruleRevoke: r.key }, onclick: async (e) => { await api('rules:revoke', { chatId: chat.id, key: r.key }); e.currentTarget.closest('.row').remove(); } }, 'Revoke')))));
  })();
  return wrap;
}

// ---------- safe mode chip ----------
async function refreshSafeChip() {
  const chip = $('#safeChip'); if (!chip) return;
  try { S.safeOn = !!(await api('safe:get')); } catch { return; }
  chip.hidden = !S.safeOn;
  if (S.safeOn) clear(chip).append(icon('shield', 13), h('span', {}, 'Safe mode on'));
}
function startSafeChip() {
  const chip = $('#safeChip'); if (!chip) return;
  chip.onclick = async () => { if (await confirmBox('Turn safe mode off?', 'Chats go back to their own limits, and “allow for this chat” works again.', 'Turn off', false)) { await api('safe:set', { on: false }); refreshSafeChip(); } };
  refreshSafeChip();
  window.ls.on('safe:changed', () => refreshSafeChip());
}

// ---------- safe mode hours ----------
function safeScheduleRow(ss) {
  const sch = ss?.schedule || { on: false, from: '22:00', to: '07:00' };
  const from = h('input', { type: 'time', value: sch.from, dataset: { safeFrom: '1' } }), to = h('input', { type: 'time', value: sch.to, dataset: { safeTo: '1' } });
  const save = (on) => api('safe:schedule', { on, from: from.value, to: to.value }).then(() => refreshSafeChip());
  const sw = toggle(!!sch.on, (v) => save(v));
  sw.dataset.safeSched = '1';
  from.onchange = to.onchange = () => save(sw.querySelector?.('input')?.checked ?? sch.on);
  return h('div', { class: 'row', dataset: { safeSchedule: '1' }, style: { padding: '3px 0', gap: '6px', flexWrap: 'wrap' } }, h('span', { style: { flex: '1 0 100%' } }, 'Switch safe mode on by itself from'), from, h('span', {}, 'to'), to, h('span', { style: { marginLeft: 'auto' } }, sw));
}

// ---------- the whole output of a job ----------
async function showJobOutput(id) {
  let o; try { o = await api('jobs:output', { id }); } catch (e) { toast(cleanErr(e), 'err'); return; }
  closePopover();
  const lines = o.text.split(/\r?\n/).slice(-4000), skipped = o.text.split(/\r?\n/).length - lines.length;
  const errSet = new Set(o.errors.map((i) => i - skipped));
  const pre = h('div', { dataset: { outText: '1' }, style: { fontFamily: 'ui-monospace, Consolas, monospace', fontSize: '12px', whiteSpace: 'pre-wrap', wordBreak: 'break-all', maxHeight: '55vh', overflow: 'auto', background: 'var(--bg-2, rgba(127,127,127,.08))', padding: '8px', borderRadius: '8px' } },
    ...lines.map((l, i) => h('div', { class: errSet.has(i) ? 'errline' : '', dataset: { ln: String(i) }, style: errSet.has(i) ? { color: 'var(--danger, #d33)' } : {} }, l || ' ')));
  const q = h('input', { placeholder: 'Search the output', dataset: { outSearch: '1' }, style: { flex: 1 } });
  const count = h('span', { class: 'faint', dataset: { outCount: '1' }, style: { fontSize: '12px' } });
  let hits = [], at = -1;
  const mark = () => {
    const t = q.value.trim().toLowerCase(); hits = [];
    [...pre.children].forEach((d, i) => { const m = !!t && lines[i].toLowerCase().includes(t); d.style.background = m ? 'rgba(255,200,0,.25)' : ''; if (m) hits.push(d); });
    at = -1; count.textContent = t ? `${hits.length} match${hits.length === 1 ? '' : 'es'}` : '';
  };
  const next = () => { if (!hits.length) return; at = (at + 1) % hits.length; hits[at].scrollIntoView({ block: 'center' }); count.textContent = `${at + 1} of ${hits.length}`; };
  q.addEventListener('input', mark); q.addEventListener('keydown', (e) => { if (e.key === 'Enter') next(); });
  const jump = () => { const e = [...pre.querySelectorAll('.errline')].pop(); if (e) { e.scrollIntoView({ block: 'center' }); e.style.outline = '2px solid currentColor'; } else toast('No error lines found'); };
  modal({ wide: true, title: o.title, body: h('div', { style: { display: 'grid', gap: '8px' } },
    h('div', { class: 'row', style: { gap: '6px' } }, q, count, h('button', { class: 'btn sm', dataset: { outNext: '1' }, onclick: next }, 'Next'), h('button', { class: 'btn sm', dataset: { outJump: '1' }, disabled: !o.errors.length, onclick: jump }, o.errors.length ? `Jump to error (${o.errors.length})` : 'No errors')),
    o.truncated || skipped > 0 ? h('div', { class: 'faint', style: { fontSize: '12px' } }, 'Showing the end of a long output.') : null, pre) });
  pre.scrollTop = pre.scrollHeight;
}

// ---------- daily time limit ----------
function budgetRow(b) {
  b = b || { cap: 0, used: 0 };
  const sel = h('select', { dataset: { budgetSel: '1' }, onchange: async () => { await api('jobs:set', { budgetMin: +sel.value }); toast(+sel.value ? 'Daily limit saved' : 'No daily limit'); } });
  [[0, 'no limit'], [120, '2 hours'], [240, '4 hours'], [360, '6 hours'], [480, '8 hours'], [720, '12 hours']].forEach(([v, l]) => sel.append(h('option', { value: v, selected: v === b.cap }, l)));
  const hm = (m) => (m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`);
  return h('div', { class: 'row', dataset: { budgetRow: '1' }, style: { padding: '3px 0', gap: '6px', flexWrap: 'wrap' } }, h('span', { style: { flex: 1 } }, 'Most card time for jobs in 24 hours'), sel,
    b.cap ? h('span', { class: 'faint', dataset: { budgetUsed: '1' }, style: { fontSize: '12px', width: '100%' } }, `Used ${hm(b.used)} of ${hm(b.cap)}${b.left <= 0 ? '. New jobs wait until time frees up.' : ''}`) : null);
}

// ---------- morning report ----------
async function morningRow() {
  const m = await api('report:state');
  const time = h('input', { type: 'time', value: m.time, dataset: { morningTime: '1' }, onchange: () => api('report:set', { time: time.value }) });
  const sw = toggle(!!m.on, (v) => api('report:set', { on: v, time: time.value })); sw.dataset.morningOn = '1';
  return h('div', { class: 'row', dataset: { morningRow: '1' }, style: { padding: '3px 0', gap: '6px', flexWrap: 'wrap' } }, h('span', { style: { flex: '1 1 auto' } }, 'Send a morning report at'), time, sw,
    h('button', { class: 'btn sm ghost', dataset: { morningShow: '1' }, onclick: async () => { const r = m.last && !Date.now() ? m.last : await api('report:build'); modal({ title: 'Overnight', body: h('div', { dataset: { morningText: '1' }, style: { display: 'grid', gap: '4px' } }, h('b', {}, r.headline), ...r.lines.map((l) => h('div', { style: { fontSize: '13px' } }, l))) }); } }, 'Show now'));
}

// ---------- keeping output folders tidy ----------
async function cleanupSection() {
  const rules = await api('cleanup:list');
  const wrap = h('div', { dataset: { cleanBox: '1' }, style: { marginTop: '12px' } }, h('div', { class: 'field-l', style: { margin: '0 0 4px' } }, 'Keep folders tidy'));
  if (!rules.length) wrap.append(h('div', { class: 'faint', style: { fontSize: '12.5px' } }, 'Keep only the newest pictures and clips in a folder a job writes to. You see what would go first.'));
  const fmt = (b) => (b > 1073741824 ? (b / 1073741824).toFixed(1) + ' GB' : Math.round(b / 1048576) + ' MB');
  for (const r of rules) wrap.append(h('div', { class: 'row', dataset: { rule: r.id }, style: { padding: '3px 0', gap: '6px' } }, h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: r.dir }, `${r.name} · newest ${r.keep}`),
    h('button', { class: 'btn sm', dataset: { ruleClean: r.id }, onclick: async () => {
      try {
        const p = await api('cleanup:preview', { id: r.id });
        if (!p.count) { toast('Nothing to clean: the folder already holds ' + p.total + ' file(s) or fewer.'); return; }
        const ok = await confirmBox(`Clean “${r.name}”?`, `${p.count} older file(s), ${fmt(p.bytes)}, will be ${r.recycle ? 'moved to the Recycle Bin' : 'deleted for good'}. The newest ${p.keep} stay. Starting with ${p.remove.slice(0, 3).map((f) => f.name).join(', ')}.`, 'Clean', !!r.recycle === false);
        if (!ok) return;
        const res = await api('cleanup:run', { id: r.id }); toast(`${res.removed} file(s) removed, ${fmt(res.bytes)} freed`);
      } catch (e) { toast(cleanErr(e), 'err'); }
    } }, 'Clean…'),
    h('button', { class: 'btn sm ghost', dataset: { ruleDel: r.id }, onclick: async () => { await api('cleanup:delete', { id: r.id }); toast('Rule removed'); } }, '✕')));
  wrap.append(h('button', { class: 'btn sm ghost', dataset: { ruleTest: '1' }, style: { marginTop: '6px', marginRight: '6px' }, title: 'Makes four test pictures in a scratch folder and moves two to the Recycle Bin', onclick: async (e) => {
    const b = e.currentTarget; b.disabled = true;
    try { const r = await api('cleanup:selftest'); modal({ title: r.ok ? 'The Recycle Bin works' : 'The Recycle Bin test failed', body: h('div', { dataset: { ruleTestResult: r.ok ? 'ok' : 'fail' }, style: { display: 'grid', gap: '6px' } }, ...r.steps.map((s) => h('div', { style: { fontSize: '13px' } }, (s.ok ? '✓ ' : '✗ ') + s.name + (s.ok ? '' : ' — ' + s.detail))), h('div', { class: 'faint', style: { fontSize: '12px' } }, r.note || '')) }); }
    catch (err) { toast(cleanErr(err), 'err'); } finally { b.disabled = false; }
  } }, 'Test the Recycle Bin'));
  wrap.append(h('button', { class: 'btn sm', dataset: { ruleNew: '1' }, style: { marginTop: '6px' }, onclick: () => {
    closePopover();
    const name = h('input', { placeholder: 'Episode renders', dataset: { ruleName: '1' } }), dir = h('input', { placeholder: 'D:\\WAN\\ComfyUI\\output', dataset: { ruleDir: '1' } }), keep = h('input', { type: 'number', min: 1, value: 20, dataset: { ruleKeep: '1' } });
    const rec = h('input', { type: 'checkbox', checked: true, dataset: { ruleRecycle: '1' } });
    modal({ title: 'New cleanup rule', body: h('div', { style: { display: 'grid', gap: '10px' } }, field('Name', name), field('Folder', dir, 'Only pictures, clips and audio directly in this folder are touched, never other folders.'), field('Keep the newest', keep), h('label', { class: 'row', style: { gap: '8px' } }, rec, h('span', {}, 'Move old files to the Recycle Bin, not delete them'))),
      buttons: [{ label: 'Cancel' }, { label: 'Save', primary: true, onclick: async () => { await api('cleanup:save', { name: name.value, dir: dir.value, keep: +keep.value, recycle: rec.checked }); toast('Rule saved'); } }] });
  } }, 'New rule'));
  return wrap;
}

// ---------- notes on a run ----------
const fmtBytes = (b) => (b >= 1073741824 ? (b / 1073741824).toFixed(1) + ' GB' : b >= 1048576 ? Math.round(b / 1048576) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB');
function noteForm(j) {
  closePopover();
  const text = h('textarea', { rows: 3, placeholder: 'Good seed 4242, use this one', dataset: { noteText: '1' } }, j.memo?.text || '');
  const tags = h('input', { value: (j.memo?.tags || []).join(', '), placeholder: 'keep, hero shot', dataset: { noteTags: '1' } });
  modal({ title: `Note on “${j.title}”`, body: h('div', { style: { display: 'grid', gap: '10px' } }, field('Note', text), field('Tags (separated by commas)', tags, 'Notes and tags show up in Search all.')),
    buttons: [{ label: 'Cancel' }, { label: 'Save', primary: true, onclick: async () => { await api('jobs:note', { id: j.id, text: text.value, tags: tags.value }); toast('Note saved'); } }] });
}

// ---------- pipelines ----------
async function pipelinesSection(anchor) {
  const list = await api('pipe:list');
  const wrap = h('div', { dataset: { pipeBox: '1' }, style: { marginTop: '12px' } }, h('div', { class: 'field-l', style: { margin: '0 0 4px' } }, 'Pipelines'));
  if (!list.length) wrap.append(h('div', { class: 'faint', style: { fontSize: '12.5px' } }, 'Chain templates, such as render, then upscale, then tidy. Each step starts only if the one before finished.'));
  const go = async (p, night) => { try { const r = await api('pipe:run', { id: p.id, night }); toast(night ? `${r.steps} steps held until tonight` : `Started ${r.steps} steps`); gpuPanel(anchor, true); } catch (e) { toast(cleanErr(e), 'err'); } };
  for (const p of list) wrap.append(h('div', { class: 'row', dataset: { pipe: p.id }, style: { padding: '3px 0', gap: '6px' } }, h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: p.names.join(' → ') }, `${p.name} · ${p.names.join(' → ')}`),
    h('button', { class: 'btn sm', dataset: { pipeRun: p.id }, onclick: () => go(p, false) }, 'Run'), h('button', { class: 'btn sm', dataset: { pipeNight: p.id }, onclick: () => go(p, true) }, 'Tonight'),
    h('button', { class: 'btn sm ghost', dataset: { pipeDel: p.id }, onclick: async () => { await api('pipe:delete', { id: p.id }); gpuPanel(anchor, true); } }, '✕')));
  wrap.append(h('button', { class: 'btn sm', dataset: { pipeNew: '1' }, style: { marginTop: '6px' }, onclick: async () => {
    const tpls = await api('jobtpl:list'); closePopover();
    if (tpls.length < 2) { toast('Make at least two templates first.'); return; }
    const name = h('input', { placeholder: 'Episode', dataset: { pipeName: '1' } }), rows = h('div', { style: { display: 'grid', gap: '6px' }, dataset: { pipeSteps: '1' } });
    const addRow = () => { const sel = h('select', { dataset: { pipeStep: '1' } }, ...tpls.map((t) => h('option', { value: t.id }, t.name))); const row = h('div', { class: 'row', style: { gap: '6px' } }, h('span', { class: 'faint' }, `${rows.children.length + 1}.`), sel, h('button', { class: 'btn sm ghost', onclick: () => row.remove() }, '✕')); rows.append(row); };
    addRow(); addRow();
    modal({ title: 'New pipeline', body: h('div', { style: { display: 'grid', gap: '10px' } }, field('Name', name), field('Steps, in order', rows), h('button', { class: 'btn sm', dataset: { pipeAdd: '1' }, onclick: addRow }, 'Add a step')),
      buttons: [{ label: 'Cancel' }, { label: 'Save', primary: true, onclick: async () => { await api('pipe:save', { name: name.value, steps: [...rows.querySelectorAll('select')].map((s) => s.value) }); toast('Pipeline saved'); } }] });
  } }, 'New pipeline'));
  return wrap;
}

// ---------- job history ----------
async function historySection() {
  const list = await api('jobs:history');
  const wrap = h('div', { dataset: { histBox: '1' }, style: { marginTop: '12px' } }, h('div', { class: 'field-l', style: { margin: '0 0 4px' } }, 'Recent runs'));
  if (!list.length) { wrap.append(h('div', { class: 'faint', style: { fontSize: '12.5px' } }, 'Finished jobs will be listed here with how long they took.')); return wrap; }
  for (const x of list.slice(0, 8)) wrap.append(h('div', { class: 'row', dataset: { hist: '1' }, style: { padding: '2px 0', fontSize: '12.5px', flexWrap: 'wrap' } }, h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, x.title), h('span', { class: 'faint' }, `${x.status} · ${x.mins} min${x.bytes ? ' · ' + fmtBytes(x.bytes) : ''} · ${ago(x.ended)}`), ...(x.memo ? [h('div', { class: 'faint', dataset: { histMemo: '1' }, style: { fontSize: '12px', paddingLeft: '8px', width: '100%' } }, [x.memo.text, ...(x.memo.tags || []).map((t) => '#' + t)].filter(Boolean).join(' '))] : [])));
  return wrap;
}

// ---------- job templates ----------
async function templatesSection(anchor, st) {
  const list = await api('jobtpl:list');
  const wrap = h('div', { dataset: { tplBox: '1' }, style: { marginTop: '12px' } }, h('div', { class: 'field-l', style: { margin: '0 0 4px' } }, 'Job templates'));
  if (!list.length) wrap.append(h('div', { class: 'faint', style: { fontSize: '12.5px' } }, 'Save a command you run often, such as “Episode render”, and start it with one click.'));
  const start = async (t, night) => { if (t.params && t.params.length) { paramsForm(t, night, () => gpuPanel(anchor, true)); return; } try { const j = await api('jobtpl:run', { id: t.id, night }); toast(night ? 'Held until tonight' : 'Started'); if (j.late) toast(j.late); else if (j.warnings?.length) toast(j.warnings[0]); gpuPanel(anchor, true); } catch (e) { toast(cleanErr(e), 'err'); } };
  for (const t of list) wrap.append(h('div', { class: 'row', dataset: { tpl: t.id }, style: { padding: '3px 0', gap: '6px' } }, h('b', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: t.command }, t.name),
    t.params && t.params.length ? h('span', { class: 'faint', dataset: { tplParams: t.id }, style: { fontSize: '12px' }, title: 'Asks for these each time you run it' }, t.params.map((n) => '{' + n + '}').join(' ')) : null,
    t.retries ? h('span', { class: 'faint', dataset: { tplRetries: t.id }, style: { fontSize: '12px' }, title: `Tries again up to ${t.retries} time(s), ${t.retryWait} min apart` }, `↻${t.retries}`) : null,
    t.typical ? h('span', { class: 'faint', dataset: { tplTypical: t.id }, style: { fontSize: '12px' }, title: `Based on ${t.typical.runs} finished run(s): ${t.typical.min}–${t.typical.max} min` }, `~${t.typical.mins} min${t.typical.bytes ? ' · ' + fmtBytes(t.typical.bytes) : ''}`) : null,
    h('button', { class: 'btn sm ghost', dataset: { tplCheck: t.id }, title: 'Check the folder, scripts, disk space and ComfyUI without starting it', onclick: () => checkTemplate(t) }, 'Check'),
    h('button', { class: 'btn sm', dataset: { tplRun: t.id }, onclick: () => start(t, false) }, 'Run'),
    h('button', { class: 'btn sm', dataset: { tplNight: t.id }, onclick: () => start(t, true) }, 'Tonight'),
    h('button', { class: 'btn sm ghost', dataset: { tplEdit: t.id }, onclick: () => templateForm(t, () => gpuPanel(anchor, true)) }, 'Edit'),
    h('button', { class: 'btn sm ghost', dataset: { tplDel: t.id }, onclick: async () => { await api('jobtpl:delete', { id: t.id }); gpuPanel(anchor, true); } }, '✕')));
  wrap.append(h('button', { class: 'btn sm', dataset: { tplNew: '1' }, style: { marginTop: '6px' }, onclick: () => templateForm(null, () => gpuPanel(anchor, true)) }, 'New template'));
  return wrap;
}
async function checkTemplate(t) {
  try {
    const r = await api('jobtpl:check', { id: t.id });
    const lines = [...r.blockers.map((b) => ['✗', b]), ...r.warnings.map((w) => ['!', w])];
    modal({ title: `Check “${t.name}”`, body: h('div', { dataset: { tplCheckResult: r.ok ? 'ok' : 'blocked' }, style: { display: 'grid', gap: '6px' } },
      h('b', {}, r.ok ? (r.warnings.length ? 'Ready, with warnings' : 'Ready to run') : 'It would not start'),
      ...(lines.length ? lines.map(([m, x]) => h('div', { class: m === '✗' ? 'errbox' : 'notice', style: { fontSize: '12.5px' } }, x)) : [h('div', { class: 'faint' }, 'The folder, scripts, disk space and ComfyUI all look fine. Nothing was started.')])) });
  } catch (e) { toast(cleanErr(e), 'err'); }
}
function templateForm(t, done) {
  closePopover();
  const name = h('input', { value: t?.name || '', placeholder: 'Episode render', dataset: { tplName: '1' } });
  const command = h('textarea', { rows: 4, placeholder: 'python render_wan.py shots.json', dataset: { tplCommand: '1' }, style: { fontFamily: 'ui-monospace, Consolas, monospace', fontSize: '12.5px' } }, t?.command || '');
  const cwd = h('input', { value: t?.cwd || '', placeholder: 'D:\\Diamond Ghosts\\shorts (optional)', dataset: { tplCwd: '1' } });
  const minutes = h('input', { type: 'number', min: 1, max: 240, value: t?.minutes || 60, dataset: { tplMinutes: '1' } });
  const outDir = h('input', { value: t?.outDir || '', placeholder: 'D:\\\\WAN\\\\ComfyUI\\\\output', dataset: { tplOutdir: '1' } });
  const comfy = h('input', { type: 'checkbox', checked: t ? t.comfy !== false : true, dataset: { tplComfy: '1' } });
  const retries = h('select', { dataset: { tplRetriesSel: '1' } }); [[0, 'Never'], [1, 'Once'], [2, 'Up to twice'], [3, 'Up to 3 times']].forEach(([v, l]) => retries.append(h('option', { value: v, selected: v === (t?.retries || 0) }, l)));
  const wait = h('input', { type: 'number', min: 1, max: 240, value: t?.retryWait || 10, dataset: { tplWait: '1' } });
  modal({ title: t ? 'Edit template' : 'New job template', body: h('div', { style: { display: 'grid', gap: '10px' } },
    field('Name', name), field('PowerShell command', command, 'Runs in the background with the graphics card to itself. Colibri is unloaded while it runs. Write {name} for a blank to fill in each time, like --episode {episode}.'), field('Working folder', cwd), field('Where it writes its files (optional)', outDir, 'Lets A. I. Studio learn how much space a run uses and warn you before the disk is too full.'), field('Longest it may run (minutes)', minutes), field('If it fails, try again', retries, 'It carries on where it stopped when the script checks LS_JOB_RESUME.'), field('Wait before trying again (minutes)', wait),
    h('label', { class: 'row', style: { gap: '8px' } }, comfy, h('span', {}, 'Start ComfyUI for it'))),
    buttons: [{ label: 'Cancel' }, { label: 'Save', primary: true, onclick: async () => { await api('jobtpl:save', { id: t?.id, name: name.value, command: command.value, cwd: cwd.value, minutes: +minutes.value, comfy: comfy.checked, retries: +retries.value, retryWait: +wait.value, outDir: outDir.value }); toast('Template saved'); done?.(); } }] });
}

// ---------- blanks in a template ----------
function paramsForm(t, night, done) {
  closePopover();
  const inputs = (t.params || []).map((n) => h('input', { value: (t.last || {})[n] || '', placeholder: n, dataset: { param: n } }));
  modal({ title: `${t.name}: fill in`, body: h('div', { dataset: { paramsForm: t.id }, style: { display: 'grid', gap: '10px' } },
    ...(t.params || []).map((n, i) => field(n, inputs[i], i === 0 ? 'Last values are filled in. Letters, numbers, spaces and . _ - : \\ / , = + @ only.' : undefined))),
  buttons: [{ label: 'Cancel' }, { label: night ? 'Hold until tonight' : 'Run', primary: true, onclick: async () => {
    const values = {}; (t.params || []).forEach((n, i) => { values[n] = inputs[i].value; });
    const j = await api('jobtpl:run', { id: t.id, night, values }); toast(night ? 'Held until tonight' : 'Started'); if (j.late) toast(j.late); done?.();
  } }] });
}

// ---------- tonight's queue as a timeline ----------
async function showTimeline(anchor) {
  closePopover();
  const box = h('div', { dataset: { timeline: '1' }, style: { display: 'grid', gap: '6px' } });
  const hhmm = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const day = (t) => (new Date(t).toDateString() === new Date().toDateString() ? '' : new Date(t).toLocaleDateString([], { weekday: 'short' }) + ' ');
  const pill = (txt, cls, key) => h('span', { class: 'pill ' + cls, dataset: { [key]: '1' } }, txt);
  const draw = async () => {
    const r = await api('jobs:timeline'); box.replaceChildren();
    if (!r.items.length) { box.append(h('div', { class: 'faint' }, 'Nothing is waiting or running.')); return; }
    const bits = [`Everything should be done about ${day(r.endsAt)}${hhmm(r.endsAt)}.`];
    if (r.late) bits.push(`${r.late} job${r.late === 1 ? '' : 's'} will probably still be running at 7:00.`);
    if (r.overLimit) bits.push(`${r.overLimit} may go over the daily time limit.`);
    if (r.guess) bits.push(`${r.guess} ${r.guess === 1 ? 'has' : 'have'} never finished before, so the longest time allowed is used.`);
    box.append(h('div', { class: r.late || r.overLimit ? 'notice' : 'faint', dataset: { tlSummary: '1' }, style: { fontSize: '13px' } }, bits.join(' ')));
    const movers = r.items.filter((x) => x.movable);
    for (const x of r.items) {
      const mi = movers.indexOf(x), mv = async (dir) => { await api('jobs:move', { id: x.id, dir }); await draw(); };
      box.append(h('div', { class: 'card row', dataset: { tlJob: x.id }, style: { padding: '6px 10px', gap: '8px', flexWrap: 'wrap' } },
        h('span', { class: 'faint', style: { width: '170px', fontSize: '12.5px' } }, `${day(x.start)}${hhmm(x.start)} → ${day(x.end)}${hhmm(x.end)}`),
        h('b', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, x.title),
        h('span', { class: 'faint', style: { fontSize: '12px' } }, `${x.known ? '~' : 'up to '}${x.mins} min`),
        x.status === 'running' ? pill('running', 'acc', 'tlRunning') : null,
        x.late ? pill('past 7:00', 'err', 'tlLate') : null,
        x.overLimit ? pill('over daily limit', 'warn', 'tlOver') : null,
        x.movable ? h('button', { class: 'btn sm ghost', dataset: { tlUp: x.id }, disabled: mi === 0, onclick: () => mv(-1) }, '↑') : null,
        x.movable ? h('button', { class: 'btn sm ghost', dataset: { tlDown: x.id }, disabled: mi === movers.length - 1, onclick: () => mv(1) }, '↓') : null));
    }
  };
  await draw();
  modal({ wide: true, title: 'Queue timeline', body: box, buttons: [{ label: 'Close' }] });
}

// ---------- quiet hours for alerts ----------
async function quietRow() {
  const q = await api('quiet:get');
  const from = h('input', { type: 'time', value: q.from, dataset: { quietFrom: '1' } }), to = h('input', { type: 'time', value: q.to, dataset: { quietTo: '1' } });
  const urg = h('input', { type: 'checkbox', checked: q.urgent, dataset: { quietUrgent: '1' } });
  let sw;
  const save = (on) => api('quiet:set', { on, from: from.value, to: to.value, urgent: urg.checked }).catch((e) => toast(cleanErr(e), 'err'));
  sw = toggle(!!q.on, (v) => save(v)); sw.dataset.quietOn = '1';
  const cur = () => sw.querySelector?.('input')?.checked ?? q.on;
  from.onchange = to.onchange = urg.onchange = () => save(cur());
  return h('div', { dataset: { quietRow: '1' }, style: { padding: '3px 0' } },
    h('div', { class: 'row', style: { gap: '6px', flexWrap: 'wrap' } }, h('span', { style: { flex: '1 0 100%' } }, 'Quiet hours for alerts, from'), from, h('span', {}, 'to'), to, h('span', { style: { marginLeft: 'auto' } }, sw)),
    h('label', { class: 'row', style: { gap: '8px', fontSize: '12.5px' } }, urg, h('span', {}, 'Still tell me about approvals and failures')),
    h('div', { class: 'faint', dataset: { quietNote: '1' }, style: { fontSize: '12px' } }, `Other alerts wait for the morning report${q.held ? ` (${q.held} held so far)` : ''}. Applies to the phone and to desktop pop-ups.`));
}

// ---------- going back to an older version ----------
async function fillRollback(box) {
  const st = await api('rollback:state');
  const mbs = (b) => Math.round(b / 1048576) + ' MB';
  const goBack = async () => { if (!(await confirmBox(`Go back to ${st.previous.version}?`, `A. I. Studio closes, installs ${st.previous.version} and opens it again. Your chats and settings stay. Updates will skip ${st.current} until you choose Update again.`, 'Go back', true))) return; try { await api('rollback:run'); toast('Going back…'); } catch (e) { toast(cleanErr(e), 'err'); } };
  const lookOnline = async () => {
    try {
      const info = await api('rollback:find');
      if (!(await confirmBox(`Download ${info.version}?`, `${info.name}, about ${mbs(info.size)}, from this app’s GitHub releases. It is only downloaded; nothing is installed until you choose Go back.`, 'Download', false))) return;
      toast('Downloading…'); await api('rollback:download', { info }); toast('Downloaded'); fillRollback(box);
    } catch (e) { toast(cleanErr(e), 'err'); }
  };
  box.replaceChildren(h('div', { class: 'row', dataset: { rollbackRow: '1' }, style: { gap: '8px', flexWrap: 'wrap', padding: '6px 0' } },
    h('div', { style: { flex: 1, minWidth: '200px' } }, h('div', {}, 'Previous version'),
      h('div', { class: 'faint', dataset: { rollbackNote: '1' }, style: { fontSize: '12.5px' } }, st.previous ? `Version ${st.previous.version} is kept on this PC. If this version fails to start twice in a row, you are offered it.` : 'No older version is kept on this PC yet.' + (st.canDownload ? ' You can fetch the one before this from GitHub.' : ''))),
    st.previous ? h('button', { class: 'btn', dataset: { rollbackGo: '1' }, onclick: goBack }, `Go back to ${st.previous.version}`) : (st.canDownload ? h('button', { class: 'btn', dataset: { rollbackFind: '1' }, onclick: lookOnline }, 'Find previous version') : null),
    st.skipping ? h('button', { class: 'btn sm ghost', dataset: { rollbackUnskip: '1' }, title: `Updates are skipping ${st.skipping}`, onclick: async () => { await api('rollback:unskip'); fillRollback(box); } }, `Update to ${st.skipping} again`) : null));
}

// ---------- search everything ----------
const SEARCH = { q: '' };
async function viewSearch() {
  const el = page('Search all', 'Looks through every chat, what tools returned, the audit log and GPU jobs.', null);
  const box = $('.page-in', el);
  const input = h('input', { placeholder: 'Search everything on this PC', value: SEARCH.q, dataset: { searchAll: '1' }, style: { width: '100%', marginBottom: '14px' } });
  const out = h('div', { dataset: { searchOut: '1' } });
  box.append(input, out);
  const run = async () => {
    SEARCH.q = input.value.trim(); clear(out);
    if (SEARCH.q.length < 2) { out.append(h('div', { class: 'faint' }, 'Type at least two letters.')); return; }
    const r = await api('search:all', { q: SEARCH.q });
    if (SEARCH.q !== input.value.trim()) return;
    const sec = (title, rows, line) => { if (!rows.length) return; out.append(h('h3', { style: { margin: '14px 0 6px' } }, `${title} (${rows.length})`), h('div', { style: { display: 'grid', gap: '4px' } }, rows.map(line))); };
    const rowEl = (head, sub, snippet, chatId) => h('div', { class: 'card', dataset: { hit: '1' }, style: { padding: '8px 10px', cursor: chatId ? 'pointer' : 'default' }, onclick: () => chatId && openChat(chatId) }, h('div', { class: 'row' }, h('b', { style: { flex: 1 } }, head), h('span', { class: 'faint', style: { fontSize: '12px' } }, sub)), h('div', { class: 'faint', style: { fontSize: '12.5px', marginTop: '2px' } }, snippet));
    sec('Chats', r.chats, (x) => rowEl(x.chat, (x.role === 'user' ? 'you · ' : 'model · ') + ago(x.ts), x.snippet, x.chatId));
    sec('Tool results', r.tools, (x) => rowEl(x.chat, x.tool.replace(/_/g, ' ') + ' · ' + ago(x.ts), x.snippet, x.chatId));
    sec('Audit log', r.audit, (x) => rowEl(x.tool.replace(/_/g, ' ') + (x.flag ? ' · flagged' : ''), (x.chat || '') + ' · ' + ago(x.ts), x.snippet, x.chatId));
    sec('GPU jobs', r.jobs, (x) => rowEl(x.title, x.status + ' · ' + ago(x.ts), x.snippet, x.chatId));
    if (!out.children.length) out.append(emptyState('Nothing found', `No match for “${SEARCH.q}”.`));
  };
  input.addEventListener('input', debounce(run, 300));
  input.focus(); if (SEARCH.q) run();
}

// ---------- shell limits for one chat (shown in the Connectors popover) ----------
function shellLimitsSection(chat) {
  const cur = chat.shell || { mode: 'ask', allow: [] };
  const wrap = h('div', { dataset: { shellLimits: '1' }, style: { marginTop: '12px', paddingTop: '10px', borderTop: '1px solid var(--border)' } });
  const draw = () => {
    clear(wrap);
    const sel = h('select', { style: { width: '100%' }, dataset: { shellMode: '1' }, onchange: async () => { cur.mode = sel.value; await save(); draw(); } },
      h('option', { value: 'ask', selected: cur.mode === 'ask' }, 'Ask me every time'),
      h('option', { value: 'project', selected: cur.mode === 'project' }, 'Run without asking, only inside the project folder'),
      h('option', { value: 'allow', selected: cur.mode === 'allow' }, 'Run without asking, only these commands'));
    wrap.append(h('div', { class: 'field-l', style: { marginBottom: '6px' } }, 'Shell commands in this chat'), sel);
    if (cur.mode === 'project') wrap.append(h('p', { class: 'faint', style: { fontSize: '12px', margin: '6px 0 0' } }, chat.project ? `Plain commands run in ${chat.project} without asking. Anything that reaches outside it, deletes things, installs software or looks risky still asks. This is a guard rail, not a sandbox.` : 'This chat has no project folder yet, so everything still asks. Add a folder from the + menu first.'));
    if (cur.mode === 'allow') {
      const ta = h('textarea', { rows: 4, style: { width: '100%', marginTop: '6px', fontFamily: 'ui-monospace, Consolas, monospace', fontSize: '12px' }, placeholder: 'One command start per line, for example:\npython render_wan.py\nGet-ChildItem', dataset: { shellAllow: '1' } }, (cur.allow || []).join('\n'));
      ta.addEventListener('change', async () => { cur.allow = ta.value.split(/\r?\n/); await save(); toast('Saved'); });
      wrap.append(ta, h('p', { class: 'faint', style: { fontSize: '12px', margin: '6px 0 0' } }, 'A command runs without asking only if it starts with one of these lines and does not chain, redirect or look risky.'));
    }
  };
  const save = async () => { const c = await api('chats:update', { id: chat.id, patch: { shell: { mode: cur.mode, allow: cur.allow || [] } } }); chat.shell = c.shell; };
  draw();
  return wrap;
}

// the menu number: calls flagged in the last day
async function refreshAuditCount() {
  try { const st = await api('audit:stats'); S.auditFlagged = st.flagged || 0; if (typeof renderNav === 'function') renderNav(); } catch {}
}

// ---------- watch folders ----------
async function watchSection(anchor) {
  const [rules, tpls] = await Promise.all([api('watch:list'), api('jobtpl:list')]);
  for (let i = rules.length - 1; i >= 0; i--) if (rules[i].goal) rules.splice(i, 1); // those that start a goal are on the Schedules screen
  const box = h('div', { dataset: { watchSection: '1' }, style: { margin: '10px 0' } });
  const eligible = tpls.filter((t) => (t.params || []).includes('file'));
  box.append(h('div', { class: 'row' }, h('div', { class: 'field-l', style: { flex: 1, margin: 0 } }, 'Watch folders'),
    h('button', { class: 'btn sm', dataset: { watchAdd: '1' }, onclick: () => watchForm(anchor, eligible) }, 'Add')));
  if (!rules.length) box.append(h('div', { class: 'faint', style: { fontSize: '12.5px' } }, 'A new file in a folder starts a job template by itself. Put {file} in the template’s command where the file goes.'));
  for (const r of rules) {
    box.append(h('div', { class: 'card', dataset: { watchRule: r.id }, style: { padding: '6px 10px', margin: '4px 0' } },
      h('div', { class: 'row' }, h('b', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, r.tplName),
        (() => { const t = toggle(!!r.on, async (v) => { try { await api('watch:toggle', { id: r.id, on: v }); } catch (e) { toast(cleanErr(e), 'err'); } gpuPanel(anchor, true); }); t.dataset.watchOn = r.id; return t; })(),
        h('button', { class: 'btn sm ghost', dataset: { watchDel: r.id }, onclick: async () => { await api('watch:delete', { id: r.id }); gpuPanel(anchor, true); } }, 'Remove')),
      h('div', { class: 'faint', style: { fontSize: '12px', overflowWrap: 'anywhere' } }, `${r.dir || '(no folder chosen)'}${r.exts && r.exts.length ? ' · ' + r.exts.map((e) => '.' + e).join(' ') : ' · any file'}`),
      r.error ? h('div', { class: 'errbox', dataset: { watchErr: r.id }, style: { margin: '4px 0', fontSize: '12px' } }, r.error) : null));
  }
  return box;
}
function watchForm(anchor, eligible) {
  if (!eligible.length) return toast('No template has a {file} blank yet. Edit a template and put {file} in its command.', 'err');
  const sel = h('select', { dataset: { watchTpl: '1' } }, eligible.map((t) => h('option', { value: t.id }, t.name)));
  const dir = h('input', { dataset: { watchDir: '1' }, placeholder: 'Folder to watch', style: { width: '100%' } });
  const exts = h('input', { dataset: { watchExts: '1' }, placeholder: 'mp4, mov (empty = any file)', value: 'mp4, mov', style: { width: '100%' } });
  const settle = h('input', { type: 'number', min: 5, max: 600, value: 20, dataset: { watchSettle: '1' }, style: { width: '80px' } });
  const pick = h('button', { class: 'btn', onclick: async () => { const p = await api('watch:pickDir'); if (p) dir.value = p; } }, icon('folder', 13), 'Choose…');
  modal({ title: 'Watch a folder', body: h('div', { style: { display: 'grid', gap: '8px' } },
    h('label', {}, h('div', { class: 'field-l' }, 'Template to run'), sel), h('div', {}, h('div', { class: 'field-l' }, 'Folder'), h('div', { class: 'row' }, dir, pick)),
    h('div', {}, h('div', { class: 'field-l' }, 'File types'), exts), h('label', { class: 'row' }, h('span', { style: { flex: 1 } }, 'Wait until a file has not changed for (seconds)'), settle),
    h('div', { class: 'hint' }, 'Files already in the folder are ignored. A new file starts the template once, with its path in {file}. Up to 3 files per look and 30 a day.')),
    buttons: [{ label: 'Cancel' }, { label: 'Watch it', primary: true, onclick: async () => { await api('watch:save', { tpl: sel.value, dir: dir.value, exts: exts.value, settle: +settle.value }); toast('Watching.'); gpuPanel(anchor, true); } }] });
}

// ---------- review a job's outputs ----------
async function showReview(jobId) {
  closePopover();
  const box = h('div', { dataset: { review: '1' }, style: { display: 'grid', gap: '8px' } });
  const draw = async () => {
    const r = await api('review:get', { id: jobId }); box.replaceChildren();
    box.append(h('div', { class: 'faint', dataset: { reviewSummary: '1' }, style: { fontSize: '13px' } }, r.files.length ? `${r.files.length} file${r.files.length === 1 ? '' : 's'} in ${r.outDir}. ${r.undecided ? r.undecided + ' not decided yet.' : 'All decided.'} Discard moves a file to the Recycle Bin.` : `Nothing new in ${r.outDir}.`));
    const grid = h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))', gap: '8px' } });
    for (const f of r.files) {
      const decide = async (verdict) => { try { await api('review:decide', { id: jobId, file: f.file, verdict }); } catch (e) { toast(cleanErr(e), 'err'); } draw(); };
      grid.append(h('div', { class: 'card', dataset: { reviewFile: f.name, verdict: f.verdict }, style: { padding: '8px', display: 'grid', gap: '6px', alignContent: 'start', opacity: f.verdict === 'discard' ? 0.55 : 1 } },
        f.thumb ? h('img', { src: f.thumb, style: { width: '100%', borderRadius: '6px', background: 'var(--border)' } }) : h('div', { class: 'faint', style: { height: '70px', display: 'grid', placeItems: 'center', background: 'var(--border)', borderRadius: '6px' } }, f.kind),
        h('div', { style: { fontSize: '12.5px', overflowWrap: 'anywhere' } }, f.name), h('div', { class: 'faint', style: { fontSize: '11.5px' } }, f.gone ? 'in the Recycle Bin' : fmtBytes(f.size)),
        h('div', { class: 'row', style: { gap: '4px', flexWrap: 'wrap' } },
          f.verdict ? h('span', { class: 'pill ' + (f.verdict === 'keep' ? 'ok' : 'warn') }, f.verdict === 'keep' ? 'kept' : 'discarded') : null,
          !f.gone && f.verdict !== 'keep' ? h('button', { class: 'btn sm', dataset: { rvKeep: f.name }, onclick: () => decide('keep') }, 'Keep') : null,
          !f.gone && f.verdict !== 'discard' ? h('button', { class: 'btn sm danger', dataset: { rvDiscard: f.name }, onclick: async () => { if (await confirmBox('Discard this file?', `${f.name} moves to the Recycle Bin. You can restore it from there.`, 'Discard', true)) decide('discard'); } }, 'Discard') : null,
          f.verdict ? h('button', { class: 'btn sm ghost', onclick: () => decide('clear') }, 'Undo') : null,
          !f.gone ? h('button', { class: 'btn sm ghost', dataset: { rvOpen: f.name }, onclick: async () => { try { await api('review:open', { id: jobId, file: f.file }); } catch (e) { toast(cleanErr(e), 'err'); } } }, 'Open') : null,
          !f.gone && f.kind === 'video' && f.verdict !== 'discard' ? h('button', { class: 'btn sm', dataset: { rvQueue: f.name }, title: 'Fill in the Post queue form with this video. Nothing is posted until you approve it there.', onclick: async () => { try { const p = await api('review:toQueue', { id: jobId, file: f.file }); Object.assign(QForm, { path: p, open: true, title: '', from: '' }); document.querySelector('.backdrop')?.remove(); go('queue'); } catch (e) { toast(cleanErr(e), 'err'); } } }, 'Post queue…') : null)));
    }
    box.append(grid);
  };
  await draw();
  modal({ wide: true, title: 'Review outputs', body: box, buttons: [{ label: 'Close' }] });
}

// ---------- weekly numbers ----------
async function showStats() {
  closePopover();
  const box = h('div', { dataset: { stats: '1' }, style: { display: 'grid', gap: '10px' } });
  let days = 7;
  const draw = async () => {
    const s = await api('jobs:stats', { days }); box.replaceChildren();
    box.append(h('div', { class: 'row', style: { gap: '6px' } }, ...[7, 30].map((d) => h('button', { class: 'btn sm' + (d === days ? ' primary' : ''), dataset: { statsDays: d }, onclick: () => { days = d; draw(); } }, `Last ${d} days`))));
    if (!s.runs) { box.append(h('div', { class: 'faint', dataset: { statsEmpty: '1' } }, 'No finished jobs in this time yet.')); return; }
    const vs = s.change === null ? '' : ` (${s.change >= 0 ? '+' : ''}${s.change}% against the ${days} days before)`;
    box.append(h('div', { dataset: { statsSummary: '1' }, style: { fontSize: '13.5px' } }, `${s.totalMins < 60 ? s.totalMins + ' minutes' : s.hours + ' hours'} of card time over ${s.runs} job${s.runs === 1 ? '' : 's'}${vs}. ${s.rate === null ? '' : s.rate + '% finished without failing' + (s.prevRate === null ? '' : ` (before: ${s.prevRate}%)`) + '.'}${s.busiest ? ` Busiest day: ${s.busiest.day}, ${s.busiest.mins} min.` : ''}`));
    const max = Math.max(1, ...s.perDay.map((d) => d.mins));
    box.append(h('div', { dataset: { statsBars: '1' }, style: { display: 'flex', alignItems: 'flex-end', gap: days > 14 ? '2px' : '6px', height: '90px' } }, ...s.perDay.map((d) => h('div', { title: `${d.date}: ${d.mins} min, ${d.runs} job(s)${d.failed ? ', ' + d.failed + ' failed' : ''}`, style: { flex: 1, display: 'grid', alignItems: 'end', height: '100%' } }, h('div', { dataset: { bar: d.date }, style: { height: Math.max(2, Math.round((d.mins / max) * 80)) + 'px', background: d.failed ? 'var(--danger)' : 'var(--accent, #6aa3ff)', borderRadius: '3px 3px 0 0' } })))));
    if (days <= 14) box.append(h('div', { class: 'row', style: { gap: '6px' } }, ...s.perDay.map((d) => h('div', { class: 'faint', style: { flex: 1, textAlign: 'center', fontSize: '11px' } }, d.day))));
    const tbl = (title, rows, cols, key) => rows.length ? h('div', { dataset: { [key]: '1' } }, h('div', { class: 'field-l' }, title), ...rows.map((r) => h('div', { class: 'row', style: { fontSize: '12.5px', padding: '2px 0', gap: '8px' } }, h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, r.title), ...cols.map((c) => h('span', { class: 'faint', style: { whiteSpace: 'nowrap' } }, c(r)))))) : null;
    const parts = [tbl('By template', s.templates, [(t) => `${t.runs} run${t.runs === 1 ? '' : 's'}`, (t) => `avg ${t.avg} min`, (t) => (t.rate === null ? '' : t.rate + '% ok')], 'statsTpl'),
      tbl('Fail most', s.failing, [(t) => `${t.failed} failed`, (t) => (t.rate === null ? '' : t.rate + '% ok')], 'statsFail'),
      tbl('Slowest runs', s.slowest, [(t) => `${t.mins} min`, (t) => t.status], 'statsSlow')];
    box.append(...parts.filter(Boolean));
  };
  await draw();
  modal({ wide: true, title: 'GPU stats', body: box, buttons: [{ label: 'Close' }] });
}

// ---------- GPU guard ----------
async function guardRow() {
  const g = await api('guard:get');
  const max = h('input', { type: 'number', min: 60, max: 100, value: g.maxTemp, dataset: { guardMax: '1' }, style: { width: '64px' } });
  const apps = h('input', { value: (g.apps || []).join(', '), placeholder: 'e.g. game.exe, obs64.exe', dataset: { guardApps: '1' }, style: { width: '100%' } });
  let sw; const cur = () => sw.querySelector?.('input')?.checked ?? g.on;
  const save = () => api('guard:set', { on: cur(), maxTemp: +max.value, apps: apps.value }).catch((e) => toast(cleanErr(e), 'err'));
  sw = toggle(!!g.on, () => save()); sw.dataset.guardOn = '1';
  max.onchange = apps.onchange = save;
  return h('div', { dataset: { guardRow: '1' }, style: { padding: '3px 0' } },
    h('div', { class: 'row', style: { gap: '6px', flexWrap: 'wrap' } }, h('span', { style: { flex: 1 } }, 'GPU guard: pause a job above'), max, h('span', {}, '°C'), sw),
    h('div', { class: 'row', style: { gap: '6px' } }, h('span', { class: 'faint', style: { fontSize: '12px', whiteSpace: 'nowrap', flex: 'none' } }, 'or while running'), apps),
    h('div', { class: 'faint', dataset: { guardNote: '1' }, style: { fontSize: '12px' } }, `The running job is frozen, not stopped, and carries on when the card has cooled${g.temp ? ` (now ${g.temp} °C)` : ''} and those programs are closed. After ${g.maxPauseMin} minutes it carries on anyway.${(g.paused || []).length ? ' Paused now: ' + g.paused.map((p) => p.title).join(', ') + '.' : ''}`));
}

// ---------- share my setup ----------
async function setupImport(file) {
  if (!file) file = await api('setup:pick');
  if (!file) return;
  let pv; try { pv = await api('setup:preview', { path: file }); } catch (e) { return toast(cleanErr(e), 'err'); }
  const want = { templates: true, pipelines: true, watch: true, settings: true };
  const mark = (a) => ({ add: 'new', rename: 'renamed', same: 'already here', skip: 'skipped' }[a] || a);
  const grp = (key, title, rows, label) => {
    if (!rows.length) return null;
    const cb = h('input', { type: 'checkbox', checked: true, dataset: { setupWant: key }, onchange: () => (want[key] = cb.checked) });
    return h('div', { class: 'card', dataset: { setupGroup: key }, style: { padding: '8px 10px' } }, h('label', { class: 'row' }, cb, h('b', {}, title)),
      ...rows.map((r) => h('div', { class: 'faint', style: { fontSize: '12.5px', marginLeft: '24px' } }, label(r))));
  };
  const body = h('div', { dataset: { setupPreview: '1' }, style: { display: 'grid', gap: '8px' } },
    h('div', { class: 'faint', style: { fontSize: '13px' } }, `${pv.portable ? 'A portable file: folders were left out, so working folders and watched folders need choosing after.' : 'A full file: it includes folder paths from the PC it came from.'} Nothing is changed until you press Import. Anything you already have is kept.`),
    grp('templates', `Job templates (${pv.counts.templates} to add)`, pv.templates, (t) => `${t.as && t.as !== t.name ? t.name + ' → ' + t.as : t.name} · ${mark(t.action)}`),
    grp('pipelines', `Pipelines (${pv.counts.pipelines} to add)`, pv.pipelines, (p) => `${p.as && p.as !== p.name ? p.name + ' → ' + p.as : p.name} · ${mark(p.action)}${p.why ? ' (' + p.why + ')' : ''}`),
    grp('watch', `Watch folders (${pv.counts.watch} to add, switched off)`, pv.watch, (w) => `${w.tpl} · ${mark(w.action)}${w.why ? ' (' + w.why + ')' : w.needsFolder ? ' · choose its folder after' : ''}`),
    grp('settings', `Job settings (${pv.counts.settings})`, pv.settings.map((k) => ({ k })), (r) => r.k));
  modal({ wide: true, title: 'Import a setup file', body, buttons: [{ label: 'Cancel' }, { label: 'Import', primary: true, onclick: async () => { const r = await api('setup:import', { path: file, only: want }); toast(`Added ${r.templates} template(s), ${r.pipelines} pipeline(s), ${r.watch} watch folder(s), ${r.settings} setting(s).`); } }] });
}
