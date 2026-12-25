// the small question window: a plain question, or one about the part of the screen that a box was drawn around
'use strict';
const PLAIN = 'Enter to ask · Esc to close · answers use your default model and no tools', el = (id) => document.getElementById(id);
const tongue = (() => { try { return new Intl.DisplayNames(['en'], { type: 'language' }).of(navigator.language.split('-')[0]); } catch { return 'English'; } })();
const ASKS = [
  ['Explain it', 'Explain in plain words what this shows, in a few sentences. If it is an error message, say what it means and what to do about it, in at most three short steps. No headings and no emoji.'],
  ['Translate it', `Translate the text in this picture into ${tongue}. Keep its order.`],
  ['Get the text', 'Write out all the text in this picture exactly as it stands, with its line breaks. Add nothing of your own.'],
  ['Sum it up', 'Sum up what this says in a few short points.'],
];
const Q = { chatId: null, key: 0, busy: false, text: '', pic: null, blind: false, at: null, said: null, due: 0 }; // what is asked and shown now
const plainErr = (e) => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
(async () => { try { const s = await api('settings:get'); document.body.dataset.theme = s.theme === 'light' ? 'light' : 'dark'; if (/^#[0-9a-f]{6}$/i.test(s.accent || '')) { const n = parseInt(s.accent.slice(1), 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255, st = document.body.style; st.setProperty('--accent', s.accent); st.setProperty('--accent-d', `rgb(${r*.82|0},${g*.82|0},${b*.82|0})`); st.setProperty('--accent-soft', `rgba(${r},${g},${b},.15)`); } } catch {} })();
const fit = () => { el('in').style.height = 'auto'; el('in').style.height = Math.min(120, el('in').scrollHeight) + 'px'; };
const hint = (t, warn) => { el('hint').textContent = t; el('hint').classList.toggle('warn', !!warn); el('hint').hidden = !t; };
const meta = (t) => { el('meta').textContent = el('meta').title = t; };
const hide = () => api('quick:hide');
// at most once per frame. It follows along until the question is at the top, so a long answer can be read from its beginning; after that only for somebody who has gone to the end
function draw() {
  if (Q.due || !Q.at) return;
  Q.due = requestAnimationFrame(() => {
    Q.due = 0; if (!Q.at) return;
    const o = el('out'), end = o.scrollHeight - o.scrollTop - o.clientHeight < 40; Q.at.innerHTML = md(Q.text); if (!end) return;
    const top = o.scrollTop + (Q.said || Q.at).getBoundingClientRect().top - o.getBoundingClientRect().top - 6; o.scrollTop = o.scrollTop > top + 4 ? o.scrollHeight : Math.min(o.scrollHeight, top);
  });
}
function rest(note = '') { Q.busy = false; el('stop').hidden = true; el('copy').hidden = !Q.text; meta(note); el('asks').querySelectorAll('button').forEach((b) => { b.disabled = Q.blind; }); }
function wipe() { Q.chatId = null; Q.key++; Q.text = ''; Q.at = Q.said = null; clear(el('out')); el('out').hidden = el('foot').hidden = true; rest(); }
function bad(m) { el('out').hidden = false; if (Q.at && !Q.text) Q.at.remove(); el('out').append(h('div', { class: 'bad' }, m)); el('out').scrollTop = 1e6; }

// The advice in a warning is written for the big window: here a plain question is always a chat of its own, and there are no tools and no pictures
const here = (t) => t.replace('Write “go on”', Q.pic ? 'Write “go on”' : 'Open it in A. I. Studio and write “go on”').replace('Type /image', 'In A. I. Studio, type /image').replace(/Check the tool is .*$/, 'This window uses no tools: ask in A. I. Studio instead.');

// what the window is about now; called whenever it is shown
async function look() {
  const p = await api('quick:pic').catch(() => null);
  if (p?.error) { Q.pic = null; el('pic').hidden = true; wipe(); bad(p.error); hint(PLAIN); }
  else if ((p?.id || '') !== (Q.pic?.id || '')) {
    Q.pic = p || null; Q.blind = false; wipe(); el('pic').hidden = !p; el('in').placeholder = p ? 'Ask about this, or press Enter to have it explained' : 'Ask anything…'; if (p) { el('shot').src = p.small; el('in').value = ''; fit(); } hint(p ? 'Enter to ask · Esc to close' : PLAIN);
    if (p) api('quick:who').then((w) => { if (Q.pic !== p) return; Q.blind = !!w.blind; el('asks').querySelectorAll('button').forEach((b) => { b.disabled = Q.blind; }); hint(w.blind ? 'None of your models can see pictures. Get one on the Models page, for example gemma4.' : w.cloud ? `${w.display} runs in the cloud, so the picture is sent there` : `Enter to ask · Esc to close · ${w.display} looks at it here on your PC`, w.blind || w.cloud); }).catch((e) => hint(plainErr(e), true));
  }
  el('in').focus(); el('in').select();
}
window.ls.on('quick:event', (e) => {
  if (e.type === 'show') return void look();
  if (e.key !== Q.key) return; // an answer to something asked before
  if (e.type === 'delta' && e.fresh) { Q.text = ''; draw(); }
  else if (e.type === 'delta' && e.content) { if (!Q.text) meta('Answering…'); Q.text += e.content; draw(); }
  else if (e.type === 'delta' && e.thinking && !Q.text) meta('Thinking…');
  else if (e.type === 'notice') meta(e.text);
  else if (e.type === 'error') { bad(e.message); rest(); }
  else if (e.type === 'assistant' && e.message?.warning) bad(here(e.message.warning)); // such as “no picture was made”, or that the answer is cut off
  else if (e.type === 'stopped') { if (Q.at && !Q.text) Q.at.remove(); rest('Stopped'); }
  else if (e.type === 'done' && Q.busy) { draw(); rest('Done'); }
});
async function ask(short, full) {
  const q = full || el('in').value.trim() || (Q.pic ? ASKS[0][1] : ''); if (!q || Q.busy || Q.blind) return;
  if (!full && q === ASKS[0][1]) short = ASKS[0][0];
  if (!Q.pic) wipe(); // about a picture you can go on asking; any other question is one of its own
  const key = ++Q.key; Q.busy = true; Q.text = ''; hint('');
  Q.at = h('div', { class: 'prose' }); if (Q.pic) { el('out').append(Q.said = h('div', { class: 'you' }, short || q)); el('in').value = ''; el('in').placeholder = 'Ask something else about it'; fit(); }
  el('out').append(Q.at); el('out').hidden = el('foot').hidden = false; el('stop').hidden = false; el('copy').hidden = true; meta('Thinking…'); el('asks').querySelectorAll('button').forEach((b) => { b.disabled = true; }); el('out').scrollTop = 1e6;
  try { const id = await api('quick:ask', { text: q, name: short, pic: Q.pic?.id, key }); if (Q.key === key) Q.chatId = id; } catch (e) { if (Q.key === key) { bad(plainErr(e)); rest(); } }
}
el('asks').append(...ASKS.map(([name, full]) => h('button', { dataset: { ask: name }, onclick: () => ask(name, full) }, name)));
el('snip').append(icon('frame', 18)); el('snip').onclick = () => api('quick:snip');
el('drop').onclick = () => api('quick:pic', { drop: true }).then(look);
el('in').addEventListener('input', fit);
el('in').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); ask(); } });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hide(); });
document.addEventListener('pointerdown', (e) => { if (!e.target.closest('#q')) hide(); }); // the window is larger than what is drawn in it
document.addEventListener('click', (e) => {
  const c = e.target.closest('[data-copy]'), a = e.target.closest('a[data-ext]');
  if (c) { navigator.clipboard.writeText(c.closest('.code')?.querySelector('code')?.textContent || ''); c.textContent = 'Copied'; setTimeout(() => { c.textContent = 'Copy'; }, 1400); }
  if (a) { e.preventDefault(); api('app:openExternal', { url: a.getAttribute('href') }); }
});
el('stop').onclick = () => { if (Q.chatId) api('chat:stop', { chatId: Q.chatId }); };
el('copy').onclick = () => { navigator.clipboard.writeText(Q.text.trim()); meta('Copied'); };
el('open').onclick = () => { if (Q.chatId) api('quick:open', { chatId: Q.chatId }); };
hint(PLAIN); look();
