// The pictures of a chat, numbered from the first: what the user attached and what tools opened.
// Colibri keeps what it has read of a chat, but not while there is a picture in it: then every question and every step reads
// all of it again (measured: 7 s instead of 0.3 s for 4,900 tokens, up to 90 s in long chats). So in a long chat with Colibri
// a picture is put away once the talk has moved on. A question about it brings it back, and the model can look again with a tool.
// A job of many steps moves on as well: a picture that belonged to a question stood in front of all its 150 steps, 88 s each.
const crypto = require('crypto');
const Wish = require('./renderer/wish.js');
const MOVED_ON = 2; // the user's questions since the picture came
const STEPS = 3; // the model's own steps since then: it has seen the picture in each of them
const MADE = 'made'; // in look: the picture made here that the question is about (agent.js puts it there). Number 0 for the model
const MOST = 4; // pictures at once; Colibri gets several as one sheet

const isPicture = (m) => !!m.images?.length && (m.role === 'user' || m.role === 'tool');
// A photo from the phone or a picture from the Gallery that was changed or set in motion is not attached to a message, it only stands
// there as what was worked on. For the user it is a picture of the chat like the others
const worked = (m) => (m.role === 'user' && Wish.STILLS.test(m.source || '') ? m.source : '');
const copyName = (buf) => `photo-${crypto.createHash('sha256').update(buf).digest('hex').slice(0, 24)}.jpg`; // the file an attached picture is copied to when it is worked on, see gallery.js
const same = (p, file) => p.file === file || (!!p.b64 && /^photo-[0-9a-f]{24}\./.test(file) && copyName(Buffer.from(p.b64, 'base64')) === file);
// The pictures of a chat, in the order the user sees and counts them. id: the message it stands in; file: it was made here (agent.js
// shows it to the model when a question is about it) or, with own, came to be worked on; frames: parts of a clip that was watched,
// which count as one for the model and not at all for the user
const pictures = (chat) => chat.messages.reduce((all, m) => {
  const from = worked(m); if (from && !all.some((p) => same(p, from))) all.push({ id: m.id, file: from, own: true });
  if (isPicture(m)) all.push(...(m.role === 'user' || m.pic ? m.images.map((b64) => ({ id: m.id, b64 })) : [{ id: m.id, frames: true }]));
  return all.concat((m.gen || []).filter((g) => g.file && g.kind !== 'video').map((g) => ({ id: m.id, file: g.file })));
}, []);
// The one that is counted. After several at once (four versions, three photos) “the second one” is the second of those
const nth = (all, n) => { const own = all.filter((p) => p.id === all.at(-1).id); return (own.length > 1 && own[n - 1]) || all[n - 1]; };
const numbersOf = (all, id) => all.flatMap((p, i) => (p.id === id && !p.file ? [i + 1] : []));
const newest = (chat) => chat.messages.findLast((m) => m.role === 'user');
// What a message shows: its own pictures, and those taken out again (look: the ids of the messages they came with)
const ids = (m) => [...(isPicture(m) ? [m.id] : []), ...(m.look || []).filter((id) => id !== MADE)];
const shownBy = (chat, m, made = []) => [...(m.images || []), ...(m.look || []).flatMap((id) => (id === MADE ? made : chat.messages.find((x) => x.id === id)?.images || []))];

// The messages whose pictures are put away, with their numbers: Map of message id → numbers. near: the ids of the newest question
// and of what came after it, as far as pictures there are still in front of the model
function putAway(chat) {
  const all = pictures(chat), away = new Map(), q = newest(chat); let since = 0, steps = 0, asked = !q; away.near = new Set();
  for (const m of [...chat.messages].reverse()) {
    const past = steps >= STEPS, numbers = since >= MOVED_ON || past ? ids(m).flatMap((id) => numbersOf(all, id)) : [];
    if (numbers.length) away.set(m.id, numbers);
    if (!asked && !past) away.near.add(m.id);
    if (m === q) asked = true;
    if (m.role === 'assistant' && m.tool_calls?.length) steps++;
    if (m.role === 'user' && !m.imageRequest) since++;
  }
  return away;
}

// The picture a chat is about now: the newest one attached, made here, worked on, opened or taken out again. { file } in the Gallery
// or { b64 }; there(file): is it still on the disk. text: a request that may count one (“the first picture”, as the user sees
// them), unless a newer one was made for it already. waiting: the request is not in the chat yet. madeFrom(clip): the picture a clip
// began with, for a chat that has only clips, such as one from the Gallery that was continued
function current(chat, there, text = '', waiting = false, madeFrom = () => '') {
  const still = (m) => (m.gen || []).filter((g) => g.file && g.kind !== 'video' && there(g.file)).map((g) => ({ file: g.file }));
  const said = [...String(text).matchAll(COUNTED)].find((x) => !/video|clip/i.test(x[0]));
  if (said && (waiting || !chat.messages.slice(chat.messages.indexOf(newest(chat)) + 1).some((m) => m.pic || still(m).length))) {
    const p = nth(pictures(chat).filter((x) => !x.frames), numberIn(said)); return !p || (p.file && !there(p.file)) ? null : p.file ? { file: p.file } : { b64: p.b64 };
  }
  for (const m of [...(chat?.messages || [])].reverse()) {
    const made = still(m).at(-1); if (made) return made;
    const own = m.role === 'user' || m.pic ? (m.images?.length ? m.images : shownBy(chat, m)).at(-1) : null; if (own) return { b64: own };
    const from = worked(m); if (from && there(from)) return { file: from };
  }
  if (chat && !pictures(chat).some((p) => !p.frames)) for (const m of [...chat.messages].reverse()) { const file = madeFrom(m.gen?.at(-1)?.file || m.source || ''); if (file) return { file }; }
  return null;
}

