// Social accounts: YouTube and TikTok, directly through their own APIs.
// You sign in yourself in your browser; Local Studio only ever receives a token. Client secrets and tokens are kept
// encrypted with Windows (DPAPI, via Electron safeStorage) in one file, never in settings.json, backups or chats.
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { app, safeStorage, shell, net } = require('electron');
const store = require('./store');

const TIKTOK_PORT = 53682; // TikTok wants the sign-in address registered in advance, so this one is fixed
const TIKTOK_REDIRECT = `http://127.0.0.1:${TIKTOK_PORT}/callback/`;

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
};

const PLATFORMS = {
  youtube: { name: 'YouTube', fields: ['clientId', 'clientSecret'], scopes: ['https://www.googleapis.com/auth/youtube.readonly', 'https://www.googleapis.com/auth/youtube.upload'] },
  tiktok: { name: 'TikTok', fields: ['clientKey', 'clientSecret'], scopes: ['user.info.basic', 'user.info.stats', 'video.list', 'video.publish'] },
};

// ---------- the encrypted vault ----------
const vaultFile = () => path.join(app.getPath('userData'), 'social.vault');
function readVault() {
  try {
    const raw = fs.readFileSync(vaultFile());
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows could not unlock the stored sign-ins.');
    return JSON.parse(safeStorage.decryptString(raw));
  } catch (e) {
    if (e.code === 'ENOENT') return {};
    return {}; // unreadable (another Windows user, corrupted): start clean rather than crash
  }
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
  const out = { redirects: { tiktok: TIKTOK_REDIRECT } };
  for (const id of Object.keys(PLATFORMS)) {
    const x = v[id] || {}, idKey = PLATFORMS[id].fields[0];
    out[id] = { clientId: x[idKey] || '', hasSecret: !!x.clientSecret, signedIn: !!x.tokens?.refresh || !!x.tokens?.access, name: x.name || '' };
  }
  return out;
}
function saveKeys(id, { clientId, clientSecret }) {
  const p = platform(id), v = readVault();
  const x = v[id] || {};
  if (typeof clientId === 'string') x[p.fields[0]] = clientId.trim();
  if (typeof clientSecret === 'string' && clientSecret.trim()) x.clientSecret = clientSecret.trim();
  v[id] = x;
  writeVault(v);
  return status();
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

// ---------- sign-in (OAuth with PKCE in your own browser) ----------
let pending = null;
const b64url = (b) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
function cancelSignIn() { if (pending) { pending.cancel(); pending = null; } }

async function signIn(id) {
  const p = platform(id), v = readVault(), x = v[id] || {};
  if (!x[p.fields[0]] || !x.clientSecret) throw new Error(`Enter the ${p.name} ${id === 'youtube' ? 'client ID and client secret' : 'client key and client secret'} first.`);
  cancelSignIn();
  const verifier = b64url(crypto.randomBytes(64));
  // YouTube (Google) uses base64url SHA-256; TikTok wants the SHA-256 in hex
  const challenge = id === 'youtube' ? b64url(crypto.createHash('sha256').update(verifier).digest()) : crypto.createHash('sha256').update(verifier).digest('hex');
  const state = crypto.randomBytes(16).toString('hex');
  const callbackPath = id === 'tiktok' ? '/callback/' : '/callback';

  const code = await new Promise((resolve, reject) => {
    let done = false, redirect = '';
    const finish = (fn, val) => { if (done) return; done = true; clearTimeout(timer); server.close(); setTimeout(() => server.closeAllConnections?.(), 500); pending = null; fn(val); }; // kept-alive browser connections must not outlive this attempt and answer the next one
    const server = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname !== callbackPath.replace(/\/$/, '') && u.pathname !== callbackPath) { res.writeHead(404); return res.end(); }
      const page = (msg) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', connection: 'close' }); res.end(`<!doctype html><meta charset="utf-8"><title>Local Studio</title><body style="font:16px system-ui;background:#1b1b1d;color:#eee;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><h2>${msg}</h2><p>You can close this tab and go back to Local Studio.</p></div>`); };
      if (u.searchParams.get('state') !== state) { page('That sign-in did not match. Please try again from Local Studio.'); return finish(reject, new Error('The sign-in answer did not match this request, so it was ignored. Try again.')); }
      const err = u.searchParams.get('error');
      if (err) { page('Sign-in was not completed.'); return finish(reject, new Error(`${p.name} sign-in was not completed (${u.searchParams.get('error_description') || err}).`)); }
      const c = u.searchParams.get('code');
      if (!c) { page('No sign-in code arrived.'); return finish(reject, new Error('No sign-in code arrived.')); }
      page(`${p.name} is connected`);
      finish(resolve, { code: c, redirect });
    });
    const timer = setTimeout(() => finish(reject, new Error('Sign-in timed out after 5 minutes. Try again.')), 5 * 60000);
    pending = { cancel: () => finish(reject, new Error('Sign-in cancelled.')) };
    server.on('error', (e) => finish(reject, new Error(e.code === 'EADDRINUSE' ? `Port ${TIKTOK_PORT} is in use by another program, so TikTok sign-in cannot start.` : e.message)));
    server.listen(id === 'tiktok' ? TIKTOK_PORT : 0, '127.0.0.1', () => {
      redirect = `http://127.0.0.1:${server.address().port}${callbackPath}`;
      const q = id === 'youtube'
        ? { client_id: x.clientId, redirect_uri: redirect, response_type: 'code', scope: p.scopes.join(' '), code_challenge: challenge, code_challenge_method: 'S256', state, access_type: 'offline', prompt: 'consent' }
        : { client_key: x.clientKey, redirect_uri: redirect, response_type: 'code', scope: p.scopes.join(','), code_challenge: challenge, code_challenge_method: 'S256', state };
      shell.openExternal(`${id === 'youtube' ? URLS.gAuth() : URLS.tAuth()}?${form(q)}`).catch((e) => finish(reject, e));
    });
  });

  // trade the code for a token
  const tokens = id === 'youtube' ? await googleToken({ grant_type: 'authorization_code', code: code.code, redirect_uri: code.redirect, code_verifier: verifier, client_id: x.clientId, client_secret: x.clientSecret })
    : await tiktokToken({ grant_type: 'authorization_code', code: code.code, redirect_uri: code.redirect, code_verifier: verifier, client_key: x.clientKey, client_secret: x.clientSecret });
  const v2 = readVault(); v2[id] = { ...(v2[id] || x), tokens }; writeVault(v2);
  let name = '';
  try { name = id === 'youtube' ? await ytWho() : await ttWho(); } catch {}
  const v3 = readVault(); v3[id].name = name; writeVault(v3);
  // switch the connector on so the models can use it
  try { store.setSettings({ builtin: { social: { enabled: true } } }); } catch {}
  return { name };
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

