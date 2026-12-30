// Per-chat limits on shell commands, so a chat can run routine commands without asking every time
// and still not wander. This is a guard rail, not a sandbox: anything it is unsure about falls back to asking you.
//   chat.shell = { mode: 'ask' | 'project' | 'allow', allow: ['python render_wan.py', ...] }
const path = require('path');
const audit = require('./audit');

const SHELL_TOOLS = new Set(['run_command', 'start_program', 'run_gpu_job', 'start_gpu_job']);
const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const inside = (root, p) => { const r = path.resolve(root).toLowerCase(), q = path.resolve(p).toLowerCase(); return q === r || q.startsWith(r + path.sep); };
// ways a command can step out of a folder without naming a drive path
const WANDERS = /(^|[\s"'`(=])\.\.([\\/\s"'`)]|$)|(^|[\s"'`(])~([\\/\s]|$)|\$env:|\$home\b|%[a-z_]+%|\\\\[a-z0-9_.-]+\\|\bSet-Location\b|\bcd\s+[a-z]:|\bpushd\b/i;
const OPERATORS = /[;&|<>`\n\r]|\$\(/;

function check(chat, connectorId, tool, args) {
  const p = chat?.shell || {};
  if (connectorId !== 'shell' || !SHELL_TOOLS.has(tool) || !p.mode || p.mode === 'ask') return { action: 'ask' };
  const command = String(args?.command || '');
  if (!command.trim()) return { action: 'ask' };
  const project = chat.project || '';
  const flag = audit.flagOf({ tool, args, project });

  if (p.mode === 'project') {
    if (!project) return { action: 'ask', reason: 'This chat has no project folder to keep commands inside.' };
    let cwd = args?.cwd ? path.resolve(project, String(args.cwd)) : project;
    if (!inside(project, cwd)) return { action: 'deny', reason: `Commands in this chat may only run inside the project folder (${project}). "${args.cwd}" is outside it.` };
    if (flag || WANDERS.test(command)) return { action: 'ask', reason: flag || 'It may reach outside the project folder.', cwd };
    return { action: 'auto', cwd };
  }
  if (p.mode === 'allow') {
    const text = norm(command).toLowerCase();
    const hit = (p.allow || []).map(norm).filter(Boolean).find((a) => { const x = a.toLowerCase(); return text === x || text.startsWith(x + ' '); });
    if (!hit) return { action: 'ask', reason: 'Not on this chat\'s list of allowed commands.' };
    if (OPERATORS.test(command)) return { action: 'ask', reason: 'It chains or redirects commands, so it needs your OK even though it starts with an allowed one.' };
    if (flag) return { action: 'ask', reason: flag };
    return { action: 'auto' };
  }
  return { action: 'ask' };
}

// clean what comes back from the UI
function clean(v) {
  const mode = ['ask', 'project', 'allow'].includes(v?.mode) ? v.mode : 'ask';
  const allow = [...new Set((Array.isArray(v?.allow) ? v.allow : String(v?.allow || '').split(/\r?\n/)).map(norm).filter(Boolean))].slice(0, 60).map((s) => s.slice(0, 200));
  return { mode, allow };
}

module.exports = { check, clean, SHELL_TOOLS };