// Which of them that is, in words, for the card that asks for the user's OK. p: what current() gave
function called(chat, p) {
  const all = pictures(chat).filter((x) => !x.frames), i = all.findLastIndex((x) => (p.file ? same(x, p.file) : x.b64 === p.b64)), it = all[i] || { ...p, own: true };
  const whose = it.b64 ? 'you attached' : !it.own ? 'made here' : /^photo-/.test(it.file) ? 'you added' : 'from the Gallery';
  return all.length > 1 && i >= 0 ? `picture ${i + 1} of ${all.length}, ${/^you/.test(whose) ? 'which ' : ''}${whose}` : `the picture ${whose}`;
}

const KIND = '(?:pictures?|images?|photos?|photographs?|screenshots?|drawings?|paintings?|videos?|clips?)', NAMED = new RegExp(`\\b${KIND}\\b`, 'i');
const SEEN = /\b(?:colou?rs?|left|right|middle|cent(?:er|re)|corner|background|foreground|behind|wearing|holding|how many|visible|see|seen|shows?|shown|showing|looks? like|looking|describe|depicts?|what[’']?s (?:in|on)|what is (?:in|on)|who is|where is|(?:is|are|was|were) there|compare|difference|same|in common)\b/i, WITHIN = new RegExp(`\\b(?:in|on|inside) (?:the|this|that|these|those|both|my|your|either|each)\\b(?: [\\w-]+){0,3} ${KIND}\\b`, 'i'); // “in the second picture”
const SEVERAL = /\b(?:pictures|images|photos|photographs|screenshots|drawings|paintings|videos|clips|both|compare|difference)\b/i, ORDINAL = ['first', 'second', 'third', 'fourth', 'fifth'];
const COUNTED = new RegExp(`\\b(first|second|third|fourth|fifth) (?:[\\w-]+ )?${KIND}\\b|\\b${KIND} (?:no\\.? ?|number |#)?(\\d{1,2})\\b`, 'gi');

// “the first and the second picture”, “pictures 1 and 3”: each one with its own noun
const JOIN = '(?:,? (?:and|or|with|to|than)|,| &)', BEFORE = new RegExp(`\\b(${ORDINAL.join('|')})\\b(?=${JOIN} (?:the |my )?(?:${ORDINAL.join('|')}) (?:[\\w-]+ )?${KIND}\\b)`, 'gi'), AFTER = new RegExp(`\\b(${KIND}) (\\d{1,2})(${JOIN}) (\\d{1,2})\\b`, 'gi');
const each = (text) => { for (let i = 0, was; i < 5 && was !== text; i++) { was = text; text = text.replace(BEFORE, '$1 picture').replace(AFTER, '$1 $2$3 $1 $4'); } return text; };
const numberIn = (x) => (x[1] ? ORDINAL.indexOf(x[1].toLowerCase()) + 1 : +x[2]);

// A question that names a picture and asks for something to be seen there gets it at once: the one it counts (“the first
// picture”), several when it speaks of several, otherwise the newest. Any other question that names one is reminded, right
// beside it, that it can look: without that the model guessed now and then. Both stay with the question.
function bringBack(chat, away) {
  const q = newest(chat), text = String(q?.content || ''), all = pictures(chat), counted = all.filter((p) => !p.frames); if (!q) return;
  delete q.look; delete q.away; // asked again, or edited
  const work = Wish.works(text); if (!away.size || !(work || NAMED.test(text))) return; // to change it or to set it in motion, the model should see it as well
  const there = chat.messages.findLast((m) => ids(m).length && !away.has(m.id)); // what the model sees anyway
  if (work || SEEN.test(text) || WITHIN.test(text)) {
    let want = [...each(text).matchAll(COUNTED)].map((x) => nth(/video|clip/i.test(x[0]) ? all : counted, numberIn(x))).filter(Boolean);
    if (!want.length) want = all.slice(SEVERAL.test(text) ? -MOST : -1); else if (/\b(?:compare|difference|same|this|these|both|other)\b/i.test(text)) want.push(all.at(-1));
    const look = [...new Set(all.filter((p) => want.includes(p) && !p.file).map((p) => p.id))].slice(-MOST).filter((id) => id !== q.id); // one that was made here can't be shown: its description stands in the chat
    if (want.length && want.every((p) => p.file)) return; // about one that was made here: a hint at the others would only mislead
    if (look.length && !(there && look.every((id) => ids(there).includes(id)))) { q.look = look; return; }
  }
  const numbers = [...new Set([...away.values()].flat())].sort((a, b) => a - b); if (!there && numbers.length) q.away = numbers;
}

const list = (numbers) => (numbers.length > 1 ? `pictures ${numbers.slice(0, -1).join(', ')} and ${numbers.at(-1)}` : `picture ${numbers[0]}`), are = (numbers) => (numbers.length > 1 ? 'are' : 'is'), them = (numbers) => (numbers.length > 1 ? 'them' : 'it');
const notes = {
  away: (n) => `\n\n(Note from A. I. Studio: ${list(n)} of this chat ${n.length > 1 ? 'were' : 'was'} shown here and ${are(n)} put away now, so you do not see ${them(n)}. If a question needs something you have not written down about ${them(n)}, call look_at_picture with numbers [${n.join(', ')}] first. Do not guess.)`,
  back: (chat, m) => { const all = pictures(chat), n = m.look.flatMap((id) => numbersOf(all, id)); return n.length ? `\n\n(Note from A. I. Studio: ${list(n)} of this chat ${are(n)} here again${m.images?.length ? ', after what was just attached' : n.length > 1 ? ', in this order' : ''}.)` : ''; },
  // the picture made here that the question is about; what: how it is called there
  made: (what, n) => `\n\n(Note from A. I. Studio: ${what} ${n > 1 ? 'were' : 'was'} shown here for your first steps and ${n > 1 ? 'are' : 'is'} put away now, so you do not see ${n > 1 ? 'them' : 'it'}. If you need something you have not written down about ${n > 1 ? 'them' : 'it'}, call look_at_picture with numbers [0] first. Do not guess.)`,
  again: (can) => `\n\n(Note from A. I. Studio: it is put away again now.${can ? ' If you need it once more, call look_at_picture again.' : ''})`,
  remind: (n) => `\n\n(Note from A. I. Studio: ${list(n)} ${are(n)} put away. If this is about what can be seen there, look again with look_at_picture before you answer.)`,
};

// made: what the app put beside the question (see madePicture in agent.js), or null
const tool = (chat, made = null) => ({
  def: { name: 'look_at_picture', description: 'Look again at pictures of this chat that were put away. Use it whenever a question is about something in a picture that is not written down in the chat already.', parameters: { type: 'object', properties: { numbers: { type: 'array', items: { type: 'integer' }, description: 'The numbers of the pictures, for example [1], or [1, 2] to compare two' } }, required: ['numbers'] } },
  entry: {
    connectorId: 'pictures', connectorName: 'Pictures', tool: 'look_at_picture', risk: 'read', approval: 'auto',
    run: async (args = {}) => {
      const all = pictures(chat), can = all.flatMap((p, i) => (p.file ? [] : [i + 1])), asked = [...new Set([args.numbers ?? args.number ?? []].flat().map(Number))], want = asked.filter((n) => can.includes(n)).map((n) => all[n - 1].id);
      if (made && asked.some((n) => n === 0 || made.files?.includes(all[n - 1]?.file))) want.push(MADE);
      if (!want.length) return `${asked.some((n) => all[n - 1]) ? `${asked.some((n) => all[n - 1]?.own) ? 'That picture is not attached to a message' : 'That picture was made in this chat from a description'}, and you cannot look at it.` : can.length ? 'There is no such picture.' : 'There are no pictures in this chat.'}${can.length ? ` You can look at ${can.length === 1 ? `one, number ${can[0]}` : `${can.length}: numbers ${can.join(', ')}`}.` : ''}`;
      const { near } = putAway(chat), q = newest(chat), there = chat.messages.filter((m) => near.has(m.id)).flatMap((m) => [...(made && (m === q || m.look?.includes(MADE)) ? [MADE] : []), ...ids(m)]);
      const some = [...new Set([...there, ...want])].slice(-MOST), look = some.includes(MADE) ? [MADE, ...some.filter((id) => id !== MADE)] : some; // what is still in front of the model stays there
      const numbers = look.flatMap((id) => numbersOf(all, id)), it = look.includes(MADE) ? (made.kind === 'video' ? 'the still from the video this question is about' : made.data.length > 1 ? `the ${made.data.length} pictures this question is about` : 'the picture this question is about') : '';
      const text = [it, numbers.length ? list(numbers) : ''].filter(Boolean).join(', then '), many = numbers.length + (it ? made.data.length : 0) > 1;
      return { text: `${text[0].toUpperCase()}${text.slice(1)} ${many ? 'are in front of you, in this order' : 'is in front of you again'}.`, look, pic: true };
    },
  },
});

module.exports = { MADE, copyName, pictures, current, called, putAway, bringBack, shownBy, notes, tool };
