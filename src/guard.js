// GPU guard: pause a running job when the card gets too hot or a program you chose is running, and carry on when it is safe.
// Pausing freezes the job's PowerShell and everything it started (nothing is killed); resuming lets it go on from the same spot.
const { execFile } = require('child_process');

const DEFAULTS = { on: false, maxTemp: 85, resumeTemp: 75, apps: [], maxPauseMin: 120 };
function clean(g = {}) {
  const maxTemp = Math.max(60, Math.min(100, Math.round(+g.maxTemp || DEFAULTS.maxTemp)));
  const resumeTemp = Math.max(40, Math.min(maxTemp - 3, Math.round(+g.resumeTemp || DEFAULTS.resumeTemp)));
  const apps = (Array.isArray(g.apps) ? g.apps : String(g.apps || '').split(/[,;\n]+/)).map((a) => String(a).trim().toLowerCase().replace(/\.exe$/, '')).filter((a) => /^[\w .-]{1,60}$/.test(a)).slice(0, 20);
  return { on: !!g.on, maxTemp, resumeTemp, apps: [...new Set(apps)], maxPauseMin: Math.max(5, Math.min(720, Math.round(+g.maxPauseMin || DEFAULTS.maxPauseMin))) };
}
// state: { paused, since, reason }. sample: { temp (°C or null), apps: names running (lower case, no .exe) }
// → { act: 'pause' | 'resume' | 'keep', reason, forced }
function decide(cfg, state, sample, now = Date.now()) {
  const hit = (sample.apps || []).find((a) => cfg.apps.includes(a));
  const hot = Number.isFinite(sample.temp) && sample.temp >= cfg.maxTemp;
  const cool = !Number.isFinite(sample.temp) || sample.temp <= cfg.resumeTemp;
  if (!state.paused) {
    if (hot) return { act: 'pause', reason: `the graphics card is at ${sample.temp} °C (limit ${cfg.maxTemp} °C)` };
    if (hit) return { act: 'pause', reason: `${hit}.exe is running` };
    return { act: 'keep' };
  }
  const minutes = (now - state.since) / 60000;
  if (minutes >= cfg.maxPauseMin) return { act: 'resume', reason: `it had waited ${cfg.maxPauseMin} minutes`, forced: true };
  if (cool && !hit) return { act: 'resume', reason: hit ? '' : Number.isFinite(sample.temp) ? `the card cooled to ${sample.temp} °C` : 'the program closed' };
  return { act: 'keep' };
}

// ---- freezing and thawing a process tree (Windows) ----
const PS_HEAD = `$ErrorActionPreference='Stop'
Add-Type -Namespace LS -Name N -MemberDefinition '[DllImport("ntdll.dll")] public static extern int NtSuspendProcess(IntPtr h); [DllImport("ntdll.dll")] public static extern int NtResumeProcess(IntPtr h);'
function Tree($p){ $p; Get-CimInstance Win32_Process -Filter "ParentProcessId=$p" | ForEach-Object { Tree $_.ProcessId } }`;
const script = (action, pid) => {
  if (!Number.isInteger(+pid) || +pid <= 4) throw new Error('Not a process id.');
  const fn = action === 'resume' ? 'NtResumeProcess' : 'NtSuspendProcess';
  return `${PS_HEAD}
$ids = @(Tree ${+pid}); if ('${action}' -eq 'suspend') { [array]::Reverse($ids) }
foreach ($i in $ids) { try { $h = (Get-Process -Id $i).Handle; [void][LS.N]::${fn}($h) } catch {} }
Write-Output ('ok ' + $ids.Count)`;
};
function control(action, pid, run = execFile) {
  return new Promise((resolve, reject) => {
    let s; try { s = script(action, pid); } catch (e) { return reject(e); }
    run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', s], { timeout: 20000, windowsHide: true }, (err, out) => (err ? reject(new Error('Could not ' + action + ' the job: ' + String(err.message || err).slice(0, 160))) : resolve(String(out).trim())));
  });
}
// ---- what to look at ----
function temp(run = execFile) {
  return new Promise((resolve) => run('nvidia-smi', ['--query-gpu=temperature.gpu', '--format=csv,noheader,nounits'], { timeout: 4000, windowsHide: true }, (err, out) => { const n = !err && parseInt(String(out).trim().split(/\r?\n/)[0], 10); resolve(Number.isFinite(n) ? n : null); }));
}
function running(run = execFile) {
  return new Promise((resolve) => run('tasklist', ['/FO', 'CSV', '/NH'], { timeout: 8000, windowsHide: true, maxBuffer: 4e6 }, (err, out) => resolve(err ? [] : [...new Set(String(out).split(/\r?\n/).map((l) => (l.match(/^"([^"]+)"/) || [])[1]).filter(Boolean).map((n) => n.toLowerCase().replace(/\.exe$/, '')))])));
}
function controlSync(action, pid) { try { return require('child_process').execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script(action, pid)], { timeout: 15000, windowsHide: true }).toString().trim(); } catch { return ''; } }
module.exports = { clean, decide, control, controlSync, script, temp, running, DEFAULTS };
