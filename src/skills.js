// Skills = folders containing SKILL.md (frontmatter name/description + markdown body).
// Compatible with Claude-style skills and plugin skills.
const fs = require('fs');
const path = require('path');
const store = require('./store');

function parse(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  const meta = {};
  let body = text;
  if (m) {
    body = m[2];
    let key = null;
    for (const line of m[1].split(/\r?\n/)) {
      const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
      if (kv) { key = kv[1]; meta[key] = kv[2].replace(/^["']|["']$/g, '').replace(/^[>|]-?$/, ''); }
      else if (key && /^\s+\S/.test(line)) meta[key] = (meta[key] + ' ' + line.trim()).trim();
    }
  }
  return { meta, body: body.trim() };
}

function readSkillDir(dir, idPrefix, source) {
  const f = path.join(dir, 'SKILL.md');
  if (!fs.existsSync(f)) return null;
  const text = fs.readFileSync(f, 'utf8');
  const { meta, body } = parse(text);
  const folder = path.basename(dir);
  const name = (meta.name || folder).trim();
  return { id: idPrefix + folder, name, description: (meta.description || '').trim().slice(0, 400), source, dir, bytes: Buffer.byteLength(body), body };
}

function scanChildren(base, idPrefix, source) {
  const out = [];
  if (!fs.existsSync(base)) return out;
  for (const e of fs.readdirSync(base, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    try { const s = readSkillDir(path.join(base, e.name), idPrefix, source); if (s) out.push(s); } catch {}
  }
  return out;
}

function list(plugins = []) {
  const off = new Set(store.getSettings().skillsOff);
  const all = scanChildren(store.p('skills'), '', 'You');
  for (const pl of plugins) {
    if (!pl.enabled) continue;
    for (const s of pl.skillList || []) all.push({ ...s, id: `${pl.id}:${s.id}`, source: pl.name });
  }
  return all.map((s) => ({ ...s, enabled: !off.has(s.id) }));
}

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'skill';

function save(id, text) {
  const dir = store.p('skills', id ? slug(id) : 'skill-' + Date.now());
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), text);
  return path.basename(dir);
}
function create(name, description, body) {
  const id = slug(name);
  let dirId = id, n = 1;
  while (fs.existsSync(store.p('skills', dirId))) dirId = `${id}-${++n}`;
  save(dirId, `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`);
  return dirId;
}
function remove(id) {
  const dir = store.p('skills', slug(id));
  if (fs.existsSync(dir) && path.dirname(dir) === store.p('skills')) fs.rmSync(dir, { recursive: true, force: true });
}
function setEnabled(id, on) {
  const s = store.getSettings();
  const off = new Set(s.skillsOff);
  on ? off.delete(id) : off.add(id);
  store.setSettings({ skillsOff: [...off] });
}

// Find SKILL.md folders under an arbitrary directory (depth-limited) for import.
function scan(root, depth = 5) {
  const found = [];
  const walk = (dir, d) => {
    if (d > depth || found.length > 500) return;
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    if (ents.some((e) => e.isFile() && e.name === 'SKILL.md')) {
      try { const s = readSkillDir(dir, '', 'import'); if (s) found.push({ name: s.name, description: s.description, dir }); } catch {}
      return;
    }
    for (const e of ents) if (e.isDirectory() && !/^(node_modules|\.git)$/.test(e.name)) walk(path.join(dir, e.name), d + 1);
  };
  walk(root, 0);
  return found;
}
function importDirs(dirs) {
  let n = 0;
  for (const d of dirs) {
    const base = slug(path.basename(d));
    let target = store.p('skills', base), i = 1;
    while (fs.existsSync(target)) target = store.p('skills', `${base}-${++i}`);
    fs.cpSync(d, target, { recursive: true, filter: (s) => !/node_modules|[\\/]\.git([\\/]|$)/.test(s) });
    n++;
  }
  return n;
}

module.exports = { parse, list, save, create, remove, setEnabled, scan, importDirs, readSkillDir, scanChildren, slug };
