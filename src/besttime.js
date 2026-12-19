// "When should I post?": from your own recent videos, which weekday and time of day got more views than the videos around them.
// Pure arithmetic on [{ t: when it went up, views }]; nothing is sent anywhere.
const DAY = 86400000;
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const PARTS = [['night', 23, 5], ['morning', 5, 11], ['midday', 11, 15], ['afternoon', 15, 19], ['evening', 19, 23]];
const MIN_VIDEOS = 8, MIN_AGE = 3 * DAY, MAX_AGE = 365 * DAY;
let feed = null; // tests: stands in for the account's video list
const setFeed = (fn) => { feed = fn; };

const partOf = (h) => (PARTS.find(([, a, b]) => (a < b ? h >= a && h < b : h >= a || h < b)) || PARTS[0])[0];
const median = (a) => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : 0; };

// the next time that weekday and hour comes round, at least an hour from now
function nextAt(day, hour, now) {
  const d = new Date(now); d.setMinutes(0, 0, 0); d.setHours(hour);
  for (let i = 0; i < 9; i++) { const c = new Date(d.getTime() + i * DAY); if (c.getDay() === day && c.getTime() >= now + 3600000) return c.getTime(); }
  return 0;
}

function suggest(videos, now = Date.now()) {
  const old = (videos || []).filter((v) => Number.isFinite(v.t) && now - v.t >= MIN_AGE && now - v.t <= MAX_AGE).sort((a, b) => a.t - b.t);
  if (old.length < MIN_VIDEOS) return { ok: false, reason: `Not enough to go on yet: this needs ${MIN_VIDEOS} videos that have been up for at least 3 days, and there are ${old.length}.`, used: old.length };
  // each video against the ones posted around it, so a channel that is growing does not make the newest slots look best
  const rel = old.map((v, i) => {
    const near = old.filter((_, j) => j !== i && Math.abs(j - i) <= 4).map((x) => x.views);
    const base = median(near);
    return { t: v.t, ratio: (v.views + 1) / (base + 1) };
  });
  const groups = new Map();
  for (const r of rel) {
    const d = new Date(r.t), key = d.getDay() + ':' + partOf(d.getHours());
    if (!groups.has(key)) groups.set(key, { day: d.getDay(), part: partOf(d.getHours()), hours: [], ratios: [] });
    const g = groups.get(key); g.hours.push(d.getHours()); g.ratios.push(r.ratio);
  }
  const out = [...groups.values()].filter((g) => g.ratios.length >= 2).map((g) => ({ day: g.day, dayName: DAYS[g.day], part: g.part, hour: Math.round(median(g.hours)), score: median(g.ratios), n: g.ratios.length }))
    .filter((g) => g.score > 1).sort((a, b) => b.score - a.score || b.n - a.n).slice(0, 3)
    .map((g) => ({ ...g, score: Math.round(g.score * 10) / 10, at: nextAt(g.day, g.hour, now) }));
  if (!out.length) return { ok: true, used: old.length, slots: [], note: 'No weekday or time of day stands out in your recent videos. Posting when you can is fine.' };
  return { ok: true, used: old.length, slots: out };
}

// the answer for one account (YouTube only: it is the one that lets this app read how a video did)
async function forAccount(accountId, social, now = Date.now()) {
  const got = feed ? await feed(accountId) : await social.recentVideos(accountId);
  if (got.unsupported) return { ok: false, unsupported: true, reason: 'Suggestions are only available for YouTube accounts, because that is where this app can read how your videos did.' };
  return suggest(got.videos || [], now);
}

module.exports = { suggest, forAccount, setFeed, nextAt, partOf, MIN_VIDEOS };
