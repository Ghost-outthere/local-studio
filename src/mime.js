// Emails as they travel: taken apart into words and files, and put together for a draft or for sending. No network here.
'use strict';
const crypto = require('crypto');
const one = (s) => String(s ?? '').replace(/[\r\n\0]+/g, ' ').replace(/\s+/g, ' ').trim();

// ---------- letters ----------
const NAMES = { 'ansi_x3.110-1983': 'windows-1252', 'us-ascii': 'windows-1252', ascii: 'windows-1252', 'x-unknown': 'utf-8', cp1252: 'windows-1252', 'utf8': 'utf-8', 'iso-8859-8-i': 'iso-8859-8' };
function letters(buf, charset) {
  const c = String(charset || 'utf-8').trim().toLowerCase(); try { return new TextDecoder(NAMES[c] || c).decode(buf); } catch { return buf.toString('utf8'); }
}
const unqp = (b) => { const s = b.toString('latin1').replace(/[ \t]+(?=\r?\n|$)/g, '').replace(/=\r?\n/g, ''); return Buffer.from(s.replace(/=([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))), 'latin1'); };
const unwrap = (b, how) => { const h = String(how || '').trim().toLowerCase(); return h === 'base64' ? Buffer.from(b.toString('latin1').replace(/[^a-z0-9+/=]/gi, ''), 'base64') : h === 'quoted-printable' ? unqp(b) : b; };
// =?utf-8?Q?Caf=C3=A9?= in a header. Two such pieces in a row belong together, even in the middle of a letter
function words(s) {
  s = String(s ?? ''); if (/[\x80-\xff]/.test(s) && !/[^\0-\xff]/.test(s)) s = letters(Buffer.from(s, 'latin1'), 'utf-8');
  return s.replace(/(?:=\?[^?\s]+\?[bq]\?[^?]*\?=\s*)+/gi, (run) => {
    const parts = [...run.matchAll(/=\?([^?*\s]+)(?:\*[^?]*)?\?([bq])\?([^?]*)\?=/gi)].map((m) => ({ c: m[1].toLowerCase(), b: /b/i.test(m[2]) ? Buffer.from(m[3], 'base64') : unqp(Buffer.from(m[3].replace(/_/g, ' '), 'latin1')) })), out = [];
    for (const p of parts) { const l = out.at(-1); if (l && l.c === p.c) l.b = Buffer.concat([l.b, p.b]); else out.push(p); } return out.map((p) => letters(p.b, p.c)).join('') + (/\s$/.test(run) ? ' ' : '');
  });
}

// ---------- headers ----------
// [[name in small letters, value]], in their order: the first Authentication-Results is the one of the own server
function headers(text) { return text.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/).map((l) => /^([^\s:]+)\s*:\s?(.*)$/.exec(l)).filter(Boolean).map((m) => [m[1].toLowerCase(), m[2].trim()]); }
const head = (l, name) => l.find((x) => x[0] === name)?.[1] || '';
// text/plain; charset="utf-8"; name*0*=utf-8''a%20; name*1=b.txt
function value(s) {
  const m = /^\s*([^;]*)/.exec(s || ''), par = {}, long = {};
  for (const x of String(s || '').slice(m[0].length).matchAll(/;\s*([^\s=;*]+)(?:\*(\d+))?(\*)?\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]*))/g)) {
    const k = x[1].toLowerCase(), v = x[4] !== undefined ? x[4].replace(/\\(.)/g, '$1') : (x[5] || '').trim(); if (x[2] === undefined && !x[3]) par[k] = words(v); else (long[k] ||= []).push({ n: Number(x[2] || 0), coded: !!x[3], v });
  }
  for (const [k, l] of Object.entries(long)) { l.sort((a, b) => a.n - b.n); const c = /^([^']*)'[^']*'/.exec(l[0].coded ? l[0].v : ''), bytes = l.map((x, i) => (x.coded ? (i || !c ? x.v : x.v.slice(c[0].length)).replace(/%([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))) : x.v)).join(''); par[k] = letters(Buffer.from(bytes, 'latin1'), c?.[1] || 'utf-8'); }
  return { kind: m[1].trim().toLowerCase(), par };
}
// “Ann Lee” <ann@example.com>, bob@example.com → [{ name, address }]
function people(s) {
  const out = []; let q = false, deep = 0, cur = ''; const end = () => { const t = cur.trim(); cur = ''; if (!t) return; const m = /<([^<>]*)>\s*$/.exec(t), a = (m ? m[1] : t.replace(/\([^)]*\)/g, '')).trim().replace(/^mailto:/i, ''); out.push({ name: one(words((m ? t.slice(0, m.index) : /\(([^)]*)\)/.exec(t)?.[1] || '').trim().replace(/^"([\s\S]*)"$/, '$1').replace(/\\(.)/g, '$1'))), address: a }); };
  for (const c of String(s || '')) { if (c === '"') q = !q; else if (!q && c === '<') deep++; else if (!q && c === '>') deep--; if (!q && deep <= 0 && c === ',') end(); else if (!q && deep <= 0 && c === ';') end(); else if (!q && deep <= 0 && c === ':' && !/[@<]/.test(cur)) cur = ''; else cur += c; } end(); return out.filter((p) => p.address);
}
const who = (l) => l.map((p) => (p.name && p.name !== p.address ? `${p.name} <${p.address}>` : p.address)).join(', ');

