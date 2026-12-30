// A record of everything a model did through tools: shell commands, file changes, connector calls.
// One JSON line per call in audit.jsonl; the newest are shown on the Audit screen and on the phone.
const fs = require('fs');
const store = require('./store');

const FILE = () => store.p('audit.jsonl');
const KEEP = 4000;          // entries kept
const ARGS_MAX = 1500, RESULT_MAX = 400;

// Things worth a second look. Not a verdict: a flag only means "look at this one".
const RISKY = [
  [/\b(Remove-Item|rm|del|erase|rmdir|rd)\b[^;|\n]*(-Recurse|-r\b|\/s\b|-Force|\*)/i, 'deletes files'],
  [/\b(Remove-Item|rmdir|rd|del|erase)\b/i, 'deletes files'],
  [/\bFormat-Volume\b|\bformat\s+[a-z]:/i, 'formats a disk'],
  [/\b(Stop-Process|taskkill|Stop-Service|kill)\b/i, 'stops programs'],
  [/\bStart-Process\b|\bInvoke-Item\b|\bstart\s+"?[a-z]:/i, 'starts a program'],
  [/\b(Set-ItemProperty|New-ItemProperty|Remove-ItemProperty|reg(\.exe)?\s+(add|delete|import))\b|HKLM:|HKCU:/i, 'changes the registry'],
  [/\b(schtasks|Register-ScheduledTask|New-Service|sc(\.exe)?\s+(create|config|delete))\b/i, 'changes scheduled tasks or services'],
  [/\b(netsh|New-NetFirewallRule|Set-NetFirewallRule|Add-MpPreference|Set-MpPreference|Set-ExecutionPolicy)\b/i, 'changes security settings'],
  [/\b(Invoke-Expression|iex)\b|-EncodedCommand|\s-enc\s|FromBase64String/i, 'runs hidden or built-up code'],
  [/\b(curl|wget|Invoke-WebRequest|iwr|Invoke-RestMethod|irm)\b[^|;\n]*\|\s*(iex|sh|bash|powershell)/i, 'runs code downloaded from the web'],
  [/\b(pip|pip3|npm|yarn|pnpm|winget|choco|scoop)\s+(install|i|add|uninstall)\b/i, 'installs or removes software'],
  [/\bgit\s+(push|reset\s+--hard|clean\s+-f|checkout\s+--)\b/i, 'changes git history or pushes'],
  [/\b(Move-Item|Rename-Item|mv|move|ren)\b/i, 'moves or renames files'],
  [/\.ssh\b|\.aws\b|\.env\b|id_rsa|credentials|\bpasswords?\b|api[_-]?key|secret|\btoken\b/i, 'touches keys or passwords'],
  [/\b(Send-MailMessage|smtp)\b/i, 'sends email'],
];

function flagOf(e) {
  const why = new Set();
  if (/^(run_command|start_program|run_gpu_job|start_gpu_job)$/.test(e.tool)) {
    const cmd = String(e.args?.command || '');
    for (const [re, label] of RISKY) if (re.test(cmd)) why.add(label);
    if (require('./secrets').command(e.args)) why.add('touches keys or passwords');
    if (e.project && cmd) {
      // an absolute path on a drive that is not the project folder
      const proj = String(e.project).toLowerCase().replace(/\//g, '\\');
      for (const m of cmd.matchAll(/[A-Za-z]:\\[^\s"'`;|<>)]*/g)) {
        const p = m[0].toLowerCase();
        if (!p.startsWith(proj) && !/^[a-z]:\\windows\\system32/.test(p)) { why.add('reaches outside the project folder'); break; }
      }
    }
  }
  if (/^(write_file|write_document|edit_file)$/.test(e.tool)) {
    const p = String(e.args?.path || '');
    if (/^[a-z]:|^\\\\|(^|[\\/])\.\.([\\/]|$)/i.test(p)) why.add('writes outside the project folder');
    if (/\.(exe|dll|bat|cmd|ps1|vbs|js|msi|reg)$/i.test(p)) why.add('writes a program or script');
  }
  if (e.decision === 'deny') why.add('you said no');
  return [...why].join(', ');
}

const clipText = (s, n) => { s = typeof s === 'string' ? s : JSON.stringify(s ?? ''); return s.length > n ? s.slice(0, n) + '…' : s; };

let count = -1;
function record(e) {
  try {
    const argsJson = JSON.stringify(e.args || {});
    const row = {
      t: Date.now(), chatId: e.chatId || '', chat: clipText(e.chatTitle || '', 60), model: e.model || '', unattended: !!e.unattended,
      connector: e.connector || '', tool: e.tool || '', risk: e.risk || '', decision: e.decision || 'allow', status: e.status || 'done',
      args: argsJson.length > ARGS_MAX ? { _clipped: argsJson.slice(0, ARGS_MAX) + '…' } : (e.args || {}),
      result: clipText(e.result || '', RESULT_MAX),
    };
    if (e.undo) row.undo = e.undo;
    const flag = flagOf({ ...row, args: e.args || {}, project: e.project });
    if (flag) row.flag = flag;
    fs.appendFileSync(FILE(), JSON.stringify(row) + '\n');
    if (count < 0) { try { count = fs.readFileSync(FILE(), 'utf8').split('\n').filter(Boolean).length; } catch { count = 1; } } else count++;
    if (count > KEEP + 500) trim();
    return row;
  } catch { return null; }
}

function readAll() {
  try { return fs.readFileSync(FILE(), 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; }
}
function trim() {
  const all = readAll().slice(-KEEP);
  fs.writeFileSync(FILE(), all.map((r) => JSON.stringify(r)).join('\n') + '\n');
  count = all.length;
}

// newest first. filter: 'all' | 'flagged' | 'shell' | 'files' | 'denied'
function list({ limit = 200, filter = 'all', q = '', since = 0 } = {}) {
  let rows = readAll().reverse();
  if (since) rows = rows.filter((r) => r.t > since);
  if (filter === 'flagged') rows = rows.filter((r) => r.flag);
  else if (filter === 'shell') rows = rows.filter((r) => /^(run_command|start_program|program_output|run_gpu_job|start_gpu_job)$/.test(r.tool));
  else if (filter === 'files') rows = rows.filter((r) => /^(write_file|write_document|edit_file|read_file|list_dir|search_text)$/.test(r.tool));
  else if (filter === 'denied') rows = rows.filter((r) => r.decision === 'deny');
  const needle = String(q || '').toLowerCase();
  if (needle) rows = rows.filter((r) => JSON.stringify([r.chat, r.tool, r.connector, r.args, r.result, r.flag]).toLowerCase().includes(needle));
  return rows.slice(0, Math.max(1, Math.min(1000, limit)));
}
function stats(sinceMs = 24 * 3600 * 1000) {
  const rows = readAll().filter((r) => r.t > Date.now() - sinceMs);
  return { total: rows.length, flagged: rows.filter((r) => r.flag).length, denied: rows.filter((r) => r.decision === 'deny').length };
}
function clear() { try { fs.writeFileSync(FILE(), ''); } catch {} count = 0; }

module.exports = { record, list, stats, clear, flagOf };
