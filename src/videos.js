// A board for your videos: every video is a folder of its own (script.md, sources.md, shots.json, assets, audio, build, out), and its card shows how
// far it is: script, sources, voice, pictures, captions, finished video, post. The board only reads these folders. A step is started with the
// command that you wrote down for it on this PC, as a background job; a phone can press the button but never writes or changes a command.
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const P = require('./params'), F = fs.promises;
const STAGES = [['script', 'Script'], ['sources', 'Sources'], ['voice', 'Voice'], ['pictures', 'Pictures'], ['captions', 'Captions'], ['video', 'Finished video'], ['post', 'Post']], RUN = ['script', 'sources', 'voice', 'pictures', 'captions', 'video'];
const NOT = /^([._].*|node_modules|assets|audio|build|out|tools|scripts|venv.*|env|models|comfyui.*|site-packages|\$recycle\.bin|system volume information)$/i, SOUND = /\.(mp3|wav|m4a|flac|ogg)$/i, PIC = /\.(png|jpe?g|webp|mp4|webm)$/i;
const MOST = 300, LATER = 60000; // a file counts as older than another from a minute on: tools write several files one after the other
const idOf = (dir) => crypto.createHash('sha256').update(path.resolve(dir).toLowerCase()).digest('hex').slice(0, 16), low = (p) => path.resolve(p).toLowerCase();
const stat = async (f) => { try { const s = await F.stat(f); return { at: s.mtimeMs, size: s.size, dir: s.isDirectory() }; } catch { return null; } };
const dirs = async (d) => { try { return await F.readdir(d, { withFileTypes: true }); } catch { return []; } };
const read = async (f, most = 400000) => { try { const s = await F.stat(f); if (!s.isFile() || s.size > most * 4) return ''; return (await F.readFile(f, 'utf8')).replace(/^\uFEFF/, '').slice(0, most); } catch { return ''; } };
const words = (t) => String(t || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const titled = (s) => s.replace(/^script\s*[-–:]\s*/i, '').replace(/\s*[-–]?\s*~\s*\d+\s*s(?:ec)?\s*$/i, '').replace(/\s*\([a-z0-9]+(?:-[a-z0-9]+)+\)\s*$/, '').replace(/\s*\((?:~|about )?\d+\s*s(?:ec|econds)?\)\s*$/i, '').replace(/\s+[-–]\s+(narration|(?:long-form |short )?script|sources)\b.*$/i, '').replace(/[*_`]/g, '').trim().slice(0, 90), fromName = (n) => n.replace(/[-_]+/g, ' ').replace(/^\p{Ll}/u, (c) => c.toUpperCase());

// the folders that hold a video, at most two levels below the one you chose
async function find(root, deep = 2, out = []) {
  const l = await dirs(root); if (l.some((e) => e.isFile() && /^(shots\.json|script\.md)$/i.test(e.name))) { out.push(root); return out; }
  if (deep > 0) for (const e of l) if (e.isDirectory() && !e.isSymbolicLink() && !NOT.test(e.name) && out.length < MOST) await find(path.join(root, e.name), deep - 1, out);
  return out;
}
const spoken = (md) => require('./facts').lines(md).join(' ');
// what the voice really says: it is written down next to it by most voice tools
function saidBy(json) { try { const a = JSON.parse(json); return a.text || (a.characters || a.alignment?.characters || []).join('') || ''; } catch { return ''; } }
const same = (a, b) => { const x = words(a).split(' '), y = words(b).split(' '); if (Math.abs(x.length - y.length) > Math.max(2, x.length * 0.03)) return false; const n = new Map(); for (const w of x) n.set(w, (n.get(w) || 0) + 1); let miss = 0; for (const w of y) { const k = n.get(w) || 0; if (k) n.set(w, k - 1); else miss++; } return miss <= Math.max(2, x.length * 0.03); }; // names that were respelled for the voice are no change of the script

// one video: what is there, what is missing, and what is older than the thing it was made from
async function look(dir, extra = {}) {
  const name = path.basename(dir), mdFile = (await stat(path.join(dir, 'script.md'))) ? 'script.md' : 'script.txt', md = await read(path.join(dir, mdFile)), shots = await read(path.join(dir, 'shots.json'), 2_000_000); let plan = null, broken = false; if (shots) try { plan = JSON.parse(shots); } catch { broken = true; }
  const list = Array.isArray(plan?.shots) ? plan.shots : Array.isArray(plan?.beats) ? plan.beats : [], beats = list.map((b) => String(b?.text || '').trim()).filter(Boolean), inPlan = beats.length > 1 && beats.length > list.length / 2, script = inPlan ? beats.join(' ') : spoken(md), n = words(script).split(' ').filter(Boolean).length;
  const sMd = await stat(path.join(dir, mdFile)), sPlan = await stat(path.join(dir, 'shots.json')), sub = (s) => path.join(dir, s), st = {}, set = (k, state, note = '', at = 0) => { st[k] = { state, note, at: at || 0 }; };
  const scriptAt = (inPlan ? sPlan : sMd)?.at || 0; n > 15 ? set('script', 'done', `${n} words`, scriptAt) : set('script', n || md ? 'part' : 'missing', n || md ? 'Only a few words so far' : 'There is no script.md yet', scriptAt);
  const src = await read(sub('sources.md')), links = new Set(src.match(/https?:\/\/[^\s)\]>;,]+/g) || []).size; set('sources', links || src.trim().length > 300 ? 'done' : src.trim() ? 'part' : 'missing', links ? `${links} link${links === 1 ? '' : 's'}` : src.trim().length > 300 ? 'Written down, without links' : src.trim() ? 'Hardly anything in it yet' : 'There is no sources.md yet', (await stat(sub('sources.md')))?.at);
  const sounds = (await dirs(sub('audio'))).filter((e) => e.isFile() && SOUND.test(e.name)).map((e) => e.name), best = ['voiceover', 'narration', 'voice'].map((b) => sounds.find((f) => f.replace(SOUND, '').toLowerCase() === b)).find(Boolean) || (sounds.length === 1 ? sounds[0] : ''), voice = best ? await stat(sub('audio/' + best)) : null;
  if (!voice) set('voice', 'missing', 'No voice in “audio” yet'); else { const said = saidBy(await read(sub('audio/alignment.json'), 2_000_000)), old = n > 0 && scriptAt > voice.at + LATER && !(said && same(script, said)); set('voice', old ? 'old' : 'done', old ? 'The script was changed after it was spoken' : best, voice.at); }
  // pictures: the ones the plan names, or the ones that are there
  const pics = new Map(); for (const d of ['assets', 'assets/images', 'images']) for (const e of await dirs(sub(d))) if (e.isFile() && PIC.test(e.name) && !pics.has(e.name.toLowerCase())) pics.set(e.name.toLowerCase(), path.join(dir, d, e.name));
  const want = list.map((s) => String(s?.file || s?.image || s?.id || '')).filter(Boolean), have = want.map((w) => { const b = path.basename(w).toLowerCase(); if (pics.has(b)) return pics.get(b); if (PIC.test(b)) return null; for (const [k, f] of pics) if (k.replace(PIC, '') === b) return f; return null; }), got = have.filter(Boolean); let picAt = 0; for (const f of got) picAt = Math.max(picAt, (await stat(f))?.at || 0);
  if (broken) set('pictures', 'part', 'shots.json cannot be read: there is a mistake in it'); else if (!want.length) set('pictures', pics.size ? 'done' : 'missing', pics.size ? `${pics.size} picture${pics.size === 1 ? '' : 's'}` : 'No pictures yet'); else set('pictures', got.length === want.length ? 'done' : got.length ? 'part' : 'missing', got.length === want.length ? `${got.length} pictures` : `${got.length} of ${want.length}`, picAt);
  let end = 'out', files = []; for (const o of ['out', 'final', 'output']) { files = (await dirs(sub(o))).filter((e) => e.isFile()).map((e) => e.name); if (files.length) { end = o; break; } } const out = files, caps = (await dirs(sub('build'))).filter((e) => e.isFile() && /^captions?\.(ass|srt|vtt)$/i.test(e.name)).map((e) => 'build/' + e.name).concat(out.filter((f) => /\.(ass|srt|vtt)$/i.test(f)).map((f) => end + '/' + f)); let cap = null; for (const c of caps) { const s = await stat(sub(c)); if (s && s.at > (cap?.at || 0)) cap = { ...s, name: path.basename(c) }; }
  if (!cap) set('captions', 'missing', 'No captions yet'); else { const old = voice && voice.at > cap.at + LATER; set('captions', old ? 'old' : 'done', old ? 'The voice was changed after them' : cap.name, cap.at); }
  const films = out.filter((f) => /\.(mp4|mov|webm)$/i.test(f)), pick = [name, plan?.video_id, plan?.episode].map((b) => b && films.find((f) => f.replace(/\.\w+$/, '').toLowerCase() === String(b).toLowerCase())).find(Boolean); let film = null; for (const f of pick ? [pick] : films) { const s = await stat(sub(end + '/' + f)); if (s && s.size > 20000 && s.at > (film?.at || 0)) film = { ...s, file: sub(end + '/' + f), name: f }; }
  if (!film) set('video', 'missing', 'Not put together yet'); else { const newer = [[voice?.at, 'voice'], [cap?.at, 'captions'], [picAt, 'pictures']].find(([at]) => at > film.at + LATER); set('video', newer ? 'old' : 'done', newer ? `The ${newer[1]} ${newer[1] === 'voice' ? 'was' : 'were'} changed after it was made` : film.name, film.at); }
  const title = titled(/^#\s+(.+)$/m.exec(md)?.[1] || (Array.isArray(plan?.title_options) ? String(plan.title_options[0]) : '')) || fromName(name);
  return { id: idOf(dir), dir, name: title, folder: name, group: idOf(path.dirname(dir)), groupDir: path.dirname(dir), st, film: film?.file || '', size: film?.size || 0, script: inPlan ? beats.join('\n\n') : md, thumb: got[0] || [...pics.values()].find((f) => /\.(png|jpe?g|webp)$/i.test(f)) || '', at: Math.max(0, ...Object.values(st).map((s) => s.at || 0)), ...extra };
}

// commands that stand in your own notes or tools folder, offered for you to read and save; nothing is run from here
const KIND = [['voice', /^(tts|voice|narrat|speak)/i], ['pictures', /^(comfy_?images?|make_?images?|images?|pictures?|fetch_?assets?)/i], ['captions', /^(captions?|subtitles?)/i], ['video', /^(render|build_?video|assemble|make_?video)/i], ['check', /^(qa|check|verify)/i]];
async function suggest(groupDir, sample, roots = []) {
  const md = []; for (const d of [groupDir, sample, ...roots]) for (const e of d ? await dirs(d) : []) if (e.isFile() && /\.md$/i.test(e.name) && md.length < 40) md.push(await read(path.join(d, e.name), 120000));
  const text = md.join('\n'), py = /([A-Za-z]:\\[^\s"'`|]*python(?:\.exe)?)\s+tools[\\/]/i.exec(text)?.[1] || 'python', shared = (await dirs(path.join(groupDir, 'tools'))).filter((e) => /\.py$/i.test(e.name)).map((e) => e.name), own = sample ? (await dirs(path.join(sample, 'tools'))).filter((e) => /\.py$/i.test(e.name)).map((e) => e.name) : [], at = shared.length ? 'group' : 'video', l = shared.length ? shared : own, out = {};
  for (const [k, re] of KIND) { const f = l.filter((x) => re.test(x)).sort((a, b) => /^(tts_local|comfy)/i.test(b) - /^(tts_local|comfy)/i.test(a) || a.length - b.length)[0]; if (!f) continue; const line = new RegExp(`python(?:\\.exe)?\\s+tools[\\\\/]${f.replace(/\./g, '\\.')}([^\\n\`|]*)`, 'i').exec(text)?.[1] || '', rest = line.replace(/\[[^\]]*\]/g, '').replace(/<(?:episode|video|name|id|folder)>/gi, '{video}').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trimEnd(), args = /^[\w {}.,=:\\/-]*$/.test(rest) ? rest : ''; out[k] = `${py} tools\\${f}${args || (at === 'group' ? ' {video}' : '')}`.trim(); }
  if (out.video && out.check) out.video += `; if ($?) { ${out.check} }`; delete out.check; return { at, steps: out, found: Object.keys(out).length > 0 };
}

