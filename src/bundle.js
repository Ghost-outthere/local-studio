// A setup file: job templates, pipelines, watch folders and the main job settings, to keep or move to another PC.
// Pipelines and watch rules name their templates (not ids), so the file works anywhere. Nothing secret is ever written.
// "portable" also leaves out folders (working folders, output folders, watched folders) and remembered blank values.
const APP = 'A. I. Studio setup';
const PLAIN = ['jobBudgetMin', 'jobStallMin', 'jobAlertDone', 'jobsNightHour', 'jobsAutoResume'];
const OBJ = ['quietHours', 'safeSchedule', 'morningReport', 'gpuGuard'];
const stripSecrets = (v) => JSON.parse(JSON.stringify(v, (k, x) => (/key|token|secret|password/i.test(k) && typeof x === 'string' ? undefined : x)));
const DRIVE = /\b[A-Za-z]:\\[^\s"'`;|]*/g;

function exportBundle(s, { portable = false, now = Date.now() } = {}) {
  const tpls = (s.jobTemplates || []), nameOf = (id) => (tpls.find((t) => t.id === id) || {}).name;
  const out = {};
  const KEEP = ['name', 'command', 'cwd', 'minutes', 'comfy', 'outDir', 'retries', 'retryWait'];
  out.jobTemplates = tpls.map((t) => { const r = Object.fromEntries(KEEP.filter((k) => t[k] !== undefined).map((k) => [k, t[k]])); return stripSecrets(portable ? { ...r, cwd: '', outDir: '' } : { ...r, ...(t.last ? { last: t.last } : {}) }); });
  out.pipelines = (s.pipelines || []).map((p) => ({ name: p.name, steps: p.steps.map(nameOf) })).filter((p) => p.steps.every(Boolean));
  out.watchRules = (s.watchRules || []).map((r) => ({ tpl: nameOf(r.tpl), exts: r.exts, settle: r.settle, ...(portable ? {} : { dir: r.dir }) })).filter((r) => r.tpl);
  for (const k of PLAIN) if (s[k] !== undefined) out[k] = s[k];
  for (const k of OBJ) if (s[k] !== undefined) out[k] = stripSecrets(s[k]);
  const warnings = [], own = (s.watchRules || []).filter((r) => r.goal).length; if (own) warnings.push(`${own} watched folder${own === 1 ? ' that starts a goal is' : 's that start a goal are'} left out. Set ${own === 1 ? 'it' : 'them'} up anew on the other PC, so that you decide there what a goal may do.`);
  if (portable) for (const t of tpls) { const hit = String(t.command || '').match(DRIVE); if (hit) warnings.push(`“${t.name}” mentions ${[...new Set(hit)].slice(0, 2).join(', ')} in its command. Check it on the other PC.`); }
  return { file: { app: APP, version: 1, saved: now, portable: !!portable, settings: out }, warnings, counts: { templates: out.jobTemplates.length, pipelines: out.pipelines.length, watch: out.watchRules.length } };
}
function read(d) {
  if (!d || d.app !== APP || typeof d.settings !== 'object' || !d.settings) throw new Error('That file is not an A. I. Studio setup file.');
  return d;
}
const uniq = (name, taken) => { if (!taken.has(name.toLowerCase())) return name; let n = 2, c; do c = `${name} (imported${n > 2 ? ' ' + n : ''})`; while (taken.has(c.toLowerCase()) && ++n < 50); return c; };

// what importing would do, without doing it
function plan(cur, d) {
  d = read(d); const S = d.settings;
  const haveT = cur.jobTemplates || [], taken = new Set(haveT.map((t) => t.name.toLowerCase()));
  const templates = (Array.isArray(S.jobTemplates) ? S.jobTemplates : []).filter((t) => t && t.name && t.command).map((t) => {
    const same = haveT.find((x) => x.name.toLowerCase() === String(t.name).toLowerCase());
    if (same && same.command === t.command) return { name: t.name, action: 'same' };
    const name = uniq(String(t.name), taken); taken.add(name.toLowerCase());
    return { name: t.name, as: name, action: name === t.name ? 'add' : 'rename' };
  });
  const names = new Set([...haveT.map((t) => t.name.toLowerCase()), ...templates.filter((t) => t.action !== 'same').map((t) => (t.as || t.name).toLowerCase()), ...templates.filter((t) => t.action === 'same').map((t) => t.name.toLowerCase())]);
  const haveP = cur.pipelines || [], ptaken = new Set(haveP.map((p) => p.name.toLowerCase()));
  const pipelines = (Array.isArray(S.pipelines) ? S.pipelines : []).filter((p) => p && p.name && Array.isArray(p.steps) && p.steps.length >= 2).map((p) => {
    // a step that points at a template renamed on import follows the new name
    const steps = p.steps.map((n) => { const t = templates.find((x) => x.name === n); return t ? (t.as || t.name) : n; });
    const missing = steps.filter((n) => !names.has(String(n).toLowerCase()));
    if (missing.length) return { name: p.name, action: 'skip', why: `needs template${missing.length > 1 ? 's' : ''} ${missing.map((m) => `“${m}”`).join(', ')}`, steps };
    const ex = haveP.find((x) => x.name.toLowerCase() === String(p.name).toLowerCase());
    if (ex) { const exNames = ex.steps.map((id) => (haveT.find((t) => t.id === id) || {}).name); if (JSON.stringify(exNames) === JSON.stringify(steps)) return { name: p.name, action: 'same', steps }; }
    const name = uniq(String(p.name), ptaken); ptaken.add(name.toLowerCase());
    return { name: p.name, as: name, action: name === p.name ? 'add' : 'rename', steps };
  });
  const watch = (Array.isArray(S.watchRules) ? S.watchRules : []).filter((r) => r && r.tpl).map((r) => {
    const t = templates.find((x) => x.name === r.tpl), tname = t ? (t.as || t.name) : r.tpl;
    if (!names.has(String(tname).toLowerCase())) return { tpl: r.tpl, action: 'skip', why: `needs template “${r.tpl}”` };
    return { tpl: tname, dir: r.dir || '', exts: r.exts || [], settle: r.settle, action: 'add', needsFolder: !r.dir };
  });
  const keys = [...PLAIN, ...OBJ].filter((k) => S[k] !== undefined);
  return { portable: !!d.portable, templates, pipelines, watch, settings: keys, counts: { templates: templates.filter((t) => t.action !== 'same').length, pipelines: pipelines.filter((p) => p.action === 'add' || p.action === 'rename').length, watch: watch.filter((w) => w.action === 'add').length, settings: keys.length } };
}
// the settings to write: { patch, added }. `cleaners` fix each kind of value the way the app does on its own import.
function apply(cur, d, opts = {}, { uid, cleaners = {} } = {}) {
  d = read(d); const S = d.settings, pl = plan(cur, d), want = { templates: true, pipelines: true, watch: true, settings: true, ...opts };
  const patch = {}, added = { templates: 0, pipelines: 0, watch: 0, settings: 0 };
  let tpls = [...(cur.jobTemplates || [])];
  if (want.templates) {
    for (const t of (Array.isArray(S.jobTemplates) ? S.jobTemplates : [])) {
      const p = pl.templates.find((x) => x.name === t.name); if (!p || p.action === 'same') continue;
      tpls.push({ id: uid(), name: String(p.as || t.name).slice(0, 60), command: String(t.command), cwd: String(t.cwd || ''), minutes: Math.max(1, Math.min(240, Math.round(+t.minutes || 60))), comfy: t.comfy !== false, outDir: String(t.outDir || ''), retries: Math.max(0, Math.min(3, Math.round(+t.retries || 0))), retryWait: Math.max(1, Math.min(240, Math.round(+t.retryWait || 10))), ...(t.last && typeof t.last === 'object' ? { last: stripSecrets(t.last) } : {}) });
      added.templates++;
    }
    patch.jobTemplates = tpls;
  }
  const idOf = (name) => (tpls.find((t) => t.name.toLowerCase() === String(name).toLowerCase()) || {}).id;
  if (want.pipelines) {
    const pipes = [...(cur.pipelines || [])];
    for (const p of pl.pipelines) { if (p.action !== 'add' && p.action !== 'rename') continue; const ids = p.steps.map(idOf); if (ids.some((x) => !x)) continue; pipes.push({ id: uid(), name: String(p.as || p.name).slice(0, 60), steps: ids }); added.pipelines++; }
    patch.pipelines = pipes;
  }
  if (want.watch) {
    const rules = [...(cur.watchRules || [])];
    for (const w of pl.watch) { if (w.action !== 'add') continue; const tpl = idOf(w.tpl); if (!tpl) continue; if (cleaners.watch) { try { rules.push({ ...cleaners.watch({ id: uid(), tpl, dir: w.dir || '(choose a folder)', exts: w.exts, settle: w.settle, on: false }), dir: w.dir || '', on: false }); added.watch++; } catch {} } }
    patch.watchRules = rules;
  }
  if (want.settings) for (const k of pl.settings) { let v = stripSecrets(S[k]); if (cleaners[k]) v = cleaners[k](v); patch[k] = v; added.settings++; }
  return { patch, added };
}
module.exports = { exportBundle, plan, apply, read, APP };
