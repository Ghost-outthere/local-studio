// Does a message ask for a whole job, with several steps and something there in the end? Then the app offers to work on it as a goal.
// Judged by its words, here in the window: nothing is asked of a model, and nothing happens but a line above the box. For PC and phone.
'use strict';
const Bigjob = (() => {
  const VERBS = ['make', 'build', 'create', 'write', 'code', 'develop', 'program', 'design', 'set up', 'install', 'fix', 'repair', 'debug', 'refactor', 'rewrite', 'clean up', 'tidy up', 'tidy', 'sort', 'organi[sz]e', 'rename', 'move', 'copy', 'convert', 'translate', 'collect', 'gather', 'find', 'search', 'look up', 'research', 'compare', 'read', 'go through', 'check', 'test', 'verify', 'sum up', 'add up', 'summari[sz]e', 'analy[sz]e', 'extract', 'fill in', 'fill out', 'update', 'change', 'replace', 'add', 'merge', 'split', 'download', 'save', 'put', 'list', 'plan', 'prepare', 'draft', 'generate', 'calculate', 'run', 'deploy', 'back up'];
  const DO = `(?:${VERBS.join('|')})`, verb = new RegExp(`(?<![\\w-])${DO}(?![\\w-])`, 'gi'), starts = new RegExp(`^${DO}(?![\\w-])`, 'i');
  const ASKS = /^(?:(?:hi|hey|hello|ok|okay|so|and|please)\b[\s,!.]*)*(?:how|what|which|who|whom|whose|why|when|where|is|are|was|were|does|do|did|should|has|have|explain|tell me|teach me|describe|give me|name|suggest|recommend|what's|whats|i wonder|do you)\b/i; // a question wants an answer, not a job
  const DRAWS = /\b(?:make|create|generate|draw|paint|render|animate|turn)\b[^.\n]{0,40}\b(?:image|picture|photo|illustration|painting|drawing|video|clip|song|music|short)s?\b/i; // that is ComfyUI's
  // [points, what for]. From three points on it is a job
  function signs(text) {
    const out = [], t = String(text || '').slice(0, 1500).trim().replace(/“[^”]*”|"[^"\n]*"/g, '“”').replace(/^((?:please |can you |could you )*(?:translate|improve|correct|proofread|rewrite|rephrase|summari[sz]e|shorten|fix|check)\b[^:\n]{0,60}):[\s\S]*$/i, '$1'); // a text that is only to be worked on does not count
    if (t.length < 20 || /^\//.test(t) || t.includes('```')) return out; const add = (n, why) => out.push([n, why]);
    const lines = t.split('\n').map((l) => l.trim()).filter(Boolean), items = lines.filter((l) => /^(?:\d{1,2}[.)]|[-*•])\s+\S/.test(l)).map((l) => l.replace(/^(?:\d{1,2}[.)]|[-*•])\s+/, '')), jobs = items.filter((l) => starts.test(l)).length;
    if (jobs >= 3 || (jobs === 2 && items.length === 2)) add(3, 'a list of things to do'); else if (ASKS.test(t)) return out;
    if (DRAWS.test(t)) add(-2, 'pictures');
    if (/\b(?:build|make|create|write|code|develop|program|design)\b[^.\n]{0,50}\b(?:app|application|website|web ?site|web ?page|landing page|game|dashboard|web shop|online shop)\b/i.test(t)) add(3, 'something to build'); else if (/\b(?:build|make|create|write|code|develop|program)\b[^.\n]{0,50}\b(?:program|tool|script|extension|plugin|bot|spreadsheet|presentation|report|invoices?|contracts?|database|api)\b/i.test(t)) add(2, 'something to make');
    if (/\b(?:each|every|all)(?: of)?(?: (?:the|my|our|these|those))?(?: \w+){0,2} (?:files?|folders?|photos?|pictures?|videos?|invoices?|receipts?|documents?|pdfs?|pages?|emails?|notes?|letters?|spreadsheets?|tables?|rows?|links?|tests?|products?|customers?|scripts?|recordings?)\b/i.test(t)) add(1, 'many things');
    if (/\b(?:in|from|inside|of|through)\s+(?:the|this|that|my|our|each|every)\s+(?:\w+\s+){0,2}(?:folder|directory|project|repo|repository|codebase)s?\b/i.test(t)) add(1, 'a folder');
    if (/\buntil\b[^.\n]{0,60}\b(?:works?|pass(?:es)?|done|finished|right|correct|ready|clean|no (?:more )?(?:errors?|mistakes?)|fits?)\b/i.test(t)) add(2, 'until it works');
    if (/\b(?:then|after that|afterwards|next|finally|when (?:that|it|you)(?:'s|'re| is| are) (?:done|finished|ready)|at the end|once (?:that|it) is)\b/i.test(t)) add(1, 'one after another');
    if (/\b(?:make sure|test (?:it|that|them|everything|all)|check (?:it|that|them|everything|all|each|every)|verify|double.?check)\b/i.test(t)) add(1, 'with a check');
    if (/\b(?:as|into|in) (?:an? )?(?:excel|word|pdf|csv|spreadsheet|table|document|report)\b|\.(?:xlsx|docx|pdf|csv|html|md|txt|json)\b/i.test(t)) add(1, 'a file in the end');
    const did = new Set((t.match(verb) || []).map((v) => v.toLowerCase())).size; const parts = t.split(/[,;:.!?\n]+\s*|\s+(?:and|then)\s+/).filter((p) => starts.test(p.replace(/^(?:(?:please|can you|could you|and|then|also|finally|next|hi|hey)\s+)+/i, '').trim())).length;
    if (did >= 5 || parts >= 3 && did >= 3) add(2, 'much to do'); else if (did >= 3) add(1, 'several things to do');
    return out;
  }
  const big = (text) => signs(text).reduce((n, [p]) => n + p, 0) >= 3;
  // the line above the box. io: { yes(), no() }
  const line = (io) => h('div', { class: 'joboffer', role: 'status', dataset: { jobOffer: '1' } }, icon('target', 15), h('span', {}, 'This looks like a job with several steps.'), h('button', { class: 'btn sm primary', dataset: { offerYes: '1' }, onclick: io.yes }, 'Work on it as a goal'), h('button', { class: 'btn sm', title: 'Don’t offer it for this message', 'aria-label': 'Don’t offer it for this message', dataset: { offerNo: '1' }, onclick: io.no }, '✕'));
  return { big, signs, line };
})();
if (typeof module !== 'undefined') module.exports = Bigjob;
