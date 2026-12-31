// Keeps the libraries up to date while nobody is at the PC: new and changed files are read, files that are gone are taken out.
// It works in small pieces and lets go as soon as somebody comes back, a chat answers or the graphics card is needed.
'use strict';
const REST = 5 * 60, AGAIN = 30 * 60000, NIGHT = 6 * 3600000; // seconds without a key or the mouse; how often it looks; after a failure
module.exports = (d) => {
  const last = new Map(); let at = null, off = false;
  // why it does not work right now, or ''
  const wait = () => (!d.settings().libraryAuto ? 'off' : off ? 'closing' : d.idle() < (at ? 3 : REST) ? 'here' : d.battery() ? 'battery' : d.busy() ? 'busy' : '');
  // Nobody waits for this work, so it takes nothing away: when the model for reading is not loaded already it runs on the processor, beside the
  // chat model that is on the graphics card, and leaves again at once
  async function how(model) {
    const on = (await d.loaded().catch(() => null)) || []; if (on.some((m) => m === model)) return {}; if (on.length > 1 || d.free() < 6e9) return null;
    return { options: { num_gpu: 0 }, keep_alive: '1m' };
  }
  async function tick() {
    if (at || wait()) return null; const now = d.now ? d.now() : Date.now();
    const lib = d.list().filter((l) => l.sources.length && l.embedModel && !l.indexing && (last.get(l.id) || 0) <= now).sort((a, b) => (last.get(a.id) || 0) - (last.get(b.id) || 0))[0]; if (!lib) return null;
    at = lib.id; let next = AGAIN;
    try {
      const extra = await how(lib.embedModel); if (!extra) return null;
      const r = await d.update(lib.id, { go: () => !wait(), extra }); if (!r) return null;
      if (r.error) next = NIGHT; else if (r.left) next = 0; // it was called away: it goes on when the PC is free again
      if (r.read || r.gone) d.said(lib, r); return r;
    } catch (e) { next = NIGHT; d.log('library: ' + String(e.message || e).slice(0, 200)); return null; } finally { last.set(lib.id, now + next); at = null; }
  }
  return { tick, wait, working: () => at, soon: (id) => last.delete(id), quit: () => { off = true; } };
};
