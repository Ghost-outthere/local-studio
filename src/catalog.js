// Curated directory of ready-to-add connectors. `fields` are the only things the user must supply.
// field.kind: 'folder' (folder picker) | 'secret' | 'text'. build(values) -> connector config.
const DIR = [
  {
    id: 'metricool', name: 'Metricool', icon: '📊', category: 'Social', needs: null, oauth: true,
    description: 'Your Facebook, Instagram and other networks through your Metricool account: stats, and scheduling posts. You sign in on Metricool’s page. What you ask about goes to Metricool.',
    fields: [], build: () => ({ type: 'http', url: 'https://ai.metricool.com/mcp' }),
  },
  {
    id: 'memory', name: 'Memory', icon: '🧠', category: 'Productivity', needs: 'node',
    description: 'Lets the model remember people, projects and facts across chats (a small knowledge graph stored on this PC).',
    fields: [], build: () => ({ type: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-memory'] }),
  },
  {
    id: 'sequential-thinking', name: 'Sequential thinking', icon: '🪜', category: 'Productivity', needs: 'node',
    description: 'A scratchpad that helps models break hard problems into steps and revise them.',
    fields: [], build: () => ({ type: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-sequential-thinking'] }),
  },
  {
    id: 'playwright', name: 'Browser (Playwright)', icon: '🌐', category: 'Web', needs: 'node',
    description: 'Opens a real browser so the model can click, type and read pages. First run downloads a browser.',
    fields: [], build: () => ({ type: 'stdio', command: 'npx', args: ['-y', '@playwright/mcp@latest'] }),
  },
  {
    id: 'git', name: 'Git repository', icon: '🌿', category: 'Developer', needs: 'uv',
    description: 'Read history, diffs and status of a local git repository.',
    fields: [{ key: 'repo', label: 'Repository folder', kind: 'folder', hint: 'The folder that contains the .git directory.' }],
    build: (v) => ({ type: 'stdio', command: 'uvx', args: ['mcp-server-git', '--repository', v.repo] }),
  },
  {
    id: 'github', name: 'GitHub', icon: '🐙', category: 'Developer', needs: 'node',
    description: 'Search code, read issues and pull requests, and browse repositories.',
    fields: [{ key: 'token', label: 'Personal access token', kind: 'secret', hint: 'Create one at github.com/settings/tokens (read-only "repo" scope is enough to start). Stored in plain text on this PC.', link: 'https://github.com/settings/tokens' }],
    build: (v) => ({ type: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'], env: { GITHUB_PERSONAL_ACCESS_TOKEN: v.token } }),
  },
  {
    id: 'brave-search', name: 'Brave Search', icon: '🦁', category: 'Web', needs: 'node',
    description: 'Web and local search through Brave’s search API (free tier available).',
    fields: [{ key: 'key', label: 'Brave API key', kind: 'secret', hint: 'Get a free key at brave.com/search/api. Stored in plain text on this PC.', link: 'https://brave.com/search/api/' }],
    build: (v) => ({ type: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-brave-search'], env: { BRAVE_API_KEY: v.key } }),
  },
  {
    id: 'context7', name: 'Context7 docs', icon: '📚', category: 'Developer', needs: null,
    description: 'Up-to-date documentation and code examples for popular libraries. Remote service — queries leave this PC.',
    fields: [], build: () => ({ type: 'http', url: 'https://mcp.context7.com/mcp' }),
  },
  {
    id: 'deepwiki', name: 'DeepWiki', icon: '📖', category: 'Developer', needs: null,
    description: 'Ask questions about any public GitHub repository’s docs and code. Remote service — queries leave this PC.',
    fields: [], build: () => ({ type: 'http', url: 'https://mcp.deepwiki.com/mcp' }),
  },
];

const publicList = () => DIR.map(({ build, ...c }) => c);
const get = (id) => DIR.find((c) => c.id === id);
module.exports = { DIR, publicList, get };
