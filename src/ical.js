// Calendar entries as calendars store them (iCalendar): read, with those that repeat, and written. No network here.
'use strict';
const crypto = require('crypto');
const DAY = 86400000;

// ---------- lines and parts ----------
const unfold = (t) => String(t).replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n').filter(Boolean);
const fold = (l) => { const out = []; let cur = '', n = 0; for (const c of l) { const b = Buffer.byteLength(c); if (n + b > 73) { out.push(cur); cur = ' '; n = 1; } cur += c; n += b; } out.push(cur); return out.join('\r\n'); };
const esc = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const plain = (s) => String(s ?? '').replace(/\\([nN,;\\:"])/g, (_, c) => (/n/i.test(c) ? '\n' : c));
function prop(l) { const m = /^([\w-]+)((?:;[\w-]+=(?:"[^"]*"|[^";:,]*)(?:,(?:"[^"]*"|[^";:,]*))*)*):([\s\S]*)$/.exec(l); if (!m) return null; const par = {}; for (const x of m[2].matchAll(/;([\w-]+)=("[^"]*"|[^;]*)/g)) par[x[1].toUpperCase()] = x[2].replace(/^"|"$/g, ''); return { name: m[1].toUpperCase(), par, value: m[3] }; }
function tree(text) { const root = { name: '', props: [], subs: [] }, up = [root]; for (const l of unfold(text)) { const p = prop(l); if (!p) continue; if (p.name === 'BEGIN') { const n = { name: p.value.trim().toUpperCase(), props: [], subs: [] }; up.at(-1).subs.push(n); up.push(n); } else if (p.name === 'END') { if (up.length > 1) up.pop(); } else up.at(-1).props.push(p); } return root; }
const get = (c, n) => c.props.find((p) => p.name === n), all = (c, n) => c.props.filter((p) => p.name === n);

// ---------- clocks ----------
// names that Outlook and Exchange write
const WIN = { 'eastern standard time': 'America/New_York', 'central standard time': 'America/Chicago', 'mountain standard time': 'America/Denver', 'us mountain standard time': 'America/Phoenix', 'pacific standard time': 'America/Los_Angeles', 'alaskan standard time': 'America/Anchorage', 'hawaiian standard time': 'Pacific/Honolulu', 'atlantic standard time': 'America/Halifax', 'us eastern standard time': 'America/Indiana/Indianapolis', 'gmt standard time': 'Europe/London', 'greenwich standard time': 'Atlantic/Reykjavik', 'w. europe standard time': 'Europe/Berlin', 'romance standard time': 'Europe/Paris', 'central europe standard time': 'Europe/Budapest', 'central european standard time': 'Europe/Warsaw', 'e. europe standard time': 'Europe/Chisinau', 'fle standard time': 'Europe/Kiev', 'gtb standard time': 'Europe/Bucharest', 'russian standard time': 'Europe/Moscow', 'turkey standard time': 'Europe/Istanbul', 'israel standard time': 'Asia/Jerusalem', 'arabian standard time': 'Asia/Dubai', 'india standard time': 'Asia/Kolkata', 'china standard time': 'Asia/Shanghai', 'singapore standard time': 'Asia/Singapore', 'tokyo standard time': 'Asia/Tokyo', 'korea standard time': 'Asia/Seoul', 'aus eastern standard time': 'Australia/Sydney', 'e. australia standard time': 'Australia/Brisbane', 'new zealand standard time': 'Pacific/Auckland', 'e. south america standard time': 'America/Sao_Paulo', 'south africa standard time': 'Africa/Johannesburg' };
const HERE = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', made = new Map();
const clock = (tz) => { if (!made.has(tz)) { let f = null; try { f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }); } catch {} made.set(tz, f); } return made.get(tz); };
const zone = (id) => { id = String(id || '').replace(/^\/[^/]+\/(?:[^/]+_\d+\/)?/, ''); for (const z of [id, WIN[id.toLowerCase()], /\b[A-Z][A-Za-z]+\/[A-Z][\w/+-]+/.exec(id)?.[0]]) if (z && clock(z)) return z; return ''; };
// what a clock on the wall there shows at this moment, as if it were UTC
const wall = (t, tz) => { const p = {}; for (const x of clock(tz).formatToParts(t)) p[x.type] = Number(x.value); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second); };
const real = (w, tz) => { let t = w - (wall(w, tz) - w); const off = wall(t, tz) - t; if (off !== w - t) t = w - off; return t; };
// a time in an entry → { w: as on the wall, tz, day } ; tz '' means wherever one is
function time(p, value = p.value) { const m = /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)?(Z)?)?/.exec(value.trim()); if (!m) return null; const w = Date.UTC(+m[1], m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)); return m[4] === undefined ? { w, day: true, tz: '' } : { w, day: false, tz: m[7] ? 'UTC' : zone(p.par?.TZID) || HERE() }; }
const at = (x) => real(x.w, x.day ? HERE() : x.tz);
const span = (s) => { const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(s || ''); return m ? (m[1] === '-' ? -1 : 1) * ((+(m[2] || 0) * 7 + +(m[3] || 0)) * DAY + +(m[4] || 0) * 3600000 + +(m[5] || 0) * 60000 + +(m[6] || 0) * 1000) : 0; };

