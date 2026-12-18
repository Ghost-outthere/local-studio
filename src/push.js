// Web Push for the phone page: alerts that reach a phone even when the page is closed.
// A message is encrypted for the phone (RFC 8291) and signed as coming from this PC (VAPID, RFC 8292), then handed to the push
// service the phone's browser named (Google's for Chrome). That service only ever sees encrypted bytes plus the phone's address.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const b64 = (b) => Buffer.from(b).toString('base64url');
const unb64 = (s) => Buffer.from(String(s), 'base64url');

// Only the browsers' own push services. A paired phone chooses the address we post to, so it must not be able to aim us elsewhere.
const SERVICES = [/(^|\.)googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)notify\.windows\.com$/];
function allowedEndpoint(u) {
  let x; try { x = new URL(u); } catch { return false; }
  if (process.env.LS_PUSH_ALLOW && x.origin === process.env.LS_PUSH_ALLOW) return true; // tests: a local stand-in
  return x.protocol === 'https:' && !x.port && !x.username && SERVICES.some((r) => r.test(x.hostname)) && u.length < 600;
}
function validSubscription(s) {
  return !!s && typeof s === 'object' && allowedEndpoint(s.endpoint) && unb64(s.keys?.p256dh || '').length === 65 && unb64(s.keys?.auth || '').length >= 16 && unb64(s.keys.auth).length <= 32;
}

// ---- our own key pair (made once, kept beside the other settings) ----
let keyFile = '', cached = null;
function init(userData) { keyFile = path.join(userData, 'push-keys.json'); cached = null; }
function keys() {
  if (cached) return cached;
  try { const k = JSON.parse(fs.readFileSync(keyFile, 'utf8')); if (k.d && k.pub) return (cached = k); } catch {}
  const e = crypto.createECDH('prime256v1'); e.generateKeys();
  cached = { d: b64(e.getPrivateKey()), pub: b64(e.getPublicKey(null, 'uncompressed')) };
  fs.writeFileSync(keyFile, JSON.stringify(cached));
  return cached;
}
const publicKey = () => keys().pub;
const signer = (k = keys()) => { const p = unb64(k.pub); return crypto.createPrivateKey({ key: { kty: 'EC', crv: 'P-256', d: k.d, x: b64(p.subarray(1, 33)), y: b64(p.subarray(33)) }, format: 'jwk' }); };

function vapid(endpoint, k = keys(), now = Date.now()) {
  const head = b64(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const body = b64(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: 'mailto:noreply@example.com' }));
  const sig = crypto.sign('sha256', Buffer.from(head + '.' + body), { key: signer(k), dsaEncoding: 'ieee-p1363' });
  return `vapid t=${head}.${body}.${b64(sig)}, k=${k.pub}`;
}

// RFC 8291: one record, so the whole message must fit in 4 KB (ours are far shorter)
function encrypt(sub, plain, fixed = {}) {
  const uaPublic = unb64(sub.keys.p256dh), authSecret = unb64(sub.keys.auth);
  const as = crypto.createECDH('prime256v1');
  if (fixed.asPrivate) as.setPrivateKey(unb64(fixed.asPrivate)); else as.generateKeys();
  const asPublic = as.getPublicKey(null, 'uncompressed');
  const salt = fixed.salt ? unb64(fixed.salt) : crypto.randomBytes(16);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', as.computeSecret(uaPublic), authSecret, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]), 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const c = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const data = Buffer.concat([c.update(Buffer.concat([Buffer.from(plain), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, data]);
}

// -> 'sent' | 'gone' (the phone no longer wants alerts: forget it) | 'failed'
async function send(sub, message, { urgency = 'normal', ttl = 3600 } = {}, doFetch = fetch) {
  if (!validSubscription(sub)) return 'gone';
  const body = encrypt(sub, JSON.stringify(message));
  if (body.length > 4000) return 'failed';
  try {
    const r = await doFetch(sub.endpoint, {
      method: 'POST', body,
      headers: { 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: String(ttl), urgency, authorization: vapid(sub.endpoint) },
    });
    if (r.status === 404 || r.status === 410) return 'gone';
    return r.status >= 200 && r.status < 300 ? 'sent' : 'failed';
  } catch { return 'failed'; }
}

module.exports = { init, publicKey, allowedEndpoint, validSubscription, send, encrypt, vapid };
