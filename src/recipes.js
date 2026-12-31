// What was learned from finished goals. When a goal is reached, the model that worked on it writes down in a few lines what helped and
// what to stay away from. The user reads it and keeps it, changes it or throws it away: only what was kept is ever used. The next goal
// that is like it begins with these lines.
// They stand in the first message of that goal and stay there word for word, so nothing at the top of the chat changes (see goals.js).
'use strict';
const store = require('./store');

const LINES = 8, LONG = 240, MOST = 60; // lines of a recipe, characters of a line, recipes
const FILE = () => store.p('recipes.json');
const list = () => { const l = store.readJSON(FILE(), []); return Array.isArray(l) ? l : []; };
const put = (l) => { store.writeJSON(FILE(), l); return l; };
const one = (s, n) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s; };
// a line that holds a key or a password is left out: what is written here is read by other models later
const SECRET = /\b(?:sk|pk|ghp|gho|ghs|github_pat|xox[abpr]|hf|AIza|AKIA|ya29)[-_A-Za-z0-9.]{12,}|\b(?:password|passwd|passphrase|secret|token|api[-_ ]?key)\b\s*(?:is|[:=])\s*\S+|\b(?=[A-Za-z0-9+/_-]*\d)(?=[A-Za-z0-9+/_-]*[A-Za-z])[A-Za-z0-9+/_-]{32,}\b/i;
const lines = (v) => (Array.isArray(v) ? v : String(v ?? '').split(/\r?\n/)).map((l) => one(String(l).replace(/^\s*(?:[-*•–]|\d+[.)])\s*/, '').replace(/\*\*|`{3,}/g, ''), LONG)).filter((l) => l && !SECRET.test(l)).slice(0, LINES);

function save({ id, name, use, text, goal }) {
  const l = list(), was = l.find((r) => r.id === id), it = { ...(was || { id: store.uid(), ts: Date.now(), used: 0 }), name: one(name, 60), use: one(use, 160), text: lines(text), ...(goal ? { goal: one(goal, 400) } : {}) };
  if (!it.name) throw new Error('Give it a name.'); if (!it.text.length) throw new Error('Write at least one line of advice.');
  if (!was && l.length >= MOST) throw new Error(`${MOST} are kept already. Delete some that are not needed any more.`);
  put(was ? l.map((r) => (r.id === it.id ? it : r)) : [it, ...l]); return it;
}
const remove = (id) => { put(list().filter((r) => r.id !== id)); return true; };

// ---------- which one fits ----------
const FILLER = new Set('a an the and or but of to in on at by for from with without into onto as is are be was were will would should could can may might must do does did done make makes made making create creates build builds write writes put get gets give need needs want wants please then than that this these those there here it its my your our their his her me you we us i all any each every some new now also just only not no so if when which who what how where up out about one two three four five file files folder folders called named name use using used let have has had after before end ends finish finished goal work works working job'.split(' '));
const stem = (w) => w.replace(/(?:'s|’s)$/, '').replace(/ies$/, 'y').replace(/(?<=[a-z]{3})(?:ing|ed|es|s)$/, '');
const words = (t) => new Set((String(t || '').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'’]{2,}/gu) || []).filter((w) => !FILLER.has(w) && !/^\d+$/.test(w)).map(stem).filter((w) => w.length > 2));
// How much two jobs have in common, 0 to 1: at least two words that say something, and a good part of the shorter one
function like(want, r) {
  const about = words(`${r.name} ${r.use}`), all = new Set([...about, ...words(r.goal)]); let both = 0, main = 0; for (const w of want) if (all.has(w)) { both++; if (about.has(w)) main++; }
  return both < 2 || !main ? 0 : (both + main) / (2 * Math.max(3, Math.min(want.size, all.size)));
}
function match(text, most = 2) {
  const want = words(text), got = list().map((r) => ({ r, s: like(want, r) })).filter((x) => x.s >= 0.34).sort((a, b) => b.s - a.s);
  return got.filter((x) => x.s >= got[0].s * 0.7).slice(0, most).map((x) => x.r);
}
// the ones a goal begins with. ids: what the user ticked in the dialog, undefined: those that fit
function take(text, ids) {
  const got = Array.isArray(ids) ? list().filter((r) => ids.includes(r.id)).slice(0, 4) : match(text); if (!got.length) return undefined;
  put(list().map((r) => (got.some((x) => x.id === r.id) ? { ...r, used: (r.used || 0) + 1, last: Date.now() } : r)));
  return got.map(({ id, name, text: t }) => ({ id, name, text: t }));
}
const told = (l) => (l?.length ? `\n\n(Note from A. I. Studio: this helped with similar jobs before, and the user has kept it. What is asked for above comes first.\n${l.map((r) => `${r.name}:\n${r.text.map((x) => '- ' + x).join('\n')}`).join('\n')})` : '');

// ---------- what the model writes when it is done ----------
const wants = (chat) => { const g = chat.goal; return g?.state === 'done' && !g.learned && !g.routine && g.auto?.from !== 'list' && !chat.temp && g.steps.length > 1 && !(g.auto && chat.messages.find((m) => m.id === g.msg)?.recipe) && store.getSettings().goalRecipes !== false; };
function ask(chat) {
  const had = chat.messages.find((m) => m.id === chat.goal.msg)?.recipe;
  return `(Note from A. I. Studio: the goal is reached, and the user has your report. One last thing, which is not for the user: write down what will help with the next job of this kind. Write no more than six short lines, only what you learned while doing it and could not have known before: which way or command worked here, what failed and why, what this user wants to have. Nothing that goes without saying, nothing about this one job such as its numbers, and no passwords or keys.${had ? ` You had these notes: ${had.map((r) => `${r.name}: ${r.text.join(' / ')}`).join(' // ')}. Write them anew, with what was wrong or missing put right.` : ''}
Answer in exactly this form and call no tool:
Name: (what kind of job it is, two to five words)
For: (when these notes help, one sentence)
- (a line)
If there was nothing to learn${had ? ' beyond those notes' : ''}, answer only: NOTHING)`;
}
// Returns what to show the user, null when there is nothing worth it
function read(chat, raw) {
  const text = String(raw || '').replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/\*\*|`/g, '').replace(/:\*(?=\s)/g, ':').trim(); if (!text || /^\W*nothing\b/i.test(text)) return null;
  const name = /^\W*name\s*:\s*(.+)$/im.exec(text)?.[1], use = /^\W*for\s*:\s*(.+)$/im.exec(text)?.[1], tips = lines(text.split(/\r?\n/).filter((l) => /^\s*(?:[-*•–]|\d+[.)])\s+\S/.test(l) && !/^\W*(?:name|for)\s*:/i.test(l)));
  if (!name || !tips.length || SECRET.test(name) || SECRET.test(use || '')) return null;
  const had = chat.messages.find((m) => m.id === chat.goal.msg)?.recipe, same = had?.find((r) => list().some((x) => x.id === r.id)); // it becomes a better version of the one it began with
  return { name: one(name, 60), use: one(use, 160), text: tips, ...(same ? { better: same.id, was: same.name } : {}) };
}
// the user has decided. Returns the goal
function keep(chat, change = {}) {
  const l = chat?.goal?.learned; if (!l) throw new Error('There is nothing to keep in this chat.');
  const got = save({ id: l.better, name: change.name ?? l.name, use: change.use ?? l.use, text: change.text ?? l.text, goal: chat.goal.text });
  chat.goal.learned = { ...l, name: got.name, use: got.use, text: got.text, id: got.id, state: 'kept' }; return chat.goal;
}
function drop(chat) { const l = chat?.goal?.learned; if (l) chat.goal.learned = { name: l.name, text: [], state: 'dropped' }; return chat?.goal; }

module.exports = { list, save, remove, match, take, told, wants, ask, read, keep, drop, LINES, SECRET, _like: (t, r) => like(words(t), r) };