// a valid access token, refreshed when it is about to run out
async function token(id) {
  const v = readVault(), x = v[id];
  if (!x?.tokens?.access) throw new Error(`${platform(id).name} is not connected. Open Connectors → Social accounts and press Sign in.`);
  if (x.tokens.expiry > Date.now() + 60000) return x.tokens.access;
  if (!x.tokens.refresh) throw new Error(`${platform(id).name} sign-in expired. Sign in again under Connectors → Social accounts.`);
  let t;
  try {
    t = id === 'youtube' ? await googleToken({ grant_type: 'refresh_token', refresh_token: x.tokens.refresh, client_id: x.clientId, client_secret: x.clientSecret })
      : await tiktokToken({ grant_type: 'refresh_token', refresh_token: x.tokens.refresh, client_key: x.clientKey, client_secret: x.clientSecret });
  } catch (e) { throw new Error(`${platform(id).name} sign-in expired or was revoked. Sign in again under Connectors → Social accounts. (${e.message})`); }
  const v2 = readVault(); v2[id].tokens = { ...x.tokens, ...t, openId: t.openId || x.tokens.openId }; writeVault(v2);
  return t.access;
}

async function signOut(id) {
  const v = readVault(), x = v[id];
  if (x?.tokens) { // tell the platform to forget the token; if that fails it is still removed here
    try {
      if (id === 'youtube') await request(URLS.gRevoke(), { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form({ token: x.tokens.refresh || x.tokens.access }) });
      else await request(URLS.tApi() + '/v2/oauth/revoke/', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form({ client_key: x.clientKey, client_secret: x.clientSecret, token: x.tokens.access }) });
    } catch {}
    delete x.tokens; delete x.name; writeVault(v);
  }
  return status();
}

