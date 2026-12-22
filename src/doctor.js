// Chat doctor: finds why a chat keeps failing, says so in plain words, and repairs what can be repaired.
// Repairs only change what is sent to the model (stray NUL bytes, huge tool results, unreadable pictures, error lines); your own words stay.
const NUL = /\u0000/;
const SHORT = 6000;
const readable = (b64) => /^(iVBORw0KGgo|\/9j\/)/.test(String(b64 || ''));
const strings = (m) => [m.content, m.thinking].filter((s) => typeof s === 'string');
const toolChars = (chat) => chat.messages.filter((m) => m.role === 'tool').reduce((n, m) => n + String(m.content || '').length, 0);

const HINTS = [
  [/NUL bytes/i, 'nul', 'A character the model cannot accept', 'Something the model read (often a picture or another non-text file) put an invisible character in the chat. Fixing it removes that character.'],
  [/context|too long|exceeds|num_ctx|maximum.*tokens|prompt.*too/i, 'long', 'The conversation is too long for this model', 'Shortening the big tool results usually frees enough room. If it still fails, branch into a new chat or pick a model with a larger context.'],
  [/does not support (tools|thinking)|tools? .*not supported/i, '', 'This model can’t use tools', 'Pick another model, or switch the connectors off for this chat.'],
  [/image|vision|multimodal/i, 'pics', 'The model had trouble with a picture', 'Removing pictures it can’t read may help. A model without a “vision” mark can’t look at pictures at all.'],
  [/ECONNREFUSED|fetch failed|connect|not running|unreachable/i, '', 'The model server did not answer', 'Check that Ollama or Colibri is running on the PC, then send again.'],
  [/not found|no such model|pull/i, '', 'That model is not installed', 'Pick a model that is listed under Models.'],
];

function diagnose(chat) {
  const msgs = chat.messages || [], issues = [];
  let nul = 0;
  for (const m of msgs) if (strings(m).some((s) => NUL.test(s)) || (m.role === 'assistant' && JSON.stringify(m.tool_calls || '').includes('\\u0000'))) nul++;
  if (nul) issues.push({ id: 'nul', title: 'A character the model cannot accept', detail: `${nul} message${nul === 1 ? '' : 's'} contain${nul === 1 ? 's' : ''} an invisible NUL character, so the model refuses the whole chat. This usually comes from reading a picture or another non-text file.`, count: nul });
  const big = msgs.filter((m) => m.role === 'tool' && String(m.content || '').length > SHORT);
  const total = toolChars(chat);
  if (big.length && (total > 120000 || big.some((m) => String(m.content).length > 20000))) issues.push({ id: 'big', title: 'Very large tool results', detail: `${big.length} tool result${big.length === 1 ? ' is' : 's are'} long (${Math.round(total / 1000)} KB of tool output in this chat). Long results use up the model’s memory and slow every reply. Shortening keeps the first ${SHORT / 1000} KB of each.`, count: big.length });
  let bad = 0;
  for (const m of msgs) for (const b of m.images || []) if (!readable(b)) bad++;
  if (bad) issues.push({ id: 'pics', title: 'Pictures the model cannot read', detail: `${bad} attached picture${bad === 1 ? ' is' : 's are'} in a format the model can’t open. Only PNG and JPEG work. Removing them keeps your words.`, count: bad });
  let dangling = 0;
  msgs.forEach((m, i) => {
    if (m.role !== 'assistant' || !m.tool_calls?.length) return;
    const have = new Set(); for (let j = i + 1; j < msgs.length && msgs[j].role === 'tool'; j++) have.add(msgs[j].callId);
    dangling += m.tool_calls.filter((t) => !have.has(t.id)).length;
  });
  if (dangling) issues.push({ id: 'dangling', title: 'Tool requests without an answer', detail: `${dangling} tool request${dangling === 1 ? ' was' : 's were'} stopped before it finished. Some models refuse a chat that has them. The fix marks them as interrupted.`, count: dangling });
  const errs = msgs.filter((m) => m.role === 'error').length;
  if (errs >= 2) issues.push({ id: 'errors', title: 'Several error lines in a row', detail: `${errs} error messages are saved in this chat. They are only notes for you, not sent to the model; clearing them tidies the chat.`, count: errs });
  const last = [...msgs].reverse().find((m) => m.role === 'error');
  let hint = null;
  if (last) for (const [re, fix, title, detail] of HINTS) if (re.test(last.content || '')) { hint = { title, detail, fix: fix || '' }; break; }
  if (hint?.fix && !issues.some((i) => i.id === hint.fix) && hint.fix !== 'long') hint.fix = '';
  if (hint?.fix === 'long') hint.fix = issues.some((i) => i.id === 'big') ? 'big' : '';
  return { issues, hint, lastError: last ? String(last.content).slice(0, 300) : '' };
}

function fix(chat, ids) {
  const want = new Set(ids), done = {};
  const msgs = chat.messages;
  if (want.has('nul')) {
    let n = 0;
    for (const m of msgs) {
      for (const k of ['content', 'thinking']) if (typeof m[k] === 'string' && NUL.test(m[k])) { m[k] = m[k].replace(/\u0000/g, ''); n++; }
      if (m.tool_calls && JSON.stringify(m.tool_calls).includes('\\u0000')) { m.tool_calls = JSON.parse(JSON.stringify(m.tool_calls).replace(/\\u0000/g, '')); n++; }
    }
    done.nul = n;
  }
  if (want.has('big')) {
    let n = 0;
    for (const m of msgs) if (m.role === 'tool' && String(m.content || '').length > SHORT) { const c = String(m.content); m.content = c.slice(0, SHORT) + `\n…[shortened by the chat doctor: ${c.length - SHORT} more characters not kept]`; n++; }
    done.big = n;
  }
  if (want.has('pics')) {
    let n = 0;
    for (const m of msgs) if (m.images?.length) { const keep = m.images.filter(readable); n += m.images.length - keep.length; if (keep.length) m.images = keep; else delete m.images; }
    done.pics = n;
  }
  if (want.has('dangling')) {
    let n = 0;
    for (let i = 0; i < msgs.length; i++) {
      const m = msgs[i]; if (m.role !== 'assistant' || !m.tool_calls?.length) continue;
      let j = i + 1; const have = new Set(); while (j < msgs.length && msgs[j].role === 'tool') { have.add(msgs[j].callId); j++; }
      const add = m.tool_calls.filter((t) => !have.has(t.id)).map((t) => ({ id: 'doc' + Math.random().toString(36).slice(2, 10), role: 'tool', callId: t.id, name: t.name, content: 'Interrupted: this request was stopped before it finished.', status: 'error', ts: Date.now() }));
      if (add.length) { msgs.splice(j, 0, ...add); n += add.length; i = j + add.length - 1; }
    }
    done.dangling = n;
  }
  if (want.has('errors')) {
    const before = msgs.length;
    chat.messages = msgs.filter((m) => m.role !== 'error');
    done.errors = before - chat.messages.length;
  }
  return done;
}

module.exports = { diagnose, fix };
