// Plugins = folders bundling skills + connectors. Reads our plugin.json and the Claude
// plugin layout (.claude-plugin/plugin.json, skills/*/SKILL.md, .mcp.json).
const fs = require('fs');
const path = require('path');
const store = require('./store');
const skills = require('./skills');

function readManifest(dir) {
  for (const f of ['plugin.json', path.join('.claude-plugin', 'plugin.json')]) {
    const m = store.readJSON(path.join(dir, f), null);
    if (m) return m;
  }
  return null;
}

function connectorsOf(dir, manifest) {
  const out = [];
  const add = (name, c) => {
    if (!c || typeof c !== 'object') return;
    if (c.url || c.type === 'http' || c.type === 'sse') out.push({ name, type: 'http', url: c.url, headers: c.headers || {} });
    else if (c.command) out.push({ name, type: 'stdio', command: c.command, args: c.args || [], env: c.env || {} });
  };
  const sources = [manifest?.mcpServers, manifest?.connectors, store.readJSON(path.join(dir, '.mcp.json'), null)?.mcpServers, store.readJSON(path.join(dir, '.mcp.json'), null)];
  for (const src of sources) {
    if (!src) continue;
    if (Array.isArray(src)) src.forEach((c) => add(c.name || c.command || 'connector', c));
    else if (typeof src === 'object') for (const [k, v] of Object.entries(src)) if (v && typeof v === 'object' && (v.command || v.url)) add(k, v);
  }
  const seen = new Set();
  return out.filter((c) => (seen.has(c.name) ? false : seen.add(c.name)));
}

function load(dir, id) {
  const manifest = readManifest(dir) || {};
  const skillList = skills.scanChildren(path.join(dir, 'skills'), '', 'plugin');
  const commands = fs.existsSync(path.join(dir, 'commands')) ? fs.readdirSync(path.join(dir, 'commands')).filter((f) => f.endsWith('.md')).length : 0;
  const connectors = connectorsOf(dir, manifest);
  return {
    id, dir,
    name: manifest.name || id,
    version: manifest.version || '',
    description: manifest.description || '',
    author: typeof manifest.author === 'object' ? manifest.author?.name : manifest.author || '',
    skillList, skillCount: skillList.length, commands, connectors,
  };
}

function list() {
  const off = new Set(store.getSettings().pluginsOff);
  const base = store.p('plugins');
  const out = [];
  for (const e of fs.readdirSync(base, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    try { const pl = load(path.join(base, e.name), e.name); out.push({ ...pl, enabled: !off.has(pl.id) }); } catch {}
  }
  return out;
}

function install(src) {
  const manifest = readManifest(src);
  const hasSkills = fs.existsSync(path.join(src, 'skills'));
  const hasMcp = fs.existsSync(path.join(src, '.mcp.json'));
  if (!manifest && !hasSkills && !hasMcp) throw new Error('That folder has no plugin.json, skills/ folder or .mcp.json.');
  const name = skills.slug(manifest?.name || path.basename(src));
  let target = store.p('plugins', name), i = 1;
  while (fs.existsSync(target)) target = store.p('plugins', `${name}-${++i}`);
  fs.cpSync(src, target, { recursive: true, filter: (s) => !/node_modules|[\\/]\.git([\\/]|$)/.test(s) });
  return path.basename(target);
}
function remove(id) {
  const dir = store.p('plugins', id);
  if (path.dirname(dir) === store.p('plugins') && fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
}
function setEnabled(id, on) {
  const off = new Set(store.getSettings().pluginsOff);
  on ? off.delete(id) : off.add(id);
  store.setSettings({ pluginsOff: [...off] });
}

module.exports = { list, install, remove, setEnabled };
