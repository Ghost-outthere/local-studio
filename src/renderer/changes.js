// The window that shows what a goal, or one reply, did to the files: each before and after, to keep or to take back. One file for the PC
// and the phone page. io: { title, list(), show(id), keep(id, on), back(id, force), all?: () -> takes everything back, busy }
'use strict';
const Changes = (() => {
  const STATE = { new: ['new', 'ok'], changed: ['changed', 'acc'], removed: ['removed', 'warn'] }, few = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const says = (e) => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  const lines = (d) => h('div', { class: 'difflines', role: 'table', 'aria-label': 'What changed' }, d.rows.map((r) => (r.t === 'gap' ? h('div', { class: 'diffgap' }, `${few(r.n, 'line')} the same`) : h('div', { class: 'diffline' + (r.t === '+' ? ' in' : r.t === '-' ? ' out' : '') }, h('span', { class: 'n' }, String(r.t === '+' ? r.b : r.a)), h('span', { class: 's', 'aria-label': r.t === '+' ? 'new' : r.t === '-' ? 'before' : '' }, r.t === ' ' ? '' : r.t === '+' ? '+' : '−'), h('span', { class: 't' }, r.text || ' ')))), d.more ? h('div', { class: 'diffgap' }, `and ${few(d.more, 'more line')}`) : null);
  const pictures = (d) => h('div', { class: 'diffpics' }, d.pictures.map((p, i) => (d.state === 'new' && !i) || (d.state === 'removed' && i) ? null : h('figure', {}, h('figcaption', {}, `${i ? 'Now' : 'Before'}${d.sizes[i] ? `, ${d.sizes[i]}` : ''}`), p ? h('img', { src: p, alt: i ? 'As it is now' : 'As it was before' }) : h('div', { class: 'hint' }, 'It cannot be shown.'))));
  const body = (d) => [d.lost ? null : d.since ? h('div', { class: 'hint' }, 'This file was changed again since, by you or another program.') : null, d.note ? h('div', { class: 'hint' }, d.note + (!d.rows && !d.pictures && d.sizes.some(Boolean) ? ` ${d.sizes[0] ? `Before: ${d.sizes[0]}. ` : ''}${d.sizes[1] ? `Now: ${d.sizes[1]}.` : ''}` : '')) : null, d.pictures ? pictures(d) : d.rows?.length && (d.plus || d.minus) ? lines(d) : null];

  async function open(io) {
    let all = await io.list(); if (!all.length) { toast('No file is different from before. Nothing was changed, or it is all taken back.'); return null; }
    const box = h('div', { class: 'diffs' }), sum = h('p', { class: 'muted', style: { margin: 0 } }), opened = new Set([all.length < 4 ? all.map((f) => f.id) : [all[0].id]].flat()), shown = new Map(); let dlg = null;
    const act = (fn) => async (e) => { e.stopPropagation(); const b = e.currentTarget; b.disabled = true; try { await fn(); } catch (err) { toast(says(err), 'err'); } finally { b.disabled = false; } };
    const again = async () => { all = await io.list(); draw(); };
    const back = async (f) => {
      if (f.state === 'new' && !f.since && !(await confirmBox(`Remove ${f.name}?`, 'It was not there before, so taking it back deletes it.', 'Remove it'))) return;
      let r = await io.back(f.id, false); if (!r.ok && r.changed) { if (!(await confirmBox('Changed since', `${f.name} was changed after the model wrote it, by you or another program. Take it back anyway and lose those later changes?`, 'Take it back anyway'))) return; r = await io.back(f.id, true); }
      if (!r.ok) return toast(r.error, 'err'); toast(f.state === 'new' ? `${f.name} is removed` : `${f.name} is as it was before`); shown.delete(f.id); await again();
    };
    const row = (f) => {
      const is = opened.has(f.id), inside = h('div', { class: 'diffbody' }), [word, tone] = STATE[f.state];
      const el = h('div', { class: 'difffile', dataset: { change: f.name, kept: f.kept ? '1' : '' } }, h('div', { class: 'diffhead', role: 'button', tabindex: '0', 'aria-expanded': String(is), onclick: () => { is ? opened.delete(f.id) : opened.add(f.id); draw(); }, onkeydown: (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); e.currentTarget.click(); } } },
        h('span', { class: 'goalturn' + (is ? ' up' : '') }, icon('down', 15)), h('span', { class: 'diffname', title: f.name }, f.name, f.within ? null : h('span', { class: 'hint' }, ' outside the folder')), h('span', { class: 'pill ' + tone }, word), f.plus || f.minus ? h('span', { class: 'diffcount' }, f.plus ? h('span', { class: 'in' }, '+' + f.plus) : null, f.minus ? h('span', { class: 'out' }, '−' + f.minus) : null) : null,
        h('span', { class: 'diffacts' }, h('button', { class: 'btn sm' + (f.kept ? ' primary' : ''), 'aria-pressed': String(!!f.kept), title: f.kept ? 'It stays when you undo the rest. Press to change that' : 'It stays when you undo the rest', dataset: { changeDo: 'keep' }, onclick: act(async () => { await io.keep(f.id, !f.kept); await again(); }) }, f.kept ? 'Kept' : 'Keep'), f.lost ? null : h('button', { class: 'btn sm', disabled: !!io.busy, title: io.busy || '', dataset: { changeDo: 'back' }, onclick: act(() => back(f)) }, 'Take back'))));
      if (is) { el.append(inside); if (shown.has(f.id)) inside.append(...body(shown.get(f.id)).filter(Boolean)); else { inside.append(h('div', { class: 'hint' }, 'Reading…')); io.show(f.id).then((d) => { shown.set(f.id, d); clear(inside).append(...body(d).filter(Boolean)); }, (e) => clear(inside).append(h('div', { class: 'hint' }, says(e)))); } }
      return el;
    };
    const draw = () => {
      if (!all.length) { dlg?.close(); return; } const at = dlg?.box.querySelector('.modal-body')?.scrollTop || 0, kept = all.filter((f) => f.kept).length;
      sum.textContent = `${few(all.length, 'file')} ${all.length === 1 ? 'is' : 'are'} different from before${kept ? `, ${kept} of them kept` : ''}.${io.busy ? ` ${io.busy}` : ''}`; clear(box).append(...all.map(row)); if (dlg) dlg.box.querySelector('.modal-body').scrollTop = at;
    };
    draw(); dlg = modal({ title: io.title || 'What changed', wide: true, body: h('div', { class: 'goalform' }, sum, box), buttons: [io.all && !io.busy ? { label: 'Undo the rest', onclick: async () => { await io.all(all.filter((f) => !f.kept)); await again(); return false; } } : null, { label: 'Done', primary: true }].filter(Boolean) }); dlg.box.classList.add('changes'); return dlg;
  }
  return { open };
})();
