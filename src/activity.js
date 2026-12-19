// A short running diary of what A. I. Studio did (replies, tasks, posts, pauses, backups...), kept on this PC.
// It holds what you would see on screen anyway, so it stays local and only the signed-in phone can read it.
const fs = require('fs'), path = require('path');
const MAX = 300;
let file = '', items = [], timer = null;
function init(dir) {
  file = path.join(dir, 'activity.json');
  try { const v = JSON.parse(fs.readFileSync(file, 'utf8')); if (Array.isArray(v)) items = v.filter((x) => x && x.t && x.text).slice(-MAX); } catch {}
}
function flush() {
  if (timer) { clearTimeout(timer); timer = null; }
  if (!file) return;
  try { const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(items)); fs.renameSync(tmp, file); } catch {}
}
function add(kind, text, chatId) {
  const e = { t: Date.now(), kind: String(kind || 'info').slice(0, 20), text: String(text || '').replace(/\s+/g, ' ').slice(0, 200) };
  if (chatId) e.chatId = String(chatId).slice(0, 80);
  items.push(e);
  if (items.length > MAX) items.splice(0, items.length - MAX);
  if (!timer) { timer = setTimeout(flush, 1500); timer.unref && timer.unref(); }
  return e;
}
// a finished scheduled task already says so, so its "Reply finished" line (older entries too) is left out
function list(n = 100, q = '') {
  const tasks = new Set(items.filter((e) => e.kind === 'task' && e.chatId).map((e) => e.chatId));
  const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 5);
  const all = items.filter((e) => !(e.kind === 'reply' && e.chatId && tasks.has(e.chatId)) && words.every((w) => (e.text + ' ' + e.kind).toLowerCase().includes(w)));
  return all.slice(-Math.max(1, Math.min(MAX, n | 0 || 100))).reverse();
}
module.exports = { init, add, list, flush };
