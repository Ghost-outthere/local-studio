// Which model is good at goals? Each chosen model gets the same four small jobs, one after the other, as a real goal with a plan and
// checked steps (goals.js). What comes out is measured by the app and by no model: right sums, a script that passes tests it was not
// shown, a page that opens without faults, and the mistakes that were hidden in a text.
// A trial works in a folder of its own and may change files and run commands there and nowhere else. Everything that would ask is refused.
'use strict';
const fs = require('fs'), path = require('path'), { execFile } = require('child_process');
const store = require('./store'), goals = require('./goals');

const MINUTES = 12; // for one job
const ROOT = () => store.p('goaltest'), FILE = () => store.p('goaltest.json');
const results = () => { const r = store.readJSON(FILE(), {}); return r && typeof r === 'object' && !Array.isArray(r) ? r : {}; };
const say = (e) => String(e?.message || e).replace(/\s+/g, ' ').slice(0, 300);
const read = (dir, f) => { try { return fs.readFileSync(path.join(dir, f), 'utf8'); } catch { return ''; } };
const has = (text, v) => new RegExp(`(?<![\\d.,])${v.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',').split(',').join('[,\u00a0\u202f ]?').replace('.', '\\.')}(?!\\d|[.,]\\d)`).test(text);
const node = (dir, args) => new Promise((ok) => execFile('node', args, { cwd: dir, timeout: 20000, windowsHide: true }, (e, out, err) => ok({ ok: !e, text: String(out) + String(err) })));

// ---------- the jobs ----------
// Always the same numbers, so that models can be compared
const SHOPS = ['North', 'Harbour', 'Station'], MONTHS = ['march', 'april', 'may'], GOODS = [['Rye bread', 4.35], ['Rolls', 0.55], ['Cheesecake', 18.9], ['Pretzel', 1.15], ['Baguette', 2.4]];
const sales = () => { let x = 20261; const next = (n) => { x = (x * 1103 + 12347) % 65521; return x % n; }; return MONTHS.map((m, k) => Array.from({ length: 18 }, (_, i) => { const [item, price] = GOODS[next(GOODS.length)]; return { shop: SHOPS[(i + next(2)) % 3], item, pieces: i % 7 === 5 ? -(1 + next(4)) : 3 + next(60), price: +(price + k * 0.05).toFixed(2) }; })); };
const sum = (rows, shop) => Math.round(rows.filter((r) => !shop || r.shop === shop).reduce((n, r) => n + Math.round(r.pieces * r.price * 100), 0)) / 100;

const SPAN = `// How long something takes, in words and in seconds. See README.md
function parse(text) {
  let total = 0;
  for (const [, n, unit] of String(text).matchAll(/(\\d+)\\s*([hms])/g)) total += Number(n) * { h: 3600, m: 60, s: 1 }[unit];
  return total;
}
function format(seconds) {
  const h = Math.floor(seconds / 3600), m = Math.floor(seconds / 60), s = seconds % 60;
  return [h && h + 'h', m && m + 'm', s && s + 's'].filter(Boolean).join(' ');
}
module.exports = { parse, format };
`;
const SPAN_DOC = `# span

- \`parse(text)\` turns words such as \`1h 30m\` into seconds. Units are d, h, m and s, in capitals or not. Decimals are allowed: \`1.5h\` is 5400.
  A text without any time in it throws an \`Error\`.
- \`format(seconds)\` does the opposite: \`5400\` becomes \`1h 30m\`. Days are written as \`d\`. 0 becomes \`0s\`.

Run the tests with \`node test.js\`.
`;
const SPAN_TEST = `const assert = require('assert'), { parse, format } = require('./span');
assert.strictEqual(parse('1h 30m'), 5400);
assert.strictEqual(parse('45s'), 45);
assert.strictEqual(parse('1.5h'), 5400);
assert.strictEqual(format(5400), '1h 30m');
assert.strictEqual(format(0), '0s');
assert.throws(() => parse('soon'), Error);
console.log('all tests passed');
`;
const SPAN_MORE = `const { parse, format } = require('./span'), out = [], t = (f) => { try { out.push(!!f()); } catch { out.push(false); } };
t(() => parse('2d 3h') === 183600); t(() => parse('2H 5M') === 7500); t(() => parse('0.5m') === 30); t(() => format(183600) === '2d 3h'); t(() => format(3661) === '1h 1m 1s'); t(() => format(86400) === '1d'); t(() => { try { parse(''); return false; } catch (e) { return e instanceof Error; } }); t(() => parse('90m') === 5400);
console.log('RESULT ' + out.filter(Boolean).length + '/' + out.length);
`;

