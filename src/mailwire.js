// Talking to mail servers: IMAP to read and to keep drafts, SMTP to send. Certificates are always checked. Only a program
// on this PC itself (a bridge such as the one of Proton) may have one of its own, or none. No password ever gets into an error or the log.
'use strict';
const net = require('net'), tls = require('tls');
const LOCAL = /^(?:localhost|127\.0\.0\.1|::1)$/i, WAIT = 30000, BIG = 45 * 1048576;
const words = (e, host) => {
  const c = e?.code || ''; if (/ENOTFOUND|EAI_AGAIN/.test(c)) return new Error(`The server ${host} was not found. Check its name, and that this PC is online.`); if (/ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH/.test(c)) return new Error(`The server ${host} does not answer. Check the name and the port.`);
  if (/CERT|SELF_SIGNED|UNABLE_TO|ERR_TLS/.test(c)) return new Error(`The certificate of ${host} is not valid, so nothing was sent to it.`); if (/EPROTO|WRONG_VERSION/.test(c + e?.message)) return new Error(`${host} does not speak TLS on this port. Check the port and the kind of encryption.`); return e instanceof Error ? e : new Error(String(e));
};
// o: { host, port, security: 'tls' | 'starttls' | 'none' }
function dial(o, extra = {}) {
  return new Promise((res, rej) => {
    if (o.security === 'none' && !LOCAL.test(o.host)) return rej(new Error('Without encryption the password could be read on the way, so that is only possible with a program on this PC.'));
    const direct = o.security === 'tls', s = direct ? tls.connect({ host: o.host, port: o.port, servername: net.isIP(o.host) ? undefined : o.host, ...(LOCAL.test(o.host) ? { rejectUnauthorized: false } : {}), ...extra }) : net.connect({ host: o.host, port: o.port }), t = setTimeout(() => s.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })), 15000);
    s.once(direct ? 'secureConnect' : 'connect', () => { clearTimeout(t); s.removeAllListeners('error'); s.on('error', () => {}); s.setKeepAlive(true, 30000); res(s); }); s.once('error', (e) => { clearTimeout(t); rej(words(e, o.host)); });
  });
}
const wrap = (s, o, extra = {}) => new Promise((res, rej) => { s.removeAllListeners('data'); const t = tls.connect({ socket: s, servername: net.isIP(o.host) ? undefined : o.host, ...(LOCAL.test(o.host) ? { rejectUnauthorized: false } : {}), ...extra }, () => { t.removeAllListeners('error'); t.on('error', () => {}); res(t); }); t.once('error', (e) => rej(words(e, o.host))); });

// ---------- IMAP ----------
// (a "b" {3} NIL (c)) as nested lists. A piece that came with its length stays bytes
function pieces(parts) {
  const root = [], up = [root]; let atom = ''; const put = (v) => up.at(-1).push(v), end = () => { if (atom) { put(/^NIL$/i.test(atom) ? null : atom); atom = ''; } };
  for (const p of parts) {
    if (Buffer.isBuffer(p)) { end(); put(p); continue; } let deep = 0;
    for (let i = 0; i < p.length; i++) {
      const c = p[i]; if (deep) { atom += c; if (c === ']') deep--; else if (c === '[') deep++; continue; }
      if (c === '"') { end(); let s = ''; for (i++; i < p.length && p[i] !== '"'; i++) { if (p[i] === '\\') i++; s += p[i]; } put(Buffer.from(s, 'latin1')); } else if (c === '(') { end(); const l = []; put(l); up.push(l); } else if (c === ')') { end(); if (up.length > 1) up.pop(); } else if (c === ' ') end(); else if (c === '[' && /^BODY(?:\.PEEK)?$/i.test(atom)) { atom += c; deep = 1; } else atom += c;
    } end();
  } return root;
}
// folder names travel in a kind of letters of their own: Entw&APw-rfe
const unfold = (s) => s.replace(/&([^-]*)-/g, (_, b) => (b ? Buffer.from(b.replace(/,/g, '/'), 'base64').swap16().toString('utf16le') : '&'));
const fold = (s) => s.replace(/&/g, '&-').replace(/[^\x20-\x7e]+/g, (r) => `&${Buffer.from(r, 'utf16le').swap16().toString('base64').replace(/=+$/, '').replace(/\//g, ',')}-`);
const str = (v) => (Buffer.isBuffer(v) ? v.toString('latin1') : v === null || v === undefined ? '' : String(v));
const quoted = (s) => (/^[\x20-\x7e]*$/.test(s) ? `"${s.replace(/[\\"]/g, '\\$&')}"` : Buffer.from(s, 'utf8')); // bytes go as a piece with its length

