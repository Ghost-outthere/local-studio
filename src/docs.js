// Documents in a folder: PDF, Word, Excel and PowerPoint as text a model can read, and Word, Excel and PDF files made from what it writes.
// Nothing is installed or sent for this. Excel is in sheets.js.
'use strict';
const fs = require('fs'), path = require('path');
const sheets = require('./sheets'), { esc, attr, plain } = sheets;

const KINDS = { '.pdf': 'PDF', '.docx': 'Word', '.docm': 'Word', '.xlsx': 'Excel', '.xlsm': 'Excel', '.pptx': 'PowerPoint' }, OLD = { '.doc': '.docx', '.xls': '.xlsx', '.ppt': '.pptx', '.xlsb': '.xlsx' };
const ext = (f) => path.extname(String(f || '')).toLowerCase(), kind = (f) => KINDS[ext(f)] || '', makes = (f) => /^\.(docx|xlsx|pdf)$/.test(ext(f));
const outdated = (f) => (OLD[ext(f)] ? `“${path.basename(f)}” is in an older format that cannot be read here. Ask the user to open it and save it as ${OLD[ext(f)]}.` : '');
const MOST = 50 * 1048576, PAGES = 400;

// ---------- PDF ----------
// What stands in one line on the page stays one line, and columns are kept apart: read piece by piece, “10” and “0.50” would become “100.50”
function page(items) {
  const lines = [], out = [];
  for (const it of items) { if (!it.str) continue; const [a, b, , , x, y] = it.transform, size = Math.hypot(a, b) || 10; if (Math.abs(b) > Math.abs(a)) { if (it.str.trim()) out.push(it.str.trim()); continue; } // written upwards, in the margin
    let l = lines.findLast((o) => Math.abs(o.y - y) < Math.max(2, Math.min(size, o.size) * 0.45)); if (!l) lines.push(l = { y, size, all: [] }); l.all.push({ x, w: it.width || 0, s: it.str, size }); }
  lines.sort((p, q) => q.y - p.y); let last = null;
  const text = lines.map((l) => { l.all.sort((p, q) => p.x - q.x); let s = '', end = null; for (const p of l.all) { const gap = end === null ? 0 : p.x - end; if (end !== null) s = gap > p.size * 1.6 ? s.trimEnd() + ' | ' : gap > p.size * 0.12 && !/\s$/.test(s) && !/^\s/.test(p.s) ? s + ' ' : s; s += p.s; end = Math.max(end ?? -1e9, p.x + p.w); } const apart = last !== null && last - l.y > l.size * 2.7 ? '\n' : ''; last = l.y; return s.trim() ? apart + s.replace(/\s+/g, ' ').trim() : ''; }).filter(Boolean).join('\n');
  return [text, ...out].filter(Boolean).join('\n');
}
async function pdf(buf) {
  const pages = []; let r;
  try { r = await require('pdf-parse/lib/pdf-parse.js')(new Uint8Array(buf), { max: PAGES, pagerender: async (p) => { let t = ''; try { t = page((await p.getTextContent({ normalizeWhitespace: true, disableCombineTextItems: true })).items); } catch {} pages.push(t); return t; } }); } // a copy: Electron's main process reads Node's own buffers wrongly
  catch (e) { throw new Error(/password/i.test(e.name + e.message) ? 'This PDF is protected by a password.' : 'This PDF is damaged and cannot be read.'); }
  const words = pages.join('').replace(/\s/g, '').length, n = r.numpages;
  return { pages: n, scan: words < 12 * Math.max(1, pages.length), text: pages.map((t, i) => (n > 1 ? `--- Page ${i + 1} of ${n} ---\n` : '') + (t || '(no text on this page)')).join('\n\n') + (n > PAGES ? `\n\n(Only the first ${PAGES} pages are read.)` : '') };
}
// Paper that was scanned has no words in it. Its pages are drawn in a window nobody sees, for a model that can look at pictures
async function draw(abs, from = 1, most = 3, signal) {
  const { BrowserWindow, session } = require('electron'), url = require('url').pathToFileURL(abs).href, ses = session.fromPartition('pdf-' + require('crypto').randomUUID()), out = [], sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !(d.url.replace(/#.*$/, '') === url || /^(chrome-extension|chrome|data|blob|devtools):/i.test(d.url)) })); // an address inside the file is not visited
  for (let n = from; n < from + most; n++) {
    if (signal?.aborted) throw new Error('Stopped.'); const w = new BrowserWindow({ show: false, width: 1000, height: 1300, frame: false, focusable: false, skipTaskbar: true, webPreferences: { offscreen: true, plugins: true, sandbox: true, session: ses } });
    try {
      w.webContents.setWindowOpenHandler(() => ({ action: 'deny' })); await w.loadURL(`${url}#toolbar=0&navpanes=0&view=Fit&page=${n}`); let img = null;
      for (let i = 0; i < 12 && !img; i++) { await sleep(400); const p = await w.webContents.capturePage(), box = paper(p); if (box && i > 1) img = p.crop(box); } if (!img) break;
      const s = img.getSize(); out.push((Math.max(s.width, s.height) > 1280 ? img.resize({ height: 1280, quality: 'good' }) : img).toJPEG(82).toString('base64'));
    } finally { w.destroy(); }
  }
  return out;
}
// where the sheet of paper is, on the dark table the viewer lays it on
function paper(img) {
  const { width: W, height: H } = img.getSize(), b = img.toBitmap(); if (!W || b.length < W * H * 4) return null; const dark = (x, y) => { const i = (Math.floor(y) * W + Math.floor(x)) * 4; return b[i] < 60 && b[i + 1] < 60 && b[i + 2] < 60 && Math.abs(b[i] - b[i + 2]) < 6; };
  const col = (x) => { let n = 0; for (let k = 1; k < 40; k++) if (!dark(x, H * k / 40)) n++; return n > 20; }, row = (y) => { let n = 0; for (let k = 1; k < 40; k++) if (!dark(W * k / 40, y)) n++; return n > 12; };
  let l = 0, r = W - 20, t = 0, d = H - 1; while (l < r && !col(l)) l++; while (r > l && !col(r)) r--; while (t < d && !row(t)) t++; while (d > t && !row(d)) d--; return r - l > 150 && d - t > 150 ? { x: l, y: t, width: r - l + 1, height: d - t + 1 } : null;
}

// ---------- Word ----------
// HTML as mammoth writes it, as lines: headings, lists and tables can still be told apart
function lines(html) {
  let out = '', row = null; const lists = [], add = (s) => { if (row) row[row.length - 1] += s; else out += s; };
  for (const m of html.matchAll(/<(\/?)(\w+)[^>]*>|([^<]+)/g)) {
    if (m[3] !== undefined) { add(plain(m[3]).replace(/\u00a0/g, ' ')); continue; } const end = !!m[1], t = m[2].toLowerCase();
    if (t === 'tr') { if (end && row) { const r = row; row = null; out += `| ${r.map((c) => c.replace(/\s*\n\s*/g, ' / ').replace(/^ \/ | \/ $/g, '').trim()).join(' | ')} |\n`; } else if (!row) row = []; } else if ((t === 'td' || t === 'th') && !end) { if (row) row.push(''); }
    else if (t === 'table') add(end ? '\n' : '\n\n'); else if (t === 'ul' || t === 'ol') { if (end) { lists.pop(); if (!lists.length) add('\n'); } else lists.push({ n: t === 'ol' ? 1 : 0 }); }
    else if (t === 'li' && !end) { const l = lists.at(-1) || { n: 0 }; add(`\n${'  '.repeat(Math.max(0, lists.length - 1))}${l.n ? l.n++ + '. ' : '- '}`); } else if (/^h[1-6]$/.test(t)) add(end ? '\n\n' : '\n\n' + '#'.repeat(Number(t[1])) + ' '); else if (t === 'p') add(end ? '\n\n' : ''); else if (t === 'br') add('\n');
  }
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
const letters = (xml) => [...xml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)].map((p) => [...p[0].matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:(tab|br)\b[^>]*>/g)].map((m) => (m[2] ? ' ' : plain(m[1]))).join('').trim()).filter(Boolean).join(' / ');
async function word(buf) {
  let html; try { html = (await require('mammoth').convertToHtml({ buffer: buf }, { convertImage: require('mammoth').images.imgElement(async () => ({ src: '' })) })).value; } catch { throw new Error('This file is damaged, or protected by a password.'); }
  const zip = await sheets.unzip(buf), edge = async (what) => [...new Set(await Promise.all(Object.keys(zip.files).filter((f) => new RegExp(`^word/${what}\\d*\\.xml$`).test(f)).map(async (f) => letters(await sheets.part(zip, f)))))].filter((t) => t && !/^\d+$/.test(t)).join(' / ');
  const top = await edge('header'), foot = await edge('footer');
  return { text: [top && `(At the top of the pages: ${top})`, lines(html), foot && `(At the bottom of the pages: ${foot})`].filter(Boolean).join('\n\n') };
}
async function slides(buf) {
  const zip = await sheets.unzip(buf), n = (f) => Number(/(\d+)\.xml$/.exec(f)[1]), all = Object.keys(zip.files).filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f)).sort((a, b) => n(a) - n(b)); if (!all.length) throw new Error('This file is damaged, or protected by a password.');
  const paras = (xml) => [...xml.matchAll(/<a:p(?:\s[^>]*)?>([\s\S]*?)<\/a:p>/g)].map((p) => [...p[1].matchAll(/<a:t(?:\s[^>]*)?>([^<]*)<\/a:t>/g)].map((m) => plain(m[1])).join('')).map((t) => t.trim()).filter(Boolean), out = [];
  for (const [i, f] of all.entries()) { const rel = await sheets.part(zip, f.replace('slides/', 'slides/_rels/') + '.rels'), note = /Target="\.\.\/(notesSlides\/[^"]+)"/.exec(rel)?.[1], said = note ? paras(await sheets.part(zip, 'ppt/' + note)).filter((t) => !/^\d+$/.test(t)) : []; out.push(`--- Slide ${i + 1} of ${all.length} ---\n${paras(await sheets.part(zip, f)).join('\n') || '(no text)'}${said.length ? `\nNotes: ${said.join(' ')}` : ''}`); }
  return { text: out.join('\n\n'), pages: all.length };
}

