// Which connectors a chat needs, judged by what the user wrote. Colibri's chats get only these: every tool is read before the
// first word, and one that comes in later makes the whole chat be read again. So one that is needed has to be recognised, and
// not every “file” that is only talked about.

// Named: its whole name, the part in brackets, a long enough first word, or one of its tools exactly (“use current_datetime”).
// Only tool names with an underscore count; “search” is also just a word. whole: the first word alone is not enough.
function namesConnector(name, text, toolNames = [], whole = false) {
  const n = String(name).toLowerCase();
  const base = n.replace(/\(.*?\)/g, '').trim(), extra = (n.match(/\((.*?)\)/) || [])[1], first = base.split(/[^a-z0-9]+/)[0];
  const said = String(text || '').toLowerCase();
  return [base, extra, first.length >= 5 && !whole ? first : '', ...toolNames.filter((t) => /_/.test(t)).map((t) => t.toLowerCase())].filter(Boolean)
    .some((w) => new RegExp(`(?<![a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z0-9])`).test(said));
}

// Meant: the words people use for what a built-in connector does.
const VIDEO_SITE = '(?:youtube\\.com|youtu\\.be|tiktok\\.com|instagram\\.com|facebook\\.com|fb\\.watch|vimeo\\.com|twitch\\.tv|dailymotion\\.com)';
const { MEDIA, REMAKE, CHANGE, uncount } = require('./renderer/wish.js');
const MEANT = {
  time: [/\btime tool\b/i], // the time stands at the top of every chat, so the word alone needs no tool
  web: [
    new RegExp(`(?:https?://|\\bwww\\.)(?!(?:[\\w-]+\\.)*${VIDEO_SITE}|localhost\\b|127\\.)`, 'i'),
    new RegExp(`(?<![\\w@./-])(?!(?:[\\w-]+\\.)*${VIDEO_SITE})[\\w-]+(?:\\.[\\w-]+)*\\.(?:com|org|net|edu|gov|io|info|de|co\\.uk)\\b`, 'i'),
    /\b(?:on|from|via|through|across|search|browse|surf|use|check|ask) the internet\b|\bwikipedia\b|\bfact[- ]?check\b/i,
    /\b(?:look|search|find|check|research|shop|buy|available|compare|reviews?)\b[^.?!\n]{0,40}\bonline\b/i,
    /\bgoogle (?:it|this|that|them|for|what|who|how|when|where|why|whether|if|the)\b|\b(?:ask|on|with|via|search|check|use) google\b(?! (?:drive|docs|sheets|slides|maps|play|home|ads|analytics|chrome|cloud|photos)\b)/i,
    /\blook (?:(?:it|this|that|them|these|those) up|up (?!at\b|to\b|from\b|into\b|and\b|in\b))/i,
    /\b(?:latest|newest) (?:[\w’'-]+ ){0,3}?versions?\b|\b(?:latest|newest|current|recent|breaking|today[’']?s|tonight[’']?s) (?:[\w’'-]+ ){0,3}?(?:news|weather|prices?|scores?|rates?|results|headlines|standings|events)\b/i,
    /\b(?:what[’']?s|what is|how[’']?s|how is|check) the weather\b|\bweather (?:forecast|today|tonight|tomorrow|this week|right now)\b|\bin the news\b|\bnews (?:about|on|from|today)\b/i,
    /\bsearch for\b|\b(?:do|some|more) research\b|\bresearch (?:this|about|on|how|what|whether|which)\b/i,
  ],
  image: [
    /\b(?:draw|sketch) (?:me |us )?(?:an?|some|another|the|my|our|two|three|four)\b(?! (?:[\w-]+ )?(?:conclusions?|parallels?|comparisons?|distinctions?|lines?|blank|attention|cards?|breath|curtains?|diagrams?|flow ?charts?|charts?|tables?|graphs?|maps?)\b)/i,
    /\bpaint (?:me |us )?(?:an?|some|another)\b(?! (?:[\w-]+ )?(?:walls?|rooms?|houses?|fences?|doors?|ceilings?|cars?|tables?|chairs?|cabinets?)\b)/i,
    new RegExp(`\\b(?:make|create|generate|design|produce|render|show|give|send|need|want|like) (?:me |us )?(?:an?|some|another|one|two|three|four|five|\\d+|new|more) (?:(?!of\\b|from\\b|for\\b|about\\b|in\\b|with\\b|on\\b|to\\b|that\\b)[\\w-]+ ){0,4}?${MEDIA}\\b(?! (?:titles?|descriptions?|scripts?|ideas?|captions?|prompts?|names?|tags?|hooks?|outlines?|plans?|concepts?|summar\\w+|editors?|editing|files?|formats?|templates?|essays?|reviews?|calls?|games?|frames?)\\b)`, 'i'),
    ...REMAKE,
  ],
  video: [new RegExp(`${VIDEO_SITE}/\\S`, 'i'), /\b(?:summari[sz]e|transcribe) (?:this|the|that|my|these) (?:[\w-]+ ){0,3}?(?:videos?|clips?|reels?|shorts?|movies?)\b/i],
  social: [
    /\b(?:how|what|which|show|check|look|list|tell|compare|analy[sz]e|see|read|answer)\b[^.?!\n]{0,50}\bmy (?:[\w’'-]+ ){0,2}?(?:youtube|tiktok|instagram|facebook|channels?|followers|subscribers|views|videos?|posts?|reels|shorts|uploads?|comments|likes)\b/i,
    /\b(?:post|upload|publish|share)\b[^.?!\n]{0,60}?\b(?:on|to) (?:my |our )?(?:youtube|tiktok|instagram|facebook)\b/i,
    /\b(?:youtube|tiktok|instagram|facebook) (?:accounts?|stats|statistics|analytics|numbers|followers|subscribers)\b/i,
  ],
  agents: [
    /\bsecond opinion\b/i, /\bdelegate\b/i,
    /\bschedule (?:an?|it|this|that|me|the|to)\b|\bscheduled (?:tasks?|runs?|jobs?)\b|\bremind me\b|\ban? (?:daily|weekly|hourly) (?:tasks?|jobs?|runs?|reminders?)\b/i,
    /\bevery (?:single )?(?:day|morning|noon|afternoon|evening|night|week|weekday|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b[^.?!\n]{0,20}\bat (?:\d|noon|midnight)/i,
    /\b(?:ask|use|let|give it to) (?:another|a different|the other|a second|one of the other) (?:local )?models?\b/i,
    /\b(?:create|save|add|make) (?:me )?(?:(?:this|that|it) as )?an? (?:new )?skill\b/i,
  ],
  shell: [/\b(?:powershell|command (?:line|prompt)|cmd(?:\.exe)?|(?:in|use|open) (?:the |a |my )?terminal)\b/i, /\b(?:run|execute) (?:this|that|the|a|an|my) (?:[\w.-]+ ){0,2}?(?:commands?|scripts?|programs?|batch files?)\b/i],
};
// Files on the disk. “This file” is one the user has attached, if there is one; a folder, a place, or the name of another file is not.
const FOLDER = /\b(?:sub)?folders?\b|\bdirector(?:y|ies)\b/i, FILE = /\bfiles\b|\b(?:an?|the|this|that|my|which|any|each|text) file\b|\bfile\b(?! (?:an?|for|your|suit|charges|taxes)\b)/i;
const PLACE = /\b(?:on|to|from|in|onto) (?:the |my |this |our )?(?:hard )?(?:disk|drive|desktop|downloads)\b|(?<![a-z])[a-z]:[\\/](?![\\/])|\b(?:save|write|put|store|export|copy)\b[^.?!\n]{0,60}\b(?:as|in|into|to) (?:an? |the |my |one )?(?:new )?(?:text |word |markdown |csv |html )?(?:files?|documents?)\b|\bfiles (?:connector|tools?)\b/i;
const FILE_NAME = /(?<![\w@/.-])(?!(?:node|vue|next|nuxt|three|d3|react|express|discord|chart|p5|ember|socket|moment)\.js\b)[\w()-]+\.(?:txt|md|markdown|jsonl?|csv|tsv|log|ini|cfg|conf|toml|ya?ml|xml|html?|css|m?js|tsx?|jsx|py|ps1|bat|cmd|sh|srt|vtt|rtf|pdf|docx?|xlsx?|pptx?|odt|epub|sql|java|cpp|png|jpe?g|gif|webp|mp4|mov|mkv|webm|mp3|wav|flac)\b(?!\()/gi;
const fileNames = (text) => [...new Set((String(text || '').match(FILE_NAME) || []).map((n) => n.toLowerCase()))];
function meansFiles(text, given) {
  if (PLACE.test(text) || (FOLDER.test(text) && !given.some((f) => f.group)) || (FILE.test(text) && !given.length)) return true;
  return (text.match(FILE_NAME) || []).some((n) => !given.some((f) => String(f.name || '').toLowerCase().endsWith(n.toLowerCase())));
}

// c: a connector; messages: what the user wrote, oldest first. One message that needs it is enough: it stays for the follow-ups.
const LONG = 1500; // characters; in a longer message the request stands at the start or the end, and the rest is mostly pasted
function wantsConnector(c, messages, toolNames = []) {
  const builtin = c.kind === 'builtin', given = []; let seen = false; // a picture so far
  return messages.some((m) => {
    if (m.imageRequest) { seen = true; return builtin && c.id === 'image'; } // made with /image: what follows is often about it, but its words ask for nothing else
    given.push(...(m.files || [])); seen ||= !!m.images?.length;
    const text = String(m.content || ''), ask = text.length <= LONG ? text : `${text.slice(0, 500)}\n${text.slice(-500)}`;
    const known = builtin && (c.id === 'time' || c.id === 'files' || (c.id === 'image' && m.images?.length)); // their names are everyday words
    if (namesConnector(known ? `${c.name.replace(/ ?\(.*/, '')} connector` : c.name, text, toolNames, known)) return true;
    if (!builtin) return false;
    return c.id === 'files' ? meansFiles(ask, given) : c.id === 'image' ? [...MEANT.image, ...(seen ? CHANGE : [])].some((r) => r.test(uncount(ask))) : (MEANT[c.id] || []).some((r) => r.test(ask));
  });
}

// Asks what is in a place of the user's own: “which files are in my folder?”, “what is the total in plan.txt in my shared folder?”
const MINE = /\b(?:my|our|the shared) (?:[\w-]+ ){0,2}?(?:folders?|desktop|downloads|documents|disk|drive)\b|(?<![a-z])[a-z]:[\\/](?![\\/])/i;
const asksPlace = (text) => { const t = String(text || ''); return t.length <= LONG && MINE.test(t) && /\?|^\W*(?:please |can you |could you )?(?:list|show|read|open|look|check|find|search|count|compare|summari[sz]e|tell|describe)\b/i.test(t) && !/\bhow (?:do|can|could|would|should|to)\b|\b(?:can|could|should|may|if) (?:i|we)\b|\bis it (?:safe|ok(?:ay)?|fine|possible|bad|good|better)\b|\b(?:why|tips?|ideas?|advice|recommend|organi[sz]e|tidy|clean)\b|\b(?:best|good|better|nice) (?:way|name|place|idea)s?\b/i.test(t); };

// Wants another model to do something, asks which ones there are, or names one of them
const HELPER = [/\b(?:another|(?:a|any|some) (?:different|other)|(?:the|one of the|my) other|a second|bigger|stronger|better|smaller) (?:[\w-]+ )?models?\b/i, /\bsecond opinion\b|\bdelegat\w+|\b(?:helper|sub-?) ?(?:agents?|models?)\b/i, /\b(?:which|what|list|show|how many)\b[^.?!\n]{0,30}\bmodels?\b/i];
function asksHelper(text, names = []) {
  const bare = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]/g, ''), said = bare(text);
  return HELPER.some((r) => r.test(text)) || names.flatMap((n) => [n.split(':')[0].split('/').pop(), n.split('::')[1]]).map(bare).some((n) => n.length > 3 && said.includes(n));
}

module.exports = { namesConnector, wantsConnector, asksPlace, asksHelper, fileNames };
