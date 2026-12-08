// Tiny MCP server over stdio used by the e2e test: tools "echo" (action) and "lookup" (read-only).
let buf = '';
process.stdin.setEncoding('utf8');
const send = (o) => process.stdout.write(JSON.stringify(o) + '\n');
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (!line) continue;
    const m = JSON.parse(line);
    if (m.method === 'initialize') send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } } });
    else if (m.method === 'tools/list') send({ jsonrpc: '2.0', id: m.id, result: { tools: [
      { name: 'echo', description: 'Echo back the given text. Use this when asked to echo something.', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
      { name: 'lookup', description: 'Look up the secret code word for a topic.', inputSchema: { type: 'object', properties: { topic: { type: 'string' } }, required: ['topic'] }, annotations: { readOnlyHint: true } },
    ] } });
    else if (m.method === 'tools/call') {
      const a = m.params.arguments || {};
      const text = m.params.name === 'echo' ? `ECHO: ${a.text}` : `The secret code word for ${a.topic} is PINEAPPLE-42.`;
      send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text }] } });
    } else if (m.id !== undefined) send({ jsonrpc: '2.0', id: m.id, result: {} });
  }
});
