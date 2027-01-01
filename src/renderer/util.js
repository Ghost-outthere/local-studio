/* Shared helpers: DOM builder, icons, markdown, modals, popovers. No dependencies. */
'use strict';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const api = (ch, arg) => window.ls.call(ch, arg);

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v;
    else if (k in el && k !== 'list') { try { el[k] = v; } catch { el.setAttribute(k, v); } }
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}
// why a reply that used many tools paused (agent.js); for the PC and the phone
const pausedText = (m) => (!m?.paused ? '' : m.paused.why === 'same' ? 'Paused: the last steps only repeated earlier ones. Continue, or say what to do differently.' : m.paused.why === 'job' ? 'Paused so that the GPU job can run. Go on when it is done.' : `Paused after ${m.paused.steps} steps, so that a long job does not run on without you. Nothing is lost.`);
const clear = (el) => { while (el.firstChild) el.removeChild(el.firstChild); return el; };

const ICONS = {
  target: '<circle cx="12" cy="12" r="9.5"/><circle cx="12" cy="12" r="5.5"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/>',
  globe: '<circle cx="12" cy="12" r="9.5"/><path d="M2.5 12h19M12 2.5c5.4 5.6 5.4 13.4 0 19M12 2.5c-5.4 5.6-5.4 13.4 0 19"/>',
  users: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8',
  plus: 'M5 12h14M12 5v14',
  trend: 'M22 7l-8.5 8.5-5-5L2 17M16 7h6v6',
  camera: 'M14.5 4h-5L7.5 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3.5zM12 16.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z',
  home: 'M3 11l9-8 9 8M5 9.5V21h5v-6h4v6h5V9.5',
  shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6Z',
  film: 'M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1ZM8 4v16M16 4v16M4 9.3h4M4 14.7h4M16 9.3h4M16 14.7h4',
  image: 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM8.5 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM21 15l-5-5L5 21',
  slash: 'M7 21 17 3',
  star: 'M12 2.5l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.4 6.1 20.5l1.2-6.5L2.5 9.4l6.6-.9Z',
  branch: 'M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM18 9a9 9 0 0 1-9 9',
  send: 'M12 19V5M5 12l7-7 7 7',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3.5 7 8.5 6 8.5-6"/>',
  stop: '<rect x="6.5" y="6.5" width="11" height="11" rx="2" fill="currentColor"/>',
  clip: 'm21.4 11.1-9.2 9.2a6 6 0 0 1-8.5-8.5l8.6-8.6A4 4 0 1 1 18 8.8l-8.6 8.6a2 2 0 0 1-2.8-2.8l8.5-8.5',
  trash: 'M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6',
  edit: 'M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  refresh: 'M3 12a9 9 0 0 1 15-6.7L21 8M21 3v5h-5M21 12a9 9 0 0 1-15 6.7L3 16M3 21v-5h5',
  down: 'm6 9 6 6 6-6',
  right: 'm9 6 6 6-6 6',
  sliders: '<path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="18" r="2"/>',
  sidebar: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  plug: 'M12 22v-5M9 8V2M15 8V2M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z',
  sparkles: 'M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9ZM19 3v4M21 5h-4',
  box: 'M21 8l-9-5-9 5v8l9 5 9-5ZM3 8l9 5 9-5M12 13v8',
  cpu: '<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 0 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 0 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 0 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 0 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/>',
  eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  tool: 'M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-7.9 7.9l-6.9 6.9a2.1 2.1 0 0 1-3-3l6.9-6.9a6 6 0 0 1 7.9-7.9Z',
  bulb: 'M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7c.6.5 1 1.2 1 2V18h6v-1.3c0-.8.4-1.5 1-2A7 7 0 0 0 12 2Z',
  alert: 'M12 9v4M12 17h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z',
  check: 'M20 6 9 17l-5-5',
  x: 'M18 6 6 18M6 6l12 12',
  pin: 'M12 17v5M9 3h6l-1 7 3 3v2H7v-2l3-3Z',
  download: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3',
  play: '<path d="M7 4l13 8-13 8Z" fill="currentColor"/>',
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z',
  chat: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z',
  dots: '<circle cx="5" cy="12" r="1.4" fill="currentColor"/><circle cx="12" cy="12" r="1.4" fill="currentColor"/><circle cx="19" cy="12" r="1.4" fill="currentColor"/>',
  frame: 'M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2M12 9v6M9 12h6',
  cloud: 'M17.5 19a4.5 4.5 0 1 0-1.4-8.8A6 6 0 1 0 6 18.5c.5.3 1 .5 1.5.5Z',
  bolt: 'M13 2 3 14h9l-1 8 10-12h-9Z',
  book: 'M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5ZM4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5',
  music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
  mic: '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v4"/>',
  speaker: 'M11 5 6 9H2v6h4l5 4ZM15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14',
  file: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8ZM14 2v6h6M8 13h8M8 17h6',
};
function icon(name, size = 16) {
  const d = ICONS[name] || '';
  const inner = d.startsWith('<') ? d : `<path d="${d}"/>`;
  const s = document.createElement('span');
  s.className = 'ico';
  s.innerHTML = `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;
  return s;
}

// ---------- formatting ----------
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
function fmtSize(gb) { return gb >= 100 ? Math.round(gb) + ' GB' : gb >= 1 ? gb.toFixed(1) + ' GB' : Math.round(gb * 1024) + ' MB'; }
function ago(ts) {
  const d = (Date.now() - new Date(ts).getTime()) / 1000;
  if (d < 60) return 'just now';
  if (d < 3600) return Math.floor(d / 60) + ' min ago';
  if (d < 86400) return Math.floor(d / 3600) + ' h ago';
  if (d < 86400 * 7) return Math.floor(d / 86400) + ' d ago';
  return new Date(ts).toLocaleDateString();
}
const when = (ts) => new Date(ts).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

// ---------- markdown (escape first, so output is always safe) ----------
function md(src) {
  const codes = [];
  src = String(src || '').replace(/```([\w+#.-]*)[^\n]*\n([\s\S]*?)(?:```|$)/g, (m, lang, code) => {
    codes.push({ lang, code: code.replace(/\n$/, '') });
    return `\n\u0001C${codes.length - 1}\u0001\n`;
  });
  const inlines = [];
  const inline = (raw) => {
    let t = esc(raw);
    t = t.replace(/`([^`\n]+)`/g, (m, c) => { inlines.push(`<code>${c}</code>`); return `\u0002${inlines.length - 1}\u0002`; });
    t = t.replace(/!\[([^\]\n]*)\]\((https?:\/\/[^\s)]+)\)/g, (m, name, url) => `<a href="${url}" data-ext>${name.trim() || 'picture'}</a>`); // a picture from the internet is never loaded by itself
    t = t.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)/g, '<a href="$2" data-ext>$1</a>');
    t = t.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" data-ext>$2</a>');
    t = t.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>').replace(/(^|[^\w])__([^_\n]+?)__(?!\w)/g, '$1<strong>$2</strong>');
    t = t.replace(/(^|[^*\w])\*([^*\n]+?)\*(?![*\w])/g, '$1<em>$2</em>').replace(/(^|[^\w])_([^_\n]+?)_(?!\w)/g, '$1<em>$2</em>');
    t = t.replace(/~~([^~\n]+?)~~/g, '<del>$1</del>');
    return t.replace(/\u0002(\d+)\u0002/g, (m, i) => inlines[i]);
  };
  const codeBlock = ({ lang, code }) =>
    `<div class="code"><div class="code-h"><span>${esc(lang || 'text')}</span><span>${/^(python3?|py|javascript|js|node|powershell|ps1|pwsh)$/i.test(lang || '') ? '<button class="mini" data-run>Run</button> ' : ''} <button class="mini" data-save>Save</button> <button class="mini" data-copy>Copy</button></span></div><pre><code>${esc(code)}</code></pre></div>`;
  const isListLine = (l) => /^\s*([-*+]|\d+[.)])\s+/.test(l);
  const isTableSep = (l) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l || '');
  const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  const blockStart = (l, next) => /^\u0001C\d+\u0001$/.test(l) || /^#{1,6}\s/.test(l) || /^>\s?/.test(l) || isListLine(l) || /^\s*([-*_])(\s*\1){2,}\s*$/.test(l) || (l.includes('|') && isTableSep(next));

  const lines = src.split('\n');
  let out = '', i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (!l.trim()) { i++; continue; }
    let m;
    if ((m = l.match(/^\u0001C(\d+)\u0001$/))) { out += codeBlock(codes[m[1]]); i++; continue; }
    if ((m = l.match(/^(#{1,6})\s+(.*)$/))) { out += `<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`; i++; continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) { out += '<hr>'; i++; continue; }
    if (/^>\s?/.test(l)) {
      const q = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) q.push(lines[i++].replace(/^>\s?/, ''));
      out += `<blockquote>${md(q.join('\n'))}</blockquote>`;
      continue;
    }
    if (l.includes('|') && isTableSep(lines[i + 1])) {
      const head = cells(l); i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(cells(lines[i++]));
      out += `<div class="tbl"><table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
      continue;
    }
    if (isListLine(l)) {
      const items = [];
      while (i < lines.length && lines[i].trim() && (isListLine(lines[i]) || /^\s+\S/.test(lines[i]))) {
        const lm = lines[i].match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
        if (lm) items.push({ indent: lm[1].replace(/\t/g, '    ').length, ord: /\d/.test(lm[2]), text: lm[3] });
        else if (items.length) items[items.length - 1].text += ' ' + lines[i].trim();
        i++;
      }
      let o = '';
      const st = [];
      for (const it of items) {
        while (st.length && it.indent < st[st.length - 1].indent) o += `</li></${st.pop().tag}>`;
        const top = st[st.length - 1];
        if (!top || it.indent > top.indent) { const tag = it.ord ? 'ol' : 'ul'; o += `<${tag}>`; st.push({ indent: it.indent, tag }); o += `<li>${inline(it.text)}`; }
        else o += `</li><li>${inline(it.text)}`;
      }
      while (st.length) o += `</li></${st.pop().tag}>`;
      out += o;
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() && !blockStart(lines[i], lines[i + 1])) para.push(lines[i++]);
    if (!para.length) { para.push(lines[i++]); }
    out += `<p>${para.map(inline).join('<br>')}</p>`;
  }
  return out;
}

