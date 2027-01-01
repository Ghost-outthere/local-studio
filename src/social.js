// Social accounts: YouTube, TikTok, Facebook Pages and Instagram, directly through their own APIs, any number of accounts of each.
// You sign in yourself in your browser; A. I. Studio only ever receives a token. Client secrets and tokens are kept
// encrypted with Windows (DPAPI, via Electron safeStorage) in one file, never in settings.json, backups or chats.
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { app, safeStorage, shell, net } = require('electron');
const store = require('./store');

const TIKTOK_PORT = 53682; // TikTok and Meta want the sign-in address registered in advance, so these are fixed
const META_PORT = 53683;
const TIKTOK_REDIRECT = `http://127.0.0.1:${TIKTOK_PORT}/callback/`;
const META_REDIRECT = `http://localhost:${META_PORT}/callback/`;
const GRAPH_VERSION = 'v25.0';

// Real endpoints. LS_SOCIAL_MOCK points all of them at a local test server (used only by the tests).
const MOCK = process.env.LS_SOCIAL_MOCK || '';
const ep = (real, mock) => (MOCK ? MOCK + mock : real);
const URLS = {
  gAuth: () => ep('https://accounts.google.com/o/oauth2/v2/auth', '/g/auth'),
  gToken: () => ep('https://oauth2.googleapis.com/token', '/g/token'),
  gRevoke: () => ep('https://oauth2.googleapis.com/revoke', '/g/revoke'),
  yt: () => ep('https://www.googleapis.com/youtube/v3', '/yt'),
  ytUpload: () => ep('https://www.googleapis.com/upload/youtube/v3/videos', '/ytup'),
  tAuth: () => ep('https://www.tiktok.com/v2/auth/authorize/', '/t/auth'),
  tApi: () => ep('https://open.tiktokapis.com', '/t'),
  mAuth: () => ep(`https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth`, '/m/auth'),
  graph: () => ep(`https://graph.facebook.com/${GRAPH_VERSION}`, '/m'),
  rupload: () => ep('https://rupload.facebook.com', '/mrup'),
};

// "apps" are the developer keys you make once per platform; "accounts" are the people or pages you sign in as (any number).
const PLATFORMS = {
  youtube: { name: 'YouTube', scopes: ['https://www.googleapis.com/auth/youtube.readonly', 'https://www.googleapis.com/auth/youtube.upload'] },
  tiktok: { name: 'TikTok', scopes: ['user.info.basic', 'user.info.stats', 'video.list', 'video.publish'] },
  meta: { name: 'Facebook and Instagram', scopes: ['public_profile', 'pages_show_list', 'pages_read_engagement', 'pages_read_user_content', 'pages_manage_posts', 'instagram_basic', 'instagram_content_publish', 'instagram_manage_comments'] },
};
const ACCOUNT_KINDS = { youtube: 'YouTube', tiktok: 'TikTok', facebook: 'Facebook', instagram: 'Instagram' };

// ---------- the encrypted vault ----------
const vaultFile = () => path.join(app.getPath('userData'), 'social.vault');
function normalize(v) {
  if (v && v.apps && Array.isArray(v.accounts)) return v;
  // first version stored one account per platform: move it over
  const out = { apps: {}, accounts: [] };
  for (const id of ['youtube', 'tiktok']) {
    const x = v?.[id]; if (!x) continue;
    out.apps[id] = { clientId: x.clientId || x.clientKey || '', clientSecret: x.clientSecret || '' };
    if (x.tokens) out.accounts.push({ id: crypto.randomBytes(4).toString('hex'), platform: id, label: x.name || PLATFORMS[id].name, name: x.name || '', tokens: x.tokens, extra: {} });
  }
  return out;
}
function readVault() {
  try {
    const raw = fs.readFileSync(vaultFile());
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows could not unlock the stored sign-ins.');
    return normalize(JSON.parse(safeStorage.decryptString(raw)));
  } catch { return { apps: {}, accounts: [] }; } // missing, or unreadable (another Windows user, corrupted): start clean
}
function writeVault(v) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('This PC cannot encrypt secrets (Windows data protection is unavailable), so sign-ins cannot be saved safely.');
  const tmp = vaultFile() + '.tmp';
  fs.writeFileSync(tmp, safeStorage.encryptString(JSON.stringify(v)));
  fs.renameSync(tmp, vaultFile());
}
const platform = (id) => { const p = PLATFORMS[id]; if (!p) throw new Error('Unknown platform: ' + id); return p; };

function status() {
  const v = readVault();
  const out = { redirects: { tiktok: TIKTOK_REDIRECT, meta: META_REDIRECT }, apps: {}, accounts: v.accounts.map((a) => ({ id: a.id, platform: a.platform, label: a.label, name: a.name })) };
  for (const id of Object.keys(PLATFORMS)) out.apps[id] = { clientId: v.apps[id]?.clientId || '', hasSecret: !!v.apps[id]?.clientSecret };
  return out;
}
function saveKeys(id, { clientId, clientSecret }) {
  platform(id);
  const v = readVault(), x = v.apps[id] || {};
  if (typeof clientId === 'string') x.clientId = clientId.trim();
  if (typeof clientSecret === 'string' && clientSecret.trim()) x.clientSecret = clientSecret.trim();
  v.apps[id] = x;
  writeVault(v);
  return status();
}
function renameAccount(id, label) {
  const v = readVault(), a = v.accounts.find((x) => x.id === id);
  if (!a) throw new Error('That account is no longer connected.');
  a.label = String(label || '').trim().slice(0, 60) || a.name || ACCOUNT_KINDS[a.platform];
  writeVault(v);
  return status();
}
// add an account, or refresh one you signed in with before (same person or page)
function upsertAccount(acc) {
  const v = readVault();
  const same = v.accounts.find((x) => x.platform === acc.platform && x.key === acc.key);
  if (same) Object.assign(same, { ...acc, id: same.id, label: same.label });
  else v.accounts.push({ id: crypto.randomBytes(4).toString('hex'), label: acc.name || ACCOUNT_KINDS[acc.platform], ...acc });
  writeVault(v);
  return same ? 'updated' : 'added';
}
// pick the account a tool call means: by name when given, the only one otherwise
function pick(kind, hint) {
  const all = readVault().accounts.filter((a) => a.platform === kind);
  const k = ACCOUNT_KINDS[kind];
  if (!all.length) throw new Error(`No ${k} account is connected. Open Connectors → Social accounts and add one.`);
  const h = String(hint || '').trim().toLowerCase();
  if (h) {
    const m = all.filter((a) => [a.id, a.label, a.name, a.extra?.username].some((t) => String(t || '').toLowerCase() === h)) ;
    const loose = m.length ? m : all.filter((a) => [a.label, a.name, a.extra?.username].some((t) => String(t || '').toLowerCase().includes(h)));
    if (loose.length === 1) return loose[0];
    throw new Error(`${loose.length ? 'More than one' : 'No'} ${k} account matches "${hint}". Connected ${k} accounts: ${all.map((a) => a.label).join(', ')}.`);
  }
  if (all.length > 1) throw new Error(`Several ${k} accounts are connected: ${all.map((a) => a.label).join(', ')}. Ask the user which one, then pass it as "account".`);
  return all[0];
}