// ---------- those that repeat ----------
const WD = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const rule = (s) => { const r = {}; for (const x of String(s).split(';')) { const [k, v] = x.split('='); if (v) r[k.trim().toUpperCase()] = v.trim().toUpperCase(); } const nums = (k) => (r[k] ? r[k].split(',').map(Number).filter((n) => n) : null); return { freq: r.FREQ, every: Math.max(1, Number(r.INTERVAL) || 1), count: Number(r.COUNT) || 0, until: r.UNTIL || '', days: r.BYDAY ? r.BYDAY.split(',').map((d) => { const m = /^([+-]?\d+)?(SU|MO|TU|WE|TH|FR|SA)$/.exec(d); return m && { n: Number(m[1]) || 0, d: WD.indexOf(m[2]) }; }).filter(Boolean) : null, dates: nums('BYMONTHDAY'), months: nums('BYMONTH'), pos: nums('BYSETPOS'), week: Math.max(0, WD.indexOf(r.WKST || 'MO')), odd: !/^(?:DAILY|WEEKLY|MONTHLY|YEARLY)$/.test(r.FREQ || '') || !!(r.BYHOUR || r.BYMINUTE || r.BYWEEKNO || r.BYYEARDAY) }; };
// the times on the wall from start on, in their order, up to `to`. from: earlier ones may be left out
function* repeats(r, start, from, to) {
  if (r.odd) { yield start; return; } const s = new Date(start), clockPart = start % DAY + (start < 0 ? DAY : 0), day0 = start - clockPart, y0 = s.getUTCFullYear(), m0 = s.getUTCMonth(), d0 = s.getUTCDate(); let given = 0;
  const long = { DAILY: DAY, WEEKLY: 7 * DAY, MONTHLY: 28 * DAY, YEARLY: 365 * DAY }[r.freq] * r.every, longest = { DAILY: DAY, WEEKLY: 7 * DAY, MONTHLY: 31 * DAY, YEARLY: 366 * DAY }[r.freq] * r.every; let k = !r.count && from > start ? Math.max(0, Math.floor((from - start) / longest) - 2) : 0;
  const ofMonth = (y, m) => { const first = Date.UTC(y, m, 1), len = new Date(Date.UTC(y, m + 1, 0)).getUTCDate(), wd = new Date(first).getUTCDay(), inDays = (d) => !r.days || r.days.some((x) => (wd + d - 1) % 7 === x.d); let l = [];
    if (r.dates) l = r.dates.map((d) => (d < 0 ? len + d + 1 : d)).filter((d) => d >= 1 && d <= len && inDays(d)); else if (r.days) for (const x of r.days) { const f = 1 + ((x.d - wd + 7) % 7), c = Math.floor((len - f) / 7) + 1; if (!x.n) for (let i = 0; i < c; i++) l.push(f + i * 7); else { const i = x.n > 0 ? x.n - 1 : c + x.n; if (i >= 0 && i < c) l.push(f + i * 7); } } else if (d0 <= len) l = [d0]; return l.map((d) => first + (d - 1) * DAY); };
  for (let n = 0; n < 20000; n++, k++) {
    let set; if (r.freq === 'DAILY') { const d = day0 + k * r.every * DAY, x = new Date(d); set = (!r.months || r.months.includes(x.getUTCMonth() + 1)) && (!r.days || r.days.some((w) => w.d === x.getUTCDay())) && (!r.dates || r.dates.includes(x.getUTCDate())) ? [d] : []; }
    else if (r.freq === 'WEEKLY') { const w = day0 - ((s.getUTCDay() - r.week + 7) % 7) * DAY + k * r.every * 7 * DAY; set = (r.days ? r.days.map((x) => x.d) : [s.getUTCDay()]).map((d) => w + ((d - r.week + 7) % 7) * DAY).filter((d) => !r.months || r.months.includes(new Date(d).getUTCMonth() + 1)); }
    else if (r.freq === 'MONTHLY') { const m = m0 + k * r.every, y = y0 + Math.floor(m / 12); set = !r.months || r.months.includes((m % 12) + 1) ? ofMonth(y, m % 12) : []; }
    else set = (r.months || [m0 + 1]).flatMap((m) => ofMonth(y0 + k * r.every, m - 1));
    set = [...new Set(set)].sort((a, b) => a - b); if (r.pos) set = r.pos.map((p) => set[p > 0 ? p - 1 : set.length + p]).filter((x) => x !== undefined).sort((a, b) => a - b);
    for (const d of set) { const w = d + clockPart; if (w < start) continue; given++; if (r.count && given > r.count) return; if (w > to) return; yield w; } if (day0 + (k - 2) * long > to) return;
  }
}

