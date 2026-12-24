// Post queue: videos you approve now and A. I. Studio uploads at the time you chose, while it is running.
// Only the Post queue screen adds to it; no model tool can. Clips that wait for your OK are a list of their own (drafts): they are
// never posted from there, only offered for a post that you then set up and approve.
const fs = require('fs');
const path = require('path');
const social = () => require('./social'); // loaded on first use

const LATE_MS = 60 * 60000; // more than this late (PC off or app closed): ask instead of posting at an odd hour
const TOOL = { youtube: 'youtube_upload', tiktok: 'tiktok_post_video', facebook: 'facebook_post_video', instagram: 'instagram_post_reel' };
const TIKTOK_PRIVACY = ['SELF_ONLY', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'PUBLIC_TO_EVERYONE'];

// A try that fails on a network problem BEFORE the platform could have the whole video is safe to repeat: nothing was posted.
// Once the last piece has been sent we cannot know, so it is never repeated by itself.
const RETRY_AFTER = [2 * 60000, 10 * 60000]; // two more tries after the first: 3 in all
const transient = (msg) => /Could not reach|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|fetch failed|network|socket|timed out|\bHTTP 5\d\d\b|limiting requests/i.test(String(msg));
const ready = (t, now = Date.now()) => t.status === 'waiting' && (!t.retryAt || t.retryAt <= now);
const CHECK_FIRST = 3 * 60000, CHECK_AGAIN = 10 * 60000, CHECK_MISSING = 5 * 60000, CHECK_UNSURE = 15 * 60000; // when to look the post up again
let file = '', items = [], timer = null, busy = false, checking = false, onChange = () => {}, notify = () => {}, isPaused = () => false, verify = null;

function save() {
  fs.writeFileSync(file + '.tmp', JSON.stringify(items, null, 2));
  fs.renameSync(file + '.tmp', file);
  onChange();
}
function load(dir) {
  file = path.join(dir, 'post-queue.json');
  try { items = JSON.parse(fs.readFileSync(file, 'utf8')); if (!Array.isArray(items)) throw new Error('not a list'); }
  catch (e) { if (e.code !== 'ENOENT') { try { fs.copyFileSync(file, file + '.bad'); } catch {} } items = []; }
  // the app closed in the middle of an upload: it may or may not have gone through, so never repeat it by itself
  let cut = false;
  for (const it of items) for (const t of it.targets) if (t.status === 'posting') { t.status = 'unknown'; t.result = 'A. I. Studio closed while this was uploading. Check the account before posting it again.'; cut = true; }
  if (cut) save();
}

const list = () => [...items].sort((a, b) => a.when - b.when);
const pending = () => items.filter((it) => it.targets.some((t) => t.status === 'waiting' || t.status === 'posting')).length;

// ---- finished clips that wait for your OK ----
const draftFile = () => path.join(path.dirname(file), 'post-drafts.json'), gallery = () => require('./gallery');
function readDrafts() { try { const l = JSON.parse(fs.readFileSync(draftFile(), 'utf8')); return Array.isArray(l) ? l.filter((d) => d && d.id && d.file) : []; } catch { return []; } }
function saveDrafts(l) { fs.writeFileSync(draftFile() + '.tmp', JSON.stringify(l.slice(-60), null, 2)); fs.renameSync(draftFile() + '.tmp', draftFile()); onChange(); }
const there = (d) => fs.existsSync(path.join(gallery().dir(), gallery().plain(d.file)));
const drafts = () => readDrafts().filter(there).sort((a, b) => b.at - a.at); // one that was deleted in the Gallery is not offered any more
function addDraft({ file: f, name, about, secs, w, h, from, at }) {
  const d = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7), file: gallery().plain(f), name: text(name, 200), about: text(about, 1500), secs: Number(secs) || 0, w: Number(w) || 0, h: Number(h) || 0, from: text(from, 120), at: Number(at) || Date.now() };
  saveDrafts([...readDrafts().filter(there), d]); return d;
}
// a clip that is put in the queue does not wait any more, whichever way it got there
function usedDraft(abs) { const l = readDrafts(), same = (d) => path.resolve(gallery().dir(), gallery().plain(d.file)).toLowerCase() === path.resolve(abs).toLowerCase(), k = l.filter((d) => !same(d)); if (k.length !== l.length) saveDrafts(k); }
function dropDraft(id) { const l = readDrafts(), k = l.filter((d) => d.id !== id); if (k.length !== l.length) saveDrafts(k); return true; }

const text = (v, n) => String(v || '').trim().slice(0, n);
function fieldsFor(platform, f, label) {
  if (platform === 'youtube') {
    const title = text(f.title, 100);
    if (!title) throw new Error(`${label}: give the YouTube video a title.`);
    if (typeof f.made_for_kids !== 'boolean') throw new Error(`${label}: say whether the video is made for kids (YouTube requires it).`);
    return { title, description: text(f.description, 5000), made_for_kids: f.made_for_kids, privacy: ['private', 'unlisted', 'public'].includes(f.privacy) ? f.privacy : 'private' };
  }
  if (platform === 'tiktok') return { title: text(f.title, 2200), privacy: TIKTOK_PRIVACY.includes(f.privacy) ? f.privacy : 'SELF_ONLY' };
  if (platform === 'facebook') return { title: text(f.title, 250), description: text(f.description, 5000), visibility: f.visibility === 'public' ? 'public' : 'draft' };
  return { caption: text(f.caption, 2200) };
}

