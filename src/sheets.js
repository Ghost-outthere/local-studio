// Excel files: read as text with the letters and numbers of the cells, made from a table, and single cells changed without touching the rest.
// Formulas are worked out here as well, so that a model need not add up in its head, and so that the values are in the file before Excel opens it.
'use strict';
const esc = (s) => String(s).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const plain = (s) => String(s).replace(/&#x([0-9a-f]+);/gi, (_, x) => String.fromCodePoint(parseInt(x, 16))).replace(/&#(\d+);/g, (_, x) => String.fromCodePoint(Number(x))).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const attr = (tag, name) => { const m = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag || ''); return m ? plain(m[1]) : undefined; };
const letters = (n) => { let s = ''; for (n++; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + (n - 1) % 26) + s; return s; };
const column = (s) => [...s.toUpperCase()].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
const place = (ref) => { const m = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/.exec(String(ref).trim()); return m && Number(m[2]) ? { c: column(m[1]), r: Number(m[2]) - 1 } : null; };
const at = (r, c) => letters(c) + (r + 1);
const MOST = 80 * 1048576; // of one part, unpacked
async function unzip(buf) { try { return await require('jszip').loadAsync(buf); } catch { throw new Error('This file is damaged, or protected by a password.'); } }
async function part(zip, name) { const f = zip.file(name) || zip.file(name.replace(/^\//, '')); if (!f) return ''; if ((f._data?.uncompressedSize || 0) > MOST) throw new Error('This file is too big to be read here.'); return f.async('string'); }

// ---------- values ----------
const DAY0 = Date.UTC(1899, 11, 30), serial = (y, m, d) => Math.round((Date.UTC(y, m - 1, d) - DAY0) / 864e5);
const when = (n, old) => { const t = new Date(DAY0 + Math.round(((Number(n) || 0) + (old ? 1462 : 0)) * 86400) * 1000).toISOString(), day = t.slice(0, 10), time = t.slice(11, 19).replace(/:00$/, ''); return Number(n) < 1 && Number(n) >= 0 ? time : time === '00:00' ? day : `${day} ${time}`; };
const tidy = (n) => (Number.isFinite(n) ? String(Number(n.toPrecision(15))) : String(n));
const MONEY = { $: 6, '€': 7, '£': 8 };
// what a cell of text means: { v: number or text, s: its look } or { f: formula }. Numbers with a zero in front, or longer than Excel can count, stay text
function meaning(raw) {
  const t = String(raw ?? '').trim(); if (!t) return { v: '' };
  if (t[0] === '=' && t.length > 1) return { f: t.slice(1).trim() };
  if (t[0] === "'" && t.length > 1) return { v: t.slice(1), s: 9 };
  let m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(t); if (m && Number(m[2]) >= 1 && Number(m[2]) <= 12 && Number(m[3]) >= 1 && Number(m[3]) <= new Date(Date.UTC(m[1], m[2], 0)).getUTCDate() && Number(m[1]) >= 1901) return { v: serial(Number(m[1]), Number(m[2]), Number(m[3])), s: 3, date: true };
  m = /^([-+(]?)\s*([$€£]?)\s*(-?)\s*(\d[\d.,]*|\.\d+)\s*([$€£%]?)\s*(\)?)$/.exec(t); if (!m) return { v: t };
  let d = m[4]; if (/^0\d/.test(d) || d.replace(/\D/g, '').length > 15 || (m[2] && m[5] && m[5] !== '%')) return { v: t, s: 9 };
  if ((m[1] === '(') !== (m[6] === ')')) return { v: t };
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(d)) d = d.replace(/,/g, ''); else if (/^\d{1,3}(\.\d{3})+,\d+$/.test(d) || /^\d{1,3}(\.\d{3}){2,}$/.test(d)) d = d.replace(/\./g, '').replace(',', '.'); else if (/^\d+,\d+$/.test(d)) d = d.replace(',', '.'); else if (!/^\d*\.?\d*$/.test(d)) return { v: t };
  let n = Number(d); if (!Number.isFinite(n)) return { v: t }; if (m[1] === '-' || m[1] === '(' || m[3]) n = -n;
  if (m[5] === '%') return { v: Number((n / 100).toPrecision(15)), s: /[.,]/.test(m[4]) ? 5 : 4 };
  const coin = MONEY[m[2] || m[5]]; return { v: n, s: coin || (/,\d{3}/.test(m[4]) ? (d.includes('.') ? 2 : 10) : /[.,]\d\d$/.test(m[4]) ? 2 : 0) };
}

// ---------- formulas ----------
class Fault { constructor(code) { this.code = code; } }       // what Excel shows in the cell, such as #DIV/0!
class Unknown extends Error {}                                // something this does not know, Excel may
const CELL = String.raw`\$?[A-Za-z]{1,3}\$?\d{1,7}`, SHEET = String.raw`(?:'(?:[^']|'')+'|[A-Za-z_\u00c0-\uffff][\w.\u00c0-\uffff]*)!`;
const TOKEN = new RegExp(String.raw`\s*(?:(\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+)|"((?:[^"]|"")*)"|(${SHEET})?(${CELL})(?![\w(])(?::(${CELL})(?!\w))?|([A-Za-z_][\w.]*)\s*(\()|(TRUE|FALSE)\b|(<>|<=|>=|[-+*/^&=<>(),%]))`, 'iy');
function parse(src) {
  const toks = []; TOKEN.lastIndex = 0; const s = src.trimEnd();
  while (TOKEN.lastIndex < s.length) { const from = TOKEN.lastIndex, m = TOKEN.exec(s); if (!m) throw new Unknown(`“${s.slice(from, from + 20).trim()}”`); toks.push(m[1] !== undefined ? { n: Number(m[1]) } : m[2] !== undefined ? { s: m[2].replace(/""/g, '"') } : m[4] ? { ref: m[4], to: m[5], sheet: m[3] && m[3].slice(0, -1).replace(/^'|'$/g, '').replace(/''/g, "'") } : m[6] ? { fn: m[6].toUpperCase().replace(/^_XLFN\./, '') } : m[8] ? { b: /true/i.test(m[8]) } : { op: m[9] }); }
  let i = 0; const op = (...x) => (toks[i]?.op && x.includes(toks[i].op) ? toks[i++].op : ''), need = (x) => { if (!op(x)) throw new Unknown(`a “${x}” is missing`); };
  const left = (sub, ...ops) => () => { let a = sub(); for (let o; (o = op(...ops));) a = { o, a, b: sub() }; return a; };
  const atom = () => { const t = toks[i++]; if (!t) throw new Unknown('it ends too early');
    if (t.op === '(') { const e = all(); need(')'); return e; } if (t.op === '-' || t.op === '+') return { neg: t.op === '-', a: post() };
    if (t.fn) { const args = []; if (!op(')')) { do { args.push(toks[i]?.op === ',' || toks[i]?.op === ')' ? { s: '' } : all()); } while (op(',')); need(')'); } return { fn: t.fn, args }; }
    if (t.op) throw new Unknown(`“${t.op}”`); return t; };
  const post = () => { let a = atom(); while (op('%')) a = { pct: a }; return a; };
  const all = left(left(left(left(left(post, '^'), '*', '/'), '+', '-'), '&'), '=', '<>', '<', '>', '<=', '>=');
  const e = all(); if (i < toks.length) throw new Unknown(`“${toks[i].op || toks[i].ref || toks[i].fn || toks[i].n}”`); return e;
}
const num = (v) => { if (v instanceof Fault) throw v; if (v === '' || v === null || v === undefined) return 0; if (typeof v === 'boolean') return v ? 1 : 0; const n = typeof v === 'number' ? v : Number(String(v).trim() || NaN); if (!Number.isFinite(n)) throw new Fault('#VALUE!'); return n; };
const word = (v) => { if (v instanceof Fault) throw v; return v === null || v === undefined ? '' : typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : typeof v === 'number' ? tidy(v) : String(v); };
const truth = (v) => { if (v instanceof Fault) throw v; return typeof v === 'string' ? /^true$/i.test(v) : !!num(v); };
const round = (n, d, how) => { const f = 10 ** Math.trunc(d), x = Number((Math.abs(n) * f).toPrecision(15)); return Math.sign(n) * how(x) / f; };
const compare = (a, b) => { if (typeof a === 'string' || typeof b === 'string') { const x = word(a).toLowerCase(), y = word(b).toLowerCase(); if ((typeof a === 'number') !== (typeof b === 'number')) return a === '' && typeof b === 'number' ? 0 - b : b === '' && typeof a === 'number' ? a : typeof a === 'number' ? -1 : 1; return x < y ? -1 : x > y ? 1 : 0; } return num(a) - num(b); };
const suits = (want) => { const m = /^(<>|<=|>=|=|<|>)?(.*)$/s.exec(word(want)), n = m[2].trim() !== '' && Number.isFinite(Number(m[2])) ? Number(m[2]) : null, o = m[1] || '='; const re = n === null && /[*?]/.test(m[2]) ? new RegExp('^' + m[2].replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i') : null;
  return (v) => { if (v instanceof Fault) return false; if (n !== null && typeof v !== 'number') return o === '<>'; if (re) return re.test(word(v)) === (o === '='); if (n === null && !['=', '<>'].includes(o) && typeof v === 'number') return false; const c = n === null ? compare(word(v), m[2]) : v - n; return { '=': c === 0, '<>': c !== 0, '<': c < 0, '>': c > 0, '<=': c <= 0, '>=': c >= 0 }[o]; }; };
const FN = {
  SUM: (_, l) => l.reduce((a, b) => a + b, 0), PRODUCT: (_, l) => (l.length ? l.reduce((a, b) => a * b, 1) : 0), AVERAGE: (_, l) => { if (!l.length) throw new Fault('#DIV/0!'); return l.reduce((a, b) => a + b, 0) / l.length; }, MIN: (_, l) => (l.length ? l.reduce((a, b) => Math.min(a, b)) : 0), MAX: (_, l) => (l.length ? l.reduce((a, b) => Math.max(a, b)) : 0), COUNT: (_, l) => l.length,
  MEDIAN: (_, l) => { if (!l.length) throw new Fault('#NUM!'); const s = [...l].sort((a, b) => a - b), h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; },
  COUNTA: (a) => a.flatMap((x) => x.list || [x.v]).filter((v) => v !== '' && v !== undefined).length, COUNTBLANK: (a) => a.flatMap((x) => x.list || [x.v]).filter((v) => v === '' || v === undefined).length,
  ROUND: (a) => round(num(a[0].v), num(a[1]?.v), Math.round), ROUNDUP: (a) => round(num(a[0].v), num(a[1]?.v), Math.ceil), ROUNDDOWN: (a) => round(num(a[0].v), num(a[1]?.v), Math.floor), TRUNC: (a) => round(num(a[0].v), num(a[1]?.v), Math.floor), INT: (a) => Math.floor(num(a[0].v)), ABS: (a) => Math.abs(num(a[0].v)),
  SQRT: (a) => { const n = num(a[0].v); if (n < 0) throw new Fault('#NUM!'); return Math.sqrt(n); }, POWER: (a) => num(a[0].v) ** num(a[1].v), MOD: (a) => { const n = num(a[0].v), d = num(a[1].v); if (!d) throw new Fault('#DIV/0!'); return n - d * Math.floor(n / d); },
  AND: (a) => a.flatMap((x) => x.list || [x.v]).filter((v) => v !== '').every(truth), OR: (a) => a.flatMap((x) => x.list || [x.v]).filter((v) => v !== '').some(truth), NOT: (a) => !truth(a[0].v),
  SUMPRODUCT: (a) => { const l = a.map((x) => x.list || [x.v]); if (l.some((x) => x.length !== l[0].length)) throw new Fault('#VALUE!'); return l[0].reduce((s, _, i) => s + l.reduce((p, x) => p * (typeof x[i] === 'number' ? x[i] : x[i] instanceof Fault ? num(x[i]) : 0), 1), 0); },
  SUMIF: (a) => { const ok = suits(a[1].v), of = (a[2] || a[0]).list || []; return (a[0].list || []).reduce((s, v, i) => s + (ok(v) && typeof of[i] === 'number' ? of[i] : 0), 0); }, COUNTIF: (a) => (a[0].list || []).filter(suits(a[1].v)).length, AVERAGEIF: (a) => { const ok = suits(a[1].v), of = (a[2] || a[0]).list || [], l = (a[0].list || []).map((v, i) => (ok(v) ? of[i] : '')).filter((v) => typeof v === 'number'); if (!l.length) throw new Fault('#DIV/0!'); return l.reduce((x, y) => x + y, 0) / l.length; },
  CONCATENATE: (a) => a.flatMap((x) => x.list || [x.v]).map(word).join(''), LEN: (a) => word(a[0].v).length, UPPER: (a) => word(a[0].v).toUpperCase(), LOWER: (a) => word(a[0].v).toLowerCase(), TRIM: (a) => word(a[0].v).trim().replace(/ +/g, ' '), LEFT: (a) => word(a[0].v).slice(0, a[1] ? num(a[1].v) : 1), RIGHT: (a) => { const n = a[1] ? num(a[1].v) : 1; return n ? word(a[0].v).slice(-n) : ''; }, MID: (a) => word(a[0].v).substr(num(a[1].v) - 1, num(a[2].v)),
};
FN.CONCAT = FN.CONCATENATE;
// book: { names: [sheet], cells: { sheet: Map(ref → { v } or { f, v? }) } }. Returns the value of a cell; worked out once, circles give #REF!
function solver(book) {
  const known = new Map(), busy = new Set(), lower = new Map(book.names.map((n) => [n.toLowerCase(), n]));
  const value = (sheet, ref) => {
    const c = book.cells[sheet].get(ref); if (!c) return ''; if (c.f === undefined) return c.v ?? '';
    const key = sheet + '!' + ref; if (known.has(key)) { const k = known.get(key); if (k instanceof Unknown) throw k; return k; } if (busy.has(key)) throw new Fault('#REF!');
    busy.add(key); let v; try { v = scalar(run(parse(c.f), sheet)); if (v === '' || v === undefined) v = 0; } catch (e) { if (e instanceof Fault) v = e; else if (e instanceof Unknown || e instanceof RangeError) v = e instanceof Unknown ? e : new Unknown('too deep'); else throw e; } finally { busy.delete(key); }
    known.set(key, v); if (v instanceof Unknown) throw v; return v;
  };
  const scalar = (x) => { if (x.list) { if (x.list.length !== 1) throw new Fault('#VALUE!'); x = { v: x.list[0] }; } if (x.v instanceof Fault) throw x.v; return x.v; };
  const run = (e, sheet) => {
    if ('n' in e) return { v: e.n }; if ('s' in e) return { v: e.s }; if ('b' in e && !e.o) return { v: e.b };
    if (e.ref) {
      const on = e.sheet ? lower.get(e.sheet.toLowerCase()) : sheet; if (!on) throw new Fault('#REF!'); const a = place(e.ref); if (!a) throw new Fault('#REF!'); if (!e.to) return { v: value(on, at(a.r, a.c)), one: true };
      const b = place(e.to), list = []; if (!b) throw new Fault('#REF!'); if ((Math.abs(b.r - a.r) + 1) * (Math.abs(b.c - a.c) + 1) > 2e5) throw new Unknown('a very large range');
      for (let r = Math.min(a.r, b.r); r <= Math.max(a.r, b.r); r++) for (let c = Math.min(a.c, b.c); c <= Math.max(a.c, b.c); c++) { let v; try { v = value(on, at(r, c)); } catch (x) { if (!(x instanceof Fault)) throw x; v = x; } list.push(v); }
      return { list };
    }
    if ('neg' in e) { const n = num(scalar(run(e.a, sheet))); return { v: e.neg ? -n : n }; } if (e.pct) return { v: num(scalar(run(e.pct, sheet))) / 100 };
    if (e.fn) {
      if (e.fn === 'IF') return truth(scalar(run(e.args[0], sheet))) ? run(e.args[1] || { b: true }, sheet) : run(e.args[2] || { b: false }, sheet);
      if (e.fn === 'IFERROR') { try { return { v: scalar(run(e.args[0], sheet)) }; } catch (x) { if (!(x instanceof Fault)) throw x; return run(e.args[1] || { s: '' }, sheet); } }
      if (e.fn === 'TODAY' && !e.args.length) { const d = new Date(); return { v: serial(d.getFullYear(), d.getMonth() + 1, d.getDate()) }; } if (e.fn === 'PI' && !e.args.length) return { v: Math.PI };
      if (!FN[e.fn]) throw new Unknown(`${e.fn}()`); if (!e.args.length) throw new Fault('#VALUE!');
      const args = e.args.map((a) => { const x = run(a, sheet); if (x.v instanceof Fault) throw x.v; return x; });
      return { v: FN[e.fn](args, args.flatMap((x) => (x.list ? x.list.filter((v) => { if (v instanceof Fault) throw v; return typeof v === 'number'; }) : x.one ? (typeof x.v === 'number' ? [x.v] : []) : /^(SUM|PRODUCT|AVERAGE|MIN|MAX|COUNT|MEDIAN)$/.test(e.fn) ? [num(x.v)] : []))) };
    }
    const a = scalar(run(e.a, sheet)), b = scalar(run(e.b, sheet));
    if (e.o === '&') return { v: word(a) + word(b) }; if (['=', '<>', '<', '>', '<=', '>='].includes(e.o)) { const c = compare(a, b); return { v: { '=': c === 0, '<>': c !== 0, '<': c < 0, '>': c > 0, '<=': c <= 0, '>=': c >= 0 }[e.o] }; }
    const x = num(a), y = num(b); if (e.o === '/' && !y) throw new Fault('#DIV/0!'); const v = e.o === '+' ? x + y : e.o === '-' ? x - y : e.o === '*' ? x * y : e.o === '/' ? x / y : x ** y; if (!Number.isFinite(v)) throw new Fault('#NUM!'); return { v: Number(v.toPrecision(15)) };
  };
  // { v } or { bad: '#DIV/0!' } or { unknown: 'VLOOKUP()' }
  return (sheet, ref) => { try { const v = value(sheet, ref); return v instanceof Fault ? { bad: v.code } : { v }; } catch (e) { if (e instanceof Fault) return { bad: e.code }; if (e instanceof Unknown) return { unknown: e.message }; throw e; } };
}
// the same formula some rows and columns further on, as Excel fills it down
const MOVED = new RegExp(String.raw`"(?:[^"]|"")*"|'(?:[^']|'')+'!|(?<![\w.$])(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})(?![\w(.!])`, 'g');
const moved = (f, dr, dc) => f.replace(MOVED, (m, a, c, b, r) => (c === undefined ? m : `${a}${a ? c : letters(Math.max(0, column(c) + dc))}${b}${b ? r : Math.max(1, Number(r) + dr)}`));

// ---------- reading ----------
const DATES = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
const kind = (id, code) => { if (id === 9 || id === 10) return '%'; if (DATES.has(id)) return 'd'; const c = String(code || '').split(';')[0].replace(/"[^"]*"|\\.|\[[^\]]*\]|_./g, ''); return /[dmyhs]/i.test(c) && !/[#0]/.test(c.replace(/\.0+/g, '')) ? 'd' : /%/.test(c) ? '%' : ''; };
const inner = (xml) => [...xml.matchAll(/<(?:\w+:)?(?:t)(?:\s[^>]*)?>([^<]*)<\/(?:\w+:)?t>/g)].map((m) => plain(m[1])).join('');
const CELLS = /<(?:\w+:)?c(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g, ROWS = /<(?:\w+:)?row(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g;
async function open(buf) {
  const zip = await unzip(buf), wb = await part(zip, 'xl/workbook.xml'); if (!wb) throw new Error('This is not an Excel file.');
  const rels = new Map([...(await part(zip, 'xl/_rels/workbook.xml.rels')).matchAll(/<(?:\w+:)?Relationship\s([^>]*)>/g)].map((m) => [attr(m[1], 'Id'), attr(m[1], 'Target') || '']));
  const file = (t) => (t.startsWith('/') ? t.slice(1) : 'xl/' + t.replace(/^\.\//, ''));
  const sheets = [...wb.matchAll(/<(?:\w+:)?sheet\s([^>]*?)\/?>/g)].map((m) => ({ name: attr(m[1], 'name'), file: file(rels.get(attr(m[1], '(?:\\w+:)?id')) || ''), hidden: /hidden/i.test(attr(m[1], 'state') || '') })).filter((s) => zip.file(s.file) && !/chartsheets/.test(s.file));
  const strings = [...(await part(zip, 'xl/sharedStrings.xml')).replace(/<(?:\w+:)?rPh[\s\S]*?<\/(?:\w+:)?rPh>/g, '').matchAll(/<(?:\w+:)?si(?:\s[^>]*)?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?si>)/g)].map((m) => inner(m[1] || ''));
  const st = await part(zip, 'xl/styles.xml'), codes = new Map([...st.matchAll(/<(?:\w+:)?numFmt\s([^>]*)>/g)].map((m) => [Number(attr(m[1], 'numFmtId')), attr(m[1], 'formatCode')]));
  const looks = [...(/<(?:\w+:)?cellXfs[\s\S]*?<\/(?:\w+:)?cellXfs>/.exec(st)?.[0] || '').matchAll(/<(?:\w+:)?xf\s([^>]*)>/g)].map((m) => { const id = Number(attr(m[1], 'numFmtId')) || 0; return kind(id, codes.get(id)); });
  return { zip, wb, sheets, strings, looks, old: /date1904="(?:1|true)"/.test(wb) };
}
function cells(b, xml) {
  const out = new Map(), shared = new Map(); let r = -1;
  for (const row of xml.matchAll(ROWS)) {
    r = Number(attr(row[1], 'r')) - 1 || (attr(row[1], 'r') === '1' ? 0 : r + 1); let c = -1;
    for (const m of (row[2] || '').matchAll(CELLS)) {
      const p = place(attr(m[1], 'r') || ''); c = p ? p.c : c + 1; const t = attr(m[1], 't') || 'n', s = Number(attr(m[1], 's')) || 0, body = m[2] || '';
      const raw = /<(?:\w+:)?v(?:\s[^>]*)?>([^<]*)<\/(?:\w+:)?v>/.exec(body)?.[1], fm = /<(?:\w+:)?f(\s[^>]*?)?(?:\/>|>([^<]*)<\/(?:\w+:)?f>)/.exec(body);
      let v = t === 's' ? b.strings[Number(raw)] ?? '' : t === 'inlineStr' ? inner(body) : raw === undefined ? '' : t === 'b' ? raw === '1' : t === 'str' || t === 'e' || t === 'd' ? plain(raw) : Number(raw), f;
      if (fm) { const si = attr(fm[1], 'si'); f = fm[2] ? plain(fm[2]) : undefined; if (attr(fm[1], 't') === 'shared') { if (f !== undefined) shared.set(si, { f, r, c }); else { const o = shared.get(si); if (o) f = moved(o.f, r - o.r, c - o.c); } } }
      if (v !== '' || f !== undefined || body) out.set(at(r, c), { v, r, c, s, ...(f !== undefined ? { f } : {}), ...(t === 'e' ? { bad: true } : {}), ...(raw === undefined && f !== undefined ? { none: true } : {}) });
    }
  }
  return out;
}
const shown = (x, look, old) => (x.none ? '(Excel works this out)' : typeof x.v === 'number' ? (look === 'd' && x.v >= 0 && x.v < 2958466 ? when(x.v, old) : look === '%' ? tidy(x.v * 100) + '%' : tidy(x.v)) : typeof x.v === 'boolean' ? (x.v ? 'TRUE' : 'FALSE') : String(x.v).replace(/\s*\r?\n\s*/g, ' / ').trim());
// opened, with the cells of every sheet
async function book(buf) {
  const b = await open(buf);
  // a formula that no program has worked out yet, as in files a script has made: it is worked out here
  const book = { names: b.sheets.map((s) => s.name), cells: {} }; for (const s of b.sheets) book.cells[s.name] = cells(b, await part(b.zip, s.file));
  if (b.sheets.some((s) => [...book.cells[s.name].values()].some((x) => x.none))) { const solve = solver(book); for (const s of b.sheets) for (const [ref, x] of book.cells[s.name]) if (x.none) { const got = solve(s.name, ref); if (!got.unknown) { x.got = got.bad || got.v; } } for (const s of b.sheets) for (const x of book.cells[s.name].values()) if ('got' in x) { x.v = x.got; x.none = undefined; } }
  return { b, book };
}
// each sheet as rows of cells, all from the same column on: [{ name, hidden, rows: [{ n: the number of the row, cells: [text] }] }]
async function rows(buf) {
  const { b, book: k } = await book(buf);
  return b.sheets.map((s) => {
    const all = [...k.cells[s.name].values()].filter((x) => x.v !== '' || x.f !== undefined), lo = all.reduce((a, x) => Math.min(a, x.c), Infinity), by = Map.groupBy(all, (x) => x.r);
    return { name: s.name, hidden: s.hidden, rows: [...by].sort((a, c) => a[0] - c[0]).map(([r, xs]) => { const cells = []; for (const x of xs) if (x.c - lo < 60) cells[x.c - lo] = x.none ? '' : shown(x, b.looks[x.s], b.old); return { n: r + 1, cells: Array.from(cells, (c) => c ?? '') }; }) };
  });
}
// the whole file as text, each row with its number and each column with its letter
async function text(buf) {
  const { b, book: k } = await book(buf), out = []; let hold = 0;
  for (const s of b.sheets) {
    const all = [...k.cells[s.name].values()].filter((x) => x.v !== '' || x.f !== undefined), rows = Map.groupBy(all, (x) => x.r);
    if (!all.length) { out.push(`Sheet “${s.name}”: empty`); continue; }
    const cs = all.map((x) => x.c), lo = cs.reduce((a, c) => Math.min(a, c)), hi = Math.min(lo + 60, cs.reduce((a, c) => Math.max(a, c))), lines = [`Sheet “${s.name}”${s.hidden ? ' (hidden)' : ''}, ${rows.size} row${rows.size > 1 ? 's' : ''}:`, ['', ...Array.from({ length: hi - lo + 1 }, (_, i) => letters(lo + i))].join(' | ').trimStart()];
    for (const [r, xs] of [...rows].sort((a, c) => a[0] - c[0])) { const by = new Map(xs.map((x) => [x.c, x])); let line = String(r + 1); const last = Math.min(hi, xs.reduce((a, x) => Math.max(a, x.c), lo)); for (let c = lo; c <= last; c++) line += ' | ' + (by.has(c) ? shown(by.get(c), b.looks[by.get(c).s], b.old) : ''); lines.push(line); hold += line.length; if (hold > 3e6) { lines.push('…(the rest of this file is left out: it is very long)'); break; } }
    const fs = all.filter((x) => x.f !== undefined); if (fs.length) lines.push(`Formulas: ${fs.slice(0, 60).map((x) => `${at(x.r, x.c)} =${x.f}`).join('; ')}${fs.length > 60 ? `; and ${fs.length - 60} more` : ''}`);
    out.push(lines.join('\n')); if (hold > 3e6) break;
  }
  return { text: out.join('\n\n'), sheets: b.sheets.length };
}

// ---------- making ----------
// The text a model writes: “# Name” begins a sheet, and each line is a row, with | , a tab, a semicolon or a comma between the cells
function split(line, by) {
  const out = []; let cell = '', q = false; const t = by === '|' ? line.replace(/^\s*\|/, '').replace(/\|\s*$/, '') : line;
  for (let i = 0; i < t.length; i++) { const c = t[i]; if (by !== '|' && c === '"' && (q || !cell.trim())) { if (q && t[i + 1] === '"') { cell += '"'; i++; } else q = !q; } else if (by === '|' && c === '\\' && t[i + 1] === '|') { cell += '|'; i++; } else if (c === by && !q && !(by === ',' && cell.trimStart()[0] === '=' && (cell.match(/\(/g) || []).length > (cell.match(/\)/g) || []).length)) { out.push(cell); cell = ''; } else cell += c; }
  out.push(cell); return out.map((x) => x.trim().replace(/^\*\*(.+)\*\*$/, '$1'));
}
function tables(content) {
  const out = []; let cur = null; const lines = String(content ?? '').replace(/\r\n?/g, '\n').replace(/^\s*```\w*\s*$/gm, '').split('\n');
  const between = (from) => { const body = []; for (let i = from; i < lines.length && !/^#{1,3}\s/.test(lines[i].trim()); i++) if (lines[i].trim()) body.push(lines[i]); return body.filter((l) => l.includes('|')).length * 2 >= body.length ? '|' : ['\t', ';', ','].find((d) => body.filter((l) => l.includes(d)).length * 2 > body.length) || (body.some((l) => l.includes('|')) ? '|' : ','); };
  let by = between(0); for (const [i, l] of lines.entries()) { const head = /^#{1,3}\s+(.+?)\s*#*$/.exec(l.trim()); if (head) { out.push(cur = { name: head[1].replace(/^sheet\s*:\s*/i, '').replace(/^[“"']|[”"']$/g, ''), rows: [] }); by = between(i + 1); continue; } if (!l.trim()) { if (cur?.rows.length) cur.gap = (cur.gap || 0) + 1; continue; }
    if (!cur) out.push(cur = { name: 'Sheet1', rows: [] }); if (by === '|' && /^[\s|:-]+$/.test(l) && l.includes('-') && l.includes('|')) continue; for (; cur.gap > 0; cur.gap--) cur.rows.push([]); cur.rows.push(split(l, by)); }
  const used = new Set(); for (const s of out) { delete s.gap; const base = s.name.replace(/[\\/?*[\]:\s]+/g, ' ').replace(/^'+|'+$/g, '').trim().slice(0, 31) || 'Sheet'; let n = base; for (let i = 2; used.has(n.toLowerCase()); i++) n = base.slice(0, 27) + ' ' + i; used.add(n.toLowerCase()); s.name = n; }
  return out.filter((s, i) => s.rows.length || out.length === 1 || i === 0);
}
const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="4"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/><numFmt numFmtId="165" formatCode="&quot;$&quot;#,##0.00"/><numFmt numFmtId="166" formatCode="#,##0.00\\ &quot;€&quot;"/><numFmt numFmtId="167" formatCode="&quot;£&quot;#,##0.00"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE8EDF4"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="11">${[[0, 0, 0], [0, 1, 2], [4, 0, 0], [164, 0, 0], [9, 0, 0], [10, 0, 0], [165, 0, 0], [166, 0, 0], [167, 0, 0], [49, 0, 0], [3, 0, 0]].map(([n, f, l]) => `<xf numFmtId="${n}" fontId="${f}" fillId="${l}" borderId="0" xfId="0"${n ? ' applyNumberFormat="1"' : ''}${f ? ' applyFont="1" applyFill="1"' : ''}/>`).join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
const xmlOf = (p, ref, s, x) => { // one cell
  const a = `<${p}c r="${ref}"${s ? ` s="${s}"` : ''}`, val = (v) => (typeof v === 'number' ? ['', tidy(v)] : typeof v === 'boolean' ? [' t="b"', v ? '1' : '0'] : [' t="str"', esc(v)]);
  if (x.f !== undefined) { const g = x.got || {}, [t, v] = g.bad ? [' t="e"', g.bad] : 'v' in g ? val(g.v) : ['', '']; return `${a}${t}><${p}f>${esc(x.f)}</${p}f>${v === '' ? '' : `<${p}v>${v}</${p}v>`}</${p}c>`; }
  if (x.v === '' || x.v === undefined) return s ? a + '/>' : ''; if (typeof x.v === 'number') return `${a}><${p}v>${tidy(x.v)}</${p}v></${p}c>`;
  return `${a} t="inlineStr"><${p}is><${p}t xml:space="preserve">${esc(String(x.v).slice(0, 32000))}</${p}t></${p}is></${p}c>`;
};
// a sum over a column that holds no numbers, only names or dates: a last row often gets one under every column. day(cell): it is a date
function hollow(f, map, day) {
  const m = /^\s*(SUM|AVERAGE)\(\s*\$?([A-Z]{1,3})\$?(\d{1,7})\s*:\s*\$?([A-Z]{1,3})\$?(\d{1,7})\s*\)\s*$/i.exec(f), col = m?.[2].toUpperCase(); if (!m || col !== m[4].toUpperCase() || m[5] - m[3] > 5000) return false;
  let n = 0; for (let r = Number(m[3]); r <= Number(m[5]); r++) { const x = map.get(col + r); if (!x || (x.f === undefined && (x.v === '' || x.v === undefined))) continue; if (x.f !== undefined || (typeof x.v === 'number' && !(day(x, col + r) && /^s/i.test(m[1])))) return false; n++; }
  return n > 0;
}
const told = (list) => { // what the formulas gave, for the model
  const ok = list.filter((x) => 'v' in x.got), bad = list.filter((x) => x.got.bad), odd = list.filter((x) => x.got.unknown), none = list.filter((x) => x.none), name = (x) => (x.sheet ? `${x.sheet}!` : '') + x.ref;
  return [ok.length ? `The formulas give: ${ok.slice(-40).map((x) => `${name(x)} = ${typeof x.got.v === 'number' ? tidy(x.got.v) : word(x.got.v)}`).join('; ')}${ok.length > 40 ? ` (the last 40 of ${ok.length})` : ''}.` : '', bad.length ? `These give an error, put them right: ${bad.slice(0, 12).map((x) => `${name(x)} =${x.f} gives ${x.got.bad}`).join('; ')}.` : '', odd.length ? `These could not be worked out here, only Excel will: ${odd.slice(0, 12).map((x) => `${name(x)} =${x.f} (${x.got.unknown})`).join('; ')}. Function names have to be the English ones, with commas between the parts.` : '', none.length ? `These add up names or dates, not numbers: ${none.slice(0, 12).map(name).join(', ')}. Put that right: a word such as “Total” in the first cell of the row, and nothing in the others.` : ''].filter(Boolean).join('\n');
};
async function make(content) {
  const list = tables(content); if (!list.some((s) => s.rows.some((r) => r.some(Boolean)))) throw new Error('There is no table in “content”. Write one line for each row, with | between the cells.');
  const book = { names: list.map((s) => s.name), cells: {} }, forms = [];
  for (const s of list) { const m = book.cells[s.name] = new Map(); s.rows.forEach((row, r) => row.forEach((raw, c) => { const x = meaning(raw); m.set(at(r, c), { ...x, r, c }); })); s.map = m; }
  const solve = solver(book);
  const sheets = list.map((s) => {
    const first = s.rows[0] || [], head = s.rows.length > 1 && first.length > 1 && first.every((x) => x === '' || meaning(x).f === undefined && typeof meaning(x).v === 'string') && first.some(Boolean), wide = [];
    const rows = s.rows.map((row, r) => { const cs = row.map((_, c) => { const x = s.map.get(at(r, c)); let look = x.s || 0;
      if (x.f !== undefined) { x.got = solve(s.name, at(r, c)); forms.push({ sheet: list.length > 1 ? s.name : '', ref: at(r, c), f: x.f, got: x.got, none: hollow(x.f, s.map, (o) => o.date) }); for (let up = r - 1; up >= 0 && !look; up--) { const o = s.map.get(at(up, c)); if (o && typeof o.v === 'number' && o.s) look = o.s; else if (o?.look) look = o.look; else if (o && typeof o.v === 'string' && o.v && up) break; } if (!look && typeof x.got.v === 'number') { look = [...x.f.matchAll(/(?<![\w!$.])\$?([A-Za-z]{1,3})\$?(\d{1,7})(?![\w(])/g)].map((m) => { const o = s.map.get(m[1].toUpperCase() + m[2]); return o?.s || o?.look; }).find((k) => k >= 6 && k <= 8) || (Number.isInteger(x.got.v) ? 0 : 2); } x.look = look; }
      if (head && r === 0) look = 1; wide[c] = Math.max(wide[c] || 0, x.f !== undefined ? 11 : String(row[c]).length); return xmlOf('', at(r, c), look, x); }).join(''); return cs ? `<row r="${r + 1}">${cs}</row>` : ''; }).join('');
    const cols = wide.length ? `<cols>${wide.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${Math.min(60, Math.max(9, w + 2.7)).toFixed(1)}" customWidth="1"/>`).join('')}</cols>` : '';
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"${s === list[0] ? ' tabSelected="1"' : ''}>${head ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' : ''}</sheetView></sheetViews>${cols}<sheetData>${rows}</sheetData></worksheet>`;
  });
  const zip = new (require('jszip'))(), TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml', REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${TYPE}.sheet.main+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${TYPE}.worksheet+xml"/>`).join('')}<Override PartName="/xl/styles.xml" ContentType="${TYPE}.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`);
  zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`);
  zip.file('docProps/core.xml', CORE());
  zip.file('xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"><bookViews><workbookView/></bookViews><sheets>${list.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`);
  zip.file('xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="${REL}/styles" Target="styles.xml"/></Relationships>`);
  zip.file('xl/styles.xml', STYLES); sheets.forEach((x, i) => zip.file(`xl/worksheets/sheet${i + 1}.xml`, x));
  return { buf: await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }), says: [`${list.length > 1 ? `${list.length} sheets (${list.map((s) => s.name).join(', ')})` : 'One sheet'}, ${list.reduce((n, s) => n + s.rows.length, 0)} rows.`, told(forms)].filter(Boolean).join('\n') };
}
const MADE = 'A. I. Studio', CORE = (title = '') => { const t = new Date().toISOString().slice(0, 19) + 'Z'; return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">${title ? `<dc:title>${esc(title)}</dc:title>` : ''}<dc:creator>${MADE}</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${t}</dcterms:created></cp:coreProperties>`; };

// ---------- changing single cells ----------
// set: { 'B5': '12.50', 'Prices!C3': '=B3*2' }. Everything else in the file stays as it is, such as colours, widths and charts
async function change(buf, set) {
  const b = await open(buf), names = b.sheets.map((s) => s.name), by = new Map(names.map((n) => [n.toLowerCase(), n])), todo = new Map(), book = { names, cells: {} }, xml = {};
  for (const [key, raw] of Object.entries(set || {})) {
    const m = /^(?:(.+)!)?([^!]+)$/.exec(key.trim()), name = m[1] ? by.get(m[1].replace(/^'|'$/g, '').replace(/''/g, "'").toLowerCase()) : names[0], p = place(m[2]);
    if (!p) throw new Error(`“${key}” is not a cell. Name cells like B5, or Prices!B5 on another sheet.`); if (!name) throw new Error(`There is no sheet “${m[1]}”. The sheets are: ${names.join(', ')}.`);
    const x = raw === null ? { v: '' } : typeof raw === 'number' ? { v: raw } : typeof raw === 'boolean' ? { v: raw ? 'TRUE' : 'FALSE' } : meaning(raw); if (!todo.has(name)) todo.set(name, new Map()); todo.get(name).set(at(p.r, p.c), { ...x, raw: String(raw ?? ''), ...p });
  }
  if (!todo.size) throw new Error('Say in “cells” which cells get which value, such as {"B5": "12.50"}.');
  for (const s of b.sheets) { xml[s.name] = await part(b.zip, s.file); const m = book.cells[s.name] = cells(b, xml[s.name]); for (const [ref, x] of todo.get(s.name) || []) m.set(ref, { ...m.get(ref), v: x.v, f: x.f, none: undefined, ...(x.f === undefined ? {} : { v: undefined }) }); }
  const solve = solver(book), forms = [];
  for (const s of b.sheets) {
    const mine = todo.get(s.name) || new Map(), all = book.cells[s.name], x0 = xml[s.name], p = /<(\w+:)?worksheet/.exec(x0)?.[1] || '', left = new Map(mine);
    const cell = (ref, a, body) => { // a: what stood in the tag. Returns the cell as it is now
      const it = mine.get(ref), c = all.get(ref), s0 = attr(a, 's'); if (it) left.delete(ref);
      if (!it && c?.f === undefined) return null; if (!it && /<(?:\w+:)?f\s[^>]*t="(?:array|dataTable)"/.test(body || '')) return null;
      const got = c.f !== undefined ? solve(s.name, ref) : null; if (it && it.f !== undefined) forms.push({ sheet: b.sheets.length > 1 ? s.name : '', ref, f: it.f, got, none: hollow(it.f, all, (o, at) => (mine.has(at) ? mine.get(at).date : b.looks[o.s || 0] === 'd')) });
      let look = s0; if (it && look === undefined) { const up = all.get(at(it.r - 1, it.c)); if (up?.s && it.r) look = String(up.s); }
      const v = it?.date && b.looks[Number(look) || 0] !== 'd' ? { v: it.raw } : it && typeof it.v === 'number' && /%$/.test(it.raw) && b.looks[Number(look) || 0] !== '%' ? { v: it.raw } : it || c;
      return xmlOf(p, ref, look, c.f !== undefined ? { f: c.f, got } : v) || `<${p}c r="${ref}"/>`;
    };
    let r = -1; const have = new Set(), sorted = (o) => [...o].sort((x, y) => x[0] - y[0]).map((x) => x[1]).join('');
    const rowXml = (n, a, body) => { let c = -1; const cs = []; for (const m of (body || '').matchAll(CELLS)) { const q = place(attr(m[1], 'r') || ''); c = q ? q.c : c + 1; cs.push([c, cell(at(n, c), m[1], m[2]) ?? m[0]]); } for (const [ref, it] of left) if (it.r === n) cs.push([it.c, cell(ref, '', '')]); return `<${p}row${(a || ` r="${n + 1}"`).replace(/\sspans="[^"]*"/, '')}>${sorted(cs)}</${p}row>`; };
    const rows = []; for (const m of x0.matchAll(ROWS)) { r = Number(attr(m[1], 'r')) - 1 >= 0 ? Number(attr(m[1], 'r')) - 1 : r + 1; have.add(r); rows.push([r, rowXml(r, m[1], m[2])]); }
    for (const n of new Set([...left.values()].map((x) => x.r))) if (!have.has(n)) rows.push([n, rowXml(n, '', '')]);
    const data = `<${p}sheetData>${sorted(rows)}</${p}sheetData>`, now = x0.replace(new RegExp(`<${p}sheetData\\s*/>|<${p}sheetData(?:\\s[^>]*)?>[\\s\\S]*</${p}sheetData>`), () => data).replace(new RegExp(`<${p}dimension[^>]*/>`), '');
    b.zip.file(s.file, now);
  }
  // Excel works all of it out anew when it opens the file, and the list of the order it did that in no longer fits
  const chain = 'xl/calcChain.xml'; if (b.zip.file(chain)) { b.zip.remove(chain); for (const [f, re] of [['[Content_Types].xml', /<Override[^>]*calcChain[^>]*\/>/g], ['xl/_rels/workbook.xml.rels', /<Relationship\s[^>]*calcChain[^>]*\/>/g]]) b.zip.file(f, (await part(b.zip, f)).replace(re, '')); }
  const p = /<(\w+:)?workbook/.exec(b.wb)?.[1] || ''; let wb = b.wb.replace(new RegExp(`<${p}calcPr[^>]*?/>`), (m) => m.replace(/\sfullCalcOnLoad="[^"]*"/, '').replace(/\/>$/, ' fullCalcOnLoad="1"/>'));
  if (!/fullCalcOnLoad/.test(wb)) { const to = Math.max(...['sheets', 'functionGroups', 'externalReferences', 'definedNames'].map((n) => { const t = `</${p}${n}>`, i = wb.lastIndexOf(t); return i < 0 ? 0 : i + t.length; })); if (to) wb = wb.slice(0, to) + `<${p}calcPr fullCalcOnLoad="1"/>` + wb.slice(to); } b.zip.file('xl/workbook.xml', wb);
  const n = [...todo.values()].reduce((a, m) => a + m.size, 0);
  return { buf: await b.zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }), says: [`${n} cell${n > 1 ? 's' : ''} changed.`, told(forms)].filter(Boolean).join('\n') };
}

module.exports = { text, rows, make, change, unzip, part, esc, plain, attr, inner, CORE, MADE, meaning, _solver: solver, _moved: moved, _tables: tables, _kind: kind };
