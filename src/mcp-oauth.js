// Sign-in for remote connectors that use OAuth (the MCP authorization flow): find the service's sign-in server, register
// A. I. Studio with it, send you to its page in your own browser, and keep the resulting tokens encrypted by Windows.
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { app, safeStorage, shell, net } = require('electron');

const PORT = 53684; // the return address is registered with the service, so it stays the same
const REDIRECT = `http://127.0.0.1:${PORT}/callback`;
const form = (o) => new URLSearchParams(Object.fromEntries(Object.entries(o).filter(([, v]) => v))).toString();
const b64url = (b) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// ---------- encrypted store, one entry per connector address ----------
const file = () => path.join(app.getPath('userData'), 'mcp-auth.vault');
function read() { try { return JSON.parse(safeStorage.decryptString(fs.readFileSync(file()))); } catch { return {}; } }
function write(v) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('This PC cannot encrypt secrets (Windows data protection is unavailable), so the sign-in cannot be saved safely.');
  const tmp = file() + '.tmp';
  fs.writeFileSync(tmp, safeStorage.encryptString(JSON.stringify(v)));
  fs.renameSync(tmp, file());
}
const has = (url) => !!read()[url]?.tokens?.access;

// only https, except for a server on this PC
function safeUrl(u) {
  const x = new URL(u);
  if (x.protocol !== 'https:' && !(x.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(x.hostname))) throw new Error('This service’s sign-in address is not secure (https), so it was not used.');
  return x.toString();
}
async function call(url, opts = {}) {
  const r = await net.fetch(safeUrl(url), { ...opts, signal: AbortSignal.timeout(30000) });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch {}
  return { ok: r.ok, status: r.status, headers: r.headers, json, text };
}

async function discover(url) {
  const u = new URL(url);
  const probe = await call(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'local-studio', version: '1.0.0' } } }) });
  if (probe.status !== 401) throw new Error('This service did not ask for a sign-in.');
  const hinted = /resource_metadata="([^"]+)"/.exec(probe.headers.get('www-authenticate') || '')?.[1];
  let resource = null;
  for (const m of [hinted, `${u.origin}/.well-known/oauth-protected-resource${u.pathname.replace(/\/$/, '')}`, `${u.origin}/.well-known/oauth-protected-resource`]) {
    if (!m) continue;
    const r = await call(m);
    if (r.ok && r.json) { resource = r.json; break; }
  }
  const issuer = String(resource?.authorization_servers?.[0] || u.origin).replace(/\/$/, '');
  const i = new URL(issuer), p = i.pathname.replace(/\/$/, '');
  let as = null;
  for (const m of [`${i.origin}/.well-known/oauth-authorization-server${p}`, `${issuer}/.well-known/openid-configuration`]) {
    const r = await call(m);
    if (r.ok && r.json?.authorization_endpoint && r.json?.token_endpoint) { as = r.json; break; }
  }
  if (!as) throw new Error('This service does not describe how to sign in, so A. I. Studio cannot do it automatically.');
  return { as, resource: resource?.resource || '', scope: (resource?.scopes_supported || as.scopes_supported || []).join(' ') };
}

async function register(as, scope) {
  if (!as.registration_endpoint) throw new Error('This service does not let new apps register themselves. It needs a token instead: add it in the connector’s headers.');
  const r = await call(as.registration_endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'A. I. Studio', redirect_uris: [REDIRECT], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none', ...(scope ? { scope } : {}) }) });
  if (!r.ok || !r.json?.client_id) throw new Error('The service refused to register A. I. Studio: ' + String(r.json?.error_description || r.json?.error || `HTTP ${r.status}`).slice(0, 200));
  return { id: r.json.client_id, secret: r.json.client_secret || '' };
}

async function tokenRequest(as, client, params) {
  const r = await call(as.token_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: form({ ...params, client_id: client.id, client_secret: client.secret }) });
  if (!r.ok || !r.json?.access_token) throw new Error('The service refused the sign-in: ' + String(r.json?.error_description || r.json?.error || `HTTP ${r.status}`).slice(0, 200));
  return { access: r.json.access_token, refresh: r.json.refresh_token || params.refresh_token || '', expiry: r.json.expires_in ? Date.now() + r.json.expires_in * 1000 : Number.MAX_SAFE_INTEGER };
}

