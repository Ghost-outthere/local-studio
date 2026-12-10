const call = (c, a) => window.ls.call(c, a);
const $ = (id) => document.getElementById(id);
let chatId = null, busy = false, text = '';
(async () => { try { const s = await call('settings:get'); document.body.dataset.theme = s.theme === 'light' ? 'light' : 'dark'; } catch {} })();
const fit = () => { $('in').style.height = 'auto'; $('in').style.height = Math.min(120, $('in').scrollHeight) + 'px'; };
$('in').addEventListener('input', fit);
window.ls.on('quick:event', (e) => {
  if (e.type === 'show') { $('in').focus(); $('in').select(); return; }
  if (e.type === 'delta' && e.content) { text += e.content; $('out').textContent = text; $('out').scrollTop = $('out').scrollHeight; }
  if (e.type === 'error') { $('out').textContent = 'Error: ' + e.message; }
  if (e.type === 'done') { busy = false; $('meta').textContent = 'Done'; }
});
async function ask() {
  const q = $('in').value.trim();
  if (!q || busy) return;
  busy = true; text = ''; $('hint').style.display = 'none';
  $('out').style.display = 'block'; $('foot').style.display = 'flex'; $('out').textContent = 'Thinking…'; $('meta').textContent = 'Answering…';
  try { chatId = await call('quick:ask', { text: q }); } catch (e) { busy = false; $('out').textContent = String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); $('meta').textContent = ''; }
}
$('in').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(); }
  if (e.key === 'Escape') call('quick:hide');
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') call('quick:hide'); });
$('copy').onclick = () => { navigator.clipboard.writeText(text); $('meta').textContent = 'Copied'; };
$('open').onclick = () => { if (chatId) call('quick:open', { chatId }); };
