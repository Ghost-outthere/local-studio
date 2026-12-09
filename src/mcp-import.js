// Turns whatever people paste from a README into connector configs:
//  - Claude Desktop / Cursor / VS Code JSON  ({"mcpServers": {...}} or one server object)
//  - `claude mcp add ...` lines
//  - plain commands (npx/uvx/python/docker/node …), optionally with leading KEY=value env vars
//  - a bare https:// URL (remote server)
const tokenize = (s) => [...String(s).matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);

function guessName(command, args = [], url) {
  if (url) { try { const h = new URL(url).hostname.replace(/^(www|mcp|api)\./, ''); return h.split('.')[0] || 'Remote server'; } catch { return 'Remote server'; } }
  let a = args.filter((x) => x != null).map(String);
  if (/^(python[\d.]*|py)$/i.test(command || '') && a[0] === '-m') a = a.slice(1);
  const pick = a.find((x) => !x.startsWith('-') && !['run', 'x', 'dlx', 'exec'].includes(x)) || command || 'connector';
  const scope = (String(pick).match(/^@([^/]+)\//) || [])[1];
  let n = String(pick).split(/[\/]/).pop().replace(/@latest$|@[\d.]+$/, '').replace(/\.(py|js|mjs)$/, '');
  if (/^(mcp|server|mcp[-_]server)$/i.test(n) && scope) n = scope;
  n = n.replace(/^mcp[-_]server[-_]/i, '').replace(/^(server|mcp)[-_]/i, '').replace(/[-_]mcp$/i, '').replace(/[-_]mcp[-_]server$/i, '');
  return (n || command || 'connector').replace(/[-_]+/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}

function fromObject(name, o) {
  if (!o || typeof o !== 'object') throw new Error(`"${name}" is not a server definition.`);
  const url = o.url || o.serverUrl || o.httpUrl;
  if (url) return { name, type: 'http', url, headers: o.headers || {} };
  if (!o.command) throw new Error(`"${name}" has no "command" or "url".`);
  let command = String(o.command), args = Array.isArray(o.args) ? o.args.map(String) : [];
  if (!args.length && /\s/.test(command.trim())) { const t = tokenize(command); command = t[0]; args = t.slice(1); }
  return { name, type: 'stdio', command, args, env: Object.fromEntries(Object.entries(o.env || {}).map(([k, v]) => [k, String(v)])) };
}

function fromJson(text) {
  let j;
  try { j = JSON.parse(text); } catch {
    try { j = JSON.parse('{' + text.trim().replace(/,$/, '') + '}'); } catch { return null; } // a bare  "name": {...}  snippet
  }
  if (!j || typeof j !== 'object') return null;
  const map = j.mcpServers || j.servers || j.mcp_servers || j.context_servers || (j.mcp && j.mcp.servers);
  if (map && typeof map === 'object') return Object.entries(map).map(([n, o]) => fromObject(n, o));
  if (j.command || j.url || j.serverUrl) return [fromObject(j.name || guessName(j.command, j.args, j.url), j)];
  const entries = Object.entries(j);
  if (entries.length && entries.every(([, o]) => o && typeof o === 'object' && (o.command || o.url || o.serverUrl))) return entries.map(([n, o]) => fromObject(n, o));
  return null;
}

function fromClaudeAdd(tokens) {
  // claude mcp add [--transport http|sse|stdio] [-e K=V]... [-H "K: V"]... [--scope x] <name> (<url> | -- <cmd> [args])
  let i = 3, transport = 'stdio'; const env = {}, headers = {}; const pos = [];
  while (i < tokens.length) {
    const t = tokens[i];
    if (t === '--') { i++; break; }
    if (t === '--transport' || t === '-t') transport = tokens[++i] || transport;
    else if (t === '--env' || t === '-e') { const kv = tokens[++i] || ''; const k = kv.indexOf('='); if (k > 0) env[kv.slice(0, k)] = kv.slice(k + 1); }
    else if (t === '--header' || t === '-H') { const kv = tokens[++i] || ''; const k = kv.indexOf(':'); if (k > 0) headers[kv.slice(0, k).trim()] = kv.slice(k + 1).trim(); }
    else if (t === '--scope' || t === '-s') i++;
    else if (t.startsWith('-')) { /* unknown flag */ }
    else pos.push(t);
    i++;
  }
  const rest = tokens.slice(i);
  const name = pos[0];
  if (transport !== 'stdio' || (pos[1] && /^https?:\/\//i.test(pos[1]))) {
    const url = pos[1] || rest[0];
    if (!url) throw new Error('That `claude mcp add` line has no URL.');
    return [{ name: name || guessName(null, [], url), type: 'http', url, headers }];
  }
  const cmdTokens = rest.length ? rest : pos.slice(1);
  if (!cmdTokens.length) throw new Error('That `claude mcp add` line has no command after the name.');
  return [{ name: name || guessName(cmdTokens[0], cmdTokens.slice(1)), type: 'stdio', command: cmdTokens[0], args: cmdTokens.slice(1), env }];
}

function parse(input) {
  let text = String(input || '').trim().replace(/^```[a-z]*\s*\n?/i, '').replace(/\n?```\s*$/i, '').trim();
  if (!text) throw new Error('Paste a command, a URL, or a config first.');
  if (/^[{"]/.test(text)) {
    const r = fromJson(text);
    if (!r || !r.length) throw new Error('That JSON has no MCP server in it (looking for "mcpServers", or an object with "command" or "url").');
    return r;
  }
  text = text.replace(/\\\r?\n/g, ' ').replace(/\^\r?\n/g, ' ').replace(/\r?\n/g, ' ').replace(/^[$>]\s+/, '').trim(); // line continuations, prompt marks
  if (/^https?:\/\/\S+$/i.test(text)) return [{ name: guessName(null, [], text), type: 'http', url: text, headers: {} }];
  let tokens = tokenize(text);
  const env = {};
  while (tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0])) { const t = tokens.shift(); const k = t.indexOf('='); env[t.slice(0, k)] = t.slice(k + 1); }
  if (tokens[0] === 'claude' && tokens[1] === 'mcp' && tokens[2] === 'add') return fromClaudeAdd(tokens);
  if (!tokens.length) throw new Error('Could not find a command to run.');
  return [{ name: guessName(tokens[0], tokens.slice(1)), type: 'stdio', command: tokens[0], args: tokens.slice(1), env }];
}

module.exports = { parse, guessName, tokenize };