// ---------- read ----------
// Everything between two moments: [{ uid, start, end, day, title, place, notes, repeats, odd, others, one: the moment that stands for this single one, alarm }]
function events(text, from, to) {
  const out = [], by = new Map(); for (const cal of tree(text).subs.filter((c) => c.name === 'VCALENDAR')) for (const e of cal.subs.filter((c) => c.name === 'VEVENT')) { const id = get(e, 'UID')?.value || crypto.randomUUID(); by.set(id, [...(by.get(id) || []), e]); }
  for (const [uid, l] of by) {
    const moved = new Map(), read = (e) => { const p = get(e, 'DTSTART'), s = p && time(p); if (!s) return null; const ep = get(e, 'DTEND'), x = ep && time(ep), long = x ? (s.day ? x.w - s.w : at(x) - at(s)) : get(e, 'DURATION') ? span(get(e, 'DURATION').value) : s.day ? DAY : 0; return { s, long: Math.max(0, long) || (s.day ? DAY : 0) }; };
    const say = (e, start, long, day, more) => ({ uid, start, end: day ? 0 : start + long, day, days: day ? Math.max(1, Math.round(long / DAY)) : 0, title: plain(get(e, 'SUMMARY')?.value).trim() || '(no title)', place: plain(get(e, 'LOCATION')?.value).trim(), notes: plain(get(e, 'DESCRIPTION')?.value).trim(), others: all(e, 'ATTENDEE').map((p) => p.par.CN || p.value.replace(/^mailto:/i, '')), ...more });
    const put = (e, x, start, more) => { if (/^CANCELLED$/i.test(get(e, 'STATUS')?.value || '')) return; const o = say(e, start, x.long, x.s.day, more), end = x.s.day ? start + x.long : o.end; if (start < to && (end > from || (end === start && start >= from))) out.push(o); };
    for (const e of l) { const p = get(e, 'RECURRENCE-ID'), t = p && time(p); if (t) moved.set(t.day ? 'd' + t.w : at(t), e); }
    for (const e of l) {
      const x = read(e); if (!x) continue; const rid = get(e, 'RECURRENCE-ID'); if (rid) { const t = time(rid); if (t) put(e, x, at(x.s), { repeats: true, one: at(t), changed: true }); continue; }
      const rr = get(e, 'RRULE'), extra = all(e, 'RDATE'); if (!rr && !extra.length) { put(e, x, at(x.s), { one: at(x.s) }); continue; }
      const r = rr ? rule(rr.value) : null, off = new Set(all(e, 'EXDATE').flatMap((p) => p.value.split(',').map((v) => time(p, v)).filter(Boolean).map((t) => (t.day ? 'd' + t.w : at(t))))), key = (w) => (x.s.day ? 'd' + w : real(w, x.s.tz)), u = r?.until && time({ par: {} }, r.until), last = u ? (u.day ? u.w + DAY - 1 : Infinity) : Infinity, lo = from - x.long - 2 * DAY, hi = to + 2 * DAY, walls = new Set(extra.flatMap((p) => p.value.split(',').map((v) => time(p, v)?.w)).filter((w) => w !== undefined)); if (!r) walls.add(x.s.w);
      if (r) for (const w of repeats(r, x.s.w, lo, hi)) { if (w > last || (u && !u.day && real(w, x.s.day ? HERE() : x.s.tz) > at(u))) break; walls.add(w); }
      for (const w of walls) if (!off.has(key(w)) && !moved.has(key(w))) { const t = real(w, x.s.day ? HERE() : x.s.tz); put(e, x, t, { repeats: true, one: t, ...(r?.odd ? { odd: true } : {}) }); }
    }
  }
  return out.sort((a, b) => a.start - b.start || b.day - a.day);
}