// ---------- reading ----------
const kept = new Map(); // the last few, as a long one is read in parts: path → { key, got }
async function read(abs, as = abs) { // as: its own name, for a copy that lies under another one
  const st = fs.statSync(abs), key = `${st.size}/${st.mtimeMs}`, k = kindOf(as), name = path.basename(as); if (!k) throw new Error(outdated(as) || `“${name}” is not a document that can be read.`);
  const was = kept.get(abs); if (was?.key === key) return was.got; if (st.size > MOST) throw new Error(`“${name}” is too big to be read here (${Math.round(st.size / 1048576)} MB).`); if (!st.size) throw new Error(`“${name}” is empty: it has 0 bytes.`);
  let got; try { const buf = await fs.promises.readFile(abs); got = { kind: k, ...(await (k === 'PDF' ? pdf : k === 'Word' ? word : k === 'Excel' ? sheets.text : slides)(buf)) }; } catch (e) { throw new Error(/^This /.test(e.message) ? e.message.replace('This file', `“${name}”`).replace('This PDF', `“${name}”`) : `“${name}” cannot be read: ${e.message}`); }
  kept.delete(abs); kept.set(abs, { key, got }); if (kept.size > 12) kept.delete(kept.keys().next().value); return got;
}
const kindOf = kind;