// ---------- layers: toast, modal, popover ----------
const layer = () => $('#layer');

function toast(text, kind = '') {
  const t = h('div', { class: 'toast ' + kind }, text);
  layer().append(t);
  setTimeout(() => t.classList.add('out'), 3200);
  setTimeout(() => t.remove(), 3700);
}

function modal({ title, body, buttons, wide = false, onClose }) {
  const back = h('div', { class: 'backdrop' });
  const box = h('div', { class: 'modal' + (wide ? ' wide' : '') });
  const close = () => { back.remove(); document.removeEventListener('keydown', onKey, true); onClose && onClose(); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  const foot = h('div', { class: 'modal-foot' });
  for (const b of buttons || [{ label: 'Close' }]) {
    const btn = h('button', { class: 'btn' + (b.primary ? ' primary' : '') + (b.danger ? ' danger' : '') }, b.label);
    btn.addEventListener('click', async () => {
      if (b.onclick) {
        btn.disabled = true;
        try { const r = await b.onclick(); if (r === false) { btn.disabled = false; return; } } catch (e) { toast(e.message || String(e), 'err'); btn.disabled = false; return; }
      }
      close();
    });
    foot.append(btn);
  }
  box.append(h('div', { class: 'modal-head' }, h('h3', {}, title), h('button', { class: 'icon-btn', onclick: close, title: 'Close' }, icon('x'))), h('div', { class: 'modal-body' }, body), foot);
  back.append(box);
  back.addEventListener('mousedown', (e) => { if (e.target === back) close(); });
  document.addEventListener('keydown', onKey, true);
  layer().append(back);
  const first = $('input, textarea, select', box);
  if (first) first.focus();
  return { close, box };
}
const confirmBox = (title, text, okLabel = 'Delete', danger = true, noLabel = 'Cancel') =>
  new Promise((res) => {
    let done = false;
    modal({ title, body: h('p', { class: 'muted' }, text), buttons: [
      { label: noLabel, onclick: () => { done = true; res(false); } },
      { label: okLabel, primary: !danger, danger, onclick: () => { done = true; res(true); } },
    ], onClose: () => { if (!done) res(null); } }); // null: closed without an answer
  });

let openPop = null;
function closePopover() { if (openPop) { openPop.close(); openPop = null; } }
function popover(anchor, content, { align = 'left', width, up = false, cls = '' } = {}) {
  closePopover();
  const pop = h('div', { class: 'popover ' + cls }, content);
  if (width) pop.style.width = width + 'px';
  layer().append(pop);
  const r = anchor.getBoundingClientRect();
  const pw = pop.offsetWidth, ph = pop.offsetHeight;
  let left = align === 'right' ? r.right - pw : r.left;
  left = Math.max(8, Math.min(left, innerWidth - pw - 8));
  let top = up ? r.top - ph - 6 : r.bottom + 6;
  if (up && top < 8) { top = 8; if (r.top > 260) pop.style.maxHeight = r.top - 14 + 'px'; } // less room above it than it wants: as tall as fits, the rest scrolls
  if (top + pop.offsetHeight > innerHeight - 8) top = Math.max(8, up ? 8 : r.top - ph - 6);
  pop.style.left = left + 'px';
  pop.style.top = top + 'px';
  const onDown = (e) => { if (!pop.contains(e.target) && !anchor.contains(e.target)) closePopover(); };
  const onKey = (e) => { if (e.key === 'Escape') { closePopover(); anchor.focus?.(); } };
  setTimeout(() => document.addEventListener('mousedown', onDown), 0);
  document.addEventListener('keydown', onKey);
  openPop = { el: pop, close: () => { pop.remove(); document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); } };
  return pop;
}
function menu(anchor, items, opts) {
  const list = h('div', { class: 'menu' }, items.filter(Boolean).map((it) =>
    it === '-' ? h('div', { class: 'menu-sep' }) :
      h('button', { class: 'menu-item' + (it.danger ? ' danger' : ''), onclick: () => { closePopover(); it.onclick(); } }, it.icon ? icon(it.icon, 15) : null, h('span', {}, it.label))));
  return popover(anchor, list, { align: 'right', ...opts });
}

// Field helpers for forms
const field = (label, input, hint) => h('label', { class: 'field' }, h('span', { class: 'field-l' }, label), input, hint ? h('span', { class: 'hint' }, hint) : null);
const toggle = (checked, onchange) => {
  const i = h('input', { type: 'checkbox', checked: !!checked });
  i.addEventListener('change', () => onchange(i.checked));
  return h('label', { class: 'switch' }, i, h('span', { class: 'knob' }));
};
const keyName = (k) => String(k || '').replace(/\bSuper\b/i, 'Win').replace(/\bControl\b/i, 'Ctrl'); // a shortcut as it stands on the keyboard
const debounce = (fn, ms = 200) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
