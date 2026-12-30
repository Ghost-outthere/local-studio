/* Helpers: who there is, what each one does, with which model and tools. The model of a chat gives them work, see src/helpers.js. */
'use strict';
async function helpersModal() {
  const box = h('div', { class: 'helperlist' });
  const draw = async () => {
    const list = await api('helpers:list'), gone = ['researcher', 'coder', 'reviewer'].some((id) => !list.some((r) => r.id === id));
    clear(box).append(...list.map((r) => h('div', { class: 'card', dataset: { helper: r.id } }, h('div', { class: 'top' }, h('div', { class: 'em' }, icon('users', 20)),
      h('div', { style: { flex: 1, minWidth: 0 } }, h('div', { class: 'ti' }, r.name), h('div', { class: 'ds' }, r.use || r.text.slice(0, 120)), h('div', { class: 'faint', style: { fontSize: '12px', marginTop: '3px' } }, `${r.model ? modelByName(r.model)?.display || r.model : 'The model of the chat'} · ${r.write ? 'may change files' : 'only reads files'} · up to ${r.steps || 15} steps`)),
      h('button', { class: 'btn sm', onclick: () => edit(r) }, 'Edit'), h('button', { class: 'icon-btn danger', title: 'Delete', onclick: async () => { if (await confirmBox('Delete this helper?', r.name)) { await api('helpers:delete', { id: r.id }); draw(); } } }, icon('trash', 15))))),
      h('div', { class: 'row' }, h('button', { class: 'btn', dataset: { helperNew: '1' }, onclick: () => edit() }, icon('plus', 14), 'New helper'), gone ? h('button', { class: 'btn', onclick: async () => { await api('helpers:restore'); draw(); } }, 'Bring back the first three') : null));
  };
  const edit = async (r = {}) => {
    const conns = (await api('connectors:list').catch(() => [])).filter((c) => (c.enabled || r.tools?.includes(c.id)) && !['social', 'agents'].includes(c.id)), has = new Set(r.tools || ['web', 'files']);
    const all = [['files', 'Files of the project'], ['shell', 'Commands'], ...conns.filter((c) => !['files', 'shell'].includes(c.id)).map((c) => [c.id, c.name])];
    const name = h('input', { value: r.name || '', maxlength: 40, placeholder: 'e.g. Fact checker' }), use = h('input', { value: r.use || '', maxlength: 120, placeholder: 'One line: what for? The model chooses by this.' }), text = h('textarea', { rows: 6, value: r.text || '', placeholder: 'How does it work, what does it report?' });
    const models = chatModels().filter((m) => m.tools !== false && !String(m.name).startsWith('comfy::')), model = h('select', {}, h('option', { value: '' }, 'The model of the chat'), r.model && !models.some((m) => m.name === r.model) ? h('option', { value: r.model }, `Missing: ${r.model}`) : null, models.map((m) => h('option', { value: m.name }, m.display))); model.value = r.model || '';
    const write = h('input', { type: 'checkbox', checked: !!r.write }), steps = h('select', {}, [5, 10, 15, 25, 40].map((n) => h('option', { value: String(n) }, `${n} steps`))); steps.value = String(r.steps || 15); if (steps.selectedIndex < 0) steps.value = '15';
    modal({ title: r.id ? 'Edit helper' : 'New helper', wide: true, body: h('div', { class: 'goalform' }, field('Name', name), field('What it is for', use), field('Instructions', text),
      h('div', { class: 'goaltwo' }, field('Model', model, 'Two large models do not fit on the graphics card at once, so another model has to be loaded each time.'), field('At most', steps)),
      h('div', { class: 'field' }, h('span', { class: 'field-l' }, 'Tools'), h('div', { class: 'goalpicks' }, all.map(([id, label]) => { const b = h('button', { type: 'button', class: 'btn sm' + (has.has(id) ? ' primary' : ''), 'aria-pressed': String(has.has(id)), dataset: { helperTool: id }, onclick: () => { has.has(id) ? has.delete(id) : has.add(id); b.className = 'btn sm' + (has.has(id) ? ' primary' : ''); b.setAttribute('aria-pressed', String(has.has(id))); } }, label); return b; }))),
      h('label', { class: 'goalrow' }, write, h('span', {}, h('span', {}, 'May change files'), h('span', { class: 'hint' }, 'Otherwise it only reads them. It never may do more than the chat that sent it.')))),
    buttons: [{ label: 'Cancel' }, { label: 'Save', primary: true, onclick: async () => { try { await api('helpers:save', { id: r.id, name: name.value, use: use.value, text: text.value, model: model.value, write: write.checked, tools: [...has], steps: Number(steps.value) }); } catch (e) { toast(cleanErr(e), 'err'); return false; } draw(); } }] });
  };
  modal({ title: 'Helpers', wide: true, body: h('div', { class: 'goalform' }, h('p', { class: 'muted', style: { margin: 0 } }, 'A helper takes over one part of the work with its own instructions, tools and model, and comes back with a short report. That keeps your chat short. A chat that works on a goal uses them by itself. In any other chat, ask for one by name: “Ask the reviewer to check index.html”.'), box), buttons: [{ label: 'Done', primary: true }] });
  await draw();
}