module.exports = (d) => {
  const file = () => d.file, load = () => { let x = {}; try { x = JSON.parse(fs.readFileSync(file(), 'utf8')); } catch {} return { folders: [], steps: {}, marks: {}, runs: {}, ...x }; }, save = (x) => { fs.writeFileSync(file() + '.tmp', JSON.stringify(x, null, 1)); fs.renameSync(file() + '.tmp', file()); };
  let known = new Map(), at = 0, busy = null; const tell = () => { at = 0; try { d.tell(); } catch {} };
  async function all(fresh = false) {
    if (!fresh && Date.now() - at < 4000) return [...known.values()]; if (busy) return busy;
    busy = (async () => { const seen = new Map(); for (const f of load().folders) for (const dir of await find(f)) if (!seen.has(idOf(dir)) && seen.size < MOST) seen.set(idOf(dir), { ...(await look(dir)), root: f }); known = seen; at = Date.now(); return [...seen.values()]; })(); try { return await busy; } finally { busy = null; }
  }
  const one = async (id) => { if (!/^[0-9a-f]{16}$/.test(String(id || ''))) throw new Error('That video is no longer on the board.'); let v = known.get(id); if (!v || !(await stat(v.dir))) { await all(true); v = known.get(id); } if (!v) throw new Error('That video is no longer on the board.'); return v; };
  const stepOf = (x, v, stage) => x.steps[v.group]?.[stage] || null;
  // how a step that was started here is doing
  function runOf(x, v) { const l = (x.runs[v.id] || []).map((r) => ({ ...r, j: d.job(r.job) })), live = l.filter((r) => r.j && ['waiting', 'running', 'queued'].includes(r.j.status)), last = l.at(-1); return { live, bad: !live.length && last && (last.j ? ['failed', 'interrupted'].includes(last.j.status) : last.bad) ? last : null }; }
  function posted(x, v) {
    const q = d.posts().filter((p) => v.film && (low(p.path) === low(v.film) || (x.marks[v.id]?.copies || []).includes(path.basename(p.path)))), t = q.flatMap((p) => p.targets.map((y) => ({ ...y, when: p.when }))), done = t.filter((y) => y.status === 'posted'), wait = t.filter((y) => ['waiting', 'posting'].includes(y.status)), m = x.marks[v.id]?.posted;
    if (m) return { state: 'done', note: 'You marked it as posted', at: m }; if (wait.length) return { state: 'part', note: `Planned for ${wait.length} account${wait.length === 1 ? '' : 's'}`, at: wait[0].when, planned: true }; if (done.length) return { state: 'done', note: `Posted to ${done.map((y) => y.label).slice(0, 3).join(', ')}`, at: done[0].when };
    if (d.drafts().some((f) => (x.marks[v.id]?.copies || []).includes(f.file))) return { state: 'part', note: 'It waits in the Post queue for your OK', at: 0, waits: true }; if (t.some((y) => ['failed', 'missed', 'unknown'].includes(y.status))) return { state: 'part', note: 'The post did not go out. Look in the Post queue', at: 0 }; return { state: 'missing', note: 'Not posted yet', at: 0 };
  }
  function card(x, v) {
    const st = { ...v.st, post: posted(x, v) }, run = runOf(x, v), next = st.video.state === 'done' ? (st.post.state === 'done' ? '' : 'post') : STAGES.map(([k]) => k).find((k) => st[k].state !== 'done') || '', // a finished video is finished, whatever is not in its folder any more
      doing = run.live[0];
    return { id: v.id, name: v.name, folder: v.folder, group: v.group, at: v.at, size: v.size, thumb: !!v.thumb, film: !!v.film, stages: STAGES.map(([k, l]) => ({ key: k, label: l, ...st[k], can: !!stepOf(x, v, k) })), next, done: STAGES.filter(([k]) => st[k].state === 'done').length,
      doing: doing ? { stage: doing.stage, job: doing.job, pct: doing.j.progress ?? null, eta: doing.j.eta || 0, status: doing.j.status, note: doing.j.note || '', more: run.live.length - 1 } : null, trouble: run.bad ? { stage: run.bad.stage, job: run.bad.job, text: String(run.bad.j?.tail || run.bad.bad || '').trim().slice(-600) } : null, marked: !!x.marks[v.id]?.posted };
  }
  async function board(fresh) {
    const l = await all(fresh), x = load(), groups = [...new Map(l.map((v) => [v.group, v])).values()].map((v) => ({ key: v.group, name: low(v.groupDir) === low(v.root) ? path.basename(v.root) : `${path.basename(v.root)} › ${path.relative(v.root, v.groupDir).split(path.sep).join(' › ')}`, count: l.filter((y) => y.group === v.group).length, steps: Object.keys(x.steps[v.group] || {}).filter((k) => RUN.includes(k)) }));
    return { folders: x.folders.map((f) => ({ path: f, there: fs.existsSync(f) })), groups, videos: l.map((v) => card(x, v)).sort((a, b) => b.at - a.at), labels: Object.fromEntries(STAGES) };
  }
  async function add(dir) { dir = path.resolve(String(dir || '')); if (!(await stat(dir))?.dir) throw new Error('That folder is not there.'); if (/^[a-z]:\\?$/i.test(dir)) throw new Error('Choose the folder of your videos, not the whole drive.'); const x = load(), l = await find(dir); if (!l.length) throw new Error('There are no videos in it. A video is a folder with a script.md or shots.json.'); if (!x.folders.some((f) => low(f) === low(dir))) x.folders.push(dir); save(x); at = 0; tell(); return board(true); }
  async function drop(dir) { const x = load(); x.folders = x.folders.filter((f) => low(f) !== low(dir)); save(x); tell(); return board(true); }
  // the commands of a group, only from this PC
  async function steps(group) { const l = await all(), v = l.find((y) => y.group === group); if (!v) throw new Error('That folder is no longer on the board.'); return { group, dir: v.groupDir, sample: v.folder, steps: load().steps[group] || {}, offer: await suggest(v.groupDir, v.dir, [v.root]) }; }
  async function setSteps(group, given) {
    const l = await all(), v = l.find((y) => y.group === group); if (!v) throw new Error('That folder is no longer on the board.'); const x = load(), out = {};
    for (const k of RUN) { const s = given?.[k], c = String(s?.command || '').trim(); if (!c) continue; if (c.length > 2000) throw new Error('That command is too long.'); const odd = P.names(c).filter((n) => !['video', 'folder'].includes(n)); if (odd.length) throw new Error(`“{${odd[0]}}” is not known here. Use {video} for the name of the video’s folder, or {folder} for its whole path.`); out[k] = { command: c, at: s.at === 'video' ? 'video' : 'group', comfy: !!s.comfy, minutes: Math.max(1, Math.min(240, Math.round(+s.minutes || 60))) }; }
    if (Object.keys(out).length) x.steps[group] = out; else delete x.steps[group]; save(x); tell(); return out;
  }
  const NEEDS = { sources: ['script'], voice: ['script'], pictures: ['script'], captions: ['voice'], video: ['voice', 'pictures'] };
  function begin(x, v, stage, after, coming = []) {
    const s = stepOf(x, v, stage), label = Object.fromEntries(STAGES); if (!s) throw new Error(`There is no command for “${label[stage] || stage}” yet. Write it down under “Steps…” on your PC.`);
    const lacks = (NEEDS[stage] || []).filter((k) => ['missing', 'part'].includes(v.st[k].state) && !coming.includes(k)); if (lacks.length) throw new Error(`First: ${lacks.map((k) => label[k].toLowerCase()).join(' and ')}. ${v.st[lacks[0]].note}.`);
    const j = d.start({ command: P.fill(s.command, { video: v.folder, folder: v.dir }), cwd: s.at === 'video' ? v.dir : v.groupDir, minutes: s.minutes, start_comfyui: s.comfy, title: `${label[stage]}: ${v.name}`, after }); x.runs[v.id] = [...(x.runs[v.id] || []), { stage, job: j.id, at: Date.now() }].slice(-8); return j;
  }
  async function run(id, stage) { if (!RUN.includes(stage)) throw new Error('That step cannot be started here.'); at = 0; await all(true); const v = await one(id), x = load(); if (runOf(x, v).live.length) throw new Error('A step of this video is at work already.'); const j = begin(x, v, stage); save(x); d.log(`Videos: started “${STAGES.find(([k]) => k === stage)[1]}” for “${v.name}”`); tell(); return { job: j.id, title: j.title }; }
  // all steps that are left, one after the other; each begins only when the one before it went well
  const left = (x, v) => { const l = [], order = ['voice', 'pictures', 'captions', 'video']; for (const k of order) if (v.st[k].state !== 'done' || k === 'captions' && l.includes('voice') || k === 'video' && l.length) l.push(k); return l; };
  async function rest(id) { at = 0; await all(true); const v = await one(id), x = load(), l = left(x, v); if (runOf(x, v).live.length) throw new Error('A step of this video is at work already.'); if (!l.length) throw new Error('Nothing is left to make.'); const no = l.find((k) => !stepOf(x, v, k)); if (no) throw new Error(`There is no command for “${STAGES.find(([k]) => k === no)[1]}” yet. Write it down under “Steps…” on your PC.`); let j = null; const names = []; for (const k of l) { j = begin(x, v, k, j?.id, names); names.push(k); save(x); } d.log(`Videos: started ${l.length} steps for “${v.name}”`); tell(); return { steps: l.length }; }
  async function stop(id) { const v = await one(id), l = runOf(load(), v).live; for (const r of l.reverse()) await d.stop(r.job); tell(); return l.length; }
  // a job ended: what went wrong is kept, also when the list of jobs is cleared
  function over(j) { const x = load(); let hit = false; for (const l of Object.values(x.runs)) for (const r of l) if (r.job === j.id) { hit = true; r.bad = ['failed', 'interrupted'].includes(j.status) ? String(j.tail || j.note || 'It did not finish.').slice(-600) : ''; } if (hit) { save(x); tell(); } return hit; }
  async function mark(id, on) { const v = await one(id), x = load(); x.marks[v.id] = { ...x.marks[v.id], posted: on ? Date.now() : 0 }; save(x); tell(); return true; }
  // the finished video goes to the ones that wait for your OK; nothing is posted by that
  async function toQueue(id) { const v = await one(id); if (!v.film || !(await stat(v.film))) throw new Error('The video is not finished yet.'); if (v.st.video.state === 'old') throw new Error(`Make the video again first. ${v.st.video.note}.`); if (posted(load(), v).waits) throw new Error('It waits in the Post queue already.'); const f = await d.draft({ file: v.film, name: v.name, about: spoken(v.script).slice(0, 1200) }), x = load(); x.marks[v.id] = { ...x.marks[v.id], copies: [...(x.marks[v.id]?.copies || []), f].slice(-5) }; save(x); tell(); return { file: f }; }
  const script = async (id) => { const v = await one(id); if (!v.script.trim()) throw new Error('This video has no script yet.'); return { text: v.script, name: v.name, video: v.id }; };
  // adds to sources.md, the one file this app writes into a video's folder, and only when you press the button
  async function source(id, text, before = '') {
    const v = await one(id), f = path.join(v.dir, 'sources.md'); let raw = ''; try { raw = await F.readFile(f, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw new Error('sources.md cannot be read right now.'); } const nl = /\r\n/.test(raw) ? '\r\n' : '\n', put = (t) => t.replace(/\r?\n/g, nl).trim(); let body = raw || `# Sources - ${v.name}${nl}`; if (before && body.includes(put(before))) body = body.replace(put(before), () => '').trimEnd() + nl;
    const u = d.snap(f), now = `${body.trimEnd()}${nl}${nl}${put(text)}${nl}`; await F.writeFile(f + '.tmp', now); await F.rename(f + '.tmp', f); d.snapped(u, f); d.log(`Videos: added a fact check to sources.md of “${v.name}”`); tell(); return { name: `sources.md of “${v.name}”`, undo: u };
  }
  const list = async () => (await all()).sort((a, b) => b.at - a.at).filter((v) => v.script.trim()).map((v) => ({ id: v.id, name: v.name, group: path.basename(v.groupDir) }));
  return { board, add, drop, steps, setSteps, run, rest, stop, over, mark, toQueue, script, source, list, one, film: async (id) => { const v = await one(id); if (!v.film) throw new Error('The video is not finished yet.'); return v.film; }, thumb: async (id) => (await one(id)).thumb };
};
Object.assign(module.exports, { look, find, suggest, same, STAGES, idOf });
