// Goals on the screen: the card with the plan above a chat, and the dialogs that start one and settle what it may do. One file for the
// PC and the phone page. `io` does the talking, see plan() and start().
'use strict';
const Goals = (() => {
  const TIMES = [[15, '15 minutes'], [30, '30 minutes'], [60, '1 hour'], [120, '2 hours'], [240, '4 hours'], [480, '8 hours']];
  const span = (min) => { min = Math.max(0, Math.round(min)); return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`; };
  const left = (g) => Math.max(0, g.limitMin - g.spentMs / 60000), done = (g) => g.steps.filter((s) => s.state === 'done').length, open = (g) => g.steps.findIndex((s) => s.state !== 'done');
  const clock = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const HEAD = { working: ['at work', 'acc'], waiting: ['waiting', 'warn'], paused: ['paused', 'warn'], done: ['done', 'ok'], stopped: ['stopped', ''] };
  const state = (g) => (g.state === 'waiting' && g.why === 'ask' ? ['needs your answer', 'warn'] : g.state === 'working' && g.retryAt ? ['tries again', 'warn'] : HEAD[g.state] || ['', '']);

  // why it is not at work, and what helps
  const WHY = {
    time: (g) => `The time is used up. Continue gives it another ${span(g.perMin)}.`,
    same: () => 'The last steps only repeated earlier ones. Continue, or write in the chat what to do differently and then “go on”.',
    slow: () => 'It made many calls without finishing a step. Look at what is in the way, or continue.',
    check: (g) => `The check of step ${open(g) + 1} failed too often.${g.steps[open(g)]?.proof ? ` The last time: ${g.steps[open(g)].proof}` : ''}`,
    long: () => 'The model kept thinking or writing without coming to an end. Continue, or choose another model for this chat first.',
    quiet: () => 'The model stopped several times although steps are open. Continue, or choose a stronger model for this chat first.',
    plan: () => 'The model did not write a plan. Continue to try again, or choose a stronger model for this chat first.',
    error: (g) => g.error || 'Something went wrong.',
    user: () => 'You paused it. Continue whenever you like.',
    crash: () => 'The app was closed three times during the same step, so it waits for you.',
    old: () => 'Nobody worked on it for more than a day, so it waits for you.',
    steps: () => 'It used a very large number of steps. Look at what is there, then continue.',
  };
  const reason = (g) => (g.state === 'waiting' ? (g.why === 'job' ? 'It goes on by itself when the GPU job is finished.' : `${g.ask || 'It asked you something.'} Write your answer in the chat, and it goes on.`)
    : g.state === 'working' && g.retryAt ? `${(g.error || 'There was an error').replace(/([^.!?…])$/, '$1.')} It tries again by itself at ${clock(g.retryAt)}.` : g.state === 'paused' ? (WHY[g.why] || (() => 'It is paused.'))(g) : g.state === 'done' && g.steps.some((s) => !s.checked) ? 'Steps marked “not checked” are done according to the model. Nothing could be looked at to confirm them.' : g.state === 'stopped' ? 'You stopped it. What it made is still there.' : '');

  // io: { open, onOpen(yes), act(name) -> a promise, change?, changes?, undo?, folder, names: [connectors it may use] }
  function plan(g, io) {
    const n = done(g), all = g.steps.length, [word, tone] = state(g), now = open(g), why = reason(g), working = g.state === 'working';
    const act = (name) => async (e) => { e.stopPropagation(); const b = e.currentTarget; b.disabled = true; try { await io.act(name); } catch (err) { toast(String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'err'); } finally { b.disabled = false; } };
    const btn = (label, name, cls = '') => h('button', { class: 'btn sm ' + cls, dataset: { goalDo: name }, onclick: act(name) }, label);
    const line = working && now >= 0 ? `${now + 1}. ${g.steps[now].text}` : working && !all ? 'Making a plan' : io.open ? '' : g.text;
    const head = h('div', { class: 'goalhead', role: 'button', tabindex: '0', 'aria-expanded': String(!!io.open), title: io.open ? 'Fold the plan away' : 'Show the plan', onclick: () => io.onOpen(!io.open), onkeydown: (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); io.onOpen(!io.open); } } },
      h('span', { class: 'goalicon' }, icon('target', 17)), h('span', { class: 'goalname' }, h('b', {}, all ? `Goal · ${n} of ${all}` : 'Goal'), line ? h('span', { class: 'goalnow' }, line) : null), h('span', { class: 'pill ' + tone, dataset: { goalState: g.state } }, word),
      io.off ? null : working ? btn('Pause', 'pause') : ['paused', 'waiting'].includes(g.state) && g.why !== 'ask' ? btn('Continue', 'resume', 'primary') : null, h('span', { class: 'goalturn' + (io.open ? ' up' : '') }, icon('down', 15)));
    const bar = h('div', { class: 'goalbar', role: 'progressbar', 'aria-label': 'Steps done', 'aria-valuenow': String(n), 'aria-valuemin': '0', 'aria-valuemax': String(all || 1) }, h('i', { class: g.state === 'done' ? 'ok' : '', style: { width: (all ? (n / all) * 100 : 0) + '%' } }));
    const el = h('div', { class: 'goalcard', dataset: { goal: g.state } }, head, bar, why && (io.open || !working) ? h('div', { class: 'goalwhy', dataset: { goalWhy: g.why || g.state } }, why) : null, io.hint ? h('div', { class: 'goalwhy', dataset: { goalHint: '1' } }, io.hint) : null);
    if (!io.open) return el;
    const steps = h('ol', { class: 'goalsteps' }, g.steps.map((s, i) => h('li', { class: s.state === 'done' ? 'done' : i === now && working ? 'now' : '', dataset: { goalStep: String(i + 1) } }, h('span', { class: 'goalmark' }, s.state === 'done' ? icon('check', 13) : String(i + 1)),
      h('div', { class: 'goaltext' }, h('span', {}, s.text), s.state === 'done' ? h('span', { class: 'goalproof' }, s.checked ? 'Checked: ' : h('span', { class: 'pill warn' }, 'not checked'), s.checked ? s.proof : ` ${s.proof}`) : s.tries ? h('span', { class: 'goalproof bad' }, `Check failed${s.tries > 1 ? ` ${s.tries} times` : ''}: ${s.proof}`) : null))));
    const may = [g.allow.files ? 'change files' : '', g.allow.shell ? 'run commands' : '', ...(io.names || [])].filter(Boolean);
    const rest = !io.off && g.state !== 'done' && g.state !== 'stopped';
    const l = g.learned, say = (name) => async (e) => { const b = e.currentTarget; b.disabled = true; try { await io.learn(name, l); } catch (err) { toast(String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'err'); } finally { b.disabled = false; } };
    const learned = l && l.state !== 'dropped' ? h('div', { class: 'goallearned', dataset: { learned: l.state } }, h('b', {}, l.state === 'kept' ? `Kept for the next goal like this: ${l.name}` : l.better ? `A better version of “${l.was}”` : 'What helped, for the next goal like this'),
      l.state === 'new' ? [h('div', { class: 'goaltext' }, h('span', {}, l.name), l.use ? h('span', { class: 'goalproof' }, l.use) : null), h('ul', {}, l.text.map((t) => h('li', {}, t))), io.learn && !io.off ? h('div', { class: 'goalacts' }, h('button', { class: 'btn sm primary', dataset: { learn: 'keep' }, onclick: say('keep') }, 'Keep it'), io.edits ? h('button', { class: 'btn sm', dataset: { learn: 'edit' }, onclick: say('edit') }, 'Change it') : null, h('button', { class: 'btn sm ghost', dataset: { learn: 'drop' }, onclick: say('drop') }, 'Throw it away')) : null] : null) : null;
    el.append(h('div', { class: 'goalbody' }, all ? h('div', { class: 'goaltext goalwhole' }, g.text) : null, all ? steps : null, learned,
      h('div', { class: 'goalfoot' }, h('span', {}, `Worked for ${span(g.spentMs / 60000)}${g.state !== 'done' && g.state !== 'stopped' ? `, about ${span(left(g))} left` : ''}`), h('span', {}, may.length ? `Without asking${io.folder && (g.allow.files || g.allow.shell) ? ` in ${io.folder}` : ''}: ${may.join(', ')}` : 'Asks before it changes anything')),
      h('div', { class: 'goalacts' }, rest && !working && io.change ? h('button', { class: 'btn sm', dataset: { goalChange: '1' }, onclick: io.change }, 'Change what it may do') : null, io.changes && io.changed ? h('button', { class: 'btn sm', dataset: { goalChanges: '1' }, onclick: async (e) => { const b = e.currentTarget; b.disabled = true; try { await io.changes(); } catch (err) { toast(String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'err'); } finally { b.disabled = false; } } }, icon('eye', 13), 'What it changed') : null, !working && io.undo && io.changed ? h('button', { class: 'btn sm', dataset: { goalUndo: '1' }, onclick: io.undo }, icon('refresh', 13), 'Undo its file changes') : null, rest ? btn('Stop for good', 'stop', 'danger') : null)));
    return el;
  }

  // Programs that keep running beside a chat, see src/programs.js. io: { open, onOpen(yes), stop(p), output(p), again?(p), clear?(), visit?(url) }
  function programs(list, io) {
    const on = list.filter((p) => p.state === 'running'), fail = (e) => toast(String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'err');
    const btn = (label, name, p, run, cls = '') => h('button', { class: 'btn sm ' + cls, dataset: { programDo: name }, onclick: async (e) => { const b = e.currentTarget; b.disabled = true; try { await run(p); } catch (err) { fail(err); } finally { b.disabled = false; } } }, label);
    const el = h('div', { class: 'goalcard', dataset: { programs: String(on.length) } }, h('div', { class: 'goalhead', role: 'button', tabindex: '0', 'aria-expanded': String(!!io.open), onclick: () => io.onOpen(!io.open), onkeydown: (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); io.onOpen(!io.open); } } },
      h('span', { class: 'goalicon' }, icon('tool', 16)), h('span', { class: 'goalname' }, h('b', {}, 'Programs'), io.open ? null : h('span', { class: 'goalnow' }, (on.length ? on : list).map((p) => p.name).join(', '))), h('span', { class: 'pill ' + (on.length ? 'acc' : '') }, on.length ? `${on.length} running` : 'none running'), h('span', { class: 'goalturn' + (io.open ? ' up' : '') }, icon('down', 15))));
    if (!io.open) return el;
    el.append(h('div', { class: 'goalbody' }, list.slice().reverse().map((p) => h('div', { class: 'programrow', dataset: { program: String(p.n) } },
      h('div', { class: 'goaltext' }, h('span', {}, p.name, ' ', h('span', { class: 'pill ' + (p.state === 'running' ? 'acc' : p.state === 'ended' && p.code ? 'warn' : '') }, p.state === 'running' ? 'running' : p.state === 'ended' ? (p.code ? `ended with error ${p.code}` : 'finished') : p.state === 'closed' ? 'closed with the app' : 'stopped')),
        h('span', { class: 'goalproof' }, p.state === 'running' && p.url ? [io.visit ? h('a', { href: '#', dataset: { programUrl: p.url }, onclick: (e) => { e.preventDefault(); io.visit(p.url); } }, p.url) : p.url, ' · '] : null, `since ${clock(p.ts)}`, p.why && p.state === 'stopped' ? ` · ${p.why}` : '')),
      h('div', { class: 'goalacts' }, io.output ? btn('What it printed', 'output', p, io.output) : null, p.state === 'running' ? btn('Stop', 'stop', p, io.stop, 'danger') : io.again ? btn('Start again', 'again', p, io.again) : null))),
      io.clear && list.some((p) => p.state !== 'running') ? h('div', { class: 'goalacts' }, btn('Clear the ones that ended', 'clear', null, io.clear, 'ghost')) : null));
    return el;
  }
  const printed = (p) => modal({ title: p.name, wide: true, body: h('div', { class: 'goalform' }, h('div', { class: 'faint', style: { fontSize: '12.5px', overflowWrap: 'anywhere' } }, p.command), h('pre', { class: 'programout', dataset: { programOut: String(p.n) } }, p.text || 'It has printed nothing.')), buttons: [{ label: 'Done', primary: true }] });

  // What it may do without asking. o: { folder, allow, tools: [{ id, name }], noShell: why commands cannot be allowed here }
  function allowBox(o) {
    const a = { files: !!o.allow?.files, shell: !!o.allow?.shell, tools: new Set(o.allow?.tools || []) }, box = h('div', { class: 'goalallow' });
    const row = (key, label, hint, on, set, off) => { const i = h('input', { type: 'checkbox', checked: on && !off, disabled: !!off, dataset: { allow: key }, onchange: () => set(i.checked) }); return h('label', { class: 'goalrow' + (off ? ' off' : '') }, i, h('span', {}, h('span', {}, label), h('span', { class: 'hint' }, off || hint))); };
    const draw = () => { const no = o.folder ? '' : o.pick ? 'Choose a folder first.' : 'This chat has no folder. Choose one on your PC.';
      clear(box).append(...[row('files', 'Change files in the folder', 'You can undo everything it changed there with one click.', a.files, (v) => { a.files = v; }, no), row('shell', 'Run commands in the folder', 'Such as tests and scripts. Commands that delete, install or reach outside the folder still ask.', a.shell, (v) => { a.shell = v; }, no || o.noShell || ''),
        o.tools?.length ? h('div', { class: 'goaltools' }, h('span', { class: 'hint' }, 'Use these without asking'), h('div', { class: 'goalpicks' }, o.tools.map((t) => { const b = h('button', { type: 'button', class: 'btn sm' + (a.tools.has(t.id) ? ' primary' : ''), 'aria-pressed': String(a.tools.has(t.id)), dataset: { allowTool: t.id }, onclick: () => { a.tools.has(t.id) ? a.tools.delete(t.id) : a.tools.add(t.id); b.className = 'btn sm' + (a.tools.has(t.id) ? ' primary' : ''); b.setAttribute('aria-pressed', String(a.tools.has(t.id))); o.changed?.(); } }, t.name); return b; }))) : null,
        h('div', { class: 'hint' }, 'Posting, sending, deleting and buying always ask you, whatever you choose here.')].filter(Boolean)); };
    draw(); return { box, asks: (id) => !!o.tools?.some((t) => t.id === id && !t.free) && !a.tools.has(id), add: (t) => { o.tools = [...(o.tools || []).filter((x) => x.id !== t.id), t]; a.tools.add(t.id); draw(); }, get: () => ({ files: a.files && !!o.folder, shell: a.shell && !!o.folder && !o.noShell, tools: [...a.tools] }), folder: (dir) => { const first = !o.folder; o.folder = dir; if (first && dir) a.files = true; draw(); } };
  }
  const timeBox = (value) => { const s = h('select', { dataset: { goalTime: '1' } }, TIMES.map(([v, l]) => h('option', { value: String(v) }, l))); s.value = String(value || 60); if (s.selectedIndex < 0) s.value = '60'; return s; };
  const base = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || '';

  // io: { text, folder, pick?: () -> a folder, folders?: [{ id, name }] instead of pick, models?: [{ name, display }], tools, noShell, model: its name, sites?(): switches the connector for websites on and returns it; only given when it is off (true: it is off, and only the PC can switch it on),
  // start?({ text, folder, minutes, allow, model }), line?(the same): begins when no other goal is at work, lineFirst: that is the usual way now }
  const SITE = /\b(?:go to|open|visit|use|on|from|at|in|into) (?:the |this |that |their |my |a )?(?:[\w-]+ ){0,3}?(?:web ?sites?|online (?:shops?|stores?))\b|https?:\/\/(?!localhost|127\.)\S|\bwww\.\S/i;
  function start(io) {
    let folder = io.folder || ''; const words = h('textarea', { rows: 4, value: io.text || '', placeholder: 'For example: make a small web page about our bakery in this folder, with a menu and opening hours, and test that all links work.', dataset: { goalWords: '1' } }), time = timeBox(60);
    const may = allowBox({ changed: () => needsSite(), folder, pick: !!io.pick || !!io.folders?.length, tools: io.tools, noShell: io.noShell, allow: { files: !!folder, shell: false, tools: (io.tools || []).filter((t) => t.id === 'web').map((t) => t.id) } });
    // what was learned from similar goals: shown while the words are written, each can be left out
    const known = h('div', { class: 'goalallow' }), off = new Set(); let fits = [], timer = 0;
    const look = async () => { const text = words.value.trim(); fits = text.length < 8 ? [] : await io.match(text).catch(() => []); clear(known); if (!fits.length) return; known.append(h('span', { class: 'field-l' }, 'It begins with what helped before'), ...fits.map((r) => h('label', { class: 'goalrow' }, h('input', { type: 'checkbox', checked: !off.has(r.id), dataset: { recipe: r.id }, onchange: (e) => { e.target.checked ? off.delete(r.id) : off.add(r.id); } }), h('span', {}, h('span', {}, r.name), h('span', { class: 'hint' }, r.text.join(' · ')))))); };
    if (io.match) { words.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(look, 350); }); look(); }
    // it speaks of a website, and the connector for that is switched off, or would ask before every press
    const site = h('div', {}); let sites = io.sites, shown = ''; const needsSite = () => { const on = !SITE.test(words.value) ? '' : sites ? 'off' : may.asks('browse') ? 'asks' : ''; if (shown === on) return; shown = on; clear(site);
      if (on === 'asks') site.append(h('div', { class: 'notice row', dataset: { goalSite: '1' }, style: { alignItems: 'center' } }, h('span', { style: { flex: 1 } }, 'On the website it asks you before every press and every field. What sends, buys or deletes asks you either way.'), h('button', { type: 'button', class: 'btn sm', onclick: () => { may.add(io.tools.find((t) => t.id === 'browse')); needsSite(); } }, 'Don’t ask for the rest')));
      if (on === 'off') site.append(h('div', { class: 'notice row', dataset: { goalSite: '1' }, style: { alignItems: 'center' } }, h('span', { style: { flex: 1 } }, `To use a website it needs the connector Websites, which is switched off.${typeof sites === 'function' ? '' : ' That is done on your PC, under Connectors.'}`), typeof sites === 'function' && h('button', { type: 'button', class: 'btn sm', onclick: async (e) => { e.currentTarget.disabled = true; try { const t = await sites(); sites = null; may.add(t); needsSite(); } catch (err) { toast(String(err.message || err), 'err'); e.target.disabled = false; } } }, 'Switch it on'))); };
    words.addEventListener('input', needsSite); setTimeout(needsSite, 0);
    const list = io.folders?.length ? h('select', { dataset: { goalFolders: '1' }, onchange: () => { folder = list.value; may.folder(folder); } }, h('option', { value: '' }, 'No folder'), io.folders.map((f) => h('option', { value: f.id }, f.name))) : null; if (list) { list.value = folder; if (list.selectedIndex < 0) list.value = folder = ''; }
    const which = io.models ? h('select', { dataset: { goalModel: '1' } }, io.models.map((m) => h('option', { value: m.name }, m.display))) : null; if (which) { which.value = io.model || ''; if (which.selectedIndex < 0) which.selectedIndex = 0; }
    const name = h('span', { class: 'goalfolder', title: folder }, folder ? base(folder) : io.folders ? 'No chat has a folder. Choose one on your PC.' : 'No folder'), pick = io.pick ? h('button', { type: 'button', class: 'btn sm', dataset: { goalFolder: '1' }, onclick: async () => { const d = await io.pick(); if (!d) return; folder = d; name.textContent = base(d); name.title = d; may.folder(d); } }, icon('folder', 13), 'Choose folder') : null;
    const go = (run) => async () => { const text = words.value.trim(); if (text.length < 3) { toast('Say what should be there in the end.', 'err'); words.focus(); return false; } if (which && !which.value) { toast('Choose a model first.', 'err'); return false; } await run({ text, folder, minutes: Number(time.value), allow: may.get(), ...(which ? { model: which.value } : {}), ...(io.match ? { recipes: (await io.match(text).catch(() => fits)).filter((r) => !off.has(r.id)).map((r) => r.id) } : {}) }); };
    const first = io.line && (io.lineFirst || !io.start), begin = io.start ? { label: io.line ? 'Start now' : 'Start', primary: !first, onclick: go(io.start) } : null, queue = io.line ? { label: 'Put it in the line', primary: first, onclick: go(io.line) } : null;
    const dlg = modal({ title: 'Work on a goal', wide: true, body: h('div', { class: 'goalform' }, h('p', { class: 'muted', style: { margin: 0 } }, `${io.model && !which ? io.model + ' makes' : 'The model makes'} a plan, does one step after the other and shows what proves each one. It keeps going until it is done, the time is up or it needs you.${io.line ? ' In the line it begins when no other goal is at work.' : ''}`),
      field('What should be there in the end?', words), site, known, h('div', { class: 'goaltwo' }, h('div', { class: 'field' }, h('span', { class: 'field-l' }, 'Folder'), list || h('div', { class: 'row' }, name, pick)), field('Time it may take', time), which ? field('Model', which) : null), h('div', { class: 'field' }, h('span', { class: 'field-l' }, 'What it may do without asking'), may.box)),
      buttons: [{ label: 'Cancel' }, ...(first ? [begin, queue] : [queue, begin]).filter(Boolean)] });
    words.focus(); return dlg;
  }
  // io: { goal, folder, tools, noShell, save({ allow, minutes }) }
  function change(io) {
    const may = allowBox({ folder: io.folder, tools: io.tools, noShell: io.noShell, allow: io.goal.allow }), time = h('select', { dataset: { goalTime: '1' } }, h('option', { value: '' }, `Leave it: ${span(left(io.goal))}`), TIMES.map(([v, l]) => h('option', { value: String(v) }, l)));
    modal({ title: 'What this goal may do', wide: true, body: h('div', { class: 'goalform' }, field('Time that is left', time), h('div', { class: 'field' }, h('span', { class: 'field-l' }, 'Without asking'), may.box)), buttons: [{ label: 'Cancel' }, { label: 'Save', primary: true, onclick: () => io.save({ allow: may.get(), minutes: Number(time.value) || undefined }) }] });
  }
  // for a list of chats
  const mark = (b) => (b && !(b.state === 'stopped') ? h('span', { class: 'goaltag', dataset: { goalTag: b.state }, title: `Goal: ${b.state === 'done' ? 'done' : `${b.done} of ${b.of} steps done`}` }, icon('target', 12), b.state === 'done' ? 'done' : b.of ? `${b.done}/${b.of}` : '') : null);
  return { plan, start, change, mark, allowBox, timeBox, base, reason, span, programs, printed };
})();
