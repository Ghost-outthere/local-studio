// What goes on in the app besides the chat that is on the screen: one list for the panel at the side of the window. Everything that works
// right now, what comes next, what happened lately, and who has the graphics card. Nothing is started here; it only looks.
'use strict';
const os = require('os'), path = require('path');
const one = (s, n = 90) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s; };
const pctOf = (p) => (Number.isFinite(p) ? Math.max(0, Math.min(100, Math.round(p))) : null);

module.exports = (d) => {
  // everything that is at work. kind and id say what can be done about it (the screen knows how to stop each kind), go where it is found
  function now(card = {}) {
    const out = [], add = (kind, id, title, sub, more = {}) => out.push({ key: kind + ':' + id, kind, id, title: one(title), sub: one(sub, 140), pct: null, eta: 0, ...more });
    const chats = d.chats(), by = new Map(chats.map((c) => [c.id, c])), running = new Set(d.running()), lists = d.lists().filter((l) => l.state === 'work'), listed = new Set(lists.map((l) => l.chatId).filter(Boolean));
    const making = card.making, waits = card.waiting || [], drawing = new Set([making, ...waits].filter(Boolean).map((x) => x.chatId));
    const helps = new Map((d.helpers?.() || []).map((r) => [r.chatId, { id: r.id, name: r.name, n: r.n }])); // who works for a chat right now
    for (const l of lists) add('list', l.id, l.name, l.now ? `Item: ${l.now}` : 'List', { pct: l.of ? pctOf((l.done / l.of) * 100) : null, eta: l.rest ? Math.round(l.rest / 1000) : 0, go: { view: 'goals' }, ...(helps.has(l.chatId) ? { helper: helps.get(l.chatId) } : {}) });
    for (const c of chats) {
      const a = c.aim, goal = a && a.state === 'working', on = running.has(c.id); if (!goal && !on || listed.has(c.id)) continue; const hp = helps.get(c.id), by = hp ? { helper: hp } : {};
      if (goal) add('chat', c.id, c.title, a.of ? `Goal, step ${Math.min(a.of, a.done + 1)} of ${a.of}${a.now ? ': ' + a.now : ''}` : 'Goal, writing its plan', { pct: a.of ? pctOf((a.done / a.of) * 100) : null, goal: true, go: { chat: c.id }, ...by });
      else if (!drawing.has(c.id)) add('chat', c.id, c.title, c.scheduleId ? 'Scheduled task' : hp ? `${hp.name} is at work for it, step ${Math.max(1, hp.n)}` : 'Writing a reply', { go: { chat: c.id }, ...by });
    }
    const where = (x) => (x.chatId === 'short' ? { view: 'shorts' } : x.chatId === 'music' ? { view: 'music' } : by.has(x.chatId) ? { chat: x.chatId } : null);
    if (making) add('picture', making.chatId || 'x', making.about || 'A picture', making.stage || 'Getting ready', { pct: pctOf(making.pct || 0), eta: making.eta || 0, go: where(making) });
    waits.forEach((w, i) => add('picture', `wait${i}`, w.about || w.prompt || 'A picture', 'Waiting for its turn', { waits: true, go: where(w) }));
    const clip = d.clips(), short = d.shorts(), music = d.music();
    if (clip.busy) add('clip', 'x', clip.stage || 'Working on a video', 'Clip editor', { pct: pctOf(clip.pct), go: { view: 'clips' } });
    if (short) add('short', 'x', short.stage || 'Working on a short', 'Make a short', { pct: pctOf(short.pct || 0), go: { view: 'shorts' } });
    if (music && !(making && making.chatId === 'music')) add('music', 'x', music.name || 'Music', music.stage || 'Making music', { pct: pctOf(music.pct || 0), eta: music.eta || 0, go: { view: 'music' } });
    for (const j of d.jobs().filter((x) => ['waiting', 'queued', 'running'].includes(x.status))) add('job', j.id, j.title, j.status === 'running' ? (j.paused ? 'GPU job, paused' : j.stalled ? `GPU job, silent for ${j.quiet} min` : 'GPU job') : j.note || (j.runAt ? 'GPU job, waits for its time' : 'GPU job, waiting'), { pct: pctOf(j.progress), eta: j.eta || 0, waits: j.status !== 'running', warn: !!j.stalled, go: { jobs: true } });
    for (const p of d.programs()) add('program', p.id, p.name || p.command, p.url ? p.url.replace(/^https?:\/\//, '').replace(/\/$/, '') : 'Program, started in a chat', { url: p.url || '', go: by.has(p.chatId) ? { chat: p.chatId } : null });
    for (const s of d.sites()) add('site', s.chatId, s.site || 'A website', s.mine ? 'Your own website window' : `Opened by “${one(by.get(s.chatId)?.title || 'a chat', 40)}”`, { mine: !!s.mine, shown: !!s.shown, go: by.has(s.chatId) ? { chat: s.chatId } : null });
    for (const l of d.libraries()) add('library', l.id, l.name, l.total ? `Library, reading file ${Math.min(l.total, l.done + 1)} of ${l.total}` : 'Library, looking for changes', { pct: l.total ? pctOf((l.done / l.total) * 100) : null, go: { view: 'library' } });
    for (const p of d.pulls()) add('pull', p.name, p.name, 'Model, downloading', { pct: p.total ? pctOf((p.completed / p.total) * 100) : null, go: { view: 'models' } });
    for (const x of d.more?.() || []) add(x.kind, x.id, x.title, x.sub, x.more);
    const u = d.update(); if (u?.status === 'downloading') add('update', 'x', `Update ${u.version || ''}`.trim(), 'Downloading', { pct: pctOf(u.percent), go: { view: 'settings' } });
    return out.sort((a, b) => !!a.waits - !!b.waits);
  }
  function next(most = 5) {
    const posts = d.posts().filter((q) => q.targets?.some((t) => t.status === 'waiting')).map((q) => ({ key: 'post:' + q.id, at: Number(q.when) || 0, text: one(q.name || path.basename(String(q.path || '')) || 'A post'), what: 'Post', go: { view: 'queue' } }));
    const tasks = d.tasks().filter((s) => s.enabled && s.nextRun).map((s) => ({ key: 'task:' + s.id, at: Number(s.nextRun), text: one(s.name), what: 'Task', go: { view: 'schedules' } }));
    const later = d.jobs().filter((j) => j.status === 'waiting' && j.runAt > Date.now()).map((j) => ({ key: 'job:' + j.id, at: j.runAt, text: one(j.title), what: 'GPU job', go: { jobs: true } }));
    return { held: { posts: d.held().posts && posts.length > 0, tasks: d.held().tasks && tasks.length > 0 }, list: [...posts, ...tasks, ...later].sort((a, b) => a.at - b.at).slice(0, most) };
  }
  async function state() {
    const card = await d.card().catch(() => ({})), mine = now(card), total = os.totalmem(), free = os.freemem();
    return {
      now: mine, count: mine.filter((x) => x.kind !== 'site').length, next: next(), lately: d.lately(12),
      card: { name: card.vram?.name || '', usedMB: card.vram?.usedMB || 0, totalMB: card.vram?.totalMB || 0, holder: card.holder || '', session: card.session ? { until: card.session.until } : null, colibri: card.colibri?.running ? { model: card.colibri.model, busy: !!(card.colibri.active || card.colibri.queued) && !card.colibri.left } : null, comfy: !!card.comfy?.running },
      memory: { usedGB: Math.round((total - free) / 1024 ** 3 * 10) / 10, totalGB: Math.round(total / 1024 ** 3) },
    };
  }
  // only how many, for the strip that stands there while the panel is closed. It asks no program outside this one
  const count = (making, waiting) => now({ making, waiting }).filter((x) => x.kind !== 'site').length;
  return { state, now, next, count };
};
