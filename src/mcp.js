// Minimal Model Context Protocol client (stdio + streamable HTTP) for "connectors".
const { spawn } = require('child_process');

const PROTOCOL = '2024-11-05';
const quote = (a) => (/[\s"&|<>^()]/.test(a) ? `"${String(a).replace(/"/g, '\\"')}"` : String(a));

// Antivirus and company proxies that scan HTTPS sign with a certificate only Windows knows about. uv and Node ship their
// own list, so tell them to use the system's too (certificates are still checked). A connector's own env can override.
const SYSTEM_CERTS = { UV_SYSTEM_CERTS: '1', NODE_USE_SYSTEM_CA: '1' };

class McpClient {
  constructor(cfg) {
    this.cfg = cfg;
    this.id = 0;
    this.pending = new Map();
    this.buf = '';
    this.stderr = '';
    this.sessionId = null;
    this.ready = null;
    this.closed = false;
  }

  start() {
    if (!this.ready) this.ready = this._start();
    return this.ready;
  }

  async _start() {
    if (this.cfg.type === 'http') {
      // nothing to spawn
    } else {
      const cmd = [this.cfg.command, ...(this.cfg.args || [])].map(quote).join(' ');
      this.proc = spawn(cmd, { shell: true, windowsHide: true, env: { ...SYSTEM_CERTS, ...process.env, ...(this.cfg.env || {}) }, stdio: ['pipe', 'pipe', 'pipe'] });
      this.proc.stdout.setEncoding('utf8');
      this.proc.stdout.on('data', (d) => this._onData(d));
      this.proc.stderr.setEncoding('utf8');
      this.proc.stderr.on('data', (d) => { this.stderr = (this.stderr + d).slice(-4000); });
      this.proc.on('exit', (code) => {
        this.closed = true;
        for (const [, p] of this.pending) p.reject(new Error(`Connector process exited (${code}). ${this.stderr.trim().split('\n').slice(-3).join(' ')}`));
        this.pending.clear();
      });
      this.proc.on('error', (e) => {
        this.closed = true;
        for (const [, p] of this.pending) p.reject(e);
        this.pending.clear();
      });
    }
    await this.request('initialize', { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: 'local-studio', version: '1.0.0' } }, 60000);
    await this.notify('notifications/initialized', {});
  }

  _onData(d) {
    this.buf += d;
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (!line || line[0] !== '{') continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      this._onMessage(msg);
    }
  }

  _onMessage(msg) {
    if (msg.id !== undefined && (msg.result !== undefined || msg.error)) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else p.resolve(msg.result);
    } else if (msg.method && msg.id !== undefined) {
      // Server -> client request we don't support (roots, sampling, ...)
      this._send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not supported' } });
    }
  }

  _send(obj) {
    if (this.cfg.type === 'http') return this._httpSend(obj);
    this.proc.stdin.write(JSON.stringify(obj) + '\n');
  }

  async _httpSend(obj, expectId) {
    const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(this.cfg.headers || {}) };
    if (this.sessionId) headers['mcp-session-id'] = this.sessionId;
    // a service you signed in to under Connectors gets its token; a header typed by hand wins
    if (!Object.keys(headers).some((k) => k.toLowerCase() === 'authorization')) { const t = await require('./mcp-oauth').getToken(this.cfg.url); if (t) headers.authorization = 'Bearer ' + t; }
    // Electron's fetch trusts the certificates Windows does (antivirus and company proxies that scan HTTPS)
    const r = await (require('electron').net?.fetch || fetch)(this.cfg.url, { method: 'POST', headers, body: JSON.stringify(obj) });
    const sid = r.headers.get('mcp-session-id');
    if (sid) this.sessionId = sid;
    if (r.status === 401 && /bearer|oauth|resource_metadata/i.test(r.headers.get('www-authenticate') || '')) throw new Error('This service needs you to sign in. Press “Sign in” on it under Connectors.');
    if (!r.ok && r.status !== 202) throw new Error(`HTTP ${r.status}: ${(await r.text()).slice(0, 300)}`);
    if (expectId === undefined) { try { await r.text(); } catch {} return null; }
    const ct = r.headers.get('content-type') || '';
    const text = await r.text();
    const msgs = [];
    if (ct.includes('text/event-stream')) {
      for (const block of text.split(/\r?\n\r?\n/)) {
        const data = block.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('');
        if (data) { try { msgs.push(JSON.parse(data)); } catch {} }
      }
    } else if (text.trim()) {
      try { const x = JSON.parse(text); Array.isArray(x) ? msgs.push(...x) : msgs.push(x); } catch {}
    }
    return msgs.find((m) => m.id === expectId) || null;
  }

  request(method, params, timeout = 120000) {
    const id = ++this.id;
    if (this.cfg.type === 'http') {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timed out: ${method}`)), timeout);
        this._httpSend({ jsonrpc: '2.0', id, method, params }, id).then((m) => {
          clearTimeout(timer);
          if (!m) return reject(new Error('No response from server'));
          if (m.error) return reject(new Error(m.error.message || JSON.stringify(m.error)));
          resolve(m.result);
        }, (e) => { clearTimeout(timer); reject(e); });
      });
    }
    return new Promise((resolve, reject) => {
      if (this.closed) return reject(new Error('Connector is not running'));
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`Timed out: ${method}${this.stderr ? ' — ' + this.stderr.trim().split('\n').slice(-2).join(' ') : ''}`)); }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      try { this._send({ jsonrpc: '2.0', id, method, params }); } catch (e) { clearTimeout(timer); this.pending.delete(id); reject(e); }
    });
  }

  async notify(method, params) {
    if (this.cfg.type === 'http') return this._httpSend({ jsonrpc: '2.0', method, params });
    this._send({ jsonrpc: '2.0', method, params });
  }

  async listTools() {
    await this.start();
    const out = [];
    let cursor;
    do {
      const r = await this.request('tools/list', cursor ? { cursor } : {}, 30000);
      out.push(...(r.tools || []));
      cursor = r.nextCursor;
    } while (cursor);
    return out;
  }

  async callTool(name, args) {
    await this.start();
    const r = await this.request('tools/call', { name, arguments: args || {} }, 180000);
    const parts = (r.content || []).map((c) => {
      if (c.type === 'text') return c.text;
      if (c.type === 'image') return '[image omitted]';
      if (c.type === 'resource') return c.resource?.text || JSON.stringify(c.resource);
      return JSON.stringify(c);
    });
    if (!parts.length && r.structuredContent) parts.push(JSON.stringify(r.structuredContent));
    return { text: parts.join('\n'), isError: !!r.isError };
  }

  close() {
    this.closed = true;
    try { if (this.proc && !this.proc.killed) { if (process.platform === 'win32') spawn('taskkill', ['/pid', String(this.proc.pid), '/T', '/F'], { windowsHide: true }); else this.proc.kill(); } } catch {}
  }
}

// Manager: lazily starts clients, caches tool lists, reports status.
const clients = new Map(); // id -> {client, sig, tools, error}
const sigOf = (c) => JSON.stringify([c.type, c.command, c.args, c.env, c.url, c.headers]);

async function tools(cfg) {
  let e = clients.get(cfg.id);
  if (e && e.sig !== sigOf(cfg)) { e.client.close(); clients.delete(cfg.id); e = null; }
  if (!e) { e = { client: new McpClient(cfg), sig: sigOf(cfg), tools: null, error: null }; clients.set(cfg.id, e); }
  if (e.tools) return e.tools;
  try {
    e.tools = await e.client.listTools();
    e.error = null;
    return e.tools;
  } catch (err) {
    e.error = err.message;
    e.client.close();
    clients.delete(cfg.id);
    clients.set(cfg.id, { client: e.client, sig: e.sig, tools: null, error: err.message, dead: true });
    // allow retry next time
    setTimeout(() => { const cur = clients.get(cfg.id); if (cur && cur.dead) clients.delete(cfg.id); }, 15000);
    throw err;
  }
}
async function call(cfg, name, args) {
  let e = clients.get(cfg.id);
  if (!e || e.dead) { await tools(cfg); e = clients.get(cfg.id); }
  return e.client.callTool(name, args);
}
function status(id) {
  const e = clients.get(id);
  if (!e) return { state: 'idle' };
  if (e.error) return { state: 'error', error: e.error };
  if (e.tools) return { state: 'connected', tools: e.tools.length };
  return { state: 'connecting' };
}
function drop(id) { const e = clients.get(id); if (e) { e.client.close(); clients.delete(id); } }
function closeAll() { for (const [, e] of clients) e.client.close(); clients.clear(); }

// tools of a connector that has already been started; nothing is started to find out
const known = (id) => clients.get(id)?.tools || [];
module.exports = { known, McpClient, tools, call, status, drop, closeAll };
