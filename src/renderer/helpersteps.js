/* What a helper does, step by step, as src/helperlog.js keeps it. The panel at the side of the window and the drop-down in a chat on the phone show the same. */
'use strict';
const HelperSteps = (() => {
  // what it is doing, and what it did
  const DO = {
    web_search: ['Searching the web', 'Searched the web'], web_fetch: ['Reading a web page', 'Read a web page'], read_file: ['Reading a file', 'Read a file'], list_dir: ['Looking into a folder', 'Looked into a folder'], search_text: ['Searching in files', 'Searched in files'],
    write_file: ['Writing a file', 'Wrote a file'], edit_file: ['Changing a file', 'Changed a file'], write_document: ['Making a document', 'Made a document'], look_at_page: ['Looking at a page', 'Looked at a page'], watch_video: ['Watching a video', 'Watched a video'],
    run_command: ['Running a command', 'Ran a command'], start_program: ['Starting a program', 'Started a program'], program_output: ['Reading what a program printed', 'Read what a program printed'], generate_image: ['Making a picture', 'Made a picture'], generate_video: ['Making a video', 'Made a video'],
    run_gpu_job: ['Running a program on the graphics card', 'Ran a program on the graphics card'], current_datetime: ['Looking at the clock', 'Looked at the clock'], load_skill: ['Reading a skill', 'Read a skill'],
  };
  const SITES = { open_site: ['Opening a website', 'Opened a website'], read_page: ['Reading a website', 'Read a website'], click: ['Pressing something on a website', 'Pressed something on a website'], fill_in: ['Writing into a website', 'Wrote into a website'], choose: ['Choosing something on a website', 'Chose something on a website'], back: ['Going back on a website', 'Went back on a website'], look: ['Looking at a website', 'Looked at a website'], your_turn: ['Asking you to do your part on a website', 'Asked you to do your part on a website'] };
  const words = (name) => { const s = String(name || ''), i = s.indexOf('__'), from = i < 0 ? '' : s.slice(0, i), tool = i < 0 ? s : s.slice(i + 2), own = from === 'browse' ? SITES : DO; if (Object.hasOwn(own, tool)) return own[tool]; const t = s.replace(/__/g, ': ').replace(/_/g, ' ').trim() || 'a tool'; return ['Using ' + t, 'Used ' + t]; };
  const span = (ms) => { const s = Math.round(Math.max(0, ms || 0) / 1000); return s < 1 ? '' : s < 90 ? `${s} s` : `${Math.floor(s / 60)} min${s % 60 && s < 600 ? ` ${s % 60} s` : ''}`; };
  const many = (n) => `${n} step${n === 1 ? '' : 's'}`, STATE = { work: 'at work', done: 'finished', paused: 'stopped early', failed: 'did not work', stopped: 'stopped' };
  // in one line: what it does at this moment
  const now = (r) => { const w = r.now; if (!w) return ''; return w.what === 'do' ? words(w.name)[0] + (w.on ? `: ${w.on}` : '') : w.what === 'ask' ? 'Waits for your OK' : w.what === 'say' ? 'Writing' : w.what === 'think' ? 'Thinking' : w.text || 'Waiting for the model'; };
  const sum = (r) => [r.kind === 'model' ? '' : many(r.n ?? r.calls?.length ?? 0), span(r.ms ?? (r.ended ? r.ended - r.began : 0))].filter(Boolean).join(' in ');
  const clock = (since, late) => h('span', { class: 'hsecs', dataset: { helperSince: String(since + late) } }, span(Date.now() - since - late)); // late: the clock of the phone against the one of the PC
  setInterval(() => { for (const e of document.querySelectorAll('[data-helper-since]')) e.textContent = span(Date.now() - Number(e.dataset.helperSince)); }, 1000);

  const mark = (state) => h('span', { class: 'hmark' }, state === 'run' || state === 'live' ? h('i', { class: 'hspin' }) : icon({ done: 'check', error: 'alert', denied: 'x', ask: 'clock', wait: 'clock', left: 'x', say: 'chat', think: 'bulb', note: 'alert', report: 'book' }[state] || 'check', 13));
  const TELLS = { error: 'did not work', denied: 'not allowed', ask: 'waits for your OK', wait: 'comes next', left: 'not finished' };
  const box = (name, text) => [h('div', { class: 'hlabel' }, name), h('pre', {}, text)];
  function call(s, late) {
    const [doing, done] = words(s.name), parts = s.args ? Asking.parts(s.args).filter(([, v]) => v !== '' && v !== s.what) : [], more = parts.length || s.out;
    const row = [h('span', { class: 'hwhat' }, s.state === 'done' ? done : doing), TELLS[s.state] ? h('span', { class: 'hnot' }, TELLS[s.state]) : null, s.state === 'run' ? clock(s.t0 || s.at, late) : span(s.ms) ? h('span', { class: 'hsecs' }, span(s.ms)) : null, s.what ? h('span', { class: 'hon' }, s.what) : null];
    return more ? h('details', {}, h('summary', {}, row), h('div', { class: 'hmore' }, parts.map(([k, v]) => box(k, v)), s.out ? box('What came back', s.out) : null)) : h('div', { class: 'hrow' }, row);
  }
  const long = (text, title, n = 220) => (text.length > n || title ? h('details', {}, h('summary', {}, title || text.slice(0, n - 40).trimEnd() + '…'), h('div', { class: 'hmore htext' }, text)) : h('div', { class: 'hrow htext' }, text));
  const li = (state, ...kids) => h('li', { class: 'hstep hs-' + state, dataset: { helperStep: state } }, mark(state), h('div', { class: 'hbody' }, kids));

  // A list that grows with the work. Only what has changed is drawn anew, so what was unfolded stays so
  function view() {
    const el = h('ol', { class: 'hsteps', dataset: { helperCalls: '1' } }), had = new Map();
    const show = (r) => {
      const late = r.t ? Date.now() - r.t : 0, want = [], put = (key, what, make) => want.push([key, JSON.stringify(what), make]);
      if (r.cut) put('cut', 1, () => li('note', h('div', { class: 'hrow' }, 'The first steps are not shown any more.')));
      for (const s of r.steps || []) put('s' + s.n, s, () => (s.k === 'do' ? li(s.state, call(s, late)) : s.k === 'think' ? li('think', long(s.text, `Thought about it${span(s.ms) ? ' for ' + span(s.ms) : ''}`)) : s.k === 'say' ? li('say', long(s.text)) : li('note', h('div', { class: 'hrow' }, s.text))));
      const w = r.now; if (w && !['do', 'ask'].includes(w.what)) put('live', [w.what, w.since], () => { const tail = h('div', { class: 'htail' }); return Object.assign(li('live', h('div', { class: 'hrow' }, h('span', { class: 'hwhat' }, ''), clock(w.since, late)), tail), { _tail: tail }); });
      else if (w?.text || w?.pct !== undefined) put('live', ['do', w.name], () => { const tail = h('div', { class: 'htail' }); return Object.assign(li('note', tail), { _tail: tail }); });
      if (r.error) put('error', r.error, () => li('error', h('div', { class: 'hrow' }, r.error)));
      if (r.report) put('report', r.report, () => li('report', h('details', { open: true }, h('summary', {}, r.kind === 'model' ? 'Its answer' : 'Its report'), h('div', { class: 'hmore prose', html: md(r.report) }))));
      const keys = new Set(want.map((x) => x[0])); for (const [k, x] of had) if (!keys.has(k)) { x.el.remove(); had.delete(k); }
      want.forEach(([key, sig, make], i) => {
        let x = had.get(key); if (!x || x.sig !== sig) { const e = make(), d = e.querySelector('details'), was = x?.el.querySelector('details'); if (d && was) d.open = was.open; if (x) x.el.replaceWith(e); x = { el: e, sig }; had.set(key, x); }
        if (el.children[i] !== x.el) el.insertBefore(x.el, el.children[i] || null);
      });
      const lv = had.get('live')?.el; if (lv) { const t = lv._tail, text = [w.pct !== undefined ? w.pct + '%' : '', w.text || ''].filter(Boolean).join(' · '), head = lv.querySelector('.hwhat'), say = w.what === 'wait' ? w.text || 'Waiting for the model' : now(r); if (head && head.textContent !== say) head.textContent = say; const tail = w.what === 'wait' ? '' : text; if (t.textContent !== tail) { t.textContent = tail; t.scrollTop = t.scrollHeight; } t.hidden = !tail; }
      return el;
    };
    return { el, show };
  }
  // the short list that stays in a chat, in the same form
  const kept = (m, n = 0) => ({ ...m, steps: (m.calls || []).flatMap((c) => [...(c.say ? [{ n: ++n, k: 'say', text: c.say }] : []), { n: ++n, k: 'do', name: c.name, what: c.what, state: c.status, ms: c.ms || 0, out: c.out || '' }]) });
  return { words, now, sum, span, many, view, kept, STATE };
})();