// a video from the Gallery has a file name that says nothing, so its title is shown
function titleOf(abs) { try { const g = gallery(); return path.dirname(abs).toLowerCase() === path.resolve(g.dir()).toLowerCase() ? text(g.about(path.basename(abs))?.prompt, 120) : ''; } catch { return ''; } }
const nameOf = (it) => it.name || path.basename(it.path);
function add({ path: p, when, targets } = {}, now = Date.now()) {
  const video = social().videoFile(p);
  const at = Number(when);
  if (!Number.isFinite(at) || at < now - 5 * 60000) throw new Error('Choose a time that is not in the past.');
  if (!targets?.length) throw new Error('Choose at least one account.');
  const accounts = social().status().accounts;
  const out = targets.map((t) => {
    const a = accounts.find((x) => x.id === t.accountId);
    if (!a) throw new Error('One of those accounts is no longer connected.');
    if (a.platform === 'instagram' && (!/\.(mp4|mov)$/i.test(video.abs) || video.size > 300 * 1024 * 1024)) throw new Error('Instagram Reels must be .mp4 or .mov and at most 300 MB.');
    if (a.platform === 'facebook' && video.size > 1024 * 1024 * 1024) throw new Error('Facebook videos posted this way can be at most 1 GB.');
    return { accountId: a.id, platform: a.platform, label: a.label, fields: fieldsFor(a.platform, t.fields || {}, a.label), status: 'waiting', result: '' };
  });
  const item = { id: now.toString(36) + Math.random().toString(36).slice(2, 7), path: video.abs, name: titleOf(video.abs), size: video.size, mtime: fs.statSync(video.abs).mtimeMs, when: at, created: now, targets: out };
  items.push(item);
  save();
  try { usedDraft(video.abs); } catch {}
  return item;
}

function remove(id) {
  const it = items.find((x) => x.id === id);
  if (it?.targets.some((t) => t.status === 'posting')) throw new Error('This one is uploading right now. Remove it when it has finished.');
  items = items.filter((x) => x.id !== id);
  save();
  return true;
}

// "Post now": everything on this video that has not been posted goes back in the queue, due immediately
function runNow(id) {
  const it = items.find((x) => x.id === id);
  if (!it) throw new Error('That post is no longer in the queue.');
  for (const t of it.targets) if (t.status !== 'posted' && t.status !== 'posting') { t.status = 'waiting'; t.result = ''; t.retryAt = 0; t.tries = 0; }
  it.when = Date.now();
  save();
  tick(Date.now(), id); // only this one: pressing the button is a choice even while the rest is held
  return true;
}

// "Retry failed": every post whose accounts all failed goes out again. A post that also has something waiting for later, or
// something that may already be up (check account), is left for you, so nothing is posted twice or early.
function retryFailed() {
  let retried = 0, skipped = 0; const ids = [];
  for (const it of items) {
    const rest = it.targets.filter((t) => t.status !== 'posted'), failed = rest.filter((t) => t.status === 'failed');
    if (!failed.length) continue;
    if (rest.some((t) => t.status !== 'failed')) { skipped++; continue; }
    for (const t of failed) { t.status = 'waiting'; t.result = ''; t.retryAt = 0; t.tries = 0; }
    it.when = Date.now(); ids.push(it.id); retried++;
  }
  if (ids.length) { save(); for (const id of ids) tick(Date.now(), id).catch(() => {}); }
  return { retried, skipped };
}

async function postTarget(it, t, sent) {
  const st = fs.statSync(it.path, { throwIfNoEntry: false });
  if (!st) throw new Error('The video file is no longer there: ' + it.path);
  if (st.size !== it.size || Math.abs(st.mtimeMs - it.mtime) > 1000) throw new Error('The video file changed after you approved it, so it was not posted. Add it to the queue again.');
  const tool = social().tools.find((x) => x.name === TOOL[t.platform]);
  return tool.run({ ...t.fields, account: t.accountId, path: it.path }, { cross: () => { sent.crossed = true; } });
}