async function imap(o, { user, pass }, extra) {
  let sock = await dial(o, extra), buf = Buffer.alloc(0), parts = [], left = -1, n = 0, cur = null, dead = null, caps = new Set(), hello; const wait = new Promise((res, rej) => { hello = { res, rej }; });
  const clean = (e) => { const m = String(e?.message || e); return new Error(m.split(pass).join('•••').slice(0, 300)); }, fall = (e) => { if (dead) return; dead = e || new Error(`The connection to ${o.host} broke off.`); hello?.rej(dead); hello = null; if (cur) { const c = cur; cur = null; clearTimeout(c.t); c.rej(dead); } sock.destroy(); };
  const line = (ps) => {
    const first = typeof ps[0] === 'string' ? ps[0] : ''; if (hello) { const h = hello; hello = null; if (/^\* OK/i.test(first)) { note(first); return h.res(); } return h.rej(new Error(`${o.host} refused the connection: ${first.slice(2, 150)}`)); }
    if (first.startsWith('+')) { cur?.more?.(); return; } if (first.startsWith('* ')) { note(first); if (/^\* BYE/i.test(first) && !cur?.bye) return fall(new Error(`${o.host} closed the connection: ${first.slice(6, 150)}`)); cur?.got.push([first.slice(2), ...ps.slice(1)]); return; }
    const m = /^(\S+) (OK|NO|BAD)\s?(.*)$/i.exec(first); if (m && cur?.tag === m[1]) { const c = cur; cur = null; clearTimeout(c.t); note(first); if (/ok/i.test(m[2])) c.res({ got: c.got, said: m[3] }); else c.rej(Object.assign(clean(m[3] || 'The server said no.'), { no: true, auth: /AUTHENTICATIONFAILED|invalid credentials|app.?specific|password|LOGIN failed/i.test(m[3]) })); }
  };
  const note = (l) => { const m = /\bCAPABILITY ([^\]\r]*)/i.exec(l); if (m) caps = new Set(m[1].trim().toUpperCase().split(/\s+/)); };
  const feed = (d) => {
    buf = buf.length ? Buffer.concat([buf, d]) : d; if (cur) cur.late();
    for (;;) {
      if (left >= 0) { if (buf.length < left) return; parts.push(Buffer.from(buf.subarray(0, left))); buf = buf.subarray(left); left = -1; }
      const i = buf.indexOf('\r\n'); if (i < 0) { if (buf.length > BIG) fall(new Error('The server sent something that is no email.')); return; } const l = buf.subarray(0, i).toString('latin1'); buf = buf.subarray(i + 2); const m = /\{(\d+)\+?\}$/.exec(l); if (m) { left = Number(m[1]); if (left > BIG) return fall(new Error('This email is too big.')); parts.push(l.slice(0, m.index)); continue; } parts.push(l); const ps = parts; parts = []; line(ps);
    }
  };
  const listen = () => { sock.on('data', feed); sock.on('close', () => fall()); sock.on('error', (e) => fall(words(e, o.host))); }; listen(); const slow = setTimeout(() => fall(new Error(`${o.host} does not answer.`)), 15000); try { await wait; } catch (e) { sock.destroy(); throw e; } finally { clearTimeout(slow); }
  // one command at a time. parts: text, and bytes that are announced with their length
  const send = (list, { bye } = {}) => new Promise((res, rej) => {
    if (dead) return rej(dead); if (cur) return rej(new Error('Two commands at once.')); const tag = 'a' + ++n, out = [`${tag} `]; for (const p of [].concat(list)) { if (Buffer.isBuffer(p)) { out[out.length - 1] += `{${p.length}}`; out.push(p, ''); } else out[out.length - 1] += p; } out[out.length - 1] += '\r\n'; let at = 0;
    const next = () => { if (at >= out.length) return; sock.write(at ? '' : out[0] + (out.length > 1 ? '\r\n' : ''), 'latin1'); if (at) { sock.write(out[at]); sock.write(out[at + 1] + (at + 2 < out.length ? '\r\n' : ''), 'latin1'); } at += at ? 2 : 1; };
    const c = { tag, got: [], res, rej, bye, more: next, late: () => { clearTimeout(c.t); c.t = setTimeout(() => fall(new Error(`${o.host} does not answer any more.`)), WAIT); } }; cur = c; c.late(); next();
  });
  const cmd = send, close = async () => { if (!dead) { try { await Promise.race([send('LOGOUT', { bye: true }), new Promise((r) => setTimeout(r, 1500))]); } catch {} dead = new Error('closed'); } sock.destroy(); };
  try {
    if (!caps.size) await cmd('CAPABILITY');
    if (o.security === 'starttls') { if (!caps.has('STARTTLS')) throw new Error(`${o.host} offers no encryption on this port, so the password was not sent.`); await cmd('STARTTLS'); sock.removeAllListeners('close'); buf = Buffer.alloc(0); sock = await wrap(sock, o, extra); listen(); caps = new Set(); await cmd('CAPABILITY'); }
    if (caps.has('AUTH=PLAIN') && caps.has('SASL-IR')) await cmd(`AUTHENTICATE PLAIN ${Buffer.from(`\0${user}\0${pass}`).toString('base64')}`); else if (caps.has('LOGINDISABLED')) throw new Error(`${o.host} lets nobody sign in with a password.`); else await cmd(['LOGIN ', quoted(user), ' ', quoted(pass)]);
    await cmd('CAPABILITY');
  } catch (e) { await close(); throw e.no ? Object.assign(clean(e), { auth: true }) : e; }
  let open = ''; const uid = (list) => [...new Set(list)].map(Number).filter((x) => x > 0).join(',');
  const me = {
    caps, close, alive: () => !dead,
    // [{ name, flags }], with what each is for: \Drafts, \Sent, \Trash, \Junk, \Archive, \All
    async folders() { const { got } = await cmd('LIST "" "*"'); return got.filter((g) => /^LIST /i.test(g[0])).map((g) => { const p = pieces([g[0].slice(5), ...g.slice(1)]); return { flags: (p[0] || []).map((f) => String(f).toLowerCase()), sep: str(p[1]), name: unfold(str(p[2])) }; }).filter((f) => !f.flags.includes('\\noselect') && !f.flags.includes('\\nonexistent')); },
    // for reading only, unless write
    async select(name, write) { const key = `${write ? 'w' : 'r'}:${name}`; const { got } = await cmd([write ? 'SELECT ' : 'EXAMINE ', quoted(fold(name))]); open = key; const all = got.map((g) => g[0]).join('\n'), num = (re) => Number(re.exec(all)?.[1]) || 0; return { count: num(/^(\d+) EXISTS/im), next: num(/UIDNEXT (\d+)/i), valid: num(/UIDVALIDITY (\d+)/i) }; },
    async search(list) { const l = [...list]; while (typeof l.at(-1) === 'string') { const s = l.pop().trimEnd(); if (s) { l.push(s); break; } } const { got } = await cmd(['UID SEARCH ', ...l]); return got.filter((g) => /^SEARCH/i.test(g[0])).flatMap((g) => g[0].slice(6).trim().split(/\s+/).map(Number)).filter(Boolean); },
    // [{ uid, flags, size, body: bytes }]
    async fetch(uids, what) { if (!uids.length) return []; const { got } = await cmd(`UID FETCH ${uid(uids)} (UID ${what})`); return got.filter((g) => /^\d+ FETCH /i.test(g[0])).map((g) => { const l = pieces([g[0].replace(/^\d+ FETCH /i, ''), ...g.slice(1)])[0] || [], o2 = {}; for (let i = 0; i + 1 < l.length; i += 2) { const k = String(l[i]).toUpperCase(); if (k === 'UID') o2.uid = Number(l[i + 1]); else if (k === 'FLAGS') o2.flags = (l[i + 1] || []).map(String); else if (k === 'RFC822.SIZE') o2.size = Number(l[i + 1]); else if (k === 'BODYSTRUCTURE') o2.parts = l[i + 1]; else if (k === 'INTERNALDATE') o2.came = Date.parse(str(l[i + 1]).trim().replace(/^(\d+)-(\w+)-(\d+)/, '$1 $2 $3')) || 0; else if (k.startsWith('BODY[')) o2.body = Buffer.isBuffer(l[i + 1]) ? l[i + 1] : Buffer.from(str(l[i + 1]), 'latin1'); } return o2; }).filter((x) => x.uid); },
    async flag(uids, on, flag) { await cmd(`UID STORE ${uid(uids)} ${on ? '+' : '-'}FLAGS.SILENT (${flag})`); },
    async move(uids, to) { if (caps.has('MOVE')) return void await cmd([`UID MOVE ${uid(uids)} `, quoted(fold(to))]); if (!caps.has('UIDPLUS')) throw new Error('This mail server cannot move single emails.'); await cmd([`UID COPY ${uid(uids)} `, quoted(fold(to))]); await cmd(`UID STORE ${uid(uids)} +FLAGS.SILENT (\\Deleted)`); await cmd(`UID EXPUNGE ${uid(uids)}`); },
    async append(folder, flags, bytes) { await cmd(['APPEND ', quoted(fold(folder)), ` (${flags}) `, bytes]); },
  }; return me;
}

