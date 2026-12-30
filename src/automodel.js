// "Auto" in the model menu: picks a model for each message. A quick one for simple questions, one that can see for
// pictures, the big one for hard questions. What is loaded already is preferred, because loading can take most of a minute;
// what was used since the app was opened comes next, because it loads from memory instead of the disk.
// Nothing is sent anywhere to decide this: it goes by the words, their number, and what is attached.
'use strict';
const { modelCategories } = require('./renderer/categories.js'), { STILLS } = require('./renderer/wish.js');
const NAME = 'auto';

const CODE = /```|\b(code|coding|function|method|class(es)? in|bug|debug|script|program|compile|stack ?trace|exception|syntax|regex|sql|query|python|javascript|typescript|java|c\+\+|c#|rust|golang|php|html|css|react|node(\.js)?|powershell|bash|git|api|json|yaml|docker|unit tests?|refactor)\b/i;
const HARD = /\b(analy[sz]e|analysis|compare|comparison|in detail|detailed|thorough(ly)?|step[- ]by[- ]step|strateg(y|ies)|prove|proof|derive|solve|equation|calculate|design|evaluate|critique|research|investigate|pros and cons|trade-?offs?|explain (why|how)|reason(ing)?|plan (a|an|my|our|the|out)|summari[sz]e|review|think (hard|carefully|it through))\b/i;
const WRITE = /\b(write|draft|rewrite|compose|edit|polish)\b.{0,40}\b(essay|story|stories|article|blog|post|letter|e-?mail|report|speech|poem|lyrics|script|chapter|scene|caption|description|cv|resume|cover)\b/i;
const CHAT = /^\W*(hi|hey|hello|thanks?( you)?|thx|ok(ay)?|great|cool|nice|good (morning|night|evening)|yes|no|sure|bye|perfect|awesome|lol)\b/i;
const BACK = /^\W*(and|but|so|then|now|why|how come|also|or|continue|go on|more|again|try|make|add|change|use|fix|shorten|expand|redo|turn|give me (more|another)|what (about|if|else)|can you (make|add|change|also|explain|fix|do))\b|\b(it|its|this|that|these|those|them|they|above|previous|first|second|third|last|one|ones|shorter|longer|simpler|better|instead|same|other|another|your|you said)\b/i;
const words = (t) => (String(t || '').match(/\S+/g) || []).length;

// The picture or video that the app made in this chat and that the newest message asks about, if any: "what do you see in
// the picture?", "is it too dark?". Models are not sent every picture made, only the one in question. own: nothing came of it yet
// (stopped, or it failed), so it is the photo or clip that was to be worked on.
const NAMED = /\b(pictures?|images?|photos?|drawings?|paintings?|videos?|clips?)\b/i, POINTS = /\b(it|its|this|that|there|they|he|she|these|those|colou?rs?|left|right|background|behind)\b/i;
// several versions made at once are also asked about in these words: “which one is best?”, “is the second sharper?”
const PICKS = /\b(which|ones?|first|second|third|fourth|last|best|worst|better|both|all|two|three|four|[1-4](st|nd|rd|th)?|versions?|options?|compare)\b/i;
function shown(chat) {
  const ms = chat.messages || [], i = ms.findLastIndex((m) => m.role === 'user'), q = ms[i];
  if (!q || q.imageRequest || q.images?.length || q.files?.length) return null;
  const text = String(q.content || ''); if (words(text) > 40) return null;
  const named = NAMED.test(text) || (POINTS.test(text) && !CODE.test(text)), picks = PICKS.test(text) && !CODE.test(text); if (!named && !picks) return null;
  for (let j = i - 1, asked = 0; j >= 0 && asked < 3; j--) {
    const m = ms[j], g = m.gen?.at(-1);
    if (g?.file && !named && m.gen.length < 2) return null;
    if (g?.file) return { file: g.file, files: m.gen.filter((x) => x?.file).map((x) => x.file), kind: g.kind === 'video' ? 'video' : 'image' };
    if (m.source && m.role === 'user') return named ? { file: m.source, files: [m.source], kind: STILLS.test(m.source) ? 'image' : 'video', own: true } : null;
    if (m.images?.length && m.role === 'user') return null; // their own picture is newer, and the model has that one already
    if (m.role === 'user' && !m.imageRequest) asked++;
  }
  return null;
}

// what kind of question this is: see, code, write, hard or quick
function kindOf(chat) {
  const users = (chat.messages || []).filter((m) => m.role === 'user' && !m.imageRequest), q = users.at(-1) || {}, text = String(q.content || ''), n = words(text);
  if (q.images?.length) return 'see';
  const before = users.slice(0, -1), recent = before.slice(-2).some((m) => m.images?.length);
  if (recent && /\b(it|its|this|that|picture|image|photo|screenshot|there|they|he|she|these|those|colou?r|left|right|background|behind)\b/i.test(text) && n <= 40) return 'see'; // still about the picture
  if (shown(chat)) return 'see';
  if (q.files?.length) return CODE.test(text) || q.files.some((f) => /\.(js|ts|tsx|jsx|py|java|c|cpp|cs|go|rs|php|rb|sql|html|css|ps1|sh)$/i.test(f.name || '')) ? 'code' : 'hard';
  const own = CODE.test(text) || (chat.project && n > 3) ? 'code' : WRITE.test(text) ? 'write' : HARD.test(text) || n > 60 ? 'hard' : '';
  if (own) return own;
  // “make it shorter” belongs to what came before it; “thanks” or a question about something new does not need the big model
  if (before.length && n <= 15 && ['code', 'write', 'hard'].includes(chat.autoKind) && !(CHAT.test(text) && n <= 5) && BACK.test(text)) return chat.autoKind;
  return 'quick';
}

const LIKED = [/^qwen2\.5:7b|^qwen3(\.\d)?:(4b|8b)|^qwen3(\.\d)?$/i, /^ministral-3/i, /^gemma4/i, /^granite4/i, /^gemma3(:latest|:4b)?$/i, /^llama3\.[12](:latest|:8b|:3b)?$/i, /^hermes3/i, /^mistral(:7b|:latest)?$/i];
const SEES = [/qwen.*vl/i, /^minicpm-v4\.5/i, /^gemma4/i, /^ministral-3/i, /^minicpm-v/i, /^gemma3(:latest|:4b)?$/i, /^llama3\.2-vision/i];
const rank = (list, name) => { const i = list.findIndex((re) => re.test(name.replace(/:latest$/, '')) || re.test(name)); return i < 0 ? 0 : 20 - 2 * i; };

function choose(chat, { models = [], loaded = [], warm = [], settings = {}, vram = 8, skip = [] } = {}) {
  const all = models.filter((m) => m.chat !== false && !m.embedding && !m.video && (m.provider || (m.caps || []).includes('completion')) && !skip.includes(m.name) && (chat.goal?.state !== 'working' || m.tools)); // a goal is all work with tools
  const by = (n) => n && n !== NAME && (all.find((m) => m.name === n) || all.find((m) => m.name === n + ':latest')) || null;
  const task = settings.taskModels || {}, up = (m) => (m.provider ? !m.offline : loaded.includes(m.name)), known = [...(settings.pinnedModels || []), ...(settings.recentModels || [])];
  const cats = new Map(), cat = (m) => { if (!cats.has(m)) cats.set(m, modelCategories(m)); return cats.get(m); };
  const general = (m) => !m.provider && !m.cloud && m.fit !== 'nofit' && m.fit !== 'heavy' && !cat(m).some((c) => ['medical', 'decide', 'safety', 'embed'].includes(c)), fits = (m) => m.sizeGB <= vram * 0.85;
  // for a quick answer a model that fills the graphics card counts against itself: it loads and answers more slowly
  const best = (pool, liked, quick) => pool.map((m) => ({ m, s: rank(liked, m.name) + (known.includes(m.name) ? (quick ? 3 : 6) : 0) + (m.tools ? 3 : 0) + (up(m) ? 25 : warm.includes(m.name) ? 15 : 0) + Math.min(6, m.sizeGB) / 2 - (quick ? Math.max(0, m.sizeGB - vram * 0.62) * 6 : 0) })).sort((a, b) => b.s - a.s)[0]?.m || null;
  const big = all.filter((m) => m.provider), bigUp = big.find(up);
  const large = () => by(task.hard) || by([settings.defaultModel, ...known].find((n) => by(n)?.provider)) || big.find((m) => m.name.endsWith('::' + settings.colibriModel)) || big[0]
    || by(settings.defaultModel) || best(all.filter((m) => general(m) && m.sizeGB <= vram * 1.3 && cat(m).some((c) => ['chat', 'reason', 'agent'].includes(c))), []);
  const small = () => bigUp || by(task.fast) || best(all.filter((m) => general(m) && fits(m) && m.sizeGB >= 1.5 && cat(m).includes('chat')), LIKED, true);
  const eyes = () => (bigUp?.vision ? bigUp : null) || by(task.vision) || best(all.filter((m) => general(m) && m.vision && fits(m)), SEES) || all.find((m) => m.vision && !m.cloud);
  const kind = chat.goal?.state === 'working' ? 'goal' : kindOf(chat);
  const got = { see: eyes, code: () => by(task.coding) || large(), write: () => by(task.writing) || large(), hard: large, goal: () => by(task.goal) || by(chat.goal.model) || large(), quick: small }[kind]() || large() || small() || all.find((m) => !m.cloud) || all[0];
  if (!got && kind === 'goal') throw new Error('Auto found no model that can use tools, and a goal needs them. Choose a model yourself.');
  if (!got) throw new Error('Auto found no model it can use. Is Ollama running? You can also choose a model yourself.');
  const why = { see: got.vision ? 'it can see the picture' : 'none of your models can see pictures', code: 'a question about code', write: 'a piece of writing', hard: 'a question that needs more thought', goal: 'a goal to work on', quick: 'a quick question' }[kind];
  return { name: got.name, display: got.display || got.name, kind, why: why + (kind !== 'see' && up(got) ? ', and it is loaded already' : '') };
}
// what it would use now, for the Settings page
function preview(o) {
  const ask = (messages) => { try { return choose({ messages }, o).display; } catch { return ''; } }, u = (content, x) => [{ role: 'user', content, ...x }];
  return { quick: ask(u('What is the capital of France?')), see: ask(u('What is this?', { images: ['x'] })), hard: ask(u('Analyse this in detail')), code: ask(u('Debug this function')) };
}
module.exports = { NAME, kindOf, shown, choose, preview };
