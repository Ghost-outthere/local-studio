// All goals on one screen: what needs you, what is at work, what waits in the line, what you paused, what is finished. One file for the
// PC window and the phone page. d: what the PC says (autogoals.js, board()). io: { open(id), act(name, id), line(name, id, more), hold(on),
// changes?(id), model(name) -> how it is called, folder: also show where, away }
'use strict';
const Goalboard = (() => {
  const FROM = { schedule: 'from a schedule', watch: 'from a watched folder', mail: 'from an email', line: '' }, says = (e) => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  // Goals.reason() reads a whole goal; the lists only carry its short form
  const whole = (g) => ({ ...g, steps: Array.from({ length: g.of }, (_, i) => ({ state: g.at < 0 || i < g.at ? 'done' : 'open', checked: !g.unchecked, proof: i === g.at ? g.proof : '' })) });
  const act = (fn) => async (e) => { e.stopPropagation(); const b = e.currentTarget; b.disabled = true; try { await fn(); } catch (err) { toast(says(err), 'err'); } finally { b.disabled = false; } };
  const btn = (label, name, fn, cls = '') => h('button', { class: 'btn sm ' + cls, dataset: { boardDo: name }, onclick: act(fn) }, label);

  function goal(g, io) {
    const w = whole(g), left = Math.max(0, g.limitMin - g.spentMs / 60000), work = g.state === 'working', why = g.lacks ? `Compared with your request, ${g.lacks === 1 ? 'one thing is' : g.lacks + ' things are'} not there. Open the chat to see what.` : g.ok ? 'It waits for your OK. Open the chat to answer.' : work && !g.retryAt ? '' : Goals.reason(w), where = [g.folder, io.model(g.model), FROM[g.from]].filter(Boolean).join(' · ');
    const pill = g.ok ? ['needs your OK', 'warn'] : g.state === 'waiting' && g.why === 'ask' ? ['needs your answer', 'warn'] : work ? [g.retryAt ? 'tries again' : 'at work', g.retryAt ? 'warn' : 'acc'] : g.state === 'done' ? (g.lacks ? [`done, ${g.lacks} missing`, 'warn'] : ['done', 'ok']) : g.state === 'paused' ? ['paused', 'warn'] : g.state === 'waiting' ? ['waits for a GPU job', ''] : ['stopped', ''];
    return h('div', { class: 'card boardgoal', role: 'link', tabindex: '0', dataset: { boardGoal: g.id, state: g.state }, onclick: () => io.open(g.id), onkeydown: (e) => { if (e.key === 'Enter' && e.target === e.currentTarget) io.open(g.id); } },
      h('div', { class: 'boardtop' }, h('b', { class: 'boardname' }, g.title), h('span', { class: 'pill ' + pill[1] }, pill[0])),
      h('div', { class: 'goalbar', role: 'progressbar', 'aria-label': 'Steps done', 'aria-valuenow': String(g.done), 'aria-valuemin': '0', 'aria-valuemax': String(g.of || 1) }, h('i', { class: g.state === 'done' ? 'ok' : '', style: { width: (g.of ? (g.done / g.of) * 100 : 0) + '%' } })),
      h('div', { class: 'boardline' }, g.of ? `${g.done} of ${g.of} steps` : work ? 'Making a plan' : 'No plan yet', g.now && !['done', 'stopped'].includes(g.state) ? `: ${g.now}` : ''), why ? h('div', { class: 'boardwhy' }, why) : null,
      h('div', { class: 'boardfoot' }, h('span', {}, [where, `worked ${Goals.span(g.spentMs / 60000)}${['done', 'stopped'].includes(g.state) ? '' : `, ${Goals.span(left)} left`}`].filter(Boolean).join(' · ')), h('span', { class: 'boardacts' },
        g.ok || g.state === 'waiting' && g.why === 'ask' ? btn('Answer', 'open', () => io.open(g.id), 'primary') : g.state === 'paused' ? btn('Continue', 'resume', () => io.act('resume', g.id), 'primary') : null, work ? btn('Pause', 'pause', () => io.act('pause', g.id)) : null,
        g.state === 'paused' ? btn('Stop for good', 'stop', () => io.act('stop', g.id)) : null, g.changed && io.changes ? btn('What it changed', 'changes', () => io.changes(g)) : null)));
  }
  function waiting(j, i, own, io) {
    const mine = j.from === 'line', at = own.indexOf(j), cut = j.name.endsWith('…'), head = cut ? j.name.slice(0, -1) : j.name, rest = j.text?.startsWith(head) ? j.text.slice(head.length).trim() && (cut ? '… ' : '') + j.text.slice(head.length).trim() : j.text; // its name is the beginning of its words: that is not said twice
    return h('div', { class: 'card boardgoal', dataset: { lineGoal: j.id, problem: j.problem ? '1' : '' } }, h('div', { class: 'boardtop' }, h('span', { class: 'goalmark' }, String(i + 1)), h('b', { class: 'boardname' }, j.name), j.starting ? h('span', { class: 'pill acc' }, 'starting') : j.problem ? h('span', { class: 'pill warn' }, 'could not start') : null),
      rest ? h('div', { class: 'boardline' }, rest) : null, j.file ? h('div', { class: 'boardline' }, `With ${j.file}`) : null, j.problem ? h('div', { class: 'boardwhy' }, j.problem) : j.paused ? h('div', { class: 'boardwhy' }, 'It waits until you resume tasks.') : null,
      h('div', { class: 'boardfoot' }, h('span', {}, [j.folder, io.model(j.model), FROM[j.from], `up to ${Goals.span(j.minutes)}`].filter(Boolean).join(' · ')), h('span', { class: 'boardacts' }, btn(j.problem ? 'Try again' : 'Start now', 'now', () => io.line('now', j.id), j.problem ? 'primary' : ''),
        mine && own.length > 1 ? [h('button', { class: 'btn sm', disabled: !at, title: 'Earlier', 'aria-label': 'Earlier', dataset: { boardDo: 'up' }, onclick: act(() => io.line('move', j.id, { by: -1 })) }, '↑'), h('button', { class: 'btn sm', disabled: at === own.length - 1, title: 'Later', 'aria-label': 'Later', dataset: { boardDo: 'down' }, onclick: act(() => io.line('move', j.id, { by: 1 })) }, '↓')] : null, mine ? btn('Remove', 'remove', () => io.line('remove', j.id)) : null)));
  }
  // One job for a whole list (goallist.js): a card for all of it, and what came of each
  const LIST = { work: ['at work', 'acc'], paused: ['paused', 'warn'], look: ['have a look', 'warn'], done: ['done', 'ok'], stopped: ['stopped', ''] };
  const ITEM = { waits: ['', '', 'not yet'], work: ['now', '', 'at work'], held: ['', 'warn', 'paused'], asks: ['', 'warn', 'asks you'], done: ['done', '', 'done'], failed: ['', 'warn', 'did not work'], skipped: ['', '', 'left out'] };
  function listCard(l, io) {
    const pill = l.state === 'work' && l.held ? ['on hold', 'warn'] : l.state === 'done' && l.failed ? [`done, ${l.failed} did not work`, 'warn'] : LIST[l.state], over = l.done + l.failed + l.skipped + l.asks, open = l.waits > 0, off = l.failed + l.lacks + l.skipped;
    const why = l.state === 'work' && l.held ? 'The line is on hold because you paused a goal. Nothing begins by itself until you go on.' : l.state === 'look' ? 'The first one is through. Look at it, then let the rest go on.' : l.state === 'paused' ? l.why : l.asks ? `${l.asks === 1 ? 'One asks' : l.asks + ' ask'} you something. Open it to answer.` : l.locked ? 'The table is open in another program, so it cannot be written to right now. It is tried again after the next one.' : '';
    const bits = [`${l.done} of ${l.of} done`, l.failed ? `${l.failed} did not work` : '', l.lacks ? `${l.lacks} with something missing` : '', l.now && l.state === 'work' ? `now: ${l.now}` : ''].filter(Boolean).join(' · ');
    return h('div', { class: 'card boardgoal', role: 'link', tabindex: '0', dataset: { list: l.id, state: l.state }, onclick: () => io.list('look', l), onkeydown: (e) => { if (e.key === 'Enter' && e.target === e.currentTarget) io.list('look', l); } },
      h('div', { class: 'boardtop' }, h('b', { class: 'boardname' }, l.name), h('span', { class: 'pill ' + pill[1] }, pill[0])), h('div', { class: 'goalbar', role: 'progressbar', 'aria-label': 'Done', 'aria-valuenow': String(over), 'aria-valuemin': '0', 'aria-valuemax': String(l.of) }, h('i', { class: l.state === 'done' ? 'ok' : '', style: { width: (over / l.of) * 100 + '%' } })),
      h('div', { class: 'boardline' }, bits), why ? h('div', { class: 'boardwhy' }, why) : null,
      h('div', { class: 'boardfoot' }, h('span', {}, [l.source, io.model(l.model), l.rest && ['work', 'look', 'paused'].includes(l.state) ? `about ${Goals.span(l.rest)} left` : ''].filter(Boolean).join(' · ')), h('span', { class: 'boardacts' },
        l.state === 'work' && !l.held ? btn('Pause', 'pause', () => io.list('pause', l)) : l.state === 'work' ? btn('Go on', 'go', () => io.hold(false), 'primary') : open ? btn(l.state === 'look' ? 'Let the rest go on' : 'Go on', 'go', () => io.list('go', l), 'primary') : null, l.state !== 'work' && off ? btn(`Do ${off === 1 ? 'the one' : `the ${off}`} again`, 'again', () => io.list('again', l)) : null,
        btn('See each one', 'look', () => io.list('look', l)), io.files ? btn('Open the table', 'table', () => io.list('table', l)) : null, ['work', 'look', 'paused'].includes(l.state) ? btn('Stop', 'stop', () => io.list('stop', l)) : btn('Delete', 'remove', () => io.list('remove', l)))));
  }
  // w: all of it, with its rows. open(chatId)
  function listRows(w, open, folder) {
    const dlg = modal({ title: w.name, wide: true, body: h('div', { class: 'goalform' }, h('div', { class: 'goaltext goalwhole' }, w.text), h('ol', { class: 'goalsteps', dataset: { listRows: '1' } }, w.rows.map((r, i) => { const [mark, tone, word] = ITEM[r.state], see = r.chatId ? () => { dlg.close(); open(r.chatId); } : null;
      return h('li', { class: mark, dataset: { row: String(i + 1), state: r.state }, ...(see ? { role: 'link', tabindex: '0', onclick: see, onkeydown: (e) => { if (e.key === 'Enter') see(); }, style: { cursor: 'pointer' } } : {}) }, h('span', { class: 'goalmark' }, r.state === 'done' ? icon('check', 13) : String(i + 1)), h('div', { class: 'goaltext' }, h('span', {}, r.label, ' ', h('span', { class: 'pill ' + (r.lacks ? 'warn' : tone) }, r.lacks ? `done, ${r.lacks} missing` : word)), r.out.length ? h('span', { style: { display: 'block' } }, r.out.map(([k, v]) => `${k}: ${v}`).join(' · ')) : null, r.why || r.said ? h('span', { class: 'goalproof' + (r.why ? ' bad' : '') }, r.why || r.said) : null)); }))), buttons: [...(folder ? [{ label: 'Open the folder', onclick: () => { folder(); return false; } }] : []), { label: 'Done', primary: true }] });
    return dlg;
  }
  const HEADS = [['needs', 'Needs you'], ['work', 'At work'], ['line', 'Next in line'], ['paused', 'Paused by you'], ['done', 'Finished']];
  function view(d, io) {
    const el = h('div', { class: 'board' }), own = d.line.filter((j) => j.from === 'line');
    if (d.lists?.length) { const all = d.lists.slice().sort((a, b) => ['done', 'stopped'].includes(a.state) - ['done', 'stopped'].includes(b.state) || b.ts - a.ts); el.append(h('section', { dataset: { board: 'lists' } }, h('div', { class: 'boardhead' }, h('h3', {}, 'Jobs for a list', ' ', h('span', { class: 'faint' }, String(all.length)))), all.map((l) => listCard(l, io)))); }
    for (const [key, name] of HEADS) {
      const list = d[key]; if (!list.length) continue;
      const hint = key !== 'line' ? '' : d.held && own.length ? 'The line is on hold: you held it, paused a goal or stopped everything. Nothing in it begins by itself until you press “Go on with the line”.' : own.length && !d.free ? 'The line waits: safe mode is on or a goal test is running.' : own.length ? (d.working ? 'The first one begins when no goal is at work any more.' : 'The first one begins in a moment.') : '';
      el.append(h('section', { dataset: { board: key } }, h('div', { class: 'boardhead' }, h('h3', {}, name, ' ', h('span', { class: 'faint' }, String(list.length))), key === 'line' && own.length ? btn(d.held ? 'Go on with the line' : 'Hold the line', 'hold', () => io.hold(!d.held), d.held ? 'primary' : '') : null), hint ? h('div', { class: 'boardhint', dataset: { lineHint: d.held ? 'held' : '1' } }, hint) : null, key === 'line' ? list.map((j, i) => waiting(j, i, own, io)) : list.map((g) => goal(g, io))));
    }
    if (d.routines?.length) el.append(h('section', { dataset: { board: 'routines' } }, h('div', { class: 'boardhead' }, h('h3', {}, 'Routines', ' ', h('span', { class: 'faint' }, String(d.routines.length)))), h('div', { class: 'boardhint' }, 'Goals you kept with the way they were reached. They follow the same steps again.'), d.routines.map((r) => h('div', { class: 'card boardgoal', dataset: { routine: r.id } }, h('div', { class: 'boardtop' }, h('b', { class: 'boardname' }, r.name)),
      h('div', { class: 'boardfoot' }, h('span', {}, [r.folder, io.model(r.model), `${r.steps} step${r.steps === 1 ? '' : 's'}`, r.took ? `took ${Goals.span(r.took)}` : '', r.used ? `run ${r.used} time${r.used === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ')), h('span', { class: 'boardacts' }, btn('Run', 'run', () => io.routine('run', r.id), 'primary'), io.edits ? btn('Change', 'edit', () => io.routine('edit', r.id)) : null, btn('Delete', 'forget', () => io.routine('remove', r.id)))))) ));
    return el;
  }
  const any = (d) => HEADS.some(([k]) => d[k].length) || !!d.routines?.length || !!d.lists?.length;
  return { view, any, listRows };
})();
