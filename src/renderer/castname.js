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
  const all = { named };
  if (typeof module !== 'undefined' && module.exports) module.exports = all; else Object.assign(window, { castNamed: named });
})();
