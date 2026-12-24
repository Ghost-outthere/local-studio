// Which of your characters a description speaks of. Used by the PC's main program, the PC's windows and the phone page alike, so all three agree.
'use strict';
(() => {
  const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), low = (s) => String(s).toLocaleLowerCase();
  const LINK = /(?:^|[.!?,;:(“"]|\b(?:and|with|of|to|for|by|near|beside|behind|where|while|when|as|like|how|show|draw|picture|photo|portrait|drawing|painting|video))\s*$/i;
  // every place a name stands: [from, to]. Written with its capital it always counts. In small letters only where a name can stand,
  // so “mara on a beach” is Mara, but “a rose on a table” is a flower, also when you have a character called Rose
  function places(text, name) {
    const t = String(text || ''), out = [], re = new RegExp('(?<![\\p{L}\\p{N}])' + esc(name) + '(?![\\p{L}\\p{N}])', 'giu');
    for (const m of t.matchAll(re)) if (m[0] === name || (m[0] !== low(m[0]) && low(name) === name) || LINK.test(t.slice(0, m.index))) out.push([m.index, m.index + m[0].length]);
    return out;
  }
  // the characters in it, in the order they are named; a longer name wins over a shorter one inside it (“Mara Lind” is not also “Mara”)
  function named(text, list) {
    const taken = [], hits = [];
    for (const c of [...(list || [])].sort((a, b) => b.name.length - a.name.length)) for (const [a, b] of places(text, c.name)) { if (taken.some(([x, y]) => a < y && b > x)) continue; taken.push([a, b]); hits.push({ c, a, b }); }
    hits.sort((x, y) => x.a - y.a);
    return { list: [...new Set(hits.map((x) => x.c))], hits };
  }
  // ---- other words for an animal or a toy: “the white dog”, “her dog Pepper” ----
  // They stand for its name, but never where the text may speak of another one: “the black dog”, “another dog”, “an old man walks his dog”
  const who = (c) => c.what || { person: 'person', animal: 'animal' }[c.kind] || 'figure', last = (s) => s.split(' ').pop();
  const LEAD = /^(?:an?|the) ((?:[\p{L}-]+,? ){0,5}[\p{L}-]+)(?= (?:with|wearing|in|that|which|who) |$)/iu, lead = (c) => LEAD.exec(c.look || '')?.[1] || ''; // “small white terrier” out of “a small white terrier with one black ear”
  const FITS = 'little|small|tiny|big|large|old|young|good|dear|beloved|loyal|faithful|brave|happy|cheerful|curious|playful|excited|sleepy|sleeping|tired|wet|fluffy|furry|cute|friendly', COLOR = /^(?:black|white|gr[ae]y|brown|red|orange|yellow|golden|cream|beige|blue|green|pink|purple|silver|spotted|striped)$/i; // the first fit any animal, a color has to be its own
  const kinds = (c) => [...new Set([last(who(c)), last(lead(c))].map(low))].filter((x) => x.length > 2 && !COLOR.test(x) && !FITS.split('|').includes(x)); // a “white dog”, described as “a small terrier with …”, is a dog and a terrier
  const PAIR = '(?! (?:beds?|bowls?|house|kennel|basket|park|door|flap|food|treats?|leash|lead|collar|tag|toys?|hair|show|walker|owner|tree|arms?|parts?|shop)(?!\\p{L}))', THIS = PAIR + '(?! (?:of|from)(?!\\p{L}))'; // not “the dog bed”, and not “the dog from next door”
  const NO = '(?!(?:the|an?|and|or|of|with|in|on|at|by|to|from|for|near|as|her|his|their|its|my|our|your)(?!\\p{L}))', word = (s) => new RegExp('(?<!\\p{L})' + s, 'giu');
  const kind = (c) => { const words = `${who(c)} ${lead(c)}`.match(/\p{L}+/gu), own = words.map(esc).join('|'), is = kinds(c).map(esc).join('|'), marks = words.filter((x) => COLOR.test(x)).map(esc).join('|'); return { it: `(?:(?:${FITS}|${own}),? ){0,3}(?:${is})(?!\\p{L}|['’]s)`, is, marks }; };
  const twins = (c, cast) => cast.some((x) => x !== c && x.kind !== 'person' && kinds(x).some((k) => kinds(c).includes(k)));
  // does the text speak of others of its kind too? “a dog”, “two dogs”
  const others = (t, c, cast) => twins(c, cast) || (kinds(c).length > 0 && word(`(?:(?:an?|another|other|second|third|two|three|four|five|both|many|some|several|every|no) (?:${NO}\\p{L}+,? ){0,3}(?:${kind(c).is})|(?:${kind(c).is})s)(?!\\p{L})`).test(t));
  // sure: a script that was written for them. There “a white dog” is the white dog of the story too, but “a dog” is still another one
  function linked(text, cast, sure) {
    let t = String(text || ''); for (const c of cast || []) {
      if (c.kind === 'person' || !kinds(c).length) continue; const n = esc(c.name), { it } = kind(c), name = () => c.name, own = '(?:the|an?|her|his|their|my|our)';
      t = t.replace(word(`${own} ${it}(?:, ${n}(?:,(?= \\p{Ll}))?|,? (?:called |named )?${n})(?!\\p{L})`), name).replace(word(`${n}, ${own} ${it}${THIS}(?:,(?= \\p{Ll}))?`), name); // “her dog Pepper”, “Pepper, the grey dog,”
      const { it: any, marks } = kind(c); if (sure && marks && !twins(c, cast)) t = t.replace(word(`an? (?=(?:\\p{L}+,? ){0,3}(?:${marks})(?!\\p{L}))${any}${THIS}`), name);
      if (others(t, c, cast)) continue;
      t = t.split(/(?<=[.!?])(?=\s)/).map((s) => (word(`${n}(?!\\p{L})`).test(s) ? s : s.replace(word(`(the|this|that|my|our|her|his|their) ${it}${THIS}`), (m, by) => (!/^(?:her|his|their)$/i.test(by) || /^\s*(?:she|he|they)(?!\p{L})/iu.test(s) || named(s, cast).list.some((x) => x.kind === 'person') ? c.name : m)))).join('');
    }
    return t;
  }
  // the only one of its kind in a text whose other words are names already
  const alone = (t, c, cast) => c.kind !== 'person' && !twins(c, cast) && !(kinds(c).length && word(`(?:${kind(c).is})s?(?!\\p{L})${PAIR}`).test(t));
  const all = { named, linked, alone, who };
  if (typeof module !== 'undefined' && module.exports) module.exports = all; else Object.assign(window, { castNamed: named, castLinked: linked });
})();