// ---------- HTTP ----------
async function request(url, { method = 'GET', headers = {}, body, signal, raw } = {}) {
  let r;
  try { r = await net.fetch(url, { method, headers, body, signal, redirect: 'manual' }); }
  catch (e) { if (signal?.aborted) throw e; throw new Error(`Could not reach ${new URL(url).host}. Check your internet connection. (${e.message})`); }
  if (raw) return r;
  const text = await r.text();
  let json = null; try { json = text ? JSON.parse(text) : null; } catch {}
  return { status: r.status, ok: r.ok, json, text, headers: r.headers };
}
const form = (o) => new URLSearchParams(o).toString();

// ---------- sign-in (OAuth in your own browser) ----------
let pending = null;
const b64url = (b) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
function cancelSignIn() { if (pending) { pending.cancel(); pending = null; } }

// Opens the platform's sign-in page in your browser and waits for it to come back to a one-time listener on this PC.
function authorize({ name, port, hosts = ['127.0.0.1'], host, callbackPath, state, buildUrl }) {
  return new Promise((resolve, reject) => {
    let done = false, redirect = '', launched = false, up = 0;
    const servers = [];
    const finish = (fn, val) => {
      if (done) return; done = true; clearTimeout(timer); pending = null;
      for (const sv of servers) { try { sv.close(); } catch {} setTimeout(() => sv.closeAllConnections?.(), 500); } // kept-alive browser connections must not outlive this attempt and answer the next one
      fn(val);
    };
    const handler = (req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname.replace(/\/$/, '') !== callbackPath.replace(/\/$/, '')) { res.writeHead(404); return res.end(); }
      const page = (msg) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', connection: 'close' }); res.end(`<!doctype html><meta charset="utf-8"><title>A. I. Studio</title><body style="font:16px system-ui;background:#1b1b1d;color:#eee;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><h2>${msg}</h2><p>Go back to A. I. Studio. It finishes the sign-in there and tells you if anything went wrong. You can close this tab.</p></div>`); };
      if (u.searchParams.get('state') !== state) { page('That sign-in did not match. Please try again from A. I. Studio.'); return finish(reject, new Error('The sign-in answer did not match this request, so it was ignored. Try again.')); }
      const err = u.searchParams.get('error');
      if (err) { page('Sign-in was not completed.'); return finish(reject, new Error(`${name} sign-in was not completed (${u.searchParams.get('error_description') || u.searchParams.get('error_reason') || err}).`)); }
      const c = u.searchParams.get('code');
      if (!c) { page('No sign-in code arrived.'); return finish(reject, new Error('No sign-in code arrived.')); }
      page('Sign-in received');
      finish(resolve, { code: c, redirect });
    };
    const timer = setTimeout(() => finish(reject, new Error('Sign-in timed out after 5 minutes. Try again.')), 5 * 60000);
    pending = { cancel: () => finish(reject, new Error('Sign-in cancelled.')) };
    const started = () => {
      if (++up < hosts.length || launched) return;
      launched = true;
      const first = servers.find((sv) => sv.listening);
      if (!first) return finish(reject, new Error(`Port ${port} is in use by another program, so ${name} sign-in cannot start.`));
      redirect = `http://${host || '127.0.0.1'}:${first.address().port}${callbackPath}`;
      shell.openExternal(buildUrl(redirect)).catch((e) => finish(reject, e));
    };
    for (const h of hosts) {
      const sv = http.createServer(handler);
      servers.push(sv);
      sv.on('error', () => started());
      sv.listen(port, h, started);
    }
  });
}

async function signIn(id) {
  platform(id);
  const v = readVault(), x = v.apps[id] || {};
  if (!x.clientId || !x.clientSecret) throw new Error(`Enter the ${id === 'youtube' ? 'client ID and client secret' : id === 'tiktok' ? 'client key and client secret' : 'app ID and app secret'} first.`);
  cancelSignIn();
  const state = crypto.randomBytes(16).toString('hex');
  if (id === 'youtube') return signInYoutube(x, state);
  if (id === 'tiktok') return signInTiktok(x, state);
  return signInMeta(x, state);
}
const finishSignIn = (added) => { try { store.setSettings({ builtin: { social: { enabled: true } } }); } catch {} return { added }; }; // the connector switches on so the models can use it

async function signInYoutube(x, state) {
  const verifier = b64url(crypto.randomBytes(64));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  const got = await authorize({ name: 'YouTube', port: 0, callbackPath: '/callback', state, buildUrl: (redirect) => `${URLS.gAuth()}?${form({ client_id: x.clientId, redirect_uri: redirect, response_type: 'code', scope: PLATFORMS.youtube.scopes.join(' '), code_challenge: challenge, code_challenge_method: 'S256', state, access_type: 'offline', prompt: 'consent select_account' })}` });
  const tokens = await googleToken({ grant_type: 'authorization_code', code: got.code, redirect_uri: got.redirect, code_verifier: verifier, client_id: x.clientId, client_secret: x.clientSecret });
  const ch = await ytChannelWith(tokens.access);
  upsertAccount({ platform: 'youtube', key: ch.id, name: ch.title, tokens, extra: { channelId: ch.id } });
  return finishSignIn([{ platform: 'youtube', name: ch.title }]);
}
async function signInTiktok(x, state) {
  const verifier = b64url(crypto.randomBytes(64));
  const challenge = crypto.createHash('sha256').update(verifier).digest('hex'); // TikTok wants the SHA-256 in hex
  const got = await authorize({ name: 'TikTok', port: TIKTOK_PORT, callbackPath: '/callback/', state, buildUrl: (redirect) => `${URLS.tAuth()}?${form({ client_key: x.clientId, redirect_uri: redirect, response_type: 'code', scope: PLATFORMS.tiktok.scopes.join(','), code_challenge: challenge, code_challenge_method: 'S256', state })}` });
  const tokens = await tiktokToken({ grant_type: 'authorization_code', code: got.code, redirect_uri: got.redirect, code_verifier: verifier, client_key: x.clientId, client_secret: x.clientSecret });
  let name = '';
  try { name = (await ttRaw(tokens.access, '/v2/user/info/?fields=open_id,display_name')).user?.display_name || ''; } catch {}
  upsertAccount({ platform: 'tiktok', key: tokens.openId || name, name: name || 'TikTok account', tokens, extra: {} });
  return finishSignIn([{ platform: 'tiktok', name }]);
}
// one Facebook sign-in brings every Page you chose to share, and the Instagram account linked to each
async function signInMeta(x, state) {
  const got = await authorize({ name: 'Facebook', port: META_PORT, hosts: ['127.0.0.1', '::1'], host: 'localhost', callbackPath: '/callback/', state, buildUrl: (redirect) => `${URLS.mAuth()}?${form({ client_id: x.clientId, redirect_uri: redirect, state, response_type: 'code', scope: PLATFORMS.meta.scopes.join(',') })}` });
  const short = await metaGet('/oauth/access_token', { client_id: x.clientId, client_secret: x.clientSecret, redirect_uri: got.redirect, code: got.code });
  const long = await metaGet('/oauth/access_token', { grant_type: 'fb_exchange_token', client_id: x.clientId, client_secret: x.clientSecret, fb_exchange_token: short.access_token });
  const pages = await metaGet('/me/accounts', { access_token: long.access_token, fields: 'id,name,access_token,instagram_business_account{id,username,name}', limit: '100' });
  const added = [];
  for (const pg of pages.data || []) {
    // a Page token made from a long-lived sign-in does not expire
    const tokens = { access: pg.access_token, refresh: '', expiry: Number.MAX_SAFE_INTEGER };
    upsertAccount({ platform: 'facebook', key: pg.id, name: pg.name, tokens, extra: { pageId: pg.id } });
    added.push({ platform: 'facebook', name: pg.name });
    const ig = pg.instagram_business_account;
    if (ig?.id) {
      const igName = ig.username ? '@' + ig.username : ig.name || 'Instagram';
      upsertAccount({ platform: 'instagram', key: ig.id, name: igName, tokens, extra: { igId: ig.id, username: ig.username || '', pageId: pg.id } });
      added.push({ platform: 'instagram', name: igName });
    }
  }
  if (!added.length) throw new Error('Facebook sign-in worked, but no Pages were shared. Sign in again and choose the Pages (and linked Instagram accounts) you want to use.');
  return finishSignIn(added);
}