// ---------- write ----------
const two = (n) => String(n).padStart(2, '0'), digits = (w) => { const d = new Date(w); return `${d.getUTCFullYear()}${two(d.getUTCMonth() + 1)}${two(d.getUTCDate())}`; }, clockOf = (w) => { const d = new Date(w); return `T${two(d.getUTCHours())}${two(d.getUTCMinutes())}${two(d.getUTCSeconds())}`; };
const stamp = (t) => digits(t) + clockOf(t) + 'Z', off = (ms) => `${ms < 0 ? '-' : '+'}${two(Math.floor(Math.abs(ms) / 3600000))}${two(Math.round(Math.abs(ms) / 60000) % 60)}`;
// the rules of a time zone, which an entry that repeats has to bring along: when the clocks change
function zoneText(tz, year) {
  const o = (t) => wall(t, tz) - t, ch = []; for (let t = Date.UTC(year, 0, 1), end = Date.UTC(year + 1, 0, 1); t < end; t += DAY) if (o(t) !== o(t + DAY)) { let a = t, b = t + DAY; while (b - a > 1000) { const m = Math.floor((a + b) / 2000) * 1000; if (o(m) === o(a)) a = m; else b = m; } ch.push({ t: b, from: o(a), to: o(b) }); }
  const part = (kind, c, w, more) => [`BEGIN:${kind}`, `DTSTART:${digits(w)}${clockOf(w)}`, `TZOFFSETFROM:${off(c.from)}`, `TZOFFSETTO:${off(c.to)}`, ...more, `END:${kind}`], low = Math.min(...ch.map((c) => c.to), o(Date.UTC(year, 0, 1)));
  return ['BEGIN:VTIMEZONE', `TZID:${tz}`, ...(ch.length ? ch.flatMap((c) => { const w = c.t + c.from, d = new Date(w), n = d.getUTCDate(), len = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate(); return part(c.to === low ? 'STANDARD' : 'DAYLIGHT', c, w, [`RRULE:FREQ=YEARLY;BYMONTH=${d.getUTCMonth() + 1};BYDAY=${n + 7 > len ? -1 : Math.ceil(n / 7)}${WD[d.getUTCDay()]}`]); }) : part('STANDARD', { from: o(Date.UTC(year, 0, 1)), to: o(Date.UTC(year, 0, 1)) }, Date.UTC(year, 0, 1), [])), 'END:VTIMEZONE'];
}
// o: { title, start, end, day, place, notes, repeat: 'daily' | 'weekly' | 'monthly' | 'yearly', until, remind: minutes before }. start and end: moments; for whole days the wall time of that day, end is the last day
const whenLines = (o, tz) => (o.day ? [`DTSTART;VALUE=DATE:${digits(o.start)}`, `DTEND;VALUE=DATE:${digits((o.end ?? o.start) + DAY)}`] : tz ? [`DTSTART;TZID=${tz}:${digits(wall(o.start, tz))}${clockOf(wall(o.start, tz))}`, `DTEND;TZID=${tz}:${digits(wall(o.end, tz))}${clockOf(wall(o.end, tz))}`] : [`DTSTART:${stamp(o.start)}`, `DTEND:${stamp(o.end)}`]);
function make(o, now = Date.now(), tz = HERE()) {
  const uid = `${crypto.randomUUID()}@ai-studio`, zoned = !o.day && o.repeat ? tz : '';
  const l = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//A. I. Studio//EN', 'CALSCALE:GREGORIAN', ...(zoned ? zoneText(zoned, new Date(o.start).getUTCFullYear()) : []), 'BEGIN:VEVENT', `UID:${uid}`, `DTSTAMP:${stamp(now)}`, ...whenLines(o, zoned), `SUMMARY:${esc(o.title)}`];
  if (o.place) l.push(`LOCATION:${esc(o.place)}`); if (o.notes) l.push(`DESCRIPTION:${esc(o.notes)}`); if (o.repeat) l.push(`RRULE:FREQ=${o.repeat.toUpperCase()}${o.until ? `;UNTIL=${o.day ? digits(o.until) : stamp(real(o.until + DAY - 1000, tz))}` : ''}`);
  if (o.remind >= 0) l.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc(o.title)}`, `TRIGGER:-PT${Math.round(o.remind)}M`, 'END:VALARM'); l.push('END:VEVENT', 'END:VCALENDAR'); return { uid, text: l.map(fold).join('\r\n') + '\r\n' };
}
// Changes only what is given and leaves all else as it stood. c: { title, place, notes, start, end, day, skip: a single one of a row that is left out }
function edit(text, uid, c, now = Date.now()) {
  const l = unfold(text), out = []; let i = 0, done = false;
  while (i < l.length) {
    if (!/^BEGIN:VEVENT$/i.test(l[i])) { out.push(l[i++]); continue; } let j = i; while (j < l.length && !/^END:VEVENT$/i.test(l[j])) j++; let b = l.slice(i + 1, j); i = j + 1;
    const top = (re) => { let deep = 0; return b.filter((x) => { if (/^BEGIN:/i.test(x)) deep++; const hit = !deep && re.test(x); if (/^END:/i.test(x)) deep--; return hit; }); }, main = top(/^UID[;:]/i)[0]?.replace(/^UID[^:]*:/i, '') === uid && !top(/^RECURRENCE-ID[;:]/i).length;
    if (main) { done = true; const start = prop(top(/^DTSTART[;:]/i)[0] || ''), put = (names, add) => { const re = new RegExp(`^(?:${names})[;:]`, 'i'), gone = new Set(top(re)); let deep = 0; b = b.filter((x) => { if (/^BEGIN:/i.test(x)) deep++; const keep = deep || !gone.has(x); if (/^END:/i.test(x)) deep--; return keep; }); const k = b.findIndex((x) => /^BEGIN:/i.test(x)); b.splice(k < 0 ? b.length : k, 0, ...add); };
      if (c.title !== undefined) put('SUMMARY', [`SUMMARY:${esc(c.title)}`]); if (c.place !== undefined) put('LOCATION', c.place ? [`LOCATION:${esc(c.place)}`] : []); if (c.notes !== undefined) put('DESCRIPTION', c.notes ? [`DESCRIPTION:${esc(c.notes)}`] : []); if (c.start !== undefined) put('DTSTART|DTEND|DURATION', whenLines(c, ''));
      if (c.skip !== undefined) { const t = time(start); b.splice(0, 0, t.day ? `EXDATE;VALUE=DATE:${digits(wall(c.skip, HERE()))}` : start.par.TZID ? `EXDATE;TZID=${start.par.TZID}:${digits(wall(c.skip, t.tz))}${clockOf(wall(c.skip, t.tz))}` : `EXDATE:${stamp(c.skip)}`); }
      const seq = Number(top(/^SEQUENCE[;:]/i)[0]?.split(':')[1]) || 0; put('SEQUENCE|DTSTAMP|LAST-MODIFIED', [`SEQUENCE:${seq + 1}`, `DTSTAMP:${stamp(now)}`, `LAST-MODIFIED:${stamp(now)}`]); }
    out.push('BEGIN:VEVENT', ...b, 'END:VEVENT');
  }
  if (!done) throw new Error('That entry is not there any more.'); return out.map(fold).join('\r\n') + '\r\n';
}

module.exports = { events, make, edit, zone, wall, real, tree, HERE, DAY, _rule: rule, _repeats: repeats, _zone: zoneText };
