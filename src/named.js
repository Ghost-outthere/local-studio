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
  browse: [
    /\b(?:go to|open|visit|use|on|from|at) (?:the |this |that |their |my |a )?(?:[\w-]+ ){0,3}?(?:web ?sites?|web ?pages?|sites?|online (?:shop|store))\b/i,
    /\b(?:click|press|tap)\b[^.?!\n]{0,40}\b(?:on|button|link|the)\b/i, /\bfill (?:in|out)\b[^.?!\n]{0,40}\bforms?\b|\badd\b[^.?!\n]{0,40}\bto (?:the |my )?(?:cart|basket)\b/i,
    new RegExp(`(?:https?://|\\bwww\\.)(?!(?:[\\w-]+\\.)*${VIDEO_SITE}|localhost\\b|127\\.)`, 'i'),
  ],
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
  mail: [
    /\b(?:my|new|unread|latest|recent|any|all|the last|today[’']?s|yesterday[’']?s) (?:[\w’'-]+ ){0,3}?(?:e-?mails?|inbox|mailbox|mails)\b|\b(?:inbox|mailbox)\b/i,
    /\b(?:send|reply|respond|answer|draft|forward|check|read|search|find|archive|sort|star)\b[^.?!\n]{0,60}\b(?:e-?mails?|mails?)\b/i, /\be-?mails? (?:from|by|about|with|that|which)\b/i, /\b(?:e-?mail|write|send|reply)\b[^?!\n]{0,60}[\w.+-]+@[\w-]+\.\w/i,
  ],
  calendar: [
    /\b(?:calendars?|agenda)\b/i, /\b(?:my|an?|the|next|any) (?:[\w’'-]+ ){0,3}?appointments?\b|\bmy (?:[\w’'-]+ ){0,2}?(?:meetings?|schedule)\b/i,
    /\b(?:what|anything|something|meetings?|plans?)\b[^.?!\n]{0,20}\b(?:do|have) i (?:have |got )?[^.?!\n]{0,30}\b(?:today|tomorrow|tonight|week|weekend|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i, /\b(?:am i|when am i|will i be) (?:free|busy|available)\b|\bdo i have (?:time|anything|something|an?y? (?:meetings?|appointments?|plans))\b/i,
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
const PLACE = /\b(?:on|to|from|in|onto) (?:the |my |this |our )?(?:hard )?(?:disk|drive|desktop|downloads)\b|(?<![a-z])[a-z]:[\\/](?![\\/])|\b(?:save|write|put|store|export|copy)\b[^.?!\n]{0,60}\b(?:as|in|into|to) (?:an? |the |my |one )?(?:new )?(?:text |word |excel |pdf |markdown |csv |html )?(?:files?|documents?|spreadsheets?)\b|\bfiles (?:connector|tools?)\b|\b(?:make|create|write|give|build|prepare|fill (?:in|out)|update) (?:me |us )?(?:an?|the|this|that|my) (?:[\w-]+ ){0,3}?(?:spreadsheet|excel (?:file|sheet|table|workbook)|word (?:file|document)|pdf(?: (?:file|document|report))?)\b/i;
const FILE_NAME = /(?<![\w@/.-])(?!(?:node|vue|next|nuxt|three|d3|react|express|discord|chart|p5|ember|socket|moment)\.js\b)[\w()-]+\.(?:txt|md|markdown|jsonl?|csv|tsv|log|ini|cfg|conf|toml|ya?ml|xml|html?|css|m?js|tsx?|jsx|py|ps1|bat|cmd|sh|srt|vtt|rtf|pdf|docx?|xlsx?|pptx?|odt|epub|sql|java|cpp|png|jpe?g|gif|webp|mp4|mov|mkv|webm|mp3|wav|flac)\b(?!\()/gi;
const fileNames = (text) => [...new Set((String(text || '').match(FILE_NAME) || []).map((n) => n.toLowerCase()))];
function meansFiles(text, given) {
  if (PLACE.test(text) || (FOLDER.test(text) && !given.some((f) => f.group)) || (FILE.test(text) && !given.length)) return true;
  return (text.match(FILE_NAME) || []).some((n) => !given.some((f) => String(f.name || '').toLowerCase().endsWith(n.toLowerCase())));
}

// A service that schedules posts, such as Metricool: known by its tools, or by its name while it is not connected yet
const plansPosts = (c, toolNames = []) => c.catalogId === 'metricool' || /\b(?:metricool|buffer|hootsuite|publer|postiz)\b/i.test(c.name || '') || toolNames.some((t) => /(?:^|__|_)(?:create|update|add|get)_?(?:scheduled?_?posts?)|(?:^|_)schedule_?posts?(?:$|_)/i.test(t));
// It is meant when a post is to be scheduled, without naming the service. “Schedule a meeting about the video” and “every day at 9 tell me …” are something else
const DAY = '(?:mon|tues|wednes|thurs|fri|satur|sun)day', SITE = '(?:youtube|tiktok|instagram|insta|facebook|linkedin|pinterest|bluesky|twitter)';
const POST = '(?:(?:posts?|videos?|shorts|reels?|clips?|tiktoks?|carousels?|uploads|tweets?)(?!-| (?:calls?|chats?|meetings?|shoots?|shooting|conferences?|interviews?|sessions?|edit\\w*|office|tasks?|jobs?|runs?)\\b)|short(?=\\s*(?:$|[,;:()"”]|(?:on|for|at|to|in|and|that|we|you|i|this|next|tomorrow|tonight|videos?|about|from|by|now|please|with|after|before|as|then)\\b)))\\b';
const WHEN = '(?:tomorrow|tonight|later|next (?:week|month|' + DAY + ')|(?:on|this|for|coming) ' + DAY + '|(?:on|for) the \\d{1,2}(?:st|nd|rd|th)|(?:jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec)[a-z]* \\d{1,2}|at (?:noon|midnight|\\d{1,2}(?::\\d\\d)?)|in (?:\\w+ ){1,2}(?:hours?|days?|weeks?))\\b';
const IT = '(?:it|this|that|them|these|those|both|all of (?:it|them))', re = (s) => new RegExp(s, 'i');
const VERB = '(?<!\\b(?:an?|the|my|our|your|his|her|their|this|that|tight|busy|daily|weekly|on|not|never|don[’\']t|without|posting|release|content)\\s)\\b(?:re)?schedul(?:e|ing)';
const GAP = '(?:(?!(?:meetings?|calls?|appointments?|reminders?|tasks?|jobs?|runs?|interviews?|backups?|shoots?|visits?|lessons?|class(?:es)?|flights?|dates?|events?|time|breaks?|work)\\b)[\\w’\'“"-]+\\s+)';
const PLAN = {
  named: re('\\b' + SITE + '\\b|\\b' + POST),
  thing: re(VERB + '\\s+' + GAP + '{0,6}?["“]?(?:' + POST + '|' + SITE + '\\b)'), // schedule the 1904 baseball short
  itTo: re(VERB + '\\s+' + IT + '\\b[^\\n]{0,60}?\\b(?:to (?:post|publish|upload|go (?:out|live|up)|be (?:posted|published|uploaded))\\b|' + SITE + '\\b)'), it: re(VERB + '\\s+' + IT + '\\b'),
  other: /\b(?:every|daily|weekly|hourly|tasks?|remind\w*|meetings?|calls?|prompts?|summar\w+|reports?|news)\b/i, // then “schedule it” is about a task of the app
  post: re('(?<!\\b(?:i|i[’\']ll|we|we[’\']ll|they|he|she|people|will|not|don[’\']t|never|an?|the|my|our|your|blog)\\s)\\b(?:post|publish|upload|share|release)\\s+(?:' + IT + '\\b|(?:[\\w’\'“"-]+\\s+){1,6}?["“]?' + POST + ')'), when: re('\\b' + WHEN),
  asked: /\b(?:what|which|anything|something|show|check|see|list|look|how many|do i have)\b/i, set: /\b(?:scheduled|queued up|lined up)\b/i,
  calendar: /\b(?:check|show|open|see|add|put|what|look|fill)\b[^\n]{0,60}\b(?:my|our) (?:content|posting|social(?: media)?) (?:calendar|planner|schedule)\b/i,
  move: re('\\b(?:move|push|shift|postpone|delay)\\s+' + GAP + '{0,6}?' + POST + '[^\\n]{0,40}?\\b(?:to|until|till|by) (?:the )?(?:' + DAY + '|tomorrow|next (?:week|month)|\\d{1,2}(?:st|nd|rd|th)\\b|\\d{1,2}(?::\\d\\d)? ?(?:am|pm)\\b|(?:jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec)[a-z]* \\d)'),
  // a question about how such things are done, or something to write
  none: /\bremind (?:me|us)\b|\bhow (?:do|does|can|could|would|should|to)\b(?![^\n]*\b(?:my|this|these|it|them)\b)|\b(?:apps?|tools?|software|ways?|sites?|websites?|services?|scripts?|programs?|code|functions?|bots?|articles?|guides?|essays?|tips|ideas)\s+(?:to|that|which|for|about|on how)\b/i,
};
const TOPIC = re('\\b' + SITE + '\\b|\\b(?:my|our|the|an?|this|these|new|\\d+) (?:[\\w-]+ ){0,3}?(?:shorts|reels?|tiktoks?|posts?|carousels?)\\b|\\b(?:make|create|edit|render|generate|produce)\\b[^.?!\\n]{0,50}\\b(?:videos?|clips?|' + POST + ')|\\b(?:my|our|this|the|an?) (?:[\\w-]+ ){0,3}?short(?=\\s*(?:$|[.,;:!?]|(?:on|for|about|video)\\b))');
const bare = (text) => String(text || '').replace(/(?:https?:\/\/|www\.)\S+/gi, ' ').replace(/\b([ap])\.m\./gi, '$1m');
// about: this chat is about a post, a short or the like, so “schedule it” means that
function asksPlan(text, about = false) {
  return bare(text).split(/[.?!]+(?=\s|$)|\n+/).some((s) => {
    if (PLAN.none.test(s)) return false; const named = PLAN.named.test(s);
    return PLAN.thing.test(s) || PLAN.itTo.test(s) || PLAN.move.test(s) || PLAN.calendar.test(s) || (about && PLAN.it.test(s) && !PLAN.other.test(s))
      || ((named || about) && PLAN.post.test(s) && PLAN.when.test(s)) || (named && PLAN.asked.test(s) && PLAN.set.test(s)) || (about && /\b(?:what|which|show|check|see)\b/i.test(s) && PLAN.set.test(s) && !PLAN.other.test(s));
  });
}

// c: a connector; messages: what the user wrote, oldest first. One message that needs it is enough: it stays for the follow-ups.
const LONG = 1500; // characters; in a longer message the request stands at the start or the end, and the rest is mostly pasted
function wantsConnector(c, messages, toolNames = []) {
  const builtin = c.kind === 'builtin', given = [], plans = !builtin && plansPosts(c, toolNames); let seen = false, about = false; // a picture so far; whether it is about a post
  return messages.some((m) => {
    if (m.imageRequest) { seen = about = true; return builtin && c.id === 'image'; } // made with /image: what follows is often about it, but its words ask for nothing else
    given.push(...(m.files || [])); seen ||= !!m.images?.length;
    const text = String(m.content || ''), ask = text.length <= LONG ? text : `${text.slice(0, 500)}\n${text.slice(-500)}`;
    const known = builtin && (c.id === 'time' || c.id === 'files' || c.id === 'mail' || (c.id === 'image' && m.images?.length)); // their names are everyday words
    if (namesConnector(known ? `${c.name.replace(/ ?\(.*/, '')} connector` : c.name, text, toolNames, known)) return true;
    if (!builtin) { if (!plans) return false; about ||= TOPIC.test(bare(ask)); return asksPlan(ask, about); }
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

module.exports = { namesConnector, wantsConnector, plansPosts, asksPlace, asksHelper, fileNames };