// ---------- a page as words ----------
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', reg: '®', trade: '™', hellip: '…', ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', bdquo: '„', laquo: '«', raquo: '»', bull: '•', middot: '·', euro: '€', pound: '£', yen: '¥', cent: '¢', deg: '°', times: '×', szlig: 'ß', auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', eacute: 'é', egrave: 'è', agrave: 'à', ccedil: 'ç', ntilde: 'ñ', zwnj: '', zwj: '', shy: '' };
const plain = (s) => s.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z]+));/gi, (all, h, n, w) => { if (w) return ENT[w] ?? all; const c = h ? parseInt(h, 16) : Number(n); try { return String.fromCodePoint(c); } catch { return ''; } });
const HIDDEN = /display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0(?![.\d]*[1-9])|(?:^|[;\s"'])opacity\s*:\s*0(?![.\d]*[1-9])|mso-hide\s*:\s*all|max-height\s*:\s*0(?![.\d]*[1-9])/i;
// Without what a reader does not see: a hidden line is a favourite place for words that are only meant for a model
function page(html) {
  let h = String(html).replace(/<!--[\s\S]*?-->/g, '').replace(/<(head|style|script|title|template|noscript)\b[\s\S]*?<\/\1\s*>/gi, ''), out = '', skip = 0, names = []; page.link = null;
  for (const t of h.matchAll(/<(\/?)([a-z][\w:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>|([^<]+|<)/gi)) {
    if (t[4] !== undefined) { if (!skip) out += t[4].replace(/\s+/g, ' '); continue; } const n = t[2].toLowerCase(), shut = !!t[1], alone = /^(?:br|img|hr|input|meta|link|col|area|wbr|source)$/.test(n) || /\/\s*$/.test(t[3]);
    if (skip) { if (!alone) { if (shut) { const i = names.lastIndexOf(n); if (i >= 0) { names.length = i; if (!names.length) skip = 0; } } else names.push(n); } continue; }
    const style = /\bstyle\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/i.exec(t[3])?.[1] || ''; if (!shut && !alone && (HIDDEN.test(style) || /\shidden(?:[\s=>]|$)/i.test(t[3]))) { skip = 1; names = [n]; continue; }
    if (n === 'br') out += '\n'; else if (n === 'li' && !shut) out += '\n- '; else if (n === 'td' || n === 'th') { if (shut) out += ' '; } else if (/^(?:p|div|tr|table|ul|ol|h[1-6]|blockquote|section|article|hr|pre)$/.test(n)) out += /^(?:p|h[1-6]|table|ul|ol|blockquote)$/.test(n) ? '\n\n' : '\n';
    if (n === 'a') { if (!shut) { const u = plain(/\bhref\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/i.exec(t[3])?.[1]?.replace(/^["']|["']$/g, '') || ''); page.link = /^https?:/i.test(u) ? { u, at: out.length } : null; } else if (page.link) { const said = out.slice(page.link.at).trim(); if (said && !said.includes(page.link.u)) out += ` (${page.link.u.length > 200 ? page.link.u.slice(0, 200) + '…' : page.link.u})`; page.link = null; } }
    if (n === 'img') { const a = plain(/\balt\s*=\s*("[^"]*"|'[^']*')/i.exec(t[3])?.[1]?.slice(1, -1) || '').trim(); if (a) out += `[${a}]`; }
  }
  return tidy(plain(out));
}
const tidy = (s) => s.replace(/[\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\u034f\u{e0000}-\u{e007f}]/gu, '').replace(/\r\n?/g, '\n').replace(/[ \t\u00a0]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim(); // also without letters nobody can see

// ---------- taken apart ----------
// { from, to, cc, replyTo, subject, date, id, refs, auth: [..], text, files: [{ n, name, kind, size, data }], invites: [text of a calendar entry], cut }
function parse(raw) {
  const out = { text: '', files: [], invites: [] }, texts = [], pages = []; let count = 0;
  const cutAt = (b) => { const a = b.indexOf('\r\n\r\n'), c = b.indexOf('\n\n'); return a >= 0 && (c < 0 || a < c) ? [a, a + 4] : c >= 0 ? [c, c + 2] : b.subarray(0, 2).toString() === '\r\n' ? [0, 2] : [b.length, b.length]; };
  const walk = (b, deep, isTop) => {
    if (++count > 300 || deep > 12) return; const [a, z] = cutAt(b), hs = headers(b.subarray(0, a).toString('latin1')), type = value(head(hs, 'content-type') || 'text/plain'), disp = value(head(hs, 'content-disposition')), body = b.subarray(z);
    if (isTop) { out.head = hs; for (const [k, n] of [['from', 'from'], ['to', 'to'], ['cc', 'cc'], ['replyTo', 'reply-to']]) out[k] = people(head(hs, n)); out.subject = one(words(head(hs, 'subject'))); out.date = Date.parse(head(hs, 'date').replace(/\s*\([^)]*\)\s*$/, '')) || 0; out.id = /<[^<>]+>/.exec(head(hs, 'message-id'))?.[0] || ''; out.refs = `${head(hs, 'references')} ${head(hs, 'in-reply-to')}`.match(/<[^<>\s]+>/g) || []; out.auth = hs.filter((x) => x[0] === 'authentication-results').map((x) => x[1]); }
    if (type.kind.startsWith('multipart/') && type.par.boundary) {
      const mark = Buffer.from('--' + type.par.boundary, 'utf8'), at = []; for (let i = body.indexOf(mark); i >= 0; i = body.indexOf(mark, i + mark.length)) if (i === 0 || body[i - 1] === 10) at.push(i);
      const parts = []; for (let i = 0; i < at.length; i++) { const s = at[i] + mark.length; if (body.subarray(s, s + 2).toString() === '--') break; const from = body.indexOf(10, s) + 1; if (!from) break; let to = at[i + 1] ?? body.length; if (at[i + 1] !== undefined) { to--; if (body[to - 1] === 13) to--; } parts.push(body.subarray(from, Math.max(from, to))); } for (const p of parts) walk(p, deep + 1); return;
    }
    const name = one(disp.par.filename || type.par.name || '').replace(/[\\/:*?"<>|]+/g, '_').replace(/^\.+/, '').slice(-120), text = /^text\/(?:plain|html)$/.test(type.kind), data = unwrap(body, head(hs, 'content-transfer-encoding'));
    if (type.kind === 'text/calendar') out.invites.push(letters(data, type.par.charset));
    if (text && disp.kind !== 'attachment' && !(name && disp.kind === 'inline')) { (type.kind === 'text/html' ? pages : texts).push(letters(data, type.par.charset)); return; }
    if (type.kind === 'text/calendar' && !name) return;
    out.files.push({ n: out.files.length + 1, name: name || (type.kind === 'message/rfc822' ? 'message.eml' : `file ${out.files.length + 1}`), kind: type.kind, size: data.length, data, inside: disp.kind !== 'attachment' && /^image\//.test(type.kind) && !!head(hs, 'content-id') });
  };
  walk(Buffer.isBuffer(raw) ? raw : Buffer.from(raw), 0, true);
  const t = texts.map(tidy).filter(Boolean).join('\n\n'), p = pages.length ? page(pages.join('\n')) : ''; out.text = t.length >= 40 || t.length >= p.length ? t : p; return out;
}

// ---------- put together ----------
const ASCII = /^[\x20-\x7e]*$/;
const coded = (s) => { s = one(s); if (ASCII.test(s) && !/=\?/.test(s)) return s; const out = []; let cur = ''; for (const c of s) { if (Buffer.byteLength(cur + c) > 42) { out.push(cur); cur = ''; } cur += c; } out.push(cur); return out.map((x) => `=?utf-8?B?${Buffer.from(x).toString('base64')}?=`).join('\r\n '); };
const person = (p) => { const n = one(p.name).replace(/["\\<>]/g, ''); return n ? `${ASCII.test(n) ? `"${n}"` : coded(n)} <${p.address}>` : p.address; };
const lines = (b) => b.toString('base64').replace(/.{76}/g, '$&\r\n').replace(/\r\n$/, '');
const day = (t) => new Date(t).toUTCString().replace('GMT', '+0000');
// o: { from: { name, address }, to: [], cc: [], subject, text, replyTo: { id, refs }, files: [{ name, data }] } → the email as bytes. The blind copies are not in it
function build(o, now = Date.now()) {
  const h = [`From: ${person(o.from)}`, ...(o.to?.length ? [`To: ${o.to.map(person).join(',\r\n ')}`] : []), ...(o.cc?.length ? [`Cc: ${o.cc.map(person).join(',\r\n ')}`] : []), `Subject: ${coded(o.subject || '')}`, `Date: ${day(now)}`, `Message-ID: <${crypto.randomUUID()}@${/@([\w.-]+)$/.exec(o.from.address)?.[1] || 'localhost'}>`];
  if (o.answer?.id) h.push(`In-Reply-To: ${o.answer.id}`, `References: ${[...new Set([...(o.answer.refs || []).slice(-15), o.answer.id])].join('\r\n ')}`); h.push('MIME-Version: 1.0');
  const text = `Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${lines(Buffer.from(String(o.text || '').replace(/\r\n?/g, '\n').replace(/\n/g, '\r\n')))}`; if (!o.files?.length) return Buffer.from(`${h.join('\r\n')}\r\n${text}\r\n`);
  const mark = `part_${crypto.randomBytes(12).toString('hex')}`, name = (n) => (ASCII.test(n) ? `filename="${one(n).replace(/["\\]/g, '_')}"` : `filename*=utf-8''${encodeURIComponent(one(n)).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16))}`);
  return Buffer.from(`${h.join('\r\n')}\r\nContent-Type: multipart/mixed; boundary="${mark}"\r\n\r\n--${mark}\r\n${text}\r\n${o.files.map((f) => `--${mark}\r\nContent-Type: application/octet-stream\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; ${name(f.name)}\r\n\r\n${lines(f.data)}\r\n`).join('')}--${mark}--\r\n`);
}
const ADDRESS = /^[^\s@<>,;:"()[\]\\]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i;
// What a model or a person wrote as receivers. One that is not an address is an error, and never left out in silence
function receivers(v) { const l = people((Array.isArray(v) ? v : [v]).filter(Boolean).map(one).join(', ')); for (const p of l) if (!ADDRESS.test(p.address)) throw new Error(`“${p.address}” is not an email address. Look it up in an email of that person, or ask the user.`); return l.filter((p, i) => l.findIndex((x) => x.address.toLowerCase() === p.address.toLowerCase()) === i); }

// Did the receiving server find that the sender is not who they say? Only its own note counts, the topmost: those below may have been sent along
function forged(auth) { const a = String(auth?.[0] || '').toLowerCase().replace(/\([^)]*\)/g, ''), of = (k) => new RegExp(`\\b${k}\\s*=\\s*(\\w+)`).exec(a)?.[1] || '', bad = (x) => /^(?:fail|softfail|permerror)$/.test(x); return !!a && (of('dmarc') ? bad(of('dmarc')) : (bad(of('spf')) && of('dkim') !== 'pass') || (bad(of('dkim')) && of('spf') !== 'pass')); }

module.exports = { parse, build, page, words, headers, head, people, who, receivers, forged, value, one, tidy };