// ---------- YouTube ----------
async function yt(pathAndQuery, opts = {}) {
  const r = await request(URLS.yt() + pathAndQuery, { ...opts, headers: { authorization: 'Bearer ' + await token('youtube'), ...(opts.headers || {}) } });
  if (!r.ok) throw new Error(ytError(r));
  return r.json;
}
function ytError(r) {
  const e = r.json?.error, reason = e?.errors?.[0]?.reason || e?.status || '', msg = e?.message || r.text || `HTTP ${r.status}`;
  if (/quotaExceeded|rateLimitExceeded/i.test(reason)) return 'YouTube’s daily limit for this project has been used up. It resets at midnight Pacific time.';
  if (/uploadLimitExceeded/i.test(reason)) return 'YouTube says this channel has reached its upload limit for now.';
  if (r.status === 401 || /insufficientPermissions|forbidden/i.test(reason)) return 'YouTube did not allow that. Sign in again under Connectors → Social accounts. (' + msg.slice(0, 160) + ')';
  if (/accessNotConfigured|SERVICE_DISABLED/i.test(reason + msg)) return 'The YouTube Data API v3 is not switched on for your Google Cloud project. Enable it in the Google Cloud console, then try again.';
  return 'YouTube: ' + String(msg).slice(0, 300);
}
async function ytWho() { const j = await yt('/channels?part=snippet&mine=true'); return j.items?.[0]?.snippet?.title || ''; }
const num = (n) => (n == null ? '?' : Number(n).toLocaleString('en-US'));

async function youtubeChannel() {
  const j = await yt('/channels?part=snippet,statistics&mine=true');
  const c = j.items?.[0];
  if (!c) return 'No YouTube channel is attached to this Google account.';
  const s = c.statistics || {};
  return `Channel: ${c.snippet.title}\nHandle: ${c.snippet.customUrl || '-'}\nSubscribers: ${s.hiddenSubscriberCount ? 'hidden' : num(s.subscriberCount)}\nTotal views: ${num(s.viewCount)}\nVideos: ${num(s.videoCount)}\nURL: https://www.youtube.com/channel/${c.id}`;
}
async function youtubeVideos({ count } = {}) {
  const n = Math.min(Math.max(parseInt(count) || 10, 1), 25);
  const ch = await yt('/channels?part=contentDetails&mine=true');
  const up = ch.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
  if (!up) return 'No uploads found.';
  const items = await yt(`/playlistItems?part=contentDetails&playlistId=${encodeURIComponent(up)}&maxResults=${n}`);
  const ids = (items.items || []).map((i) => i.contentDetails.videoId);
  if (!ids.length) return 'This channel has no videos yet.';
  const vs = await yt(`/videos?part=snippet,statistics,status&id=${ids.join(',')}`);
  return (vs.items || []).map((v) => `- ${v.snippet.title}\n  id ${v.id} · ${v.status?.privacyStatus || '?'} · ${String(v.snippet.publishedAt).slice(0, 10)} · ${num(v.statistics?.viewCount)} views · ${num(v.statistics?.likeCount)} likes · ${num(v.statistics?.commentCount)} comments\n  https://youtu.be/${v.id}`).join('\n');
}
async function youtubeComments({ video_id, count } = {}) {
  if (!video_id) throw new Error('video_id is required (see youtube_recent_videos).');
  const n = Math.min(Math.max(parseInt(count) || 20, 1), 50);
  const j = await yt(`/commentThreads?part=snippet&videoId=${encodeURIComponent(video_id)}&maxResults=${n}&order=time&textFormat=plainText`);
  const out = (j.items || []).map((t) => { const c = t.snippet.topLevelComment.snippet; return `- ${c.authorDisplayName} (${String(c.publishedAt).slice(0, 10)}, ${c.likeCount} likes): ${String(c.textDisplay).replace(/\s+/g, ' ').slice(0, 400)}`; });
  return out.length ? out.join('\n') : 'No comments on this video.';
}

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