async function tick(now = Date.now(), onlyId = '') {
  if (busy) { if (onlyId) setTimeout(() => tick(Date.now(), onlyId).catch(() => {}), 2000); return; }
  if (isPaused() && !onlyId) return; // held by hand: nothing goes out and nothing is written off as missed
  busy = true;
  try {
    let missed = 0;
    if (!onlyId) for (const it of items) if (now - it.when > LATE_MS) for (const t of it.targets) if (t.status === 'waiting' && !t.retryAt) { t.status = 'missed'; t.result = 'A. I. Studio was not running at the set time. Press “Post now” if you still want it.'; missed++; }
    if (missed) { save(); notify('Post queue', `${missed} post(s) missed their time and were not posted.`, ''); }
    for (;;) {
      const it = list().find((x) => (!onlyId || x.id === onlyId) && x.when <= Date.now() && x.targets.some((t) => ready(t)));
      if (!it) break;
      const t = it.targets.find((x) => ready(x));
      t.status = 'posting'; t.retryAt = 0;
      save(); // written before the upload starts, so a crash cannot lead to a second post
      const st = { crossed: false };
      try { t.result = String(await postTarget(it, t, st)); t.status = 'posted'; t.check = { state: 'pending', due: Date.now() + CHECK_FIRST, tries: 0, note: '' }; }
      catch (e) {
        const msg = String(e.message || e).slice(0, 600);
        t.tries = (t.tries || 0) + 1;
        if (!st.crossed && transient(msg) && t.tries <= RETRY_AFTER.length) { // nothing can have been posted yet: wait and try again
          t.retryAt = Date.now() + RETRY_AFTER[t.tries - 1];
          t.status = 'waiting';
          t.result = `The connection failed before the video was fully sent, so nothing was posted. Trying again at ${new Date(t.retryAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} (try ${t.tries + 1} of ${RETRY_AFTER.length + 1}). ${msg.slice(0, 200)}`;
          t.at = Date.now();
          save();
          continue;
        }
        if (st.crossed && transient(msg)) { t.status = 'unknown'; t.result = 'The connection broke at the very end of the upload, so it may or may not have gone through. Check the account before posting it again. ' + msg.slice(0, 300); }
        else { t.status = 'failed'; t.result = (t.tries > 1 ? `Failed after ${t.tries} tries. ` : '') + msg; }
      }
      t.at = Date.now();
      save();
      notify(t.status === 'posted' ? `Posted to ${t.label}` : t.status === 'unknown' ? `Check ${t.label}` : `Post to ${t.label} failed`, t.status === 'posted' ? nameOf(it) : t.result, it.id);
    }
  } finally { busy = false; }
}

// A little after a post went out, look it up on the platform again. A post the upload call called "done" can still be
// rejected, held back for processing, or deleted, and nothing else would tell you.
async function verifyDue(now = Date.now()) {
  if (checking) return 0;
  checking = true;
  let n = 0;
  try {
    const check = verify || ((id, platform, result) => social().verifyPost(id, platform, result));
    for (const it of items) for (const t of it.targets) {
      const c = t.check;
      if (t.status !== 'posted' || !c || !['pending', 'processing', 'recheck'].includes(c.state) || c.due > now) continue;
      let r;
      try { r = await check(t.accountId, t.platform, t.result); } catch (e) { r = { state: 'unknown', note: String(e.message || e).slice(0, 160) }; }
      const at = Date.now(), name = nameOf(it);
      c.at = at; c.note = String(r.note || '').slice(0, 300); c.tries = (c.tries || 0) + 1; n++;
      if (r.state === 'ok') c.state = 'ok';
      else if (r.state === 'processing') {
        if (c.tries >= 6) { c.state = 'slow'; notify(`Check ${t.label}`, `${name} is still being processed after a long time. Look at the account.`, it.id); }
        else { c.state = 'processing'; c.due = at + CHECK_AGAIN; }
      } else if (r.state === 'missing') {
        if (c.tries < 2) { c.state = 'recheck'; c.due = at + CHECK_MISSING; } // a brand-new post is sometimes not listed yet
        else { c.state = 'missing'; notify(`Check ${t.label}`, `${name} was uploaded but could not be found on the account.`, it.id); }
      } else if (r.state === 'problem') { c.state = 'problem'; notify(`Problem on ${t.label}`, `${name}: ${c.note}`.slice(0, 200), it.id); }
      else if (c.tries < 3) { c.state = 'recheck'; c.due = at + CHECK_UNSURE; } // could not tell (offline, signed out): try again later, say nothing yet
      else c.state = 'unknown';
      save();
    }
  } finally { checking = false; }
  return n;
}

// "Check again": look it up now, whatever it said before
function checkNow(id) {
  const it = items.find((x) => x.id === id);
  if (!it) throw new Error('That post is no longer in the queue.');
  let any = false;
  for (const t of it.targets) if (t.status === 'posted' && t.check) { t.check = { state: 'pending', due: 0, tries: 0, note: '' }; any = true; }
  if (!any) throw new Error('Nothing on this one has been posted yet.');
  save();
  return verifyDue(Date.now()).then(() => true);
}

function start(dir, opts = {}) {
  onChange = opts.onChange || onChange;
  verify = opts.verify || verify;
  notify = opts.notify || notify;
  isPaused = opts.paused || isPaused;
  load(dir);
  timer = setInterval(() => { tick().catch(() => {}); verifyDue().catch(() => {}); }, 20000);
  setTimeout(() => { tick().catch(() => {}); verifyDue().catch(() => {}); }, 3000);
}
const stop = () => clearInterval(timer);

module.exports = { nameOf, drafts, addDraft, dropDraft, start, stop, load, tick, list, pending, add, remove, runNow, retryFailed, verifyDue, checkNow, setVerify: (fn) => { verify = fn; } };