// ---------- SMTP ----------
// msg: { from, to: [addresses, also those of copies], bytes }. Without msg it only signs in, as a check
async function smtp(o, { user, pass }, msg, extra) {
  let sock = await dial(o, extra), buf = '', lines = [], cur = null, dead = null; const fall = (e) => { if (dead) return; dead = e || new Error(`The connection to ${o.host} broke off.`); cur?.rej(dead); cur = null; sock.destroy(); };
  const feed = (d) => { buf += d.toString('latin1'); let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).replace(/\r$/, ''); buf = buf.slice(i + 1); lines.push(l); if (/^\d{3}(?: |$)/.test(l)) { const all = lines; lines = []; const c = cur; cur = null; if (c) { clearTimeout(c.t); c.res({ code: Number(l.slice(0, 3)), text: all.map((x) => x.slice(4)).join('\n') }); } else early = { code: Number(l.slice(0, 3)), text: l.slice(4) }; } } }; let early = null;
  const listen = () => { sock.on('data', feed); sock.on('close', () => fall()); sock.on('error', (e) => fall(words(e, o.host))); };
  const answer = (ms = WAIT) => new Promise((res, rej) => { if (dead) return rej(dead); if (early) { const e = early; early = null; return res(e); } cur = { res, rej, t: setTimeout(() => fall(new Error(`${o.host} does not answer.`)), ms) }; });
  const say = async (l, want, ms) => { const a = answer(ms); sock.write(l + '\r\n', 'utf8'); const r = await a; if (want && !want.includes(r.code)) throw Object.assign(new Error(r.text.split(pass).join('•••').replace(/\s+/g, ' ').slice(0, 250)), { code: r.code, no: true }); return r; };
  listen();
  try {
    const hi = await answer(); if (hi.code !== 220) throw new Error(`${o.host} refused the connection: ${hi.text.slice(0, 150)}`); let can = (await say('EHLO localhost', [250])).text.toUpperCase();
    if (o.security === 'starttls') { if (!/^STARTTLS\b/m.test(can)) throw new Error(`${o.host} offers no encryption on this port, so the password was not sent.`); await say('STARTTLS', [220]); sock.removeAllListeners('close'); buf = ''; lines = []; sock = await wrap(sock, o, extra); listen(); can = (await say('EHLO localhost', [250])).text.toUpperCase(); }
    const how = /^AUTH[ =](.*)$/m.exec(can)?.[1] || '';
    try { if (/\bPLAIN\b/.test(how) || !how) await say(`AUTH PLAIN ${Buffer.from(`\0${user}\0${pass}`).toString('base64')}`, [235]); else { await say('AUTH LOGIN', [334]); await say(Buffer.from(user).toString('base64'), [334]); await say(Buffer.from(pass).toString('base64'), [235]); } } catch (e) { throw e.no ? Object.assign(e, { auth: true }) : e; }
    if (msg) {
      const max = Number(/^SIZE (\d+)/m.exec(can)?.[1]) || 0; if (max && msg.bytes.length > max) throw new Error(`This email is too big for ${o.host}: at most ${Math.floor(max / 1048576)} MB.`);
      await say(`MAIL FROM:<${msg.from}>`, [250]); const no = []; for (const a of msg.to) { try { await say(`RCPT TO:<${a}>`, [250, 251]); } catch (e) { if (!e.no) throw e; no.push(`${a} (${e.message})`); } } if (no.length) { try { await say('RSET'); } catch {} throw new Error(`Nothing was sent. The server does not take ${no.join(', ')}.`); } // all of them or nobody
      await say('DATA', [354]); const text = msg.bytes.toString('latin1').replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..'); const a = answer(120000); sock.write(text.replace(/(?:\r\n)*$/, '\r\n') + '.\r\n', 'latin1'); let r; try { r = await a; } catch (e) { throw new Error(`The connection broke off at the very end, so it is not certain whether the email went out. Look into the sent ones before you send it again. (${e.message})`); } if (r.code !== 250) throw new Error(`The server did not take the email: ${r.text.replace(/\s+/g, ' ').slice(0, 250)}`);
    }
    try { await say('QUIT', null, 3000); } catch {}
  } finally { dead ||= new Error('closed'); if (cur) clearTimeout(cur.t); sock.destroy(); }
}

module.exports = { imap, smtp, LOCAL, _pieces: pieces, _fold: fold, _unfold: unfold };
