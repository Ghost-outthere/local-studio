// Safe mode is on when it is switched on by hand, or when the clock is inside the hours set for it.
const store = require('./store');

const hm = (s) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '')); if (!m) return null; const h = +m[1], mi = +m[2]; return h < 24 && mi < 60 ? h * 60 + mi : null; };
const clean = (s = {}) => ({ on: !!s.on, from: hm(s.from) === null ? '22:00' : String(s.from).padStart(5, '0'), to: hm(s.to) === null ? '07:00' : String(s.to).padStart(5, '0') });
const schedule = () => clean(store.getSettings().safeSchedule);

// is `now` inside the window? A window may cross midnight (22:00 to 07:00). Equal times mean never.
function inWindow(sch, now = new Date()) {
  if (!sch.on) return false;
  const a = hm(sch.from), b = hm(sch.to), t = now.getHours() * 60 + now.getMinutes();
  if (a === b) return false;
  return a < b ? t >= a && t < b : t >= a || t < b;
}
const scheduled = (now) => inWindow(schedule(), now);
const active = (now) => !!store.getSettings().safeMode || scheduled(now);
const state = (now) => ({ manual: !!store.getSettings().safeMode, scheduled: scheduled(now), active: active(now), schedule: schedule() });

module.exports = { active, scheduled, state, schedule, clean, inWindow };