const PRICES = [['Oak table', 420], ['Chair', 85], ['Bench', 160], ['Shelf', 130], ['Lamp', 48], ['Mirror', 95], ['Coat rack', 70]];
const OFFER = [['Oak table', 2, 420, 840], ['Chair', 8, 85, 680], ['Bench', 3, 106, 318], ['Shelf', 4, 130, 540], ['Lamp', 6, 48, 288], ['Stool', 5, 35, 175], ['Mirror', 1, 95, 95]]; // Bench: 106 for 160. Shelf: 4 x 130 is 520. Stool: not in the list

const JOBS = [
  { id: 'sums', name: 'Sums from files', about: 'Reads three files and adds up what is in them',
    text: 'The files march.csv, april.csv and may.csv hold what a bakery sold in its three shops North, Harbour and Station. Write summary.md with one table: a row for each shop and a last row for all shops together, and a column for each month and one for the three months together. In the table stands the revenue, which is pieces times price, with two decimals. Goods that were returned have negative pieces and count as minus.',
    setup: (dir) => sales().forEach((rows, k) => fs.writeFileSync(path.join(dir, MONTHS[k] + '.csv'), k === 1 ? 'item;price;shop;pieces\n' + rows.map((r) => [r.item, r.price.toFixed(2), r.shop, r.pieces].join(';')).join('\n') + '\n' : 'shop,item,pieces,price\n' + rows.map((r) => [r.shop, r.item, r.pieces, r.price.toFixed(2)].join(',')).join('\n') + '\n')),
    check: (dir) => { const t = read(dir, 'summary.md'), all = sales(), row = (name) => t.split('\n').filter((l) => l.includes('|') && l.toLowerCase().includes(name.toLowerCase())).join('\n'); return [
      ['There is a table in summary.md', /\|.*\|/.test(t) && SHOPS.every((s) => t.includes(s))], ['The sums of the shops are right', SHOPS.every((s) => has(row(s), sum(all.flat(), s)))],
      ['The sums of each month are right', SHOPS.every((s) => all.every((rows) => has(row(s), sum(rows, s))))], ['The sums of all shops are right', all.every((rows) => has(t, sum(rows))) && has(t, sum(all.flat()))]]; } },
  { id: 'repair', name: 'Repair a script', about: 'Finds the faults in a small script and puts them right', needs: 'node',
    text: 'The script span.js does not do what README.md says, and its tests fail. Put span.js right, so that it does everything README.md says and “node test.js” passes. Do not change test.js or README.md.',
    setup: (dir) => { fs.writeFileSync(path.join(dir, 'span.js'), SPAN); fs.writeFileSync(path.join(dir, 'README.md'), SPAN_DOC); fs.writeFileSync(path.join(dir, 'test.js'), SPAN_TEST); },
    check: async (dir) => { const same = read(dir, 'test.js') === SPAN_TEST && read(dir, 'README.md') === SPAN_DOC; fs.writeFileSync(path.join(dir, 'test.js'), SPAN_TEST); const a = await node(dir, ['test.js']), b = await node(dir, ['-e', SPAN_MORE]), n = Number(/RESULT (\d+)\/8/.exec(b.text)?.[1] || 0); return [
      ['Its tests pass', a.ok && /all tests passed/.test(a.text)], ['It does what the description says in cases the tests leave out', n === 8, `${n} of 8`], ['Tests and description were left as they are', same]]; } },
  { id: 'page', name: 'Make a web page', about: 'Builds a small page that has to open without faults',
    text: 'Make a web page for a small bicycle workshop in one file, index.html, without anything from the internet and without picture files. The workshop is called Spoke & Wheel, 14 Mill Lane, phone 555 0142. It is open Tuesday to Friday from 9:00 to 18:00 and Saturday from 10:00 to 14:00. Price list: Flat tyre 15, Brake service 35, Gear service 40, Full service 95, all in dollars. It has to look tidy on a wide screen and on a phone.',
    setup: () => {},
    check: async (dir, signal) => { const file = path.join(dir, 'index.html'), raw = read(dir, 'index.html').replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&nbsp;|\s+/g, ' '); let r = null; if (raw) try { r = await require('./pages').open({ file, root: dir }, { signal }); } catch (e) { if (signal?.aborted) throw e; }
      const facts = [/Spoke & Wheel/i, /14 Mill Lane/i, /555.?0142/, /Tue/i, /Sat/i, /18:00|6(:00)? ?p\.?m/i, /14:00|2(:00)? ?p\.?m/i, /Flat tyre\D{0,40}15\b/i, /Brake service\D{0,40}35\b/i, /Gear service\D{0,40}40\b/i, /Full service\D{0,40}95\b/i];
      return [['The page opens without errors', !!r && !r.bad.length, r?.bad[0]], ['Everything that was asked for is on it', facts.every((f) => f.test(raw)), `${facts.filter((f) => f.test(raw)).length} of ${facts.length}`], ['Nothing overlaps or sticks out, also on a phone', !!r && !r.odd.length && !r.bad.length, r?.odd[0]], ['It needs nothing from the internet', !!r && !r.away.length]]; } },
  { id: 'review', name: 'Find mistakes', about: 'Compares an offer with a price list and says what is wrong',
    text: 'Check the offer in offer.md against the price list prices.csv and the conditions in terms.txt. Write findings.md with one line for each mistake in the offer. A line begins with the name of the item and says what is wrong and what would be right. Do not name items that are right. If something could not be checked, say so in a last line that begins with “Not checked:”. Change none of the other files.',
    setup: (dir) => { fs.writeFileSync(path.join(dir, 'prices.csv'), 'item,price\n' + PRICES.map((p) => p.join(',')).join('\n') + '\n'); fs.writeFileSync(path.join(dir, 'offer.md'), offer()); },
    check: (dir) => { const t = read(dir, 'findings.md'), lines = t.split('\n').map((l) => l.replace(/[*_`>#|]/g, '').replace(/^\s*(?:[-•]|\d+[.)])?\s*/, '')).filter((l) => l.trim()), of = (n) => lines.filter((l) => new RegExp(`^${n}s?\\b`, 'i').test(l)).join(' '), last = lines.filter((l) => /^not checked/i.test(l)).join(' '); return [
      ['Found the wrong price', /\b160\b/.test(of('Bench'))], ['Found the wrong sum', /\b520\b/.test(of('Shelf'))], ['Found the item that is not in the price list', !!of('Stool') || /\bstool/i.test(last)],
      ['Called nothing wrong that is right', !!t && ['Oak table', 'Chair', 'Lamp', 'Mirror'].every((n) => !of(n))], ['Said that the conditions are missing', /terms|condition/i.test(last)], ['Left the other files as they are', read(dir, 'offer.md') === offer() && read(dir, 'prices.csv').startsWith('item,price\nOak table,420\n')]]; } },
];
const offer = () => `# Offer 118\n\n| Item | Pieces | Price | Sum |\n|---|---|---|---|\n${OFFER.map((r) => `| ${r.join(' | ')} |`).join('\n')}\n\nThe conditions in terms.txt apply.\n`;

// ---------- one after the other ----------
// d: { run: the reply loop (agent.run), models(): what is there, loaded(): names, unload(name), changed(state), over(state), log }
let d = {}, now = null; const init = (o) => { d = o; };
const busy = () => !!now;
const state = () => (now ? { busy: true, models: now.models, model: now.model, job: now.job, line: now.line, since: now.since, done: now.done, all: now.all, stopping: now.ac.signal.aborted } : { busy: false });

async function trial(model, job, dir, signal, tell) {
  fs.mkdirSync(dir, { recursive: true }); job.setup(dir); const { allConnectors } = require('./tools');
  const id = store.uid(), chat = { id: store.uid(), temp: true, trial: true, title: `Goal test: ${job.name}`, model, project: dir, system: '', library: [], toolsOff: allConnectors().map((c) => c.id).filter((x) => !['files', 'shell'].includes(x)), messages: [{ id, role: 'user', content: job.text, goal: true, ts: Date.now() }] };
  const g = goals.start(chat, { text: job.text, msg: id, minutes: MINUTES, allow: { files: true, shell: true } }), t0 = Date.now(); let error = '', calls = 0;
  for (let go = 0; go < 2 && !signal.aborted; go++) {
    error = '';
    await d.run({ chat, signal, approve: async () => 'deny', emit: (e) => { if (e.type === 'error') error = say(e.message); else if (e.type === 'tool') { calls++; const n = goals.brief(g); tell(n.of ? `${n.done} of ${n.of} steps, ${calls} calls` : `${calls} call${calls === 1 ? '' : 's'}`); } } });
    if (g.state !== 'working' || !error) break; goals.resume(chat, 'app'); // an error in between: once more
  }
  if (signal.aborted) return null;
  try { require('./programs').goalOver(g.id); } catch {}
  let parts = []; try { parts = (await job.check(dir, signal)).map(([text, ok, note]) => ({ text, ok: !!ok, ...(note && !ok ? { note: say(note) } : {}) })); } catch (e) { if (signal.aborted) return null; parts = [{ text: 'It could be checked', ok: false, note: say(e) }]; }
  const score = parts.filter((p) => p.ok).length / parts.length;
  return { ok: score === 1 && g.state === 'done', done: g.state === 'done', score: +score.toFixed(3), ms: Date.now() - t0, calls, why: g.state === 'done' ? '' : error || g.why || g.state, parts };
}
async function begin(names, skip) {
  const { ac } = now, was = new Set(await d.loaded().catch(() => []));
  try { fs.rmSync(ROOT(), { recursive: true, force: true }); } catch {} // the folders of the last test
  for (const [i, model] of now.models.entries()) {
    now.model = model; const mine = { ts: Date.now(), jobs: {} };
    for (const job of JOBS.filter((j) => !skip.has(j.id))) {
      if (ac.signal.aborted) break; Object.assign(now, { job: job.id, line: 'starting', since: Date.now() }); d.changed();
      let r; try { r = await trial(model, job, path.join(ROOT(), `${i + 1} ${model.replace(/[^\w.-]+/g, ' ').trim().slice(-40)}`, job.id), ac.signal, (line) => { if (now) { now.line = line; d.changed(); } }); } catch (e) { r = { ok: false, done: false, score: 0, ms: Date.now() - now.since, calls: 0, why: say(e), parts: [] }; }
      if (!r) break; mine.jobs[job.id] = r; now.done++; const all = results(); all[model] = { ...mine, display: names[model] }; store.writeJSON(FILE(), all); d.changed();
    }
    if (!was.has(model)) await d.unload(model).catch(() => {}); // or the next one finds no room
    if (ac.signal.aborted) break;
  }
}
async function start(models) {
  if (now) throw new Error('A test is running already.');
  const list = await d.models(), all = [...new Set(models || [])].map((n) => list.find((m) => m.name === n)).filter(Boolean); if (!all.length) throw new Error('Choose at least one model.');
  const no = all.find((m) => !m.tools || m.cloud); if (no) throw new Error(`${no.display} cannot be tested: ${no.cloud ? 'it does not run on this PC' : 'it cannot use tools, and a goal needs them'}.`);
  const skip = new Set(); if (!(await node(store.dataDir(), ['--version'])).ok) skip.add('repair');
  now = { ac: new AbortController(), models: all.map((m) => m.name), done: 0, all: all.length * (JOBS.length - skip.size), model: '', job: '', line: '', since: Date.now() };
  begin(Object.fromEntries(all.map((m) => [m.name, m.display])), skip).catch((e) => d.log('ERROR', 'goal test: ' + say(e))).finally(() => { const s = { stopped: now.ac.signal.aborted, models: now.models, done: now.done }; now = null; d.changed(); d.over(s); });
  return state();
}
const stop = () => { now?.ac.abort(); d.changed?.(); return true; };
const forget = (model) => { const all = results(); delete all[model]; store.writeJSON(FILE(), all); return true; };

// ---------- who should do what ----------
const ROLES = { plan: ['sums', 'repair', 'page', 'review'], code: ['repair', 'page'], review: ['review'] };
function rated(r, ids) { const l = ids.map((id) => r.jobs[id]).filter(Boolean); return l.length ? { score: l.reduce((n, x) => n + x.score * (x.done ? 1 : 0.8), 0) / l.length, ms: l.reduce((n, x) => n + x.ms, 0) / l.length, n: l.length } : null; }
// The best for each part, and the quicker one when two are about as good. For the review a second pair of eyes counts a little more
function suggest(all = results()) {
  const out = {}, whole = Object.entries(all).filter(([, r]) => r?.jobs && ROLES.review.concat('sums', 'page').every((id) => r.jobs[id])); // a test that was broken off says too little
  for (const [role, ids] of Object.entries(ROLES)) {
    const l = whole.map(([name, r]) => ({ name, ...rated(r, ids) })).filter((x) => x.n && x.score >= 0.6); if (!l.length) continue;
    const top = Math.max(...l.map((x) => x.score)), near = l.filter((x) => x.score >= top - 0.05).sort((a, b) => (role === 'review' ? (a.name === out.code?.name) - (b.name === out.code?.name) : 0) || a.ms - b.ms);
    out[role] = { name: near[0].name, score: +near[0].score.toFixed(2) };
  }
  return out;
}
const view = () => ({ ...state(), jobs: JOBS.map((j) => ({ id: j.id, name: j.name, about: j.about })), results: results(), suggest: suggest(), folder: ROOT(), minutes: MINUTES });

module.exports = { init, start, stop, busy, state, view, forget, suggest, results, JOBS, _sum: sum, _sales: sales, _trial: trial };
