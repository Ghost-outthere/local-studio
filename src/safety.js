// The update safety net: keep the installers that updates download, notice when a new version keeps
// failing to start, and go back to an older one on request.
const fs = require('fs');
const path = require('path');
const store = require('./store');

const dir = () => store.p('installers');
const boot = () => store.p('boot.json');
const cmp = (a, b) => { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number); for (let i = 0; i < 3; i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; } return 0; };
const verOf = (f) => { const m = /AI-Studio-Setup-(\d+\.\d+\.\d+)\.exe$/i.exec(f); return m ? m[1] : ''; };
const kept = () => { try { return fs.readdirSync(dir()).map((f) => ({ file: path.join(dir(), f), version: verOf(f) })).filter((x) => x.version).sort((a, b) => cmp(b.version, a.version)); } catch { return []; } };

// keep a copy of an installer an update downloaded (the newest three are kept)
function archive(file, version) {
  if (!file || !version || !fs.existsSync(file)) return '';
  fs.mkdirSync(dir(), { recursive: true });
  const to = path.join(dir(), `AI-Studio-Setup-${version}.exe`);
  if (!fs.existsSync(to) || fs.statSync(to).size !== fs.statSync(file).size) fs.copyFileSync(file, to);
  for (const x of kept().slice(3)) { try { fs.unlinkSync(x.file); } catch {} }
  return to;
}
// the newest kept installer that is older than the running version
const previous = (current) => kept().find((x) => cmp(x.version, current) < 0) || null;

// ---- did the last starts of this version work? ----
// every start counts; a start that stayed up and showed its window is marked healthy
function bootStart(version, now = Date.now()) {
  const b = store.readJSON(boot(), null);
  const same = b && b.version === version;
  const prevFailed = same && b.healthy === false ? (b.failed || 0) + 1 : 0;
  store.writeJSON(boot(), { version, healthy: false, failed: prevFailed, at: now });
  return { failedInARow: prevFailed };
}
function bootHealthy() { const b = store.readJSON(boot(), null); if (b) store.writeJSON(boot(), { ...b, healthy: true, failed: 0 }); }
// two starts in a row that never got healthy: offer to go back
const shouldOffer = (failedInARow) => failedInARow >= 2;
// forget the failures (the user chose to stay on this version)
function bootKeep() { const b = store.readJSON(boot(), null); if (b) store.writeJSON(boot(), { ...b, healthy: true, failed: 0 }); }

// a hidden PowerShell that waits for this app to close, installs the older version silently and starts it
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const script = (pid, installer, exe) => `Wait-Process -Id ${Number(pid)} -ErrorAction SilentlyContinue; Start-Sleep -Seconds 1; Start-Process -FilePath ${q(installer)} -ArgumentList '/S' -Wait; Start-Process -FilePath ${q(exe)}`;
function rollback(file, { spawn = require('child_process').spawn, pid = process.pid, exe = process.execPath } = {}) {
  if (!file || !fs.existsSync(file) || !verOf(file)) throw new Error('That installer is not there any more.');
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script(pid, file, exe)], { detached: true, stdio: 'ignore', windowsHide: true });
  if (child && child.unref) child.unref();
  return true;
}

// the release before this one, from the public releases of the update feed (only when asked)
const repoOf = (feed) => { const m = /github\.com\/([^/]+)\/([^/]+)\/releases/i.exec(String(feed || '')); return m ? { owner: m[1], repo: m[2] } : null; };
async function fetchPrevious(current, feed, { fetchFn = globalThis.fetch } = {}) {
  const r = repoOf(feed); if (!r) throw new Error('The update feed is not a GitHub releases address, so there is nothing to download.');
  const res = await fetchFn(`https://api.github.com/repos/${r.owner}/${r.repo}/releases?per_page=15`, { headers: { Accept: 'application/vnd.github+json' } });
  if (!res.ok) throw new Error(`GitHub did not answer (${res.status}).`);
  const rel = (await res.json()).filter((x) => !x.draft && !x.prerelease && /^v?\d+\.\d+\.\d+$/.test(x.tag_name || '') && cmp(x.tag_name.replace(/^v/, ''), current) < 0).sort((a, b) => cmp(b.tag_name.replace(/^v/, ''), a.tag_name.replace(/^v/, '')))[0];
  if (!rel) throw new Error('There is no older release to go back to.');
  const version = rel.tag_name.replace(/^v/, ''), asset = (rel.assets || []).find((a) => a.name === `AI-Studio-Setup-${version}.exe`);
  if (!asset) throw new Error(`Version ${version} has no installer attached.`);
  return { version, name: asset.name, size: asset.size, url: asset.browser_download_url, digest: asset.digest || '' };
}
async function download(info, { fetchFn = globalThis.fetch } = {}) {
  fs.mkdirSync(dir(), { recursive: true });
  const to = path.join(dir(), info.name), tmp = to + '.part';
  const res = await fetchFn(info.url); if (!res.ok) throw new Error(`The download failed (${res.status}).`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (info.size && buf.length !== info.size) throw new Error('The download was cut short. Try again.');
  if (/^sha256:/i.test(info.digest) && require('crypto').createHash('sha256').update(buf).digest('hex') !== info.digest.slice(7).toLowerCase()) throw new Error('The downloaded file does not match its checksum, so it was thrown away.');
  fs.writeFileSync(tmp, buf); fs.renameSync(tmp, to);
  return to;
}
module.exports = { archive, previous, kept, bootStart, bootHealthy, bootKeep, shouldOffer, rollback, script, repoOf, fetchPrevious, download, cmp, verOf };
