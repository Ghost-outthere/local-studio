// The files in which the app keeps sign-ins and keys. A model that could not find a tool once went looking for them, to sign in by
// itself. They are encrypted, all but the keys typed in for a connector, but no tool has any business there: a connector is signed in
// by the app. File tools can't open them, whatever way the path is written. A command is judged by its words, which is a guard rail and
// not a sandbox: it stops a model that goes there, not a program made to hide it.
const fs = require('fs'), path = require('path');
const store = require('./store');

const NAMES = ['mcp-auth.vault', 'social.vault', 'mail.vault', 'connectors.json', 'push-keys.json', 'remote-devices.json', 'Local State'];
const WHY = 'A. I. Studio keeps its sign-ins and keys in this file, and no tool can open it. Nobody has to sign in again: the app signs in to connectors and social accounts by itself, so use their tools from your list. If one is missing, tell the user which.';
const WIDE = 'This would also open the files in which A. I. Studio keeps its sign-ins and keys. Name the one file or folder you need with its whole path, such as the “chats” folder in there.';

const mark = (f) => { try { const s = fs.statSync(f, { bigint: true }); return s.ino ? `${s.dev}:${s.ino}` : ''; } catch { return ''; } };
const marks = () => new Set(NAMES.map((n) => mark(store.p(n))).filter(Boolean));
// a link, a short name (SOCIAL~1.VAU) or other capitals still lead to the same file
function is(file, all = marks()) {
  const abs = path.resolve(String(file)), m = mark(abs); if (m && all.has(m)) return true;
  const low = abs.toLowerCase().replace(/(?:\.tmp)?(?::[^\\/]*)?[. ]*$/, ''); return NAMES.some((n) => path.resolve(store.p(n)).toLowerCase() === low);
}

const ALONE = /(?<![\w-])(?:mcp-auth|social|mail)\.vault(?![\w-])|(?<![\w-])(?:push-keys|remote-devices)\.json\b|\*[\w.-]*\.vault\b/i;
const IN_IT = /(?<![\w.-])(?:connectors\.json|local state)(?![\w-])/i; // other programs have files of these names too
const OPENS = /\b(?:get-content|gc|cat|type|select-string|sls|findstr|find|e?grep|rg|more|copy-item|copy|cp|cpi|xcopy|robocopy|move-item|move|mv|compress-archive|tar|7z|zip|import-\w+|readall\w*|readlines|openread|opentext|streamreader|filestream|python3?|py|node|curl|iwr|invoke-\w+|start-bitstransfer|format-hex)\b/i;
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Returns why a command goes back to the model, '' when it may run
function command({ command: cmd, cwd } = {}, chat) {
  const text = `${cwd || chat?.project || ''}\n${cmd || ''}`.replace(/["'`^“”]/g, '').replace(/\s*\+\s*/g, ''); // also when it is put together from pieces
  if (ALONE.test(text)) return WHY;
  const dir = new RegExp(`(?<![\\w-])(?:LocalStudio|LOCALS~\\d|${esc(path.basename(path.dirname(store.p('x'))))})(?![\\w-])([\\\\/]+[^\\\\/\\s;|)&,]*)?`, 'gi'), hits = [...text.matchAll(dir)];
  if (!hits.length) return '';
  if (IN_IT.test(text)) return WHY;
  return OPENS.test(cmd) && hits.some((h) => !/[^\\/]/.test(h[1] || '') || /[*?$([~]/.test(h[1])) ? WIDE : '';
}
// for a connector's tool: a path in what it is given
function args(a) {
  const all = marks(), look = (v) => (typeof v === 'string' ? v.length < 1000 && [v, v.replace(/^file:\/+/i, '')].some((p) => { try { p = decodeURI(p); } catch {} return path.isAbsolute(p) && is(p, all); }) : v && typeof v === 'object' && Object.values(v).some(look));
  return look(a) ? WHY : '';
}
module.exports = { is, marks, command, args, WHY, NAMES };