// ---------- the browser round trip ----------
let pending = null;
function cancel() { if (pending) pending(); }
function authorize(buildUrl, state) {
  cancel();
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (fn, val) => { if (done) return; done = true; clearTimeout(timer); pending = null; server.close(); setTimeout(() => server.closeAllConnections?.(), 500); fn(val); };
    const server = http.createServer((req, res) => {
      const u = new URL(req.url, REDIRECT);
      if (u.pathname !== '/callback') { res.writeHead(404); return res.end(); }
      const page = (msg) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', connection: 'close' }); res.end(`<!doctype html><meta charset="utf-8"><title>A. I. Studio</title><body style="font:16px system-ui;background:#1b1b1d;color:#eee;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><h2>${msg}</h2><p>Go back to A. I. Studio. You can close this tab.</p></div>`); };
      if (u.searchParams.get('state') !== state) { page('That sign-in did not match. Please try again.'); return finish(reject, new Error('The sign-in answer did not match this request, so it was ignored. Try again.')); }
      const err = u.searchParams.get('error');
      if (err) { page('Sign-in was not completed.'); return finish(reject, new Error(`Sign-in was not completed (${u.searchParams.get('error_description') || err}).`)); }
      const code = u.searchParams.get('code');
      if (!code) { page('No sign-in code arrived.'); return finish(reject, new Error('No sign-in code arrived.')); }
      page('Sign-in received');
      finish(resolve, code);
    });
    const timer = setTimeout(() => finish(reject, new Error('Sign-in timed out after 5 minutes. Try again.')), 5 * 60000);
    pending = () => finish(reject, new Error('Sign-in cancelled.'));
    server.on('error', () => finish(reject, new Error(`Port ${PORT} is in use by another program, so sign-in cannot start.`)));
    server.listen(PORT, '127.0.0.1', () => shell.openExternal(buildUrl()).catch((e) => finish(reject, e)));
  });
}

async function signIn(url) {
  const found = await discover(url);
  const { as, resource, scope } = found;
  safeUrl(as.authorization_endpoint); safeUrl(as.token_endpoint);
  const old = read()[url];
  const client = old?.as?.registration_endpoint === as.registration_endpoint && old?.client?.id ? old.client : await register(as, scope);
  { const v = read(); v[url] = { ...v[url], client, as: { ...v[url]?.as, registration_endpoint: as.registration_endpoint } }; write(v); } // remembered even if you don't finish, so the next try reuses it
  const verifier = b64url(crypto.randomBytes(48)), state = crypto.randomBytes(16).toString('hex');
  const code = await authorize(() => {
    const a = new URL(safeUrl(as.authorization_endpoint));
    for (const [k, v] of Object.entries({ client_id: client.id, redirect_uri: REDIRECT, response_type: 'code', state, code_challenge: b64url(crypto.createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256', scope, resource })) if (v) a.searchParams.set(k, v);
    return a.toString();
  }, state);
  const tokens = await tokenRequest(as, client, { grant_type: 'authorization_code', code, redirect_uri: REDIRECT, code_verifier: verifier, resource });
  const v = read(); v[url] = { client, as: { authorization_endpoint: as.authorization_endpoint, token_endpoint: as.token_endpoint, registration_endpoint: as.registration_endpoint }, resource, tokens }; write(v);
}

// the token to send with a request; refreshed shortly before it runs out ('' when not signed in)
const refreshing = new Map();
async function getToken(url) {
  const x = read()[url];
  if (!x?.tokens?.access) return '';
  if (x.tokens.expiry > Date.now() + 60000 || !x.tokens.refresh) return x.tokens.access;
  if (!refreshing.has(url)) {
    refreshing.set(url, (async () => {
      const tokens = await tokenRequest(x.as, x.client, { grant_type: 'refresh_token', refresh_token: x.tokens.refresh, resource: x.resource });
      const v = read(); if (v[url]) { v[url].tokens = tokens; write(v); }
      return tokens.access;
    })().catch(() => x.tokens.access).finally(() => refreshing.delete(url))); // if it fails, the server answers 401 and you are asked to sign in
  }
  return refreshing.get(url);
}

function signOut(url) { const v = read(); if (v[url]) { delete v[url]; write(v); } }

module.exports = { signIn, signOut, getToken, has, cancel, REDIRECT };
