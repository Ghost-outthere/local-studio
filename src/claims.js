// What a model says about its own tools. With many of them Colibri told a user that Metricool “only exposes read tools”, while the
// ones that write stood in its list: it had searched old chats for their names, and tried none. The sentence went into the summary of
// the chat, and from then on the model read it before every answer. The app knows which tools there are, so it sets this right.
const { namesConnector } = require('./named');

const T = '‹\\d+›', PART = /(?:[,;]\s+(?:and|but|while|though|although|whereas)|\s+(?:but|while|whereas|although))\s+/i, AND = /‹1›(?:(?:\s*[,/&|]\s*|\s+)(?:(?:and|or|nor)\s+)?(?:the\s+|an?\s+)?‹1›)+/gi; // names of tools are written as how many there are
const NOT = "(?:not|isn['’]t|aren['’]t|wasn['’]t|weren['’]t)", THERE = '(?:available|included|exposed|offered|listed|present|there|enabled|provided|accessible|supported|among|in (?:my|this|the)|part of|one of)';
const MISSING = [ // each says that a tool is not there; “there is no need for it” or “it was not used” does not
  new RegExp(`\\b(?:there(?:['’]s| is| are)|i have|i see|i find|has|have|with|offers?|exposes?|provides?|includes?)\\s+(?:\\w+\\s+)?(?:no|neither)\\b(?!\\s+(?:need|reason|point|problem|issue|errors?|harm|rush|results?|response|reply|output)\\b)[^‹]{0,40}${T}`, 'i'),
  new RegExp(`^\\W*no\\b(?!\\s+(?:need|reason|point|problem|issue|errors?|harm|rush|results?|response|reply|output)\\b)[^‹]{0,40}${T}`, 'i'),
  new RegExp(`\\b(?:do not|don['’]t|does not|doesn['’]t|cannot|can['’]t|can not)\\s+(?:\\w+ly\\s+)?(?:have(?! to\\b)|see(?! why\\b)|find|expose|include|offer|provide|access|list|contain|support)\\b[^‹]{0,60}${T}`, 'i'),
  new RegExp(`${T}[^‹]{0,60}?\\b${NOT}\\s+(?:\\w+\\s+){0,2}?${THERE}\\b`, 'i'),
  new RegExp(`${T}[^‹]{0,40}?\\b(?:is|are|seems?|appears?)\\b[^‹]{0,20}\\b(?:missing|unavailable|absent|disabled|inaccessible)\\b`, 'i'),
  new RegExp(`\\b(?:missing|lacks?|lacking|unavailable|not (?:available|exposed|included|offered))\\s*[:=(–—-]?\\s*(?:(?:the|an?|both|any)\\s+)?${T}`, 'i'),
];
const HAVE = '(?:has|have|exposes?|offers?|provides?|gives?|includes?|contains?|allows?|supports?|comes? with|got|see)', KIND = '(?:tools?|access|functions?|actions?|operations?|calls?|permissions?|capabilit(?:y|ies))', THING = '(?:connector|connection|integration|mcp|server|toolset)';
const READS = [ // that a whole connector can only read
  new RegExp(`\\bonly\\s+(?:\\w+\\s+)?${HAVE}\\b[^.]{0,40}?\\bread(?:ing)?\\b[^.]{0,30}?\\b${KIND}\\b`, 'i'),
  new RegExp(`\\b${HAVE}\\s+(?:me\\s+)?only\\b[^.]{0,30}?\\bread(?:ing)?\\b[^.]{0,30}?\\b${KIND}\\b`, 'i'),
  new RegExp(`\\bonly\\s+(?:the\\s+)?read(?:ing)?\\b(?![- ]only)[^.]{0,30}?\\b${KIND}\\b[^.]{0,20}?\\b(?:exposed|available|offered|included|there|provided)\\b`, 'i'),
  new RegExp(`\\b${THING}\\b[^.]{0,40}?\\b(?:can only (?:be )?read|(?:is|are)(?: \\w+)? read[- ]only)\\b`, 'i'), new RegExp(`\\b(?:only|just) read[- ]only\\b|\\bread[- ]only (?:access|${THING})\\b`, 'i'),
];
// a question, a condition, or words about an earlier mistake are no claim
const IF = /\b(?:if|whether|unless|in case|assuming)\b/i, OPEN = /\?["”')\]]*\s*$|\b(?:wrong|mistaken|incorrect|mistake|not true|(?<!\bas )i said|i thought|i claimed)\b/i;
const STUCK = /\b(?:can['’]?t|cannot|can not|unable|not able|no way|(?:not|isn['’]t) possible|manually|yourself|by hand)\b/i;
const sentences = (line) => line.split(/(?<=[.!?;])\s+/), esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// defs: the tools that go along to the model; byName: what the app knows about them; builtin: the ids of the app's own connectors
function claims(defs, byName, builtin = {}) {
  const all = (defs || []).map((d) => d.function?.name).filter((n) => byName[n]).map((full) => ({ full, own: String(byName[full].tool || full), at: byName[full].connectorId, from: byName[full].connectorName || '', acts: byName[full].risk !== 'read' }));
  const names = new Map(), add = (n, t) => names.set(n.toLowerCase(), [...(names.get(n.toLowerCase()) || []), t]);
  for (const t of all) { add(t.full, t); if (t.own !== t.full && /[_-]|[a-z][A-Z]/.test(t.own)) add(t.own, t); } // “search” is also just a word
  for (const [n, l] of names) if (l.length > 1) names.delete(n); // two connectors have one of this name: which is meant is not clear
  const any = names.size ? new RegExp(`(?<![\\w-])(?:${[...names.keys()].sort((a, b) => b.length - a.length).map(esc).join('|')})(?![\\w-])`, 'gi') : null;
  // a connector with tools of both kinds. A service that does not say which of its tools only read is left alone
  const both = [...new Set(all.map((t) => t.at))].filter((id) => !builtin[id]).map((id) => all.filter((t) => t.at === id)).filter((l) => l.some((t) => t.acts) && l.some((t) => !t.acts)).map((l) => ({ name: l[0].from, tools: l }));
  const ownTools = new RegExp(`\\b(?:available|mcp|connector${both.map((c) => '|' + esc(c.name.split(/\s+/)[0] || 'connector')).join('')})(?:['’]s)?\\s+(?:\\w+\\s+)?tools\\s+(?:here\\s+)?are\\s+(?:\\w+\\s+)?read[- ]only\\b`, 'i'), reads = [...READS, ownTools];
  const known = new Map();

  // what is wrong in one sentence: the tools it says are missing. line: what stands around it, for the name of the connector
  const inSentence = (s, line) => {
    if (OPEN.test(s)) return [];
    const seen = [], plain = s.replace(/[*`"“”]|\b_|_\b/g, (c) => (c === '_' ? c : '')), t = any ? plain.replace(any, (n) => { seen.push(names.get(n.toLowerCase())[0]); return '‹1›'; }).replace(AND, (g) => `‹${g.split('‹').length - 1}›`) : plain;
    // “it has this one, but that one is not included”: each part speaks for itself. “This, that and the third are missing” is one part
    if (IF.test(t.slice(0, t.search(/‹|\bonly\b|\bread[- ]only\b/i)))) return []; // not “it isn’t there, so tell me if …”
    let n = 0; const some = t.split(PART).flatMap((part) => { const from = n; for (const [, k] of part.matchAll(/‹(\d+)›/g)) n += +k; return n > from && MISSING.some((re) => re.test(part)) ? seen.slice(from, n) : []; });
    if (some.length) return some.map((x) => ({ ...x, exact: true }));
    const at = reads.findIndex((re) => re.test(t)); if (at < 0 || (at > 2 && seen.length)) return []; // “getPosts is read-only” may well be so
    return both.filter((c) => seen.some((x) => x.at === c.tools[0].at) || namesConnector(c.name, line)).flatMap((c) => c.tools.filter((x) => x.acts));
  };
  // used: names of tools the model has called for this question. It knows about them, so what it says about them has another reason
  const wrong = (text, used = []) => {
    const src = String(text || ''); if (!all.length || !src) return [];
    if (!known.has(src)) {
      const found = new Map();
      for (const line of src.replace(/```[\s\S]*?(?:```|$)/g, '').split(/\n+/)) for (const s of sentences(line)) for (const t of inSentence(s, line)) if (!found.has(t.full) || t.exact) found.set(t.full, t);
      known.set(src, [...found.values()]);
    }
    const did = new Set(used), at = new Set(all.filter((t) => did.has(t.full) && t.acts).map((t) => t.at));
    return known.get(src).filter((t) => !did.has(t.full) && (t.exact || !at.has(t.at)));
  };
  // a wrong sentence in a summary goes. What it says besides stays: “draft 5512 could not be changed, because the tools are read-only”
  const rest = (x, line) => { if (!/\d{2,}|\b[A-Za-z]:[\\/]/.test(x)) return ''; const [, cut, why] = /^([^]*?),?\s+(?:because|since|due to)\s([^]*)$/i.exec(x) || []; return cut && !/\d{2,}/.test(why) && !inSentence(cut, line).length ? cut + '.' : x; };
  const list = (l) => l.slice(0, 12).map((t) => t.full || t).join(', ');
  return {
    wrong, list,
    // an answer that ends a job: words in its thoughts count too when it then says that it can't
    ending: (m, used) => { const w = wrong(m.content, used); return w.length || !STUCK.test(m.content || '') ? w : wrong(m.thinking, used); },
    step: (m, used) => wrong(`${m.thinking || ''}\n\n${m.content || ''}`, used),
    again: (l) => `(Note from A. I. Studio: these tools are in your list, and you can call them: ${list(l)}. If my request needs one of them, go on with the work instead of answering. Before you change something, look up how it is now, and keep all of it that I did not ask to change. If my request needs none of them, answer again without saying that they are missing.)`,
    // kept with a step: only those that are still there
    told: (l) => { const is = (l || []).filter((n) => all.some((t) => t.full === n)); return is.length ? `(Note from A. I. Studio: you took tools for missing that are in your list. You can call them: ${list(is)}.)` : ''; },
    before: (text) => { const w = wrong(text); return w.length ? `(Note from A. I. Studio: your last answer was wrong about your tools. These are in your list, and you can call them: ${list(w)}.)` : ''; },
    // a summary without such sentences, and with what is so. The same summary always gives the same text, or the chat would be read again
    clean: (text) => {
      const w = wrong(text); if (!w.length) return text;
      // a note from an earlier time is written anew, with the names it had
      const had = []; text = String(text).replace(/\n?\(Note from A\. I\. Studio: these tools are in your list, whatever[^\n]*\)/g, (n) => { had.push(...all.filter((t) => n.includes(t.full))); return ''; });
      for (const t of had) if (!w.some((x) => x.full === t.full)) w.push(t);
      w.sort((a, b) => all.findIndex((t) => t.full === a.full) - all.findIndex((t) => t.full === b.full));
      const out = String(text).split('\n').map((line) => { const s = sentences(line), left = s.map((x) => (inSentence(x, line).length ? rest(x, line) : x)).filter(Boolean); return left.join('\n') === s.join('\n') ? line : left.length && !left[0].startsWith(s[0].slice(0, 12)) ? (/^\s*(?:[-*•]|\d+[.)])\s+/.exec(line)?.[0] || '') + left.join(' ') : left.join(' '); });
      return `${out.filter((l, i) => l.trim() || !text.split('\n')[i].trim()).join('\n')}\n(Note from A. I. Studio: these tools are in your list, whatever is said above, and you can call them: ${list(w)}.)`;
    },
  };
}
module.exports = { claims };