async function googleToken(params) {
  const r = await request(URLS.gToken(), { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form(params) });
  if (!r.ok || !r.json?.access_token) throw new Error('YouTube refused the sign-in: ' + (r.json?.error_description || r.json?.error || r.text || `HTTP ${r.status}`).toString().slice(0, 300));
  return { access: r.json.access_token, refresh: r.json.refresh_token || params.refresh_token || '', expiry: Date.now() + (r.json.expires_in || 3600) * 1000 };
}
async function tiktokToken(params) {
  const r = await request(URLS.tApi() + '/v2/oauth/token/', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'cache-control': 'no-cache' }, body: form(params) });
  if (!r.ok || !r.json?.access_token) throw new Error('TikTok refused the sign-in: ' + (r.json?.error_description || r.json?.error || r.text || `HTTP ${r.status}`).toString().slice(0, 300));
  return { access: r.json.access_token, refresh: r.json.refresh_token || params.refresh_token || '', expiry: Date.now() + (r.json.expires_in || 86400) * 1000, openId: r.json.open_id || '' };
}

// a valid access token for one account, refreshed when it is about to run out
async function token(acc) {
  const v = readVault(), x = v.accounts.find((a) => a.id === acc.id);
  const k = ACCOUNT_KINDS[acc.platform];
  if (!x?.tokens?.access) throw new Error(`${k} account "${acc.label}" is not connected. Open Connectors → Social accounts and sign in.`);
  if (x.tokens.expiry > Date.now() + 60000) return x.tokens.access;
  if (!x.tokens.refresh) throw new Error(`${k} account "${acc.label}" signed out. Sign in again under Connectors → Social accounts.`);
  const app = v.apps[acc.platform] || {};
  let t;
  try {
    t = acc.platform === 'youtube' ? await googleToken({ grant_type: 'refresh_token', refresh_token: x.tokens.refresh, client_id: app.clientId, client_secret: app.clientSecret })
      : await tiktokToken({ grant_type: 'refresh_token', refresh_token: x.tokens.refresh, client_key: app.clientId, client_secret: app.clientSecret });
  } catch (e) { throw new Error(`${k} account "${acc.label}" sign-in expired or was revoked. Sign in again under Connectors → Social accounts. (${e.message})`); }
  const v2 = readVault(), y = v2.accounts.find((a) => a.id === acc.id); y.tokens = { ...x.tokens, ...t, openId: t.openId || x.tokens.openId }; writeVault(v2);
  return t.access;
}

async function signOut(id) {
  const v = readVault(), a = v.accounts.find((x) => x.id === id);
  if (!a) return status();
  const app = v.apps[a.platform] || {};
  // tell YouTube / TikTok to forget the token; if that fails it is still removed here. Facebook Pages share one sign-in, so those are only removed here.
  try {
    if (a.platform === 'youtube') await request(URLS.gRevoke(), { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form({ token: a.tokens.refresh || a.tokens.access }) });
    else if (a.platform === 'tiktok') await request(URLS.tApi() + '/v2/oauth/revoke/', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form({ client_key: app.clientId, client_secret: app.clientSecret, token: a.tokens.access }) });
  } catch {}
  v.accounts = v.accounts.filter((x) => x.id !== id);
  // an Instagram account and its Page share one token, so removing a Page removes its Instagram account too
  if (a.platform === 'facebook') v.accounts = v.accounts.filter((x) => !(x.platform === 'instagram' && x.extra?.pageId === a.extra?.pageId));
  writeVault(v);
  return status();
}

