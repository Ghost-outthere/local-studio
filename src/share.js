// How much of the graphics card Colibri got.
// It takes what is free when it loads, and keeps to that until it is loaded again. If another program had the card at that
// moment, every answer takes four to twenty times as long, also when that program has long been closed. So its share is looked
// up after each start and compared with the most it ever got with the same model, or, as long as that is not known, with
// what the engine plans to take (hope).
'use strict';
const path = require('path');
const { execFile } = require('child_process');

// Windows counts for every program what it has on each card. LS_DIR is the folder with the engine's programs.
// Answers “the engine’s MB | the MB of the largest other program on that card | the engine’s MB in ordinary memory that the card
// can reach | the name of the other program”
const PS = [
  "$p=@{}; Get-Process | ForEach-Object { $p[$_.Id]=$_ }",
  "$r=@(Get-CimInstance Win32_PerfRawData_GPUPerformanceCounters_GPUProcessMemory | ForEach-Object { if ($_.Name -match '^pid_(\\d+)_(luid_.+)$') { $q=$p[[int]$Matches[1]]; if ($q) { [pscustomobject]@{ own=[bool]($q.Path -and $q.Path.StartsWith($env:LS_DIR,'OrdinalIgnoreCase')); name=$q.ProcessName; card=$Matches[2]; mb=$_.DedicatedUsage/1MB; ram=$_.SharedUsage/1MB } } } })",
  "$m=$r | Where-Object { $_.own } | Sort-Object mb -Descending | Select-Object -First 1",
  "$o=$r | Where-Object { $m -and -not $_.own -and $_.card -eq $m.card } | Sort-Object mb -Descending | Select-Object -First 1",
  "'{0:0}|{1:0}|{2:0}|{3}' -f [double]$m.mb,[double]$o.mb,[double]$m.ram,$o.name",
].join('; ');
const read = (out) => { const m = /^(\d+)\|(\d+)\|(\d+)\|(.*?)\s*$/m.exec(String(out || '')); return m && (+m[1] || +m[3]) ? { mb: +m[1], other: +m[2], ram: +m[3], name: m[4] } : null; };
function look(dir) {
  if (process.platform !== 'win32' || !dir) return Promise.resolve(null);
  return new Promise((resolve) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PS], { windowsHide: true, timeout: 45000, env: { ...process.env, LS_DIR: dir + path.sep } }, (e, out) => resolve(e ? null : read(out))));
}

const little = (mb, best) => mb > 0 && best >= 1500 && mb < best * 0.6;
// The same in the middle of a question, for an engine that had enough: what it has now, which can be nothing at all
const lost = (r, best) => r?.mb === 0 || little(r?.mb, best) ? best >= 1500 : false;
// free: MB nobody uses on the card now. Loading again is worth it when most of what is missing fits
const enough = (free, mb, best) => free >= (best - mb) * 0.7;
// another program has most of what is missing: then what the engine got says nothing about what it wants
const pushed = ({ mb, other }, want) => want > 0 && mb < want * 0.9 && enough(other, mb, want);
// It got all it wants, and Windows has only moved a part of it off the card while another program works there. That comes back
// by itself with the next question, so loading again would not help. (In the middle of a question it does not: see lost.) size: the model on disk, in MB. Measured: an engine that
// got enough has three quarters of that in both places together (an older one 43 %), one that got too little 15 % at most
const moved = ({ mb, ram }, size) => size > 1000 && mb + (ram || 0) >= size * 0.4;

// What the engine would take if nobody else used the card, in MB, from its own plan (“coli plan --json”). 0: not known, or the
// model is not one that uses the card. Only for PCs with one card: with more, the plan does not say how it is split
function hope(plan) {
  const d = plan?.tiers?.vram?.devices || [], m = plan?.model || {}; if (d.length !== 1 || d[0].unified_memory) return 0;
  return Math.round(Math.min(d[0].total_bytes - (d[0].reserve_bytes || 0), (m.expert_bytes || 0) + (m.trunk_int8_bytes || 0)) / 2 ** 20) || 0;
}

const gb = (mb) => (mb / 1024).toFixed(1) + ' GB';
const who = (name) => (/^python/i.test(name) ? 'a Python program (such as ComfyUI)' : /llama|ollama/i.test(name) ? 'an Ollama model' : `“${name}”`);
const had = ({ other, name }) => (other > 1000 ? who(name) : 'another program');
const why = ({ mb, other, name }) => `Colibri got only ${gb(mb)} of the graphics card, because ${other > 1000 ? `${who(name)} has ${gb(other)} of it` : 'another program was using it'}. Answers take several times longer than usual. As soon as there is room, it loads again by itself.`;

module.exports = { look, read, little, lost, enough, pushed, moved, hope, who, had, why, PS };
