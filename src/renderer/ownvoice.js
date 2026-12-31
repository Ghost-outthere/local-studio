/* Your own narrator's voices: a short recording, and a free model on this PC speaks in that voice. Only on the PC; the phone just chooses one. */
'use strict';
// opens the list; resolves when it is closed, with the id of a voice that was added
function ownVoices() {
  return new Promise((done) => {
    let made = ''; const box = h('div', { style: { display: 'grid', gap: '12px' }, dataset: { ownVoices: '1' } });
    const draw = async () => {
      let l = [], e = {}; try { [l, e] = await Promise.all([api('voices:list'), api('voices:engine', {})]); } catch (x) { toast(cleanErr(x), 'err'); }
      clear(box).append(h('div', { class: 'muted' }, 'Give the app 10 to 20 seconds of a voice, and your narrator speaks everything in it. The recording and the voice stay on this PC.'),
        e.ok ? h('div', { class: 'faint', style: { fontSize: '12.5px' }, title: `${e.python}\n${e.model}` }, 'It uses Qwen3-TTS, which was found on this PC. While it speaks, your chat model makes room on the graphics card and is loaded again afterwards.')
          : h('div', { class: 'notice' }, h('div', {}, 'This needs the free voice program Qwen3-TTS, and it was not found on this PC. If you have it, show the folder where it lies (its Python folder with qwen_tts, and the model “Qwen3-TTS Base”).'), h('div', { class: 'row', style: { gap: '8px', marginTop: '8px' } },
            h('button', { class: 'btn sm', dataset: { ownFind: '1' }, onclick: async (ev) => { const b = ev.currentTarget; b.disabled = true; b.textContent = 'Looking…'; await api('voices:engine', { again: true }).catch(() => {}); draw(); } }, 'Look again'),
            h('button', { class: 'btn sm', dataset: { ownFolder: '1' }, onclick: async () => { const r = await api('voices:choose').catch((x) => { toast(cleanErr(x), 'err'); }); if (r) { toast(r.ok ? 'Found.' : r.python || r.model ? `Found the ${r.python ? 'program' : 'model'}. Now show the folder of the ${r.python ? 'model' : 'program'}.` : 'Nothing was found in that folder.', r.ok ? '' : 'err'); draw(); } } }, 'Choose the folder'))),
        ...l.map((v) => h('div', { class: 'row', style: { gap: '10px' }, dataset: { ownVoice: v.id } }, icon('mic', 16), h('div', { style: { flex: 1, minWidth: 0 } }, h('b', {}, v.name), h('div', { class: 'faint one', style: { fontSize: '12.5px' }, title: v.text }, `${v.language} · ${Math.round(v.secs)} s · “${v.text}”`)),
          h('button', { class: 'icon-btn', title: 'Delete', 'aria-label': 'Delete ' + v.name, onclick: async () => { if (await confirmBox('Delete this voice?', `“${v.name}” and its recording are removed from the app. Videos you made with it stay.`, 'Delete')) { await api('voices:delete', { id: v.id }).catch((x) => toast(cleanErr(x), 'err')); draw(); } } }, icon('trash', 15)))),
        h('div', {}, h('button', { class: 'btn' + (l.length ? '' : ' primary'), disabled: !e.ok, dataset: { ownAdd: '1' }, onclick: async () => { const r = await api('voices:pick').catch((x) => { toast(cleanErr(x), 'err'); }); if (r) form(r); } }, icon('plus', 14), 'Add a voice')));
    };
    const form = (r) => {
      const name = h('input', { value: r.name.slice(0, 40), maxLength: 40, dataset: { ownName: '1' } }), text = h('textarea', { rows: 4, value: r.text, maxLength: 1000, placeholder: 'Word for word, as it is spoken', dataset: { ownText: '1' } }), lang = h('select', { dataset: { ownLang: '1' } }, r.langs.map((x) => h('option', { value: x, selected: x === r.language }, x))), mine = h('input', { type: 'checkbox', dataset: { ownMine: '1' } });
      const write = h('button', { class: 'btn sm', dataset: { ownHear: '1' }, onclick: async () => { write.disabled = true; write.textContent = 'Listening…'; try { const t = await api('voices:hear', { pick: r.pick }); if (t) text.value = t; else toast('No words were understood. Write them yourself.', 'err'); } catch (x) { toast(cleanErr(x), 'err'); } write.disabled = false; write.textContent = 'Write it for me'; } }, 'Write it for me');
      modal({ title: 'A new voice', body: h('div', { style: { display: 'grid', gap: '12px' } }, r.long ? h('div', { class: 'notice' }, `The recording is ${Math.round(r.secs)} seconds long. Only the first ${r.most} are used, so write down only what is said in those.`) : h('div', { class: 'muted' }, `The recording is ${r.secs} seconds long.`), field('Name', name),
        field('What is said in it', text), h('div', { class: 'row', style: { gap: '8px' } }, write, h('span', { class: 'faint', style: { fontSize: '12.5px' } }, 'Read it through: every wrong word makes the voice worse.')), field('Language', lang),
        h('label', { class: 'row', style: { gap: '9px', alignItems: 'flex-start', cursor: 'pointer' } }, mine, h('span', {}, 'This is my own voice, or I have the right to use it for this.'))),
      buttons: [{ label: 'Cancel' }, { label: 'Add this voice', primary: true, onclick: async () => {
        if (!mine.checked) { toast('Confirm that you may use this voice.', 'err'); return false; }
        try { const v = await api('voices:add', { pick: r.pick, name: name.value, text: text.value, language: lang.value, mine: true }); made = v.id; toast(`“${v.name}” is ready. Choose it as your narrator.`); draw(); } catch (x) { toast(cleanErr(x), 'err'); return false; }
      } }] });
    };
    modal({ title: 'Your voices', body: box, buttons: [{ label: 'Done', primary: true }], onClose: () => done(made) }); draw();
  });
}
