// A diagnostics bundle: what a person needs to see why something went wrong, with keys and
// personal paths taken out. It is only ever written to a file the user picks.
const os = require('os');

const SECRET_KEY = /key|token|secret|password|auth|cookie|credential|vault/i;
// text: keys, long tokens and the user's home folder out
function redact(text, home = os.homedir()) {
  let t = String(text == null ? '' : text);
  if (home) t = t.split(home).join('~').split(home.replace(/\\/g, '/')).join('~');
  return t
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+\/=-]{8,}/gi, '$1 [removed]')
    .replace(/\b(sk|pk|ghp|gho|xox[abp]|AIza|ya29)[-_A-Za-z0-9.]{12,}/g, '[removed]')
    .replace(/\b[A-Za-z0-9_-]{40,}\b/g, '[removed]')
    .replace(/((?:api[_-]?key|token|secret|password)\s*[=:]\s*)\S+/gi, '$1[removed]');
}
// settings: secret-looking keys dropped, long free text and task digests left out, home folder shortened
function scrub(v, home = os.homedir(), key = '') {
  if (v == null) return v;
  if (typeof v === 'string') return SECRET_KEY.test(key) ? undefined : v.length > 300 ? '[long text left out]' : redact(v, home);
  if (typeof v !== 'object') return SECRET_KEY.test(key) && typeof v !== 'boolean' ? undefined : v;
  if (Array.isArray(v)) return v.slice(0, 60).map((x) => scrub(x, home, key));
  const out = {};
  for (const [k, x] of Object.entries(v)) {
    if (k === 'digest' || k === 'systemPrompt' || k === 'memory') { out[k] = '[left out]'; continue; }
    const r = scrub(x, home, k); if (r !== undefined) out[k] = r;
  }
  return out;
}
function build({ app = {}, settings = {}, log = '', gpu = null, jobs = [], extra = {}, home = os.homedir(), now = Date.now() } = {}) {
  const lines = String(log || '').split('\n').filter(Boolean).slice(-300).map((l) => redact(l, home));
  return {
    app: 'A. I. Studio diagnostics', made: new Date(now).toISOString(),
    note: 'Keys, tokens and your home folder name were taken out. This file was only written where you chose; nothing was sent anywhere.',
    versions: { app: app.version, electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node, os: `${os.type()} ${os.release()}`, arch: os.arch(), packaged: !!app.packaged },
    machine: { memTotalGB: +(os.totalmem() / 1073741824).toFixed(1), memFreeGB: +(os.freemem() / 1073741824).toFixed(1), uptimeHours: +(os.uptime() / 3600).toFixed(1) },
    settings: scrub(settings, home),
    gpu: gpu ? scrub({ ...gpu, jobs: undefined }, home) : null,
    jobs: jobs.slice(0, 25).map((j) => ({ title: redact(j.title, home), status: j.status, note: redact(j.note, home), why: j.why ? j.why.reason : '', exit: j.exit, minutes: j.minutes, attempt: j.attempt, began: j.begun ? new Date(j.begun).toISOString() : '', ended: j.ended ? new Date(j.ended).toISOString() : '', command: redact(String(j.command || '').slice(0, 200), home), tail: redact(String(j.tail || '').slice(-400), home) })),
    ...extra,
    log: lines,
  };
}
module.exports = { redact, scrub, build };
