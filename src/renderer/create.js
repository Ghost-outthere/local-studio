// Working on pictures (change, enlarge, animate) and the progress bar shown while something is being made.
const etaText = (s) => (!s ? '' : s >= 90 ? `about ${Math.round(s / 60)} min left` : `about ${s} s left`);
function progressEl(p) {
  const pct = Math.max(0, Math.min(100, p?.pct || 0));
  return h('div', { class: 'making', dataset: { making: String(pct) }, role: 'progressbar', 'aria-valuenow': String(pct), 'aria-valuemin': '0', 'aria-valuemax': '100' },
    h('div', { class: 'bar' }, h('i', { style: { width: pct + '%' } })),
    h('div', { class: 'faint', style: { fontSize: '12px', marginTop: '4px' } }, [p?.stage || 'Getting ready', pct ? pct + '%' : '', etaText(p?.eta)].filter(Boolean).join(' · ')));
}

async function startEdit(file, op, prompt, preset, chatId) {
  const r = await api('image:edit', { file, op, prompt, preset, chatId });
  $$('.backdrop').forEach((b) => b.remove());
  await refreshChats();
  await openChat(r.chatId);
}
// ask what to change, or how it should move
async function editModal(file, op, { chatId = '', source = '' } = {}) {
  const st = await api('comfy:status').catch(() => null), list = st?.presets?.[op] || [];
  if (st?.running && !list.length) return toast(op === 'edit' ? 'This ComfyUI has no model that can change a picture (Flux 2 Klein or Flux Kontext).' : 'This ComfyUI has no image-to-video model A. I. Studio knows (Wan 2.2).', 'err');
  const say = h('textarea', { rows: 3, dataset: { editPrompt: '1' }, placeholder: op === 'edit' ? 'What should change? For example: make it night, remove the car, give the fox a green scarf' : 'How should it move? For example: the camera moves closer, her hair blows in the wind (you can leave this empty)' });
  const model = h('select', { dataset: { editModel: '1' } }, h('option', { value: '' }, 'Model: automatic'), list.map((p) => h('option', { value: p.id }, p.label)));
  const pic = h('img', { class: 'galbig', style: { maxHeight: '34vh' }, alt: source || 'The picture' });
  api('image:get', { file }).then((u) => { pic.src = u; }).catch(() => {});
  modal({ title: op === 'edit' ? 'Change this picture' : 'Turn into a video', body: h('div', { style: { display: 'grid', gap: '10px' } }, pic, say, list.length > 1 ? model : null,
    h('div', { class: 'faint', style: { fontSize: '12.5px' } }, op === 'edit' ? 'The original stays as it is. The new picture appears in the chat.' : 'Makes a clip of about 3 seconds. It takes several minutes, and you can keep using the app.')),
  buttons: [{ label: 'Cancel' }, { label: op === 'edit' ? 'Change it' : 'Make the video', primary: true, onclick: async () => {
    if (op === 'edit' && !say.value.trim()) { toast('Say what to change first.', 'err'); return false; }
    try { await startEdit(file, op, say.value.trim(), model.value, chatId); } catch (e) { toast(cleanErr(e), 'err'); return false; }
  } }] });
}
// the same three buttons in the Gallery and under a picture in a chat
function editButtons(file, { chatId = '', cls = 'btn' } = {}) {
  const busy = () => { if (chatId && S.running.has(chatId)) { toast('This chat is still busy. Let it finish first.', 'err'); return true; } return false; };
  return [
    h('button', { class: cls, dataset: { op: 'edit' }, title: 'Describe a change to this picture', onclick: () => { if (!busy()) editModal(file, 'edit', { chatId }); } }, 'Change…'),
    h('button', { class: cls, dataset: { op: 'upscale' }, title: 'Make it twice as large, with more detail', onclick: async (e) => { if (busy()) return; const b = e.currentTarget; b.disabled = true; try { await startEdit(file, 'upscale', '', '', chatId); } catch (er) { toast(cleanErr(er), 'err'); } b.disabled = false; } }, 'Upscale'),
    h('button', { class: cls, dataset: { op: 'animate' }, title: 'Turn this picture into a short clip', onclick: () => { if (!busy()) editModal(file, 'animate', { chatId }); } }, 'Animate…'),
  ];
}
// bring in a photo of your own, then choose what to do with it
function pickPhoto() {
  const inp = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp' });
  inp.onchange = async () => {
    const f = inp.files[0]; if (!f) return;
    try {
      if (f.size > 40 * 1024 * 1024) throw new Error('That picture is too large (40 MB at most).');
      const data = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => no(new Error('Could not read that file.')); r.readAsDataURL(f); });
      const { file } = await api('image:import', { data });
      photoModal(file);
    } catch (e) { toast(cleanErr(e), 'err'); }
  };
  inp.click();
}
function photoModal(file) {
  const pic = h('img', { class: 'galbig', alt: 'Your photo' });
  api('image:get', { file }).then((u) => { pic.src = u; }).catch(() => {});
  modal({ title: 'Your photo', body: h('div', { style: { display: 'grid', gap: '10px' }, dataset: { photo: file } }, pic, h('div', { class: 'faint' }, 'A copy is in your Gallery. What do you want to do with it?'), h('div', { class: 'row', style: { gap: '8px' } }, editButtons(file))), buttons: [{ label: 'Close' }] });
}
