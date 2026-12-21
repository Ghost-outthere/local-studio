// Blanks in a job template: "python render.py --episode {episode} --seed {seed}".
// {name} is a blank; ${name} (a PowerShell variable) is not.
const RE = /(?<!\$)\{([A-Za-z_][\w-]{0,30})\}/g;
const SAFE = /^[\w .:\\/,=@+-]*$/;
const names = (cmd) => [...new Set([...String(cmd || '').matchAll(RE)].map((m) => m[1]))];
// the command with the blanks filled in; throws a plain message when a value is missing or unsafe
function fill(cmd, values = {}) {
  const need = names(cmd);
  const missing = need.filter((n) => values[n] === undefined || String(values[n]).trim() === '');
  if (missing.length) throw new Error(`Fill in: ${missing.join(', ')}.`);
  for (const n of need) {
    const v = String(values[n]).trim();
    if (v.length > 200) throw new Error(`“${n}” is too long.`);
    if (!SAFE.test(v)) throw new Error(`“${n}” can only hold letters, numbers, spaces and . _ - : \\ / , = + @ (no quotes, semicolons or pipes).`);
  }
  return String(cmd).replace(RE, (_, n) => String(values[n]).trim());
}
const clean = (cmd, values = {}) => Object.fromEntries(names(cmd).filter((n) => values[n] !== undefined).map((n) => [n, String(values[n]).trim().slice(0, 200)]));
// "episode=3, seed=7" for the job's name
const suffix = (values) => Object.entries(values || {}).map(([k, v]) => `${k}=${v}`).join(', ');
module.exports = { names, fill, clean, suffix };
