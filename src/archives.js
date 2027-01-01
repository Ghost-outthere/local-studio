// Real photos from free archives: the Library of Congress (its catalog of prints and photographs) and Wikimedia Commons. You search, you see what the
// archive itself says about the rights, and you pick. What is kept goes into the Gallery with its source, so that the credits write themselves.
// Your words go to these two archives and nowhere else. What they say about rights is passed on as it stands; it is no promise by this app.
'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');
const NAMES = { loc: 'Library of Congress', commons: 'Wikimedia Commons' }, PER = 12, MOST = 80 * 1024 * 1024, WIDE = 4096;
const HOSTS = /^(?:(?:commons|upload|thumb)\.wikimedia\.org|(?:www|cdn|tile|memory)\.loc\.gov|loc\.gov)$/;
const safe = (u) => { let x; try { x = new URL(u, 'https://www.loc.gov/'); } catch { return ''; } if (x.protocol === 'http:') x.protocol = 'https:'; return x.protocol === 'https:' && !x.port && !x.username && HOSTS.test(x.hostname) ? x.href : ''; };
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', times: '×', copy: '©', eacute: 'é', uuml: 'ü', ouml: 'ö', auml: 'ä' };
// Commons writes its notes in HTML, some of it hidden from readers; only the words that can be seen are kept
const plain = (s, n = 400) => { const t = String(s ?? '').replace(/<(style|script)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<(\w+)[^>]*display:\s*none[^>]*>[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>|<\/(p|div|li|tr)>/gi, ' ').replace(/<[^>]*>/g, '').replace(/&#(x?)([0-9a-f]+);/gi, (m, x, c) => { const k = parseInt(c, x ? 16 : 10); return k > 31 && k < 0x110000 ? String.fromCodePoint(k) : ' '; }).replace(/&(\w+);/g, (m, k) => ENT[k] ?? m).replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1).replace(/\s+\S*$/, '') + '…' : t; };
const first = (t) => /^.{12,160}?[.!](?=\s|$)/.exec(t)?.[0] || (t.length > 160 ? t.slice(0, 159) + '…' : t);

// What may be done with it, in the words of the archive. kind: free, credit (name the author), share (name the author, and pass changed versions on under the same terms), look (read the note), unknown
function rights({ licence = '', url = '', note = '', limits = '', from }) {
  const l = plain(licence, 80), t = plain(note, 700), more = { personality: 'People who can be recognized may have a say in how it is used, above all in advertising.', trademarked: 'It shows a trademark.', insignia: 'It shows an official badge or emblem.', currency: 'It shows money; some countries limit such pictures.', communist: 'It shows a symbol that some countries do not allow.', nazi: 'It shows a symbol that some countries do not allow.', '2257': '' }, extra = [...new Set(String(limits || '').toLowerCase().split(/[|,;\s]+/).filter(Boolean).map((k) => more[k] ?? `The archive adds: ${k.slice(0, 40)}.`))].filter(Boolean).join(' ');
  if (from === 'loc') { if (!t) return { kind: 'unknown', text: 'The archive does not say', note: 'This entry has no note about rights. Look at the page of the picture before you use it.', url: '' }; return { kind: /\bno known (?:copyright )?restrictions\b|\bpublic domain\b/i.test(t) && !/\b(?:may be|some|except|however|not) (?:\w+ )?(?:restricted|restrictions)\b/i.test(t.replace(/no known (?:copyright )?restrictions/gi, '')) ? 'free' : 'look', text: first(t), note: t, url: safe(/https?:\/\/[^\s)]+/.exec(t)?.[0] || '') }; }
  const k = /\b(?:nc|nd)\b/i.test(l) ? 'look' : /^(?:public domain|pd\b|cc0|cc[- ]?zero|no restrictions)/i.test(l) ? 'free' : /^cc[- ]by[- ]sa\b/i.test(l) ? 'share' : /^cc[- ]by\b/i.test(l) ? 'credit' : l ? 'look' : 'unknown';
  return { kind: k, text: l || 'The archive does not say', note: [{ free: '', credit: 'Name the author and the licence.', share: 'Name the author and the licence. If you change the picture, you have to pass it on under the same licence.', look: 'Read the terms on its page before you use it.', unknown: 'Look at the page of the picture before you use it.' }[k], extra].filter(Boolean).join(' '), url: /^https:\/\/(?:creativecommons|www\.gnu)\.org\//.test(String(url).replace(/^http:/, 'https:')) ? String(url).replace(/^http:/, 'https:') : '' };
}
const day = (s) => plain(s, 80).replace(/^(\d{4}-\d\d-\d\d)[ T][\d:.+Z-]+$/i, '$1').replace(/^unknown date$/i, '');
function fromCommons(p) {
  const i = p?.imageinfo?.[0], m = i?.extmetadata || {}, v = (k) => m[k]?.value; if (!i?.thumburl || !/^image\//.test(i.mime || '') || !(i.width >= 300)) return null;
  const title = plain(String(p.title || '').replace(/^File:/i, '').replace(/\.\w{2,5}$/, '').replace(/_/g, ' '), 160), by = plain(v('Artist'), 120);
  return { id: 'c' + p.pageid, from: 'commons', title, about: plain(v('ImageDescription'), 600), date: day(v('DateTimeOriginal')), by: /^unknown( author)?$/i.test(by) ? '' : by, w: i.width, h: i.height, page: safe(i.descriptionurl), rights: rights({ licence: v('LicenseShortName'), url: v('LicenseUrl'), limits: v('Restrictions'), from: 'commons' }), small: safe(i.thumburl), file: String(p.title || ''), whole: i.size <= 25 * 1024 * 1024 && Math.max(i.width, i.height) <= 9000 && /^image\/(jpeg|png|webp)$/.test(i.mime) ? safe(i.url) : '', order: p.index || 0 };
}
function fromLoc(r) {
  const pk = String(r?.pk || ''), thumb = safe(r?.image?.thumb || ''); if (!/^\d{5,12}$/.test(pk) || !thumb || /\.gif$/i.test(thumb) || /notdigitized|grouprecord|look_tif/i.test(thumb)) return null;
  return { id: 'l' + pk, from: 'loc', title: plain(r.title, 200).replace(/^\[(.*)\]$/, '$1'), about: '', date: plain(r.created_published_date, 80), by: plain(r.creator, 120), w: 0, h: 0, page: `https://www.loc.gov/pictures/item/${pk}/`, rights: null, small: thumb, mid: safe(r.image.full || ''), order: r.index || 0 };
}
// the page of one picture in the catalog: here stands what may be done with it, and how large it is there
function fill(x, j) {
  const i = j?.item || {}, s = (Array.isArray(j?.resources) ? j.resources : []).find((y) => /\.jpe?g$/i.test(y?.large || '') || /\.jpe?g$/i.test(y?.medium || '')) || {}, pic = (u) => (/\.(jpe?g|tiff?)$/i.test(u || '') ? safe(u) : '');
  const far = String(i.display_offsite) === 'False' || i.display_offsite === false;
  return Object.assign(x, { about: plain(i.summary, 600), by: x.by || plain(i.creators?.[0]?.title, 120), rights: rights({ note: [i.rights_information, i.rights_advisory, i.access_advisory].flat().filter((t) => typeof t === 'string').join(' '), from: 'loc' }), mid: pic(s.large) || pic(s.medium) || x.mid, whole: far ? '' : pic(s.larger), size: Number(s.larger_s) || 0, far });
}
const credit = (x) => [`“${x.title}”${x.by ? `, ${x.by}` : ''}${x.date ? `, ${x.date}` : ''}`, NAMES[x.from], String(x.rights?.text || '').replace(/[.\s]+$/, '')].filter(Boolean).join('. ') + `. ${x.page}`;
const open = (x) => ({ id: x.id, from: x.from, where: NAMES[x.from], title: x.title, about: x.about, date: x.date, by: x.by, w: x.w, h: x.h, page: x.page, rights: x.rights, far: !!x.far, credit: credit(x) });

// d: web(url, opts), ffmpeg(args, { signal }), file (the list of what was kept), dir() the Gallery's folder, note(file, info), there(file), log(text)
module.exports = (d) => {
  const seen = new Map(), pics = new Map(), rest = {}, keep = (x) => { if (!seen.has(x.id) && seen.size > 900) seen.delete(seen.keys().next().value); seen.set(x.id, x); return x; };
  const load = () => { try { const l = JSON.parse(fs.readFileSync(d.file, 'utf8')); return Array.isArray(l) ? l : []; } catch { return []; } }, save = (l) => { fs.writeFileSync(d.file + '.tmp', JSON.stringify(l.slice(0, 1000), null, 1)); fs.renameSync(d.file + '.tmp', d.file); };
  async function get(url, { signal, most = 8 * 1024 * 1024, secs = 25, json } = {}) {
    url = safe(url); if (!url) throw new Error('That picture does not lie in one of the archives.'); const who = /loc\.gov$/.test(new URL(url).hostname) ? 'loc' : 'commons'; if (rest[who] > Date.now()) throw new Error(`The ${NAMES[who]} asked for a pause. Try again ${rest[who] - Date.now() > 120000 ? 'later' : 'in a minute'}.`);
    const late = AbortSignal.timeout(secs * 1000), s = signal ? AbortSignal.any([signal, late]) : late; let r;
    try { r = await d.web(url, { headers: { 'User-Agent': 'Mozilla/5.0 LocalStudio', Accept: json ? 'application/json' : 'image/*' }, signal: s }); } catch (e) { if (signal?.aborted) throw e; if (/Tor/.test(e.message)) throw e; throw new Error(late.aborted ? `The ${NAMES[who]} did not answer in time.` : `The ${NAMES[who]} cannot be reached right now.`); }
    if (r.url && !safe(r.url)) throw new Error('The archive sent the app somewhere else, so nothing was fetched.'); if (r.status === 429 || r.status === 503) { rest[who] = Date.now() + Math.min(3600, Math.max(60, Number(r.headers.get('retry-after')) || (r.status === 429 ? 600 : 60))) * 1000; throw new Error(`The ${NAMES[who]} asked for a pause. Try again later.`); } if (!r.ok) throw new Error(`The ${NAMES[who]} answered with an error (${r.status}).`);
    if (Number(r.headers.get('content-length')) > most) throw new Error('That picture is too large.'); const parts = []; let n = 0; try { for await (const c of r.body) { n += c.length; if (n > most) throw new Error('That picture is too large.'); parts.push(Buffer.from(c)); } } catch (e) { if (late.aborted && !signal?.aborted) throw new Error(`The ${NAMES[who]} did not send it in time.`); throw e; }
    const b = Buffer.concat(parts); if (!json) return b; try { return JSON.parse(b.toString('utf8')); } catch { throw new Error(`The ${NAMES[who]} answered with something that cannot be read.`); }
  }
  const API = 'https://commons.wikimedia.org/w/api.php?action=query&format=json&formatversion=2&iiextmetadatalanguage=en&prop=imageinfo&iiprop=url%7Csize%7Cmime%7Cextmetadata';
  async function commons(q, page, signal) {
    let j; for (let n = 0; n < 3; n++) { j = await get(`${API}&generator=search&gsrnamespace=6&gsrlimit=${PER}&gsroffset=${page * PER}&iiurlwidth=330&gsrsearch=${encodeURIComponent('filetype:bitmap ' + q)}`, { signal, json: true }); if (!/busy|maxlag|ratelimited/i.test(j.error?.code || '')) break; if (n < 2) await new Promise((r) => setTimeout(r, d.wait ?? 2000)); } // its search says now and then that it has too much to do
    if (j.error) throw new Error(/busy|maxlag|ratelimited/i.test(j.error.code || '') ? 'The search of Wikimedia Commons is too busy right now. Try again in a minute.' : 'Wikimedia Commons could not search for that.'); return { items: (j.query?.pages || []).map(fromCommons).filter(Boolean).sort((a, b) => a.order - b.order), more: !!j.continue };
  }
  async function loc(q, page, signal) {
    const j = await get(`https://www.loc.gov/pictures/search/?q=${encodeURIComponent(q)}&fo=json&c=${PER}&sp=${page + 1}`, { signal, json: true }), l = (j.results || []).map(fromLoc).filter(Boolean).map((x) => seen.get(x.id)?.rights ? seen.get(x.id) : x), todo = l.filter((x) => !x.rights);
    await Promise.all([0, 1, 2, 3].map(async () => { for (let x; (x = todo.shift()); ) try { fill(x, await get(`https://www.loc.gov/pictures/item/${x.id.slice(1)}/?fo=json`, { signal, json: true })); } catch (e) { if (signal?.aborted) throw e; x.rights = { kind: 'unknown', text: 'Could not be looked up', note: 'The note about rights could not be fetched. Look at the page of the picture before you use it.', url: '' }; } }));
    return { items: l, more: (j.pages?.total || 0) > page + 1 };
  }
  let now = null;
  async function search({ text, where = '', page = 0 } = {}) {
    const q = String(text || '').replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, 200); if (!/[\p{L}\p{N}]{2}/u.test(q)) throw new Error('Type a name, a place or a year first.'); page = Math.max(0, Math.min(40, Math.round(Number(page) || 0))); now?.abort(); const ac = (now = new AbortController()), use = Object.entries({ loc, commons }).filter(([k]) => !where || where === k); if (!use.length) throw new Error('That archive is not known here.');
    const got = await Promise.allSettled(use.map(([, f]) => f(q, page, ac.signal))); if (ac.signal.aborted) return { stopped: true, items: [] }; if (now === ac) now = null; const bad = got.flatMap((r, i) => (r.status === 'rejected' ? [{ where: NAMES[use[i][0]], why: String(r.reason?.message || r.reason) }] : [])); if (bad.length === use.length) throw new Error(bad.map((b) => b.why).join(' '));
    const lists = got.filter((r) => r.status === 'fulfilled').map((r) => r.value), items = []; for (let i = 0; i < PER; i++) for (const l of lists) if (l.items[i]) items.push(open(keep(l.items[i]))); // one of each in turn
    return { items, more: lists.some((l) => l.more), page, bad };
  }
  const one = (id) => { const x = seen.get(String(id || '')) || load().find((y) => y.id === id)?.from_archive; if (!x) throw new Error('Search for it again, please.'); return x; };
  const isPic = (b) => (b[0] === 0xff && b[1] === 0xd8 ? 'jpeg' : b.subarray(0, 8).toString('latin1') === '\x89PNG\r\n\x1a\n' ? 'png' : b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' ? 'webp' : /^(II\*\0|MM\0\*)$/.test(b.subarray(0, 4).toString('latin1')) ? 'tiff' : '');
  const sized = async (x, width, signal) => { const j = await get(`${API}&pageids=${x.id.slice(1)}&iiurlwidth=${width}`, { signal, json: true }); return safe(j.query?.pages?.[0]?.imageinfo?.[0]?.thumburl || ''); };
  // the picture as the page shows it; the archives are asked by this PC, never by the page itself
  async function pic(id, big) {
    const x = one(id), key = id + (big ? '+' : ''); if (pics.has(key)) return pics.get(key); const b = await get(big ? (x.from === 'loc' ? x.mid || x.small : x.w > 1280 || !x.whole ? await sized(x, 1280) : x.whole) : x.small, { most: 25 * 1024 * 1024 }), k = isPic(b); if (!k || k === 'tiff') throw new Error('That picture cannot be shown here.');
    const u = `data:image/${k};base64,` + b.toString('base64'); if (pics.size > 150) pics.delete(pics.keys().next().value); pics.set(key, u); return u;
  }
  // into the Gallery, as large as is useful for a video
  async function take(id, { signal } = {}) {
    const x = one(id), had = load().find((y) => y.id === id); if (had && d.there(had.file)) return { file: had.file, had: true, ...open(x) };
    const from = []; if (x.from === 'loc') { if (x.whole && x.size > 0 && x.size <= MOST) from.push(x.whole); from.push(x.mid, x.small); } else { if (x.whole) from.push(x.whole); from.push(() => sized(x, Math.min(x.w, 3840), signal)); }
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ls-photo-')); let why = null;
    try {
      for (const f of from) { if (!f) continue; try {
        const u = typeof f === 'function' ? await f() : f, b = await get(u, { signal, most: MOST, secs: 120 }), k = isPic(b); if (!k) throw new Error('What the archive sent is not a picture.'); const a = path.join(dir, 'in.' + k), o = path.join(dir, 'out.jpg'), file = `photo-${crypto.randomUUID()}.jpg`; await fs.promises.writeFile(a, b);
        await d.ffmpeg(['-hide_banner', '-loglevel', 'error', '-y', '-i', a, '-frames:v', '1', '-vf', `setsar=1,scale='min(${WIDE},iw)':'min(${WIDE},ih)':force_original_aspect_ratio=decrease,format=yuvj420p`, '-q:v', '2', '-map_metadata', '-1', o], { signal }); const out = await fs.promises.readFile(o); fs.mkdirSync(d.dir(), { recursive: true }); fs.writeFileSync(path.join(d.dir(), file), out);
        d.note(file, { prompt: x.title, op: 'archive', label: NAMES[x.from], credit: credit(x), rights: x.rights?.kind || '' }); const l = load().filter((y) => y.id !== id); l.unshift({ id, file, at: Date.now(), from_archive: { ...x, order: undefined } }); save(l); d.log(`Archive photos: kept “${x.title.slice(0, 80)}” from the ${NAMES[x.from]}`); return { file, ...open(x) };
      } catch (e) { if (signal?.aborted || /pause|ffmpeg, a free/.test(e.message)) throw e; why = e; } }
      throw why || new Error('The archive shows this picture only in its own rooms.');
    } finally { fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {}); }
  }
  const kept = () => load().filter((y) => d.there(y.file)).map((y) => ({ ...open(y.from_archive), file: y.file, at: y.at, videos: y.videos || [] }));
  const credits = (ids) => kept().filter((y) => !ids?.length || ids.includes(y.id)).reverse().map((y) => '- ' + y.credit).join('\n');
  const used = (id, name) => { const l = load(), y = l.find((z) => z.id === id); if (y) { y.videos = [...new Set([...(y.videos || []), String(name).slice(0, 90)])].slice(-20); save(l); } };
  return { search, pic, take, kept, credits, used, one: (id) => open(one(id)) };
};
Object.assign(module.exports, { plain, rights, fromCommons, fromLoc, fill, credit, safe, NAMES });