// ---------- shared helpers ----------
const num = (n) => (n == null ? '?' : Number(n).toLocaleString('en-US'));
const VIDEO_TYPES = { '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.m4v': 'video/mp4' };
// the file to post: a path the model was given, else the newest video made in this chat
function videoFile(p, chat) {
  let file = p && String(p).trim();
  if (!file) {
    const g = [...(chat?.messages || [])].reverse().flatMap((m) => [...(m.gen || [])].reverse()).find((x) => x.kind === 'video');
    if (!g) throw new Error('No video file was given, and no video has been made in this chat. Provide the full path to an .mp4 file.');
    file = require('./comfy').filePath(g.file);
  }
  const abs = path.resolve(file);
  const ext = path.extname(abs).toLowerCase();
  if (!VIDEO_TYPES[ext]) throw new Error('Only video files can be posted (.mp4, .mov, .webm, .mkv, .m4v).');
  let st; try { st = fs.statSync(abs); } catch { throw new Error('That file does not exist: ' + abs); }
  if (!st.isFile() || !st.size) throw new Error('That is not a usable video file: ' + abs);
  return { abs, size: st.size, type: VIDEO_TYPES[ext] };
}
async function readChunk(fd, start, len) { const buf = Buffer.alloc(len); let off = 0; while (off < len) { const { bytesRead } = await fd.read(buf, off, len - off, start + off); if (!bytesRead) break; off += bytesRead; } return buf.subarray(0, off); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- YouTube ----------
async function ytWith(access, pathAndQuery, opts = {}) {
  const r = await request(URLS.yt() + pathAndQuery, { ...opts, headers: { authorization: 'Bearer ' + access, ...(opts.headers || {}) } });
  if (!r.ok) throw new Error(ytError(r));
  return r.json;
}
const yt = async (acc, q, opts) => ytWith(await token(acc), q, opts);
async function ytChannelWith(access) { const j = await ytWith(access, '/channels?part=snippet&mine=true'); const c = j.items?.[0]; if (!c) throw new Error('That Google account has no YouTube channel. Pick the account or brand channel that does.'); return { id: c.id, title: c.snippet?.title || '' }; }
function ytError(r) {
  const e = r.json?.error, reason = e?.errors?.[0]?.reason || e?.status || '', msg = e?.message || r.text || `HTTP ${r.status}`;
  if (/quotaExceeded|rateLimitExceeded/i.test(reason)) return 'YouTube’s daily limit for this project has been used up. It resets at midnight Pacific time.';
  if (/uploadLimitExceeded/i.test(reason)) return 'YouTube says this channel has reached its upload limit for now.';
  if (r.status === 401 || /insufficientPermissions|forbidden/i.test(reason)) return 'YouTube did not allow that. Sign in again under Connectors → Social accounts. (' + msg.slice(0, 160) + ')';
  if (/accessNotConfigured|SERVICE_DISABLED/i.test(reason + msg)) return 'The YouTube Data API v3 is not switched on for your Google Cloud project. Enable it in the Google Cloud console, then try again.';
  return 'YouTube: ' + String(msg).slice(0, 300);
}
async function youtubeChannel(acc) {
  const j = await yt(acc, '/channels?part=snippet,statistics&mine=true');
  const c = j.items?.[0];
  if (!c) return 'No YouTube channel is attached to this account.';
  const s = c.statistics || {};
  return `Channel: ${c.snippet.title}\nHandle: ${c.snippet.customUrl || '-'}\nSubscribers: ${s.hiddenSubscriberCount ? 'hidden' : num(s.subscriberCount)}\nTotal views: ${num(s.viewCount)}\nVideos: ${num(s.videoCount)}\nURL: https://www.youtube.com/channel/${c.id}`;
}
async function youtubeVideos(acc, { count } = {}) {
  const n = Math.min(Math.max(parseInt(count) || 10, 1), 25);
  const ch = await yt(acc, '/channels?part=contentDetails&mine=true');
  const up = ch.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
  if (!up) return 'No uploads found.';
  const items = await yt(acc, `/playlistItems?part=contentDetails&playlistId=${encodeURIComponent(up)}&maxResults=${n}`);
  const ids = (items.items || []).map((i) => i.contentDetails.videoId);
  if (!ids.length) return 'This channel has no videos yet.';
  const vs = await yt(acc, `/videos?part=snippet,statistics,status&id=${ids.join(',')}`);
  return (vs.items || []).map((v) => `- ${v.snippet.title}\n  id ${v.id} · ${v.status?.privacyStatus || '?'} · ${String(v.snippet.publishedAt).slice(0, 10)} · ${num(v.statistics?.viewCount)} views · ${num(v.statistics?.likeCount)} likes · ${num(v.statistics?.commentCount)} comments\n  https://youtu.be/${v.id}`).join('\n');
}
async function youtubeComments(acc, { video_id, count } = {}) {
  if (!video_id) throw new Error('video_id is required (see youtube_recent_videos).');
  const n = Math.min(Math.max(parseInt(count) || 20, 1), 50);
  const j = await yt(acc, `/commentThreads?part=snippet&videoId=${encodeURIComponent(video_id)}&maxResults=${n}&order=time&textFormat=plainText`);
  const out = (j.items || []).map((t) => { const c = t.snippet.topLevelComment.snippet; return `- ${c.authorDisplayName} (${String(c.publishedAt).slice(0, 10)}, ${c.likeCount} likes): ${String(c.textDisplay).replace(/\s+/g, ' ').slice(0, 400)}`; });
  return out.length ? out.join('\n') : 'No comments on this video.';
}
async function youtubeUpload(acc, { title, description, tags, privacy, made_for_kids, path: p } = {}, { chat, signal, cross } = {}) {
  if (!title || !String(title).trim()) throw new Error('A title is required.');
  if (typeof made_for_kids !== 'boolean') throw new Error('made_for_kids must be true or false. YouTube requires this declaration; ask the user if it is not clear.');
  const want = ['private', 'unlisted', 'public'].includes(privacy) ? privacy : 'private';
  const f = videoFile(p, chat);
  const meta = { snippet: { title: String(title).slice(0, 100), description: String(description || '').slice(0, 5000), tags: Array.isArray(tags) ? tags.map(String).slice(0, 30) : undefined }, status: { privacyStatus: want, selfDeclaredMadeForKids: made_for_kids } };
  const start = await request(`${URLS.ytUpload()}?uploadType=resumable&part=snippet,status`, { method: 'POST', signal, headers: { authorization: 'Bearer ' + await token(acc), 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-length': String(f.size), 'x-upload-content-type': f.type }, body: JSON.stringify(meta) });
  if (!start.ok) throw new Error(ytError(start));
  const loc = start.headers.get('location');
  if (!loc) throw new Error('YouTube did not return an upload address.');
  const CH = 8 * 1024 * 1024; // a multiple of 256 KB, as YouTube requires
  const fd = await fs.promises.open(f.abs, 'r');
  try {
    for (let pos = 0; pos < f.size;) {
      const buf = await readChunk(fd, pos, Math.min(CH, f.size - pos));
      const end = pos + buf.length - 1;
      if (end + 1 >= f.size) cross?.(); // from the last piece on, YouTube may have the whole video
      const r = await request(loc, { method: 'PUT', signal, headers: { 'content-range': `bytes ${pos}-${end}/${f.size}`, 'content-type': f.type }, body: buf });
      if (r.status === 308) { pos = end + 1; continue; }
      if (!r.ok) throw new Error(ytError(r));
      const v = r.json || {};
      const got = v.status?.privacyStatus || want;
      return `Uploaded "${v.snippet?.title || title}" to YouTube (${acc.label}).\nVideo id: ${v.id}\nLink: https://youtu.be/${v.id}\nVisibility: ${got}` +
        (got !== want ? `\nNote: YouTube made it ${got}, not ${want}. Uploads from a Google Cloud project that has not passed YouTube's API audit are locked to private. See the notes under Connectors → Social accounts.` : '');
    }
    throw new Error('The upload ended without YouTube confirming it.');
  } finally { await fd.close(); }
}

// ---------- TikTok ----------
async function ttRaw(access, pathAndQuery, { method = 'GET', body, signal } = {}) {
  const r = await request(URLS.tApi() + pathAndQuery, { method, signal, headers: { authorization: 'Bearer ' + access, 'content-type': 'application/json; charset=UTF-8' }, body: body ? JSON.stringify(body) : undefined });
  const code = r.json?.error?.code;
  if (!r.ok || (code && code !== 'ok')) throw new Error(ttError(r, code));
  return r.json?.data || {};
}
const tt = async (acc, q, opts) => ttRaw(await token(acc), q, opts);
function ttError(r, code) {
  const msg = r.json?.error?.message || r.text || `HTTP ${r.status}`;
  if (/access_token_invalid|scope_not_authorized|scope_permission_missed/i.test(code || '')) return 'TikTok did not allow that. Sign in again under Connectors → Social accounts, and check that the app has the Login Kit and Content Posting API products. (' + msg.slice(0, 160) + ')';
  if (/spam_risk|rate_limit/i.test(code || '')) return 'TikTok is limiting requests right now. Try again later. (' + msg.slice(0, 160) + ')';
  if (/unaudited_client/i.test(code || '')) return 'TikTok only lets apps that have passed its audit post publicly. Until then, posts can only be private (visible to you only). ' + msg.slice(0, 160);
  return `TikTok: ${String(msg).slice(0, 300)} (${code || r.status})`;
}
async function tiktokProfile(acc) {
  const d = await tt(acc, '/v2/user/info/?fields=open_id,display_name,follower_count,following_count,likes_count,video_count');
  const u = d.user || {};
  return `Account: ${u.display_name || '?'}\nFollowers: ${num(u.follower_count)}\nFollowing: ${num(u.following_count)}\nLikes: ${num(u.likes_count)}\nVideos: ${num(u.video_count)}`;
}
async function tiktokVideos(acc, { count } = {}) {
  const n = Math.min(Math.max(parseInt(count) || 10, 1), 20);
  const d = await tt(acc, '/v2/video/list/?fields=id,title,create_time,duration,view_count,like_count,comment_count,share_count,share_url', { method: 'POST', body: { max_count: n } });
  const vs = d.videos || [];
  if (!vs.length) return 'No videos found on this TikTok account.';
  return vs.map((v) => `- ${String(v.title || '(no caption)').replace(/\s+/g, ' ').slice(0, 120)}\n  id ${v.id} · ${new Date((v.create_time || 0) * 1000).toISOString().slice(0, 10)} · ${num(v.view_count)} views · ${num(v.like_count)} likes · ${num(v.comment_count)} comments · ${num(v.share_count)} shares\n  ${v.share_url || ''}`).join('\n');
}
async function tiktokPost(acc, { title, privacy, path: p } = {}, { chat, signal, cross } = {}) {
  const f = videoFile(p, chat);
  const info = await tt(acc, '/v2/post/publish/creator_info/query/', { method: 'POST', signal });
  const allowed = info.privacy_level_options || [];
  const want = privacy || 'SELF_ONLY';
  if (!allowed.includes(want)) throw new Error(`TikTok does not allow "${want}" for this account right now. Allowed: ${allowed.join(', ') || 'none'}. (Apps that have not passed TikTok's audit can only post as SELF_ONLY.)`);
  const MIN = 5 * 1024 * 1024, CH = 10 * 1024 * 1024;
  const total = f.size < MIN ? 1 : Math.max(1, Math.floor(f.size / CH)), chunk = total === 1 ? f.size : CH; // the last chunk takes the remainder
  const init = await tt(acc, '/v2/post/publish/video/init/', { method: 'POST', signal, body: { post_info: { title: String(title || '').slice(0, 2200), privacy_level: want, disable_duet: false, disable_comment: false, disable_stitch: false }, source_info: { source: 'FILE_UPLOAD', video_size: f.size, chunk_size: chunk, total_chunk_count: total } } });
  if (!init.upload_url || !init.publish_id) throw new Error('TikTok did not return an upload address.');
  const fd = await fs.promises.open(f.abs, 'r');
  try {
    for (let i = 0; i < total; i++) {
      const start = i * chunk, end = i === total - 1 ? f.size - 1 : start + chunk - 1;
      const buf = await readChunk(fd, start, end - start + 1);
      if (i === total - 1) cross?.();
      const r = await request(init.upload_url, { method: 'PUT', signal, headers: { 'content-type': f.type, 'content-range': `bytes ${start}-${end}/${f.size}` }, body: buf });
      if (r.status >= 400) throw new Error(`TikTok upload failed (HTTP ${r.status}).`);
    }
  } finally { await fd.close(); }
  let last = '';
  for (let i = 0; i < 60; i++) {
    const s = await tt(acc, '/v2/post/publish/status/fetch/', { method: 'POST', signal, body: { publish_id: init.publish_id } });
    last = s.status || '';
    if (last === 'PUBLISH_COMPLETE') return `Posted to TikTok (${acc.label}; ${want === 'SELF_ONLY' ? 'private, visible only to you' : want}).\nPublish id: ${init.publish_id}`;
    if (last === 'FAILED') throw new Error('TikTok could not publish the video: ' + (s.fail_reason || 'unknown reason'));
    await sleep(MOCK ? 100 : 3000);
  }
  return `Uploaded to TikTok; it is still processing (status: ${last || 'unknown'}). Publish id: ${init.publish_id}`;
}

// ---------- Facebook Pages and Instagram (Meta Graph API) ----------
function metaError(r) {
  const e = r.json?.error, code = e?.code, msg = e?.message || r.text || `HTTP ${r.status}`;
  if (code === 190) return 'Facebook says this sign-in is no longer valid (the password changed, or access was removed). Sign in again under Connectors → Social accounts.';
  if ([4, 17, 32, 613].includes(code)) return 'Meta is limiting requests right now. Try again later. (' + String(msg).slice(0, 160) + ')';
  if ([10, 200, 283].includes(code) || /permission/i.test(msg)) return 'Meta did not allow that: the app lacks a permission, or your Facebook account has no role on the app. In developer mode the app only works for people added to it under App roles. (' + String(msg).slice(0, 200) + ')';
  return 'Meta: ' + String(msg).slice(0, 300) + (code ? ` (code ${code})` : '');
}
async function metaGet(pathAndQuery, params = {}) { // no token header: used while signing in
  const r = await request(`${URLS.graph()}${pathAndQuery}?${form(params)}`);
  if (!r.ok) throw new Error(metaError(r));
  return r.json;
}
async function graph(acc, pathAndQuery, { method = 'GET', params = {}, body, type, signal } = {}) {
  const t = await token(acc);
  const q = form({ ...params, access_token: t });
  const r = await request(`${URLS.graph()}${pathAndQuery}?${q}`, { method, signal, headers: type ? { 'content-type': type } : {}, body });
  if (!r.ok) throw new Error(metaError(r));
  return r.json;
}
function multipart(fields, file) {
  const b = '----ls' + crypto.randomBytes(12).toString('hex');
  const parts = [];
  for (const [k, v] of Object.entries(fields)) if (v != null) parts.push(Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  parts.push(Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="source"; filename="video${path.extname(file.abs)}"\r\nContent-Type: ${file.type}\r\n\r\n`), fs.readFileSync(file.abs), Buffer.from(`\r\n--${b}--\r\n`));
  return { body: Buffer.concat(parts), type: `multipart/form-data; boundary=${b}` };
}

async function facebookPage(acc) {
  const p = await graph(acc, '/' + acc.extra.pageId, { params: { fields: 'name,fan_count,followers_count,link,about,category' } });
  return `Page: ${p.name}\nCategory: ${p.category || '-'}\nFollowers: ${num(p.followers_count)}\nLikes: ${num(p.fan_count)}\nLink: ${p.link || '-'}`;
}
async function facebookPosts(acc, { count } = {}) {
  const n = Math.min(Math.max(parseInt(count) || 10, 1), 25);
  const j = await graph(acc, `/${acc.extra.pageId}/posts`, { params: { fields: 'id,message,created_time,permalink_url,reactions.summary(true).limit(0),comments.summary(true).limit(0),shares', limit: String(n) } });
  const out = (j.data || []).map((x) => `- ${String(x.message || '(no text)').replace(/\s+/g, ' ').slice(0, 140)}\n  id ${x.id} · ${String(x.created_time).slice(0, 10)} · ${num(x.reactions?.summary?.total_count)} reactions · ${num(x.comments?.summary?.total_count)} comments · ${num(x.shares?.count || 0)} shares\n  ${x.permalink_url || ''}`);
  return out.length ? out.join('\n') : 'No posts on this Page yet.';
}
async function facebookPostText(acc, { message, link } = {}) {
  if (!message || !String(message).trim()) throw new Error('A message is required.');
  const r = await graph(acc, `/${acc.extra.pageId}/feed`, { method: 'POST', params: { message: String(message).slice(0, 60000), ...(link ? { link } : {}) } });
  return `Posted to the Facebook Page "${acc.label}".\nPost id: ${r.id}`;
}
async function facebookPostVideo(acc, { title, description, visibility, path: p } = {}, { chat, signal, cross } = {}) {
  const f = videoFile(p, chat);
  if (f.size > 1024 * 1024 * 1024) throw new Error('That video is larger than 1 GB, which is too big to post this way.');
  const publish = visibility === 'public';
  const mp = multipart({ title: title || undefined, description: description || '', published: publish ? 'true' : 'false' }, f);
  cross?.();
  const r = await graph(acc, `/${acc.extra.pageId}/videos`, { method: 'POST', body: mp.body, type: mp.type, signal });
  return `Uploaded the video to the Facebook Page "${acc.label}" (${publish ? 'published publicly' : 'saved unpublished: only Page admins can see it until it is published'}).\nVideo id: ${r.id}`;
}
async function instagramProfile(acc) {
  const p = await graph(acc, '/' + acc.extra.igId, { params: { fields: 'username,name,biography,followers_count,follows_count,media_count' } });
  return `Account: @${p.username}${p.name ? ` (${p.name})` : ''}\nFollowers: ${num(p.followers_count)}\nFollowing: ${num(p.follows_count)}\nPosts: ${num(p.media_count)}\nBio: ${String(p.biography || '-').replace(/\s+/g, ' ').slice(0, 200)}`;
}
async function instagramPosts(acc, { count } = {}) {
  const n = Math.min(Math.max(parseInt(count) || 10, 1), 25);
  const j = await graph(acc, `/${acc.extra.igId}/media`, { params: { fields: 'id,caption,media_type,timestamp,like_count,comments_count,permalink', limit: String(n) } });
  const out = (j.data || []).map((x) => `- ${String(x.caption || '(no caption)').replace(/\s+/g, ' ').slice(0, 140)}\n  id ${x.id} · ${x.media_type} · ${String(x.timestamp).slice(0, 10)} · ${num(x.like_count)} likes · ${num(x.comments_count)} comments\n  ${x.permalink || ''}`);
  return out.length ? out.join('\n') : 'No posts on this Instagram account yet.';
}
async function instagramComments(acc, { media_id, count } = {}) {
  if (!media_id) throw new Error('media_id is required (see instagram_recent_posts).');
  const n = Math.min(Math.max(parseInt(count) || 20, 1), 50);
  const j = await graph(acc, `/${encodeURIComponent(media_id)}/comments`, { params: { fields: 'username,text,timestamp,like_count', limit: String(n) } });
  const out = (j.data || []).map((c) => `- @${c.username} (${String(c.timestamp).slice(0, 10)}, ${num(c.like_count)} likes): ${String(c.text).replace(/\s+/g, ' ').slice(0, 400)}`);
  return out.length ? out.join('\n') : 'No comments on this post.';
}
async function instagramReel(acc, { caption, share_to_feed, path: p } = {}, { chat, signal, cross } = {}) {
  const f = videoFile(p, chat);
  if (!/\.(mp4|mov)$/i.test(f.abs)) throw new Error('Instagram Reels must be an .mp4 or .mov file.');
  if (f.size > 300 * 1024 * 1024) throw new Error('Instagram Reels can be at most 300 MB.');
  const init = await graph(acc, `/${acc.extra.igId}/media`, { method: 'POST', signal, params: { media_type: 'REELS', upload_type: 'resumable', caption: String(caption || '').slice(0, 2200), share_to_feed: share_to_feed === false ? 'false' : 'true' } });
  if (!init.id) throw new Error('Instagram did not accept the video.');
  const t = await token(acc);
  const up = await request(init.uri || `${URLS.rupload()}/ig-api-upload/${GRAPH_VERSION}/${init.id}`, { method: 'POST', signal, headers: { authorization: 'OAuth ' + t, offset: '0', file_size: String(f.size) }, body: fs.readFileSync(f.abs) });
  if (!up.ok) throw new Error('Instagram upload failed: ' + (up.json?.debug_info?.message || up.json?.error?.message || up.text || `HTTP ${up.status}`).toString().slice(0, 300));
  let state = '';
  for (let i = 0; i < 90; i++) { // Instagram processes the video before it can be published
    const s = await graph(acc, '/' + init.id, { params: { fields: 'status_code,status' }, signal });
    state = s.status_code || '';
    if (state === 'FINISHED') break;
    if (state === 'ERROR' || state === 'EXPIRED') throw new Error('Instagram could not process the video: ' + (s.status || state));
    await sleep(MOCK ? 100 : 4000);
  }
  if (state !== 'FINISHED') throw new Error('Instagram is still processing the video. Try again in a few minutes.');
  cross?.();
  const pub = await graph(acc, `/${acc.extra.igId}/media_publish`, { method: 'POST', signal, params: { creation_id: init.id } });
  let link = '';
  try { link = (await graph(acc, '/' + pub.id, { params: { fields: 'permalink' } })).permalink || ''; } catch {}
  return `Posted a Reel to Instagram (${acc.label}).\nMedia id: ${pub.id}${link ? '\nLink: ' + link : ''}`;
}

// ---------- did it really arrive? ----------
// Looks the post up on the platform again, using the id the upload gave back. Never changes anything there.
// state: ok (it is there) | processing (the platform is still working on it) | missing (not found) | problem (the platform rejected it) | unknown (could not tell)
const idFrom = (result, label) => (String(result || '').match(new RegExp(label + ':? ([\\w.-]+)', 'i')) || [])[1] || '';
async function verifyPost(accountId, platform, result) {
  const acc = readVault().accounts.find((a) => a.id === accountId);
  if (!acc) return { state: 'unknown', note: 'The account is no longer connected, so it could not be checked.' };
  try {
    if (platform === 'youtube') {
      const id = idFrom(result, 'Video id');
      if (!id) return { state: 'unknown', note: 'No video id was kept for this one.' };
      const j = await yt(acc, `/videos?part=status&id=${encodeURIComponent(id)}`);
      const v = j.items?.[0];
      if (!v) return { state: 'missing', note: 'YouTube has no video with this id. It may have been removed or rejected.' };
      const s = v.status || {};
      if (s.uploadStatus === 'rejected' || s.uploadStatus === 'failed') return { state: 'problem', note: `YouTube ${s.uploadStatus} it${s.rejectionReason || s.failureReason ? ' (' + (s.rejectionReason || s.failureReason) + ')' : ''}.` };
      if (s.uploadStatus === 'uploaded') return { state: 'processing', note: 'YouTube is still processing the video.' };
      return { state: 'ok', note: `On YouTube (${s.privacyStatus || 'visibility unknown'}).` };
    }
    if (platform === 'tiktok') {
      const id = idFrom(result, 'Publish id');
      if (!id) return { state: 'unknown', note: 'No publish id was kept for this one.' };
      const s = await tt(acc, '/v2/post/publish/status/fetch/', { method: 'POST', body: { publish_id: id } });
      if (s.status === 'PUBLISH_COMPLETE') return { state: 'ok', note: 'TikTok says it is published.' };
      if (s.status === 'FAILED') return { state: 'problem', note: 'TikTok could not publish it' + (s.fail_reason ? ': ' + s.fail_reason : '') + '.' };
      return { state: 'processing', note: 'TikTok is still working on it' + (s.status ? ' (' + s.status + ')' : '') + '.' };
    }
    if (platform === 'facebook') {
      const id = idFrom(result, 'Video id');
      if (!id) return { state: 'unknown', note: 'No video id was kept for this one.' };
      const v = await graph(acc, '/' + encodeURIComponent(id), { params: { fields: 'id,published,status' } });
      const st = v.status?.video_status || '';
      if (st === 'error') return { state: 'problem', note: 'Facebook could not process the video.' };
      if (st && st !== 'ready') return { state: 'processing', note: 'Facebook is still processing the video.' };
      return { state: 'ok', note: v.published === false ? 'On the Page, saved unpublished.' : 'On the Page.' };
    }
    if (platform === 'instagram') {
      const id = idFrom(result, 'Media id');
      if (!id) return { state: 'unknown', note: 'No media id was kept for this one.' };
      const m = await graph(acc, '/' + encodeURIComponent(id), { params: { fields: 'id,permalink,timestamp' } });
      return m.id ? { state: 'ok', note: 'On Instagram.' } : { state: 'missing', note: 'Instagram has no post with this id.' };
    }
  } catch (e) {
    const msg = String(e.message || e);
    // the platform answered "no such thing": gone. Anything else (offline, signed out, limits) says nothing about the post.
    if (/does not exist|not found|Unsupported get request|\(code 100\)|code 100|Unable to fetch/i.test(msg) && platform !== 'youtube') return { state: 'missing', note: 'The platform has no post with this id.' };
    return { state: 'unknown', note: 'Could not check: ' + msg.slice(0, 160) };
  }
  return { state: 'unknown', note: 'This platform cannot be checked.' };
}

// ---------- the tools the models see ----------
const acct = { type: 'string', description: 'Which connected account, by its name. Optional when only one is connected.' };
const ap = (extra = {}, required = []) => ({ type: 'object', properties: { account: acct, ...extra }, ...(required.length ? { required } : {}) });
const on = (kind, fn) => async (args = {}, ctx = {}) => fn(pick(kind, args.account), args, ctx);
const tools = [
  { name: 'list_social_accounts', risk: 'read', description: 'List every connected social account (YouTube, TikTok, Facebook Pages, Instagram) by platform and name.', parameters: { type: 'object', properties: {} },
    run: async () => { const a = readVault().accounts; return a.length ? a.map((x) => `- ${ACCOUNT_KINDS[x.platform]}: ${x.label}${x.name && x.name !== x.label ? ` (${x.name})` : ''}`).join('\n') : 'No social accounts are connected. Add them under Connectors → Social accounts.'; } },

  { name: 'youtube_channel', risk: 'read', description: 'Show a YouTube channel: name, subscribers, total views, number of videos.', parameters: ap(), run: on('youtube', (a) => youtubeChannel(a)) },
  { name: 'youtube_recent_videos', risk: 'read', description: 'List the newest videos on a YouTube channel with views, likes, comments, visibility and link.', parameters: ap({ count: { type: 'number', description: 'How many (1-25, default 10)' } }), run: on('youtube', (a, args) => youtubeVideos(a, args)) },
  { name: 'youtube_video_comments', risk: 'read', description: 'Read the newest comments on one of a channel’s videos.', parameters: ap({ video_id: { type: 'string', description: 'The video id from youtube_recent_videos' }, count: { type: 'number', description: '1-50, default 20' } }, ['video_id']), run: on('youtube', (a, args) => youtubeComments(a, args)) },
  { name: 'youtube_upload', risk: 'act', description: 'Upload a video file to a YouTube channel. The user is asked to approve every upload. Default visibility is private. If no path is given, the newest video generated in this chat is used.',
    parameters: ap({ title: { type: 'string' }, description: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } }, privacy: { type: 'string', enum: ['private', 'unlisted', 'public'], description: 'Default private' }, made_for_kids: { type: 'boolean', description: 'Required declaration: is this video made for kids?' }, path: { type: 'string', description: 'Full path of the video file (optional)' } }, ['title', 'made_for_kids']),
    run: on('youtube', (a, args, ctx) => youtubeUpload(a, args, ctx)) },

  { name: 'tiktok_profile', risk: 'read', description: 'Show a TikTok account: name, followers, following, likes, number of videos.', parameters: ap(), run: on('tiktok', (a) => tiktokProfile(a)) },
  { name: 'tiktok_recent_videos', risk: 'read', description: 'List the newest videos on a TikTok account with views, likes, comments and shares.', parameters: ap({ count: { type: 'number', description: '1-20, default 10' } }), run: on('tiktok', (a, args) => tiktokVideos(a, args)) },
  { name: 'tiktok_post_video', risk: 'act', description: 'Post a video to a TikTok account. The user is asked to approve every post. Default visibility is SELF_ONLY (private). If no path is given, the newest video generated in this chat is used.',
    parameters: ap({ title: { type: 'string', description: 'The caption, with hashtags' }, privacy: { type: 'string', enum: ['SELF_ONLY', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'PUBLIC_TO_EVERYONE'], description: 'Default SELF_ONLY' }, path: { type: 'string', description: 'Full path of the video file (optional)' } }, ['title']),
    run: on('tiktok', (a, args, ctx) => tiktokPost(a, args, ctx)) },

  { name: 'facebook_page', risk: 'read', description: 'Show a Facebook Page: name, followers, likes, link.', parameters: ap(), run: on('facebook', (a) => facebookPage(a)) },
  { name: 'facebook_recent_posts', risk: 'read', description: 'List the newest posts on a Facebook Page with reactions, comments and shares.', parameters: ap({ count: { type: 'number', description: '1-25, default 10' } }), run: on('facebook', (a, args) => facebookPosts(a, args)) },
  { name: 'facebook_post_text', risk: 'act', description: 'Publish a text post (optionally with a link) on a Facebook Page. It goes live immediately. The user is asked to approve every post.', parameters: ap({ message: { type: 'string' }, link: { type: 'string', description: 'Optional link to attach' } }, ['message']), run: on('facebook', (a, args) => facebookPostText(a, args)) },
  { name: 'facebook_post_video', risk: 'act', description: 'Upload a video to a Facebook Page. The user is asked to approve every upload. By default it is saved unpublished (only Page admins see it). If no path is given, the newest video generated in this chat is used.',
    parameters: ap({ title: { type: 'string' }, description: { type: 'string' }, visibility: { type: 'string', enum: ['draft', 'public'], description: 'draft (default) or public' }, path: { type: 'string', description: 'Full path of the video file (optional)' } }),
    run: on('facebook', (a, args, ctx) => facebookPostVideo(a, args, ctx)) },

  { name: 'instagram_profile', risk: 'read', description: 'Show an Instagram account: username, followers, following, number of posts, bio.', parameters: ap(), run: on('instagram', (a) => instagramProfile(a)) },
  { name: 'instagram_recent_posts', risk: 'read', description: 'List the newest posts on an Instagram account with likes and comments.', parameters: ap({ count: { type: 'number', description: '1-25, default 10' } }), run: on('instagram', (a, args) => instagramPosts(a, args)) },
  { name: 'instagram_post_comments', risk: 'read', description: 'Read the newest comments on an Instagram post.', parameters: ap({ media_id: { type: 'string', description: 'The post id from instagram_recent_posts' }, count: { type: 'number', description: '1-50, default 20' } }, ['media_id']), run: on('instagram', (a, args) => instagramComments(a, args)) },
  { name: 'instagram_post_reel', risk: 'act', description: 'Publish a video as a Reel on an Instagram account. It goes live immediately; Instagram has no private option. The user is asked to approve every post. If no path is given, the newest video generated in this chat is used.',
    parameters: ap({ caption: { type: 'string', description: 'The caption, with hashtags' }, share_to_feed: { type: 'boolean', description: 'Also show on the profile grid (default true)' }, path: { type: 'string', description: 'Full path of the video file (optional)' } }),
    run: on('instagram', (a, args, ctx) => instagramReel(a, args, ctx)) },
];

// the account's recent uploads with their views, for the best-times hint (YouTube only; read-only)
async function recentVideos(accountId) {
  const acc = readVault().accounts.find((a) => a.id === accountId);
  if (!acc) throw new Error('That account is no longer connected.');
  if (acc.platform !== 'youtube') return { unsupported: true };
  const ch = await yt(acc, '/channels?part=contentDetails&mine=true');
  const up = ch.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
  if (!up) return { videos: [] };
  const pl = await yt(acc, `/playlistItems?part=contentDetails&maxResults=50&playlistId=${encodeURIComponent(up)}`);
  const ids = (pl.items || []).map((i) => i.contentDetails?.videoId).filter(Boolean);
  if (!ids.length) return { videos: [] };
  const v = await yt(acc, `/videos?part=snippet,statistics&id=${ids.map(encodeURIComponent).join(',')}`);
  return { videos: (v.items || []).map((x) => ({ t: Date.parse(x.snippet?.publishedAt), views: Number(x.statistics?.viewCount) || 0 })).filter((x) => Number.isFinite(x.t)) };
}

// everything that “What works” compares: the newest videos of a YouTube or TikTok account, with length, title and numbers (read-only). Private and unlisted ones are left out: hardly anybody could see them
const isoSecs = (x) => { const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(x || ''); return m ? (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0) : 0; };
async function allVideos(accountId) {
  const acc = readVault().accounts.find((a) => a.id === accountId), n0 = (x) => (x == null ? null : Number(x)); if (!acc) throw new Error('That account is no longer connected.'); const out = [];
  if (acc.platform === 'youtube') {
    const up = (await yt(acc, '/channels?part=contentDetails&mine=true')).items?.[0]?.contentDetails?.relatedPlaylists?.uploads; let page = ''; if (!up) return [];
    for (let i = 0; i < 2; i++) { const pl = await yt(acc, `/playlistItems?part=contentDetails&maxResults=50&playlistId=${encodeURIComponent(up)}${page ? '&pageToken=' + encodeURIComponent(page) : ''}`), ids = (pl.items || []).map((x) => x.contentDetails?.videoId).filter(Boolean); if (!ids.length) break; const v = await yt(acc, `/videos?part=snippet,statistics,contentDetails,status&id=${ids.map(encodeURIComponent).join(',')}`);
      for (const x of v.items || []) if ((x.status?.privacyStatus || 'public') === 'public' && !/live|upcoming/.test(x.snippet?.liveBroadcastContent || '')) out.push({ id: x.id, t: Date.parse(x.snippet?.publishedAt), views: Number(x.statistics?.viewCount) || 0, likes: n0(x.statistics?.likeCount), comments: n0(x.statistics?.commentCount), secs: isoSecs(x.contentDetails?.duration), title: x.snippet?.title || '', url: 'https://youtu.be/' + x.id }); page = pl.nextPageToken; if (!page) break; }
  } else if (acc.platform === 'tiktok') {
    let cursor; for (let i = 0; i < 5; i++) { const j = await tt(acc, '/v2/video/list/?fields=id,title,video_description,create_time,duration,view_count,like_count,comment_count,share_url', { method: 'POST', body: { max_count: 20, ...(cursor ? { cursor } : {}) } });
      for (const v of j.videos || []) out.push({ id: String(v.id), t: (v.create_time || 0) * 1000, views: Number(v.view_count) || 0, likes: n0(v.like_count), comments: n0(v.comment_count), secs: Number(v.duration) || 0, title: v.title || v.video_description || '', url: v.share_url || '' }); if (!j.has_more || !j.cursor || j.cursor === cursor) break; cursor = j.cursor; }
  } else throw new Error('Only YouTube and TikTok tell this app how your videos did.'); return out.filter((x) => Number.isFinite(x.t) && x.t > 0);
}

// how one posted video is doing (YouTube only), next to your usual: views, likes and comments from the account's own stats
async function videoStats(accountId, result) {
  const acc = readVault().accounts.find((a) => a.id === accountId);
  if (!acc) throw new Error('That account is no longer connected.');
  if (acc.platform !== 'youtube') return { ok: false, reason: 'Numbers for this video are only available for YouTube. Look at the account on its own app.' };
  const id = idFrom(result, 'Video id');
  if (!id) return { ok: false, reason: 'No video id was kept for this post.' };
  const j = await yt(acc, `/videos?part=snippet,statistics&id=${encodeURIComponent(id)}`);
  const v = j.items?.[0];
  if (!v) return { ok: false, reason: 'YouTube has no video with this id. It may have been removed.' };
  const t = Date.parse(v.snippet?.publishedAt), st = v.statistics || {};
  const out = { ok: true, title: String(v.snippet?.title || '').slice(0, 120), t: Number.isFinite(t) ? t : 0, views: Number(st.viewCount) || 0, likes: st.likeCount == null ? null : Number(st.likeCount), comments: st.commentCount == null ? null : Number(st.commentCount) };
  try { // the middle view count of your other recent videos, for comparison
    const r = await recentVideos(accountId), others = (r.videos || []).filter((x) => x.t !== out.t && Date.now() - x.t > 3 * 86400000).map((x) => x.views).sort((a, b) => a - b);
    if (others.length >= 5) out.usual = others[others.length >> 1];
  } catch {}
  return out;
}

module.exports = { videoStats, recentVideos, allVideos, verifyPost, status, saveKeys, signIn, cancelSignIn, signOut, renameAccount, tools, TIKTOK_REDIRECT, META_REDIRECT, videoFile };