async function youtubeUpload({ title, description, tags, privacy, made_for_kids, path: p } = {}, { chat, signal } = {}) {
  if (!title || !String(title).trim()) throw new Error('A title is required.');
  if (typeof made_for_kids !== 'boolean') throw new Error('made_for_kids must be true or false. YouTube requires this declaration; ask the user if it is not clear.');
  const want = ['private', 'unlisted', 'public'].includes(privacy) ? privacy : 'private';
  const f = videoFile(p, chat);
  const meta = { snippet: { title: String(title).slice(0, 100), description: String(description || '').slice(0, 5000), tags: Array.isArray(tags) ? tags.map(String).slice(0, 30) : undefined }, status: { privacyStatus: want, selfDeclaredMadeForKids: made_for_kids } };
  const start = await request(`${URLS.ytUpload()}?uploadType=resumable&part=snippet,status`, { method: 'POST', signal, headers: { authorization: 'Bearer ' + await token('youtube'), 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-length': String(f.size), 'x-upload-content-type': f.type }, body: JSON.stringify(meta) });
  if (!start.ok) throw new Error(ytError(start));
  const loc = start.headers.get('location');
  if (!loc) throw new Error('YouTube did not return an upload address.');
  const CH = 8 * 1024 * 1024; // a multiple of 256 KB, as YouTube requires
  const fd = await fs.promises.open(f.abs, 'r');
  try {
    for (let pos = 0; pos < f.size;) {
      const buf = await readChunk(fd, pos, Math.min(CH, f.size - pos));
      const end = pos + buf.length - 1;
      const r = await request(loc, { method: 'PUT', signal, headers: { 'content-range': `bytes ${pos}-${end}/${f.size}`, 'content-type': f.type }, body: buf });
      if (r.status === 308) { pos = end + 1; continue; }
      if (!r.ok) throw new Error(ytError(r));
      const v = r.json || {};
      const got = v.status?.privacyStatus || want;
      return `Uploaded "${v.snippet?.title || title}" to YouTube.\nVideo id: ${v.id}\nLink: https://youtu.be/${v.id}\nVisibility: ${got}` +
        (got !== want ? `\nNote: YouTube made it ${got}, not ${want}. Uploads from a Google Cloud project that has not passed YouTube's API audit are locked to private. See the notes under Connectors → Social accounts.` : '');
    }
    throw new Error('The upload ended without YouTube confirming it.');
  } finally { await fd.close(); }
}

// ---------- TikTok ----------
async function tt(pathAndQuery, { method = 'GET', body, signal } = {}) {
  const r = await request(URLS.tApi() + pathAndQuery, { method, signal, headers: { authorization: 'Bearer ' + await token('tiktok'), 'content-type': 'application/json; charset=UTF-8' }, body: body ? JSON.stringify(body) : undefined });
  const code = r.json?.error?.code;
  if (!r.ok || (code && code !== 'ok')) throw new Error(ttError(r, code));
  return r.json?.data || {};
}
function ttError(r, code) {
  const msg = r.json?.error?.message || r.text || `HTTP ${r.status}`;
  if (/access_token_invalid|scope_not_authorized|scope_permission_missed/i.test(code || '')) return 'TikTok did not allow that. Sign in again under Connectors → Social accounts, and check that the app has the Login Kit and Content Posting API products. (' + msg.slice(0, 160) + ')';
  if (/spam_risk|rate_limit/i.test(code || '')) return 'TikTok is limiting requests right now. Try again later. (' + msg.slice(0, 160) + ')';
  if (/unaudited_client/i.test(code || '')) return 'TikTok only lets apps that have passed its audit post publicly. Until then, posts can only be private (visible to you only). ' + msg.slice(0, 160);
  return `TikTok: ${String(msg).slice(0, 300)} (${code || r.status})`;
}
async function ttWho() { const d = await tt('/v2/user/info/?fields=open_id,display_name'); return d.user?.display_name || ''; }

async function tiktokProfile() {
  const d = await tt('/v2/user/info/?fields=open_id,display_name,follower_count,following_count,likes_count,video_count');
  const u = d.user || {};
  return `Account: ${u.display_name || '?'}\nFollowers: ${num(u.follower_count)}\nFollowing: ${num(u.following_count)}\nLikes: ${num(u.likes_count)}\nVideos: ${num(u.video_count)}`;
}
async function tiktokVideos({ count } = {}) {
  const n = Math.min(Math.max(parseInt(count) || 10, 1), 20);
  const d = await tt('/v2/video/list/?fields=id,title,create_time,duration,view_count,like_count,comment_count,share_count,share_url', { method: 'POST', body: { max_count: n } });
  const vs = d.videos || [];
  if (!vs.length) return 'No videos found on this TikTok account.';
  return vs.map((v) => `- ${String(v.title || '(no caption)').replace(/\s+/g, ' ').slice(0, 120)}\n  id ${v.id} · ${new Date((v.create_time || 0) * 1000).toISOString().slice(0, 10)} · ${num(v.view_count)} views · ${num(v.like_count)} likes · ${num(v.comment_count)} comments · ${num(v.share_count)} shares\n  ${v.share_url || ''}`).join('\n');
}
async function tiktokPost({ title, privacy, path: p } = {}, { chat, signal } = {}) {
  const f = videoFile(p, chat);
  const info = await tt('/v2/post/publish/creator_info/query/', { method: 'POST', signal });
  const allowed = info.privacy_level_options || [];
  const want = privacy || 'SELF_ONLY';
  if (!allowed.includes(want)) throw new Error(`TikTok does not allow "${want}" for this account right now. Allowed: ${allowed.join(', ') || 'none'}. (Apps that have not passed TikTok's audit can only post as SELF_ONLY.)`);
  if (info.max_video_post_duration_sec) { /* length is checked by TikTok; its limit is shown if exceeded */ }
  const MIN = 5 * 1024 * 1024, CH = 10 * 1024 * 1024;
  const total = f.size < MIN ? 1 : Math.max(1, Math.floor(f.size / CH)), chunk = total === 1 ? f.size : CH; // the last chunk takes the remainder
  const init = await tt('/v2/post/publish/video/init/', { method: 'POST', signal, body: { post_info: { title: String(title || '').slice(0, 2200), privacy_level: want, disable_duet: false, disable_comment: false, disable_stitch: false }, source_info: { source: 'FILE_UPLOAD', video_size: f.size, chunk_size: chunk, total_chunk_count: total } } });
  if (!init.upload_url || !init.publish_id) throw new Error('TikTok did not return an upload address.');
  const fd = await fs.promises.open(f.abs, 'r');
  try {
    for (let i = 0; i < total; i++) {
      const start = i * chunk, end = i === total - 1 ? f.size - 1 : start + chunk - 1;
      const buf = await readChunk(fd, start, end - start + 1);
      const r = await request(init.upload_url, { method: 'PUT', signal, headers: { 'content-type': f.type, 'content-range': `bytes ${start}-${end}/${f.size}` }, body: buf });
      if (r.status >= 400) throw new Error(`TikTok upload failed (HTTP ${r.status}).`);
    }
  } finally { await fd.close(); }
  let last = '';
  for (let i = 0; i < 60; i++) {
    const s = await tt('/v2/post/publish/status/fetch/', { method: 'POST', signal, body: { publish_id: init.publish_id } });
    last = s.status || '';
    if (last === 'PUBLISH_COMPLETE') return `Posted to TikTok (${want === 'SELF_ONLY' ? 'private, visible only to you' : want}).\nPublish id: ${init.publish_id}`;
    if (last === 'FAILED') throw new Error('TikTok could not publish the video: ' + (s.fail_reason || 'unknown reason'));
    await new Promise((res) => setTimeout(res, 3000));
  }
  return `Uploaded to TikTok; it is still processing (status: ${last || 'unknown'}). Publish id: ${init.publish_id}`;
}

// ---------- the tools the models see ----------
const tools = [
  { name: 'youtube_channel', risk: 'read', description: 'Show the signed-in YouTube channel: name, subscribers, total views, number of videos.', parameters: { type: 'object', properties: {} }, run: () => youtubeChannel() },
  { name: 'youtube_recent_videos', risk: 'read', description: 'List the newest videos on the signed-in YouTube channel with views, likes, comments, visibility and link.', parameters: { type: 'object', properties: { count: { type: 'number', description: 'How many (1-25, default 10)' } } }, run: (a) => youtubeVideos(a) },
  { name: 'youtube_video_comments', risk: 'read', description: 'Read the newest comments on one of the channel’s videos.', parameters: { type: 'object', properties: { video_id: { type: 'string', description: 'The video id from youtube_recent_videos' }, count: { type: 'number', description: '1-50, default 20' } }, required: ['video_id'] }, run: (a) => youtubeComments(a) },
  {
    name: 'youtube_upload', risk: 'act',
    description: 'Upload a video file to the signed-in YouTube channel. The user is asked to approve every upload. Default visibility is private. If no path is given, the newest video generated in this chat is used.',
    parameters: { type: 'object', properties: { title: { type: 'string' }, description: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } }, privacy: { type: 'string', enum: ['private', 'unlisted', 'public'], description: 'Default private' }, made_for_kids: { type: 'boolean', description: 'Required declaration: is this video made for kids?' }, path: { type: 'string', description: 'Full path of the video file (optional)' } }, required: ['title', 'made_for_kids'] },
    run: (a, ctx) => youtubeUpload(a, ctx),
  },
  { name: 'tiktok_profile', risk: 'read', description: 'Show the signed-in TikTok account: name, followers, following, likes, number of videos.', parameters: { type: 'object', properties: {} }, run: () => tiktokProfile() },
  { name: 'tiktok_recent_videos', risk: 'read', description: 'List the newest videos on the signed-in TikTok account with views, likes, comments and shares.', parameters: { type: 'object', properties: { count: { type: 'number', description: '1-20, default 10' } } }, run: (a) => tiktokVideos(a) },
  {
    name: 'tiktok_post_video', risk: 'act',
    description: 'Post a video to the signed-in TikTok account. The user is asked to approve every post. Default visibility is SELF_ONLY (private). If no path is given, the newest video generated in this chat is used.',
    parameters: { type: 'object', properties: { title: { type: 'string', description: 'The caption, with hashtags' }, privacy: { type: 'string', enum: ['SELF_ONLY', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'PUBLIC_TO_EVERYONE'], description: 'Default SELF_ONLY' }, path: { type: 'string', description: 'Full path of the video file (optional)' } }, required: ['title'] },
    run: (a, ctx) => tiktokPost(a, ctx),
  },
];

module.exports = { status, saveKeys, signIn, cancelSignIn, signOut, tools, TIKTOK_REDIRECT };
