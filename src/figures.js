// The app does the sums. A small model that adds up six numbers in its head is off by a little now and then: a goal wrote 286.75 for
// 286.50 into a report, twice in two runs, and the look at the end believed it. So whoever reads a table gets its figures worked out
// along with it, and the look at the end is told them too. Where a number could be read in two ways (1,234) nothing is said about its column.
'use strict';
const fs = require('fs'), path = require('path');

const TABLE = /\.(?:csv|tsv|tab|xlsx|xlsm)$/i, BIG = 8 * 1048576;
const NUM = /^(\()?\s*([-+−])?\s*(?:[$€£¥]|USD|EUR|GBP)?\s*([-−])?\s*(\d[\d.,'’\u00a0\u202f ]*|[.,]\d+)\s*(%|[$€£¥]|USD|EUR|GBP)?\s*\)?$/i;
// numbers that nobody adds up
const NAMES = /(?:^|[^\p{L}])(?:id|ids|no|nr|num|number|nummer|code|zip|plz|postcode|phone|tel|mobile|fax|year|jahr|month|monat|day|date|datum|week|row|rank|lat|lon|lng|latitude|longitude|sku|isbn|ean|order|invoice|rechnung|account|konto|iban|key|index|position|pos)(?:$|[^\p{L}])|#/iu;
const TOTAL = /^\W*(?:grand |sub-?|net |gross )?(?:total|sum|summe|gesamt(?:summe)?|zwischensumme)\b/i;
const one = (s, n = 40) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

// How the numbers of one column are written: 'point', 'comma', or '' when it cannot be told. raw: from Excel, where the point is always the decimal one
function style(l) {
  let point = false, comma = false, open = false;
  for (const s of l) {
    const p = s.split('.').length - 1, c = s.split(',').length - 1; if (!p && !c) continue;
    if (p && c) { if (s.lastIndexOf('.') > s.lastIndexOf(',')) { if (p > 1) return ''; point = true; } else { if (c > 1) return ''; comma = true; } continue; }
    const [mark, n] = p ? ['.', p] : [',', c], end = s.length - s.lastIndexOf(mark) - 1;
    if (n > 1) { if (!s.split(mark).slice(1).every((x) => x.length === 3)) return ''; if (mark === '.') comma = true; else point = true; continue; } // 1.234.567
    if (end !== 3 || /^0?[.,]/.test(s)) { if (mark === '.') point = true; else comma = true; } else open = true; // 1,234 can be either
  }
  return point && comma ? '' : point ? 'point' : comma ? 'comma' : open ? '' : 'point';
}
// '1,234.50' → { n: 123450n, d: 2 }, without rounding
function exact(s, how) {
  const [a, b = ''] = (how === 'comma' ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '')).split('.'); return { n: BigInt((a || '0') + b), d: b.length };
}
const pow = (d) => 10n ** BigInt(d);
function write(n, d) { const minus = n < 0n, s = String(minus ? -n : n).padStart(d + 1, '0'); return (minus ? '-' : '') + (d ? `${s.slice(0, -d)}.${s.slice(-d)}` : s); }
function column(vals, raw) { // vals: strings, '' for an empty one → [{ n, d } | null] or null when it is no column of numbers
  const got = vals.map((v) => { v = String(v ?? '').trim(); if (!v) return null; const m = raw && /^-?\d+(?:\.\d+)?(?:e[-+]?\d+)?$/i.test(v) ? null : NUM.exec(v); if (raw && !m && Number.isFinite(Number(v))) { const f = Number(v), t = Number.isInteger(f) ? String(BigInt(f)) : f.toFixed(8).replace(/0+$/, '').replace(/\.$/, ''); return { t: t.replace('-', ''), minus: t[0] === '-', per: false, sure: true }; } return m ? { t: m[4].replace(/['’\u00a0\u202f ]/g, ''), minus: !!(m[1] || (m[2] && m[2] !== '+') || m[3]), per: m[5] === '%' } : undefined; });
  const full = got.filter((x) => x !== null), nums = full.filter(Boolean); if (nums.length < 2 || nums.length < full.length * 0.8 || nums.some((x) => /[.,]$/.test(x.t))) return null;
  const how = nums.every((x) => x.sure) ? 'point' : style(nums.map((x) => x.t)); if (!how) return null;
  const l = got.map((x) => { if (!x) return null; const e = exact(x.t, how); return { n: x.minus ? -e.n : e.n, d: e.d }; }), d = l.reduce((a, x) => (x && x.d > a ? x.d : a), 0); if (d > 8) return null;
  return { d, per: nums.every((x) => x.per), odd: full.length - nums.length, l: l.map((x) => (x ? x.n * pow(d - x.d) : null)) };
}
function rounded(sum, d, count) { const more = Math.max(2 - d, 0) + 1, q = sum * pow(more) / BigInt(count), up = (q + (q < 0n ? -5n : 5n)) / 10n; return write(up, d + more - 1); }

// t: { cols: [names], rows: [[cells]] } → { lines: what is said, sums: [{ of, text, value }], whole: the sums of whole columns }
function figures(t, raw = false) {
  const kept = t.rows.filter((r) => !r.some((c) => TOTAL.test(String(c ?? '')))), lines = [], sums = [], whole = []; if (kept.length < 2) return { lines, sums, whole, rows: kept.length, total: 0 };
  const cols = t.cols.map((name, i) => { const vals = kept.map((r) => String(r[i] ?? '').trim()); return { name: one(name), vals, num: column(vals, raw) }; });
  const add = (l) => l.reduce((a, b) => a + (b ?? 0n), 0n), use = cols.filter((c) => { if (!c.num || NAMES.test(c.name)) return false; const l = c.num.l.filter((x) => x !== null); return !(c.num.d === 0 && (l.every((x) => x >= 1900n && x <= 2100n) || (l.length > 2 && l.every((x, i) => !i || x === l[i - 1] + 1n)))); });
  for (const c of use.slice(0, 8)) {
    const { d, per, odd } = c.num, l = c.num.l.filter((x) => x !== null), sum = add(l), min = l.reduce((a, b) => (b < a ? b : a)), max = l.reduce((a, b) => (b > a ? b : a)), pc = per ? '%' : '';
    lines.push(`${c.name}: ${l.length} numbers, ${per ? '' : `sum ${write(sum, d)}, `}average ${rounded(sum, d, l.length)}${pc}, lowest ${write(min, d)}${pc}, highest ${write(max, d)}${pc}${odd ? `. Left out, as ${odd === 1 ? 'it is no number: one cell' : `they are no numbers: ${odd} cells`}` : ''}`); if (!per) { sums.push({ of: `the sum of ${c.name}`, text: write(sum, d), value: Number(write(sum, d)) }); whole.push({ col: c.name, n: sum, d }); }
  }
  // one line for each shop, month or person that comes up again and again
  const by = cols.filter((c) => { if (c.num || /\d{4}-\d\d|\d[./]\d/.test(c.vals.find(Boolean) || '')) return false; const s = new Set(c.vals); return !s.has('') && s.size > 1 && s.size <= 12 && s.size <= c.vals.length / 2; });
  for (const g of by.slice(0, 2)) for (const c of use.filter((x) => !x.num.per).slice(0, 3)) {
    const m = Map.groupBy(c.num.l.map((n, i) => ({ n, k: g.vals[i] })), (x) => x.k); lines.push(`${c.name} for each ${g.name}: ${[...m].map(([k, l]) => { const s = write(add(l.map((x) => x.n)), c.num.d); sums.push({ of: `the sum of ${c.name} for ${one(k, 30)}`, text: s, value: Number(s) }); return `${one(k, 30)} ${s}`; }).join(', ')}`);
  }
  return { lines, sums, whole, rows: kept.length, total: t.rows.length - kept.length };
}

// Everything about one file. Remembered for as long as it stays as it is
const known = new Map();
async function of(file) {
  let st; try { st = fs.statSync(file); } catch { return []; } if (!TABLE.test(file) || !st.isFile() || st.size > BIG) return []; const key = `${file}|${st.size}|${st.mtimeMs}`; if (known.has(key)) return known.get(key);
  let got = []; try { got = (await require('./goallist').tables(file)).slice(0, 6).map((t) => ({ sheet: t.name, ...figures({ cols: t.cols, rows: t.rows.map((r) => r.vals) }, /\.xls[xm]$/i.test(file)) })).filter((x) => x.lines.length); } catch {}
  known.set(key, got); if (known.size > 40) known.delete(known.keys().next().value); return got;
}
const say = (l, most = 1500) => { let s = l.flatMap((t) => [...(l.length > 1 ? [`Sheet “${one(t.sheet)}”:`] : []), ...t.lines.map((x) => `- ${x}`), ...(t.total ? [`- (without the row${t.total > 1 ? 's' : ''} with a total, which ${t.total > 1 ? 'are' : 'is'} in the table)`] : [])]).join('\n'); if (s.length > most) s = s.slice(0, s.lastIndexOf('\n', most)); return s; };
// What goes along when a model reads the file
async function note(file) { const l = await of(file); return l.length ? `\n\n(Note from A. I. Studio, not part of the file. Worked out exactly over all of its rows, so take these figures instead of adding up yourself:\n${say(l)})` : ''; }

// Several tables that were read for one job: what each adds up to, and the columns of the same name together
async function read(files) {
  const each = [], by = new Map(), out = []; for (const p of [...new Set(files)].slice(0, 12)) { const l = await of(p); if (l.length) each.push({ name: path.basename(p), l }); }
  for (const x of each) { out.push(`${x.name}:\n${say(x.l, 900)}`); for (const t of x.l) for (const s of t.whole) { const k = s.col.toLowerCase(); if (!by.has(k)) by.set(k, []); by.get(k).push({ ...s, file: x.name }); } }
  const sums = each.flatMap((x) => x.l.flatMap((t) => t.sums.map((s) => ({ ...s, of: `${s.of} in ${x.name}` }))));
  for (const l of by.values()) if (l.length > 1 && new Set(l.map((x) => x.file)).size === l.length) { const d = Math.max(...l.map((x) => x.d)), text = write(l.reduce((a, x) => a + x.n * pow(d - x.d), 0n), d); out.push(`${l[0].col} in these ${l.length} files together (${l.map((x) => x.file).join(', ')}): sum ${text}`); sums.push({ of: `the sum of ${l[0].col} in ${l.length} files together`, text, value: Number(text) }); }
  return { text: out.join('\n'), sums, known: numbers(out.join('\n').replace(/^.*:$/gm, '')) };
}
const numbers = (text) => [...String(text || '').matchAll(/(?<![\w.,])\d[\d.,]*\d|(?<![\w.,])\d/g)].flatMap((m) => [...new Set([Number(m[0].replace(/,(?=\d{3}(?:\D|$))/g, '')), Number(m[0].replace(/\.(?=\d{3}(?:\D|$))/g, '').replace(',', '.'))])].filter(Number.isFinite));
const same = (a, b) => Math.abs(a - b) < 0.0051;
// 286.5 as 287, 290 or 286: written shorter, not wrong
const shorter = (x, v) => [0.1, 1, 10, 100, 1000, 1e4, 1e5, 1e6].some((u) => u < v && (same(x, Math.round(v / u + 1e-9) * u) || same(x, Math.floor(v / u) * u)));
// A sum that is nowhere in the result, while a number close by is: that is what a sum done in the head looks like
function off(sums, text, known = []) {
  const there = numbers(text), out = []; for (const s of sums) {
    const v = Math.abs(s.value); if (v < 10 || there.some((x) => same(x, v) || shorter(x, v))) continue;
    const near = there.filter((x) => Math.abs(x - v) <= Math.max(1, v * 0.01) && !known.some((k) => same(k, x))).sort((a, b) => Math.abs(a - v) - Math.abs(b - v))[0]; if (near !== undefined) out.push({ ...s, near });
  }
  return out;
}
module.exports = { TABLE, figures, of, note, read, off, _style: style };