// ---------- what a model writes, in pieces ----------
const flat = (runs) => runs.map((r) => r.text).join('');
function inline(t, more = {}) {
  const out = [], push = (text, o = {}) => { if (text) out.push({ text: text.replace(/\\([\\`*_{}[\]()#+.!|-])/g, '$1'), ...more, ...o }); }; let from = 0;
  for (const m of t.matchAll(/(?<!\\)(?:`([^`]+)`|\*\*(?=\S)(.+?)(?<=\S)\*\*|(?<!\w)__(?=\S)(.+?)(?<=\S)__(?!\w)|\*(?=[^\s*])(.+?)(?<=[^\s*])\*(?!\*)|(?<!\w)_(?=[^\s_])(.+?)(?<=[^\s_])_(?!\w)|\[([^\]]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)|<br\s*\/?>)/g)) {
    push(t.slice(from, m.index)); from = m.index + m[0].length;
    if (m[1]) out.push({ text: m[1], ...more, code: true }); else if (m[2] || m[3]) out.push(...inline(m[2] || m[3], { ...more, b: true })); else if (m[4] || m[5]) out.push(...inline(m[4] || m[5], { ...more, i: true })); else if (m[6]) out.push(...inline(m[6], { ...more, href: m[7] })); else out.push({ text: '\n', ...more });
  }
  push(t.slice(from)); return out;
}
function blocks(md) {
  const out = [], ls = String(md ?? '').replace(/\r\n?/g, '\n').split('\n'); let para = [], list = 0;
  const end = () => { if (para.length) out.push({ t: 'p', runs: inline(para.map((l) => (/ {2}$|\\$/.test(l) ? l.replace(/\\$/, '').trimEnd() + '<br>' : l.trim() + ' ')).join('').trim()) }); para = []; };
  for (let i = 0; i < ls.length; i++) {
    const l = ls[i], s = l.trim(); let m;
    if (!s) { end(); continue; }
    if ((m = /^(```+|~~~+)/.exec(s))) { end(); const body = []; while (++i < ls.length && !ls[i].trim().startsWith(m[1])) body.push(ls[i]); out.push({ t: 'code', text: body.join('\n') }); continue; }
    if ((m = /^(#{1,6})\s+(.*?)\s*#*$/.exec(s))) { end(); list++; out.push({ t: 'h', n: m[1].length, runs: inline(m[2]) }); continue; }
    if (/^(\*\s*){3,}$|^(-\s*){3,}$|^(_\s*){3,}$/.test(s)) { end(); out.push({ t: 'hr' }); continue; }
    if (/^\\?(pagebreak|newpage)$/i.test(s) || /^<!--\s*pagebreak\s*-->$/i.test(s)) { end(); out.push({ t: 'break' }); continue; }
    if (s.includes('|') && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-*:?\s*)*\|?\s*$/.test(ls[i + 1] || '') && ls[i + 1].includes('-')) {
      end(); const cut = (x) => x.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|')), side = cut(ls[i + 1]).map((c) => (/^:.*:$/.test(c) ? 'center' : /:$/.test(c) ? 'right' : '')), rows = [cut(s)]; i++;
      while (ls[i + 1]?.trim() && ls[i + 1].includes('|')) rows.push(cut(ls[++i])); const n = Math.max(...rows.map((r) => r.length)); out.push({ t: 'table', side, rows: rows.map((r) => Array.from({ length: n }, (_, c) => inline(r[c] || ''))) }); continue;
    }
    if ((m = /^(\s*)(?:([-*+•])|(\d{1,4})[.)])\s+(.*)$/.exec(l))) { end(); const was = out.at(-1), ord = !!m[3]; if (was?.t !== 'li') list++; const deep = Math.min(4, Math.floor(m[1].replace(/\t/g, '    ').length / 2)); out.push({ t: 'li', ord, n: Number(m[3]) || 1, level: was?.t === 'li' ? Math.min(deep, was.level + 1) : 0, list, runs: inline(m[4].replace(/^\[( |x)\]\s+/i, (_, x) => (x.trim() ? '☑ ' : '☐ '))) }); continue; }
    if (/^>/.test(s)) { end(); const q = [s.replace(/^>\s?/, '')]; while (/^\s*>/.test(ls[i + 1] || '')) q.push(ls[++i].trim().replace(/^>\s?/, '')); out.push({ t: 'quote', runs: inline(q.join(' ')) }); continue; }
    const li = out.at(-1); if (/^\s{2,}/.test(l) && li?.t === 'li' && !para.length && ls[i - 1]?.trim()) { li.runs.push({ text: ' ' }, ...inline(s)); continue; }
    para.push(l);
  }
  end(); return out;
}
const titleOf = (bs, abs) => flat(bs.find((b) => b.t === 'h')?.runs || []) || path.parse(abs).name;

// ---------- making a Word file ----------
const FONT = '<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/>', NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"', HEADX = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const wstyle = (id, name, ppr, rpr, more = '') => `<w:style w:type="paragraph" w:styleId="${id}"${id === 'Normal' ? ' w:default="1"' : ''}><w:name w:val="${name}"/>${id === 'Normal' ? '' : `<w:basedOn w:val="Normal"/>${more}`}<w:qFormat/><w:pPr>${ppr}</w:pPr><w:rPr>${rpr}</w:rPr></w:style>`;
const WSTYLES = `${HEADX}<w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr>${FONT}<w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="140" w:line="269" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>${wstyle('Normal', 'Normal', '', '')}${[[1, 34, 320, 140], [2, 28, 280, 110], [3, 24, 220, 90], [4, 22, 180, 70]].map(([n, z, a, b]) => wstyle(`Heading${n}`, `heading ${n}`, `<w:keepNext/><w:keepLines/><w:spacing w:before="${a}" w:after="${b}"/><w:outlineLvl w:val="${n - 1}"/>`, `<w:b/><w:color w:val="1F3552"/><w:sz w:val="${z}"/><w:szCs w:val="${z}"/>`, '<w:next w:val="Normal"/>')).join('')}${wstyle('ListParagraph', 'List Paragraph', '<w:spacing w:after="60"/>', '')}${wstyle('Quote', 'Quote', '<w:pBdr><w:left w:val="single" w:sz="18" w:space="10" w:color="C9D3E0"/></w:pBdr><w:ind w:left="360"/>', '<w:i/><w:color w:val="4A5568"/>')}${wstyle('Code', 'Code', '<w:shd w:val="clear" w:color="auto" w:fill="F3F5F8"/><w:spacing w:after="0" w:line="240" w:lineRule="auto"/>', '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:sz w:val="19"/>')}</w:styles>`;
const ABS = (id, ord) => `<w:abstractNum w:abstractNumId="${id}"><w:multiLevelType w:val="hybridMultilevel"/>${[0, 1, 2, 3, 4].map((l) => `<w:lvl w:ilvl="${l}"><w:start w:val="1"/><w:numFmt w:val="${ord ? ['decimal', 'lowerLetter', 'lowerRoman', 'decimal', 'lowerLetter'][l] : 'bullet'}"/><w:lvlText w:val="${ord ? `%${l + 1}.` : ['•', '–', '•', '–', '•'][l]}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${(l + 1) * 420}" w:hanging="320"/></w:pPr></w:lvl>`).join('')}</w:abstractNum>`;
async function makeWord(md, abs) {
  const bs = blocks(md), links = [], nums = []; if (!bs.length) throw new Error('“content” is empty.');
  const run = (r, more = '') => { const pr = `${r.b ? '<w:b/>' : ''}${r.i ? '<w:i/>' : ''}${r.href ? '<w:color w:val="1F5FBF"/><w:u w:val="single"/>' : ''}${more}`, font = r.code ? '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>' : '', x = `<w:r>${font || pr ? `<w:rPr>${font}${pr}</w:rPr>` : ''}${r.text.split('\n').map((t) => (t ? `<w:t xml:space="preserve">${esc(t)}</w:t>` : '')).join('<w:br/>')}</w:r>`; if (!r.href) return x; links.push(r.href); return `<w:hyperlink r:id="rLink${links.length}">${x}</w:hyperlink>`; };
  const para = (runs, ppr = '', more = '') => `<w:p>${ppr ? `<w:pPr>${ppr}</w:pPr>` : ''}${runs.map((r) => run(r, more)).join('')}</w:p>`, style = (s) => `<w:pStyle w:val="${s}"/>`;
  const num = (b) => { const key = `${b.list}/${b.ord}`; let i = nums.findIndex((n) => n.key === key); if (i < 0) i = nums.push({ key, ord: b.ord, from: b.n }) - 1; return i + 1; };
  const body = bs.map((b, i) => {
    if (b.t === 'h') return para(b.runs, style(`Heading${Math.min(4, b.n)}`)); if (b.t === 'p') return para(b.runs); if (b.t === 'quote') return para(b.runs, style('Quote'));
    if (b.t === 'li') return para(b.runs, `${style('ListParagraph')}<w:numPr><w:ilvl w:val="${b.level}"/><w:numId w:val="${num(b)}"/></w:numPr>${bs[i + 1]?.t !== 'li' ? '<w:spacing w:after="140"/>' : ''}`);
    if (b.t === 'code') return b.text.split('\n').map((t) => para([{ text: t }], style('Code'))).join('') + '<w:p><w:pPr><w:spacing w:after="60"/></w:pPr></w:p>';
    if (b.t === 'hr') return '<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="C9D3E0"/></w:pBdr></w:pPr></w:p>'; if (b.t === 'break') return '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
    const n = b.rows[0].length, len = Array.from({ length: n }, (_, c) => Math.min(48, Math.max(6, ...b.rows.map((r) => flat(r[c]).length)))), sum = len.reduce((x, y) => x + y, 0), wide = len.map((w) => Math.round(9360 * w / sum)), figures = Array.from({ length: n }, (_, c) => b.rows.length > 1 && b.rows.slice(1).every((r) => /^$|^[-+($€£]*\s*\d[\d.,\s]*\s*[%$€£)]*$/.test(flat(r[c]).trim())));
    return `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((s) => `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="C9D3E0"/>`).join('')}</w:tblBorders><w:tblCellMar><w:top w:w="50" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:bottom w:w="50" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${wide.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>${b.rows.map((r, i) => `<w:tr><w:trPr><w:cantSplit/>${i ? '' : '<w:tblHeader/>'}</w:trPr>${r.map((c, j) => `<w:tc><w:tcPr><w:tcW w:w="${wide[j]}" w:type="dxa"/>${i ? '' : '<w:shd w:val="clear" w:color="auto" w:fill="E8EDF4"/>'}</w:tcPr>${para(c, `<w:spacing w:after="0"/>${b.side[j] === 'center' ? '<w:jc w:val="center"/>' : b.side[j] === 'right' || figures[j] ? '<w:jc w:val="right"/>' : ''}`, i ? '' : '<w:b/>')}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl><w:p><w:pPr><w:spacing w:after="60"/></w:pPr></w:p>`;
  }).join('');
  const zip = new (require('jszip'))(), T = 'application/vnd.openxmlformats-officedocument.wordprocessingml', R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', PK = 'http://schemas.openxmlformats.org/package/2006';
  zip.file('[Content_Types].xml', `${HEADX}<Types xmlns="${PK}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${T}.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${T}.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="${T}.numbering+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`);
  zip.file('_rels/.rels', `${HEADX}<Relationships xmlns="${PK}/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="${PK}/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`);
  zip.file('docProps/core.xml', sheets.CORE(titleOf(bs, abs))); zip.file('word/styles.xml', WSTYLES);
  zip.file('word/numbering.xml', `${HEADX}<w:numbering ${NS}>${ABS(0, false)}${ABS(1, true)}${nums.map((n, i) => `<w:num w:numId="${i + 1}"><w:abstractNumId w:val="${n.ord ? 1 : 0}"/>${n.ord ? `<w:lvlOverride w:ilvl="0"><w:startOverride w:val="${n.from}"/></w:lvlOverride>` : ''}</w:num>`).join('')}</w:numbering>`);
  zip.file('word/_rels/document.xml.rels', `${HEADX}<Relationships xmlns="${PK}/relationships"><Relationship Id="rId1" Type="${R}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${R}/numbering" Target="numbering.xml"/>${links.map((l, i) => `<Relationship Id="rLink${i + 1}" Type="${R}/hyperlink" Target="${esc(l)}" TargetMode="External"/>`).join('')}</Relationships>`);
  zip.file('word/document.xml', `${HEADX}<w:document ${NS}><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

// ---------- making a PDF ----------
function html(md, abs) {
  const bs = blocks(md), run = (r) => { let x = esc(r.text).replace(/\n/g, '<br>'); if (r.code) x = `<code>${x}</code>`; if (r.i) x = `<i>${x}</i>`; if (r.b) x = `<b>${x}</b>`; return r.href ? `<a href="${esc(r.href)}">${x}</a>` : x; }, all = (rs) => rs.map(run).join(''); let out = ''; const open = [];
  const shut = (n) => { while (open.length > n) out += `</li></${open.pop()}>`; };
  for (const b of bs) {
    if (b.t === 'li') { if (open.length > b.level + 1) shut(b.level + 1); if (open.length === b.level + 1) { if (open.at(-1) === (b.ord ? 'ol' : 'ul')) out += '</li>'; else shut(b.level); } while (open.length < b.level + 1) { open.push(b.ord ? 'ol' : 'ul'); out += b.ord ? `<ol start="${b.n}">` : '<ul>'; } out += `<li>${all(b.runs)}`; continue; }
    shut(0); out += b.t === 'h' ? `<h${b.n}>${all(b.runs)}</h${b.n}>` : b.t === 'p' ? `<p>${all(b.runs)}</p>` : b.t === 'quote' ? `<blockquote>${all(b.runs)}</blockquote>` : b.t === 'code' ? `<pre>${esc(b.text)}</pre>` : b.t === 'hr' ? '<hr>' : b.t === 'break' ? '<div class="brk"></div>' : `<table><thead><tr>${b.rows[0].map((c) => `<th>${all(c)}</th>`).join('')}</tr></thead><tbody>${b.rows.slice(1).map((r) => `<tr>${r.map((c, i) => `<td${b.side[i] === 'right' || (!b.side[i] && /^[-+($€£]*\s*\d[\d.,\s]*\s*[%$€£)]*$/.test(flat(c).trim())) ? ' class="n"' : b.side[i] === 'center' ? ' class="c"' : ''}>${all(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  }
  shut(0); if (!bs.length) throw new Error('“content” is empty.');
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${esc(titleOf(bs, abs))}</title><style>body{font:11pt/1.45 Calibri,"Segoe UI",sans-serif;color:#1a1f27;margin:0}h1,h2,h3,h4,h5,h6{color:#1f3552;line-height:1.25;margin:1.2em 0 .5em;break-after:avoid}h1{font-size:19pt}h2{font-size:15pt}h3{font-size:12.5pt}h4,h5,h6{font-size:11pt}h1:first-child{margin-top:0}p{margin:0 0 .7em}ul,ol{margin:0 0 .8em;padding-left:1.5em}li{margin:.15em 0}table{border-collapse:collapse;width:100%;margin:.3em 0 1em}th,td{border:1px solid #c9d3e0;padding:.3em .55em;text-align:left;vertical-align:top}th{background:#e8edf4}tr{break-inside:avoid}.n{text-align:right}.c{text-align:center}pre,code{font-family:Consolas,monospace;font-size:.92em;background:#f3f5f8}pre{padding:.7em;white-space:pre-wrap;overflow-wrap:anywhere}blockquote{margin:0 0 .8em;padding-left:.9em;border-left:3px solid #c9d3e0;color:#4a5568}hr{border:0;border-top:1px solid #c9d3e0;margin:1.2em 0}.brk{break-after:page}a{color:#1f5fbf}</style>${out}`;
}
async function makePdf(md, abs) {
  const { BrowserWindow, session } = require('electron'), page = html(md, abs), ses = session.fromPartition('print-' + require('crypto').randomUUID()); // no address in the text can be fetched
  const tmp = path.join(require('os').tmpdir(), `ls-print-${require('crypto').randomUUID()}.html`); // a long text does not fit into an address
  ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: d.url !== require('url').pathToFileURL(tmp).href })); fs.writeFileSync(tmp, page);
  const w = new BrowserWindow({ show: false, focusable: false, skipTaskbar: true, webPreferences: { session: ses, sandbox: true, javascript: false } });
  try { await w.loadFile(tmp); return await w.webContents.printToPDF({ printBackground: true, pageSize: 'Letter', margins: { top: 0.8, bottom: 0.8, left: 0.85, right: 0.85 }, displayHeaderFooter: false }); } finally { w.destroy(); try { fs.unlinkSync(tmp); } catch {} }
}
// Returns { buf, says }: the file, and what the model should know about it
async function make(abs, content) {
  const e = ext(abs); if (e === '.xlsx') return sheets.make(content); if (e === '.docx') return { buf: await makeWord(content, abs), says: '' }; if (e === '.pdf') return { buf: await makePdf(content, abs), says: '' };
  throw new Error('Only .docx, .xlsx and .pdf files can be made like this.');
}
// Was it made here? Then it has no look of its own that would be lost when it is written anew
async function ours(abs) { try { const buf = fs.readFileSync(abs); if (ext(abs) === '.pdf') return false; return (await sheets.part(await sheets.unzip(buf), 'docProps/core.xml')).includes(`<dc:creator>${sheets.MADE}</dc:creator>`); } catch { return false; } }

// ---------- changing words in a Word file ----------
// Everything else stays: only the letters inside the paragraph are exchanged, and they keep the look of the place where they begin
async function reword(buf, was, now) {
  const zip = await sheets.unzip(buf), files = Object.keys(zip.files).filter((f) => /^word\/(document|header\d*|footer\d*)\.xml$/.test(f)), soft = (t) => t.replace(/^\s*(?:#{1,6}|[-*•]|\d+[.)])\s+/, '').replace(/\*\*|__|`/g, '').replace(/^\|\s*|\s*\|$/g, '').trim(); let hits = [];
  if (!files.length) throw new Error('This is not a Word file.'); const xml = {}; for (const f of files) xml[f] = await sheets.part(zip, f);
  const find = (t) => files.flatMap((f) => [...xml[f].matchAll(/<w:p(?:\s[^>]*)?>(?:(?!<w:p[\s>])[\s\S])*?<\/w:p>/g)].flatMap((p) => { const ts = [...p[0].matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>/g)].map((m) => ({ at: m.index, len: m[0].length, text: m[1] === undefined ? '\t' : plain(m[1]), tab: m[1] === undefined })), all = ts.map((x) => x.text).join(''), out = []; for (let i = all.indexOf(t); i >= 0; i = all.indexOf(t, i + t.length)) out.push({ f, p, ts, i }); return out; }));
  let a = String(was ?? ''), b = String(now ?? ''); if (a.trim()) hits = find(a); if (!hits.length && soft(a)) { a = soft(a); b = soft(b); hits = find(a); }
  if (!hits.length) throw new Error(/\n|\|/.test(a.trim()) ? 'old_text was not found. In a Word file one change has to stay inside one paragraph or one cell of a table: change one after the other.' : 'old_text was not found in the file. Read the file again and copy the text exactly.'); if (hits.length > 1) throw new Error(`old_text appears ${hits.length} times; add more surrounding words so it matches once.`);
  const { f, p, ts, i } = hits[0], end = i + a.length, t = (s) => `<w:t xml:space="preserve">${s.split('\n').map(esc).join('</w:t><w:br/><w:t xml:space="preserve">')}</w:t>`; let pos = 0, out = p[0], shift = 0, put = false;
  for (const x of ts) { const from = pos, to = pos += x.text.length; if (to <= i || from >= end) continue; const s = x.text.slice(0, Math.max(0, i - from)) + (put ? '' : b) + x.text.slice(Math.min(x.text.length, end - from)); put = true; const piece = t(s); out = out.slice(0, x.at + shift) + piece + out.slice(x.at + shift + x.len); shift += piece.length - x.len; }
  zip.file(f, xml[f].slice(0, p.index) + out + xml[f].slice(p.index + p[0].length)); return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

module.exports = { kind, makes, outdated, read, draw, make, ours, reword, change: sheets.change, _page: page, _blocks: blocks, _inline: inline, _html: html, _lines: lines };
