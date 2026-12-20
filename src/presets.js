// Project presets: the setup a chat works best with in one project folder (shell limits, connectors that are
// switched off, instructions, temperature), saved once and applied to new chats that use the same folder.
const path = require('path');
const store = require('./store');
const shellpolicy = require('./shellpolicy');

const key = (p) => path.resolve(String(p || '')).toLowerCase();
const all = () => store.getSettings().projectPresets || {};
const get = (project) => (project ? all()[key(project)] || null : null);
const list = () => Object.values(all()).map((p) => ({ project: p.project, saved: p.saved, shell: p.shell?.mode || 'ask', off: (p.toolsOff || []).length, hasSystem: !!p.system }));

function save(project, chat) {
  if (!project) throw new Error('This chat has no project folder yet.');
  const p = { project: path.resolve(String(project)), saved: Date.now(), shell: shellpolicy.clean(chat.shell), toolsOff: [...(chat.toolsOff || [])], system: chat.system || '', ...(chat.temperature != null ? { temperature: chat.temperature } : {}), ...(chat.think != null ? { think: chat.think } : {}) };
  // settings merge objects key by key, so write the whole map
  store.setSettings({ projectPresets: { ...all(), [key(project)]: p } });
  return p;
}
function remove(project) {
  const m = { ...all() }; delete m[key(project)];
  const s = store.getSettings(); s.projectPresets = m; // merge cannot delete a key, so replace it
  store.writeJSON(store.p('settings.json'), s);
  return true;
}
// put the preset on a chat; returns what was applied (empty when there is none)
function apply(chat, preset = get(chat.project)) {
  if (!preset) return [];
  const did = [];
  if (preset.shell && preset.shell.mode !== 'ask') { chat.shell = shellpolicy.clean(preset.shell); did.push('shell limits'); }
  if ((preset.toolsOff || []).length) { chat.toolsOff = [...preset.toolsOff]; did.push('connectors'); }
  if (preset.system) { chat.system = preset.system; did.push('instructions'); }
  if (preset.temperature != null) { chat.temperature = preset.temperature; did.push('temperature'); }
  if (preset.think != null) { chat.think = preset.think; did.push('thinking'); }
  return did;
}
module.exports = { get, list, save, remove, apply, key };
