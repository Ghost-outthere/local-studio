// Ready-made plugins you can install with one click. Each bundles skills (from the starter skills list,
// or defined here) and optionally connectors (from the connector directory). Installing writes a normal
// plugin folder, so everything works exactly like a plugin you installed from disk.
const EXTRA_SKILLS = [
  { id: 'research-brief', name: 'research-brief', description: 'Research a question on the web and return a short, sourced brief.',
    body: 'When asked to research something:\n1. Break the question into 2-4 specific searches.\n2. Open the best sources, not just the first result; prefer primary or official ones.\n3. Write a brief: a two-sentence answer, then key findings as bullets, each with its source link.\n4. Say clearly what you could not confirm. Never present a guess as a fact.' },
  { id: 'problem-solver', name: 'problem-solver', description: 'Work through a hard problem step by step, checking each step before moving on.',
    body: 'For hard problems: restate the problem and what is being asked, list what is known, split it into steps, solve one step at a time and check each result, then give the final answer. If a step fails the check, say so and revise. Use the sequential-thinking tool when it is available.' },
];

module.exports = [
  { id: 'developer-toolkit', name: 'Developer toolkit', icon: '🛠️', description: 'Review code, debug errors, write commit messages, regexes and SQL — with a step-by-step thinking tool.',
    skills: ['code-reviewer', 'debug-assistant', 'commit-message', 'regex-helper', 'sql-helper'], connectors: ['sequential-thinking'] },
  { id: 'writing-studio', name: 'Writing studio', icon: '✍️', description: 'Edit your writing, draft emails, summarise long text and translate.',
    skills: ['writing-editor', 'email-drafter', 'summarizer', 'translator'], connectors: [] },
  { id: 'study-buddy', name: 'Study buddy', icon: '🎓', description: 'A patient tutor that explains simply, quizzes you, and remembers what you are learning.',
    skills: ['study-coach', 'explain-simply', 'summarizer'], connectors: ['memory'] },
  { id: 'meeting-assistant', name: 'Meeting assistant', icon: '🗒️', description: 'Turn transcripts into minutes and action items, then draft the follow-up email.',
    skills: ['meeting-notes', 'email-drafter', 'summarizer'], connectors: [] },
  { id: 'web-researcher', name: 'Web researcher', icon: '🔎', description: 'Research questions with a real browser and return short briefs with sources.',
    skills: ['research-brief', 'summarizer'], connectors: ['playwright'] },
  { id: 'deep-thinker', name: 'Deep thinker', icon: '🧠', description: 'Break hard problems into steps and keep long-term notes across chats.',
    skills: ['problem-solver', 'explain-simply'], connectors: ['sequential-thinking', 'memory'] },
];
module.exports.EXTRA_SKILLS = EXTRA_SKILLS;
