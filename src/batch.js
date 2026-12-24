// Finished clips in one go: the best moments of a long video, each as an upright clip with captions that follows the speaker.
// They land in the Gallery and wait in the Post queue for your OK. Nothing is posted from here.
'use strict';
const path = require('path');
const clips = require('./clips');
const moments = require('./moments');
const gallery = require('./gallery');
const postqueue = require('./postqueue');

const LEAST = 1, MOST = 8;
// what a model found worth watching comes first; places that are only loud fill up to three, so there is something to choose from
function pick(list, count) {
  const good = list.filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, count), loud = list.filter((x) => !(x.score > 0));
  return [...good, ...loud.slice(0, Math.max(0, Math.min(count, 3) - good.length))];
}
// ask: { part, count, caps: { look, place, size } or false, follow, fit }; how: { ready, listen, choose } as for the best moments
async function start(ask, how) {
  const part = ask?.part || {}, file = clips.source(part), i = await clips.probe(file), count = Math.max(LEAST, Math.min(MOST, Math.round(Number(ask.count)) || 4));
  if (!i.audio) throw new Error('This video has no sound, so there is nothing to go by.');
  if (i.secs < moments.SHORT) throw new Error('This video is short already. The best moments are for videos of a minute or more.');
  const spec = { shape: 'tall', fit: ask.fit === 'blur' ? 'blur' : 'fill', caps: ask.caps && typeof ask.caps === 'object' ? { look: ask.caps.look, place: ask.caps.place, size: ask.caps.size } : {}, sound: 100 };
  const from = String(part.name || path.basename(file)).replace(/\.\w{2,4}$/, '').slice(0, 80);
  return clips.background('batch', 'Looking for the best moments', async (step, signal) => {
    let found = moments.known(part); const begun = Date.now(), share = found ? 0 : 45, made = [], failed = []; let note = '';
    try {
      if (!found) { found = await moments.look(file, i, how, (pct, st) => step((pct / 100) * share, st), signal); moments.keep(file, found); }
      else if (ask.caps) await how.ready?.(signal);
      const list = pick(found.list, count); if (!list.length) throw new Error(found.failed ? 'The speech could not be read: ' + found.failed : 'Nothing in this video stood out, so no clips were made.');
      for (const [k, x] of list.entries()) {
        const one = (100 - share) / list.length, say = (pct, st) => step(share + one * (k + Math.min(100, pct) / 100), `Clip ${k + 1} of ${list.length}: ${st}`);
        try {
          say(0, ask.caps ? 'writing the captions' : 'getting ready'); let caps = [];
          if (ask.caps) try { caps = await clips.written(file, i, x.from, x.to, how.listen, (pct) => say(pct * 0.35, 'writing the captions'), signal); } catch (e) { if (signal.aborted) throw e; note = 'The captions could not be written: ' + e.message; }
          const p = { ...i, path: file, from: x.from, to: x.to, follow: ask.follow !== false, caps };
          const aim = await clips.aim([p], spec, (pct) => say(35 + pct * 0.25, 'looking for the speaker'), signal); if (aim.note && !note) note = aim.note;
          const pl = clips.plan([p], spec), out = await clips.render(pl, { signal, onTime: (s) => say(60 + (s / pl.total) * 40, 'making the clip') }), secs = Math.round(pl.total * 10) / 10, name = x.title || 'Clip';
          gallery.note(out, { prompt: name, w: pl.W, h: pl.H, secs, op: 'clip', label: 'Clip editor' });
          const d = postqueue.addDraft({ file: out, name, about: [x.why, x.text].filter(Boolean).join('\n'), secs, w: pl.W, h: pl.H, from, at: begun + list.length - k }); // the newest is on top of the list, and of one set the best
          made.push({ file: out, name, secs, w: pl.W, h: pl.H, draft: d.id, faces: !!p.moves?.length && !aim.note });
        } catch (e) { if (signal.aborted) throw e; failed.push({ name: x.title, error: e.message }); }
      }
      if (!made.length) throw new Error(failed[0]?.error || 'No clip could be made.');
      return { made, failed, note, asked: count, few: list.length < count };
    } catch (e) { throw Object.assign(e, { made }); } // what was finished before you pressed Stop stays
  });
}
module.exports = { start, pick, MOST };
