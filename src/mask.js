// The part of a picture that was painted over: strokes from the screen become the black and white picture ComfyUI works with.
// A stroke is { size, points: [x, y, x, y, …], erase?, fill? }. Points are parts of the width and height (0–1), size is a part
// of the longer side, so they mean the same on every screen. `fill` is a line drawn around something: its inside counts too.
const MAX_POINTS = 4000, MAX_STROKES = 200;
// this much more than was painted is redrawn: people paint tightly, and something that has to go takes its shadow with it
const room = (remove) => (remove ? 0.12 : 0.05);
const NOTHING = 'Paint over the part to change first.';
function check(list) {
  if (!Array.isArray(list) || !list.length) return null;
  if (list.length > MAX_STROKES) throw new Error('That is a lot of brush strokes. Clear it and use a larger brush.');
  const at = (n) => { n = +n; if (!Number.isFinite(n)) throw new Error('The painted part could not be read.'); return Math.round(Math.max(-0.2, Math.min(1.2, n)) * 1e4) / 1e4; };
  let total = 0;
  const out = list.map((s) => {
    const p = Array.isArray(s?.points) ? s.points : [];
    if (p.length < 2 || p.length % 2) throw new Error('The painted part could not be read.');
    if ((total += p.length / 2) > MAX_POINTS) throw new Error('That is a lot of painting. Clear it and use a larger brush.');
    return { size: Math.max(0.004, Math.min(0.5, at(s.size))), points: p.map(at), ...(s.erase ? { erase: true } : {}), ...(s.fill && p.length >= 6 ? { fill: true } : {}) };
  });
  return out.some((s) => !s.erase) ? out : null;
}
// draw the strokes for a w×h picture, looking only at `box` of it, onto a W×H field of 0 and 1; `more` makes them wider on every side
function raster(strokes, w, h, box = { x: 0, y: 0, w, h }, W = w, H = h, more = 0) {
  const f = new Uint8Array(W * H), kx = W / box.w, ky = H / box.h;
  for (const s of strokes) {
    const v = s.erase ? 0 : 1, r = s.size * Math.max(w, h) / 2 + (s.erase ? 0 : more), rx = r * kx, ry = r * ky, P = [];
    for (let i = 0; i < s.points.length; i += 2) P.push([(s.points[i] * w - box.x) * kx, (s.points[i + 1] * h - box.y) * ky]);
    for (let i = 0; i < P.length; i++) {
      const [ax, ay] = P[Math.max(0, i - 1)], [bx, by] = P[i], dx = (bx - ax) / rx, dy = (by - ay) / ry, len = dx * dx + dy * dy;
      for (let y = Math.max(0, Math.floor(Math.min(ay, by) - ry)); y <= Math.min(H - 1, Math.ceil(Math.max(ay, by) + ry)); y++) for (let x = Math.max(0, Math.floor(Math.min(ax, bx) - rx)); x <= Math.min(W - 1, Math.ceil(Math.max(ax, bx) + rx)); x++) {
        if (f[y * W + x] === v) continue;
        const px = (x + 0.5 - ax) / rx, py = (y + 0.5 - ay) / ry, t = len ? Math.max(0, Math.min(1, (px * dx + py * dy) / len)) : 0;
        if ((px - t * dx) ** 2 + (py - t * dy) ** 2 <= 1) f[y * W + x] = v;
      }
    }
    if (s.fill) for (let y = 0; y < H; y++) { // the inside of the line, row by row
      const cut = [];
      for (let i = 0, j = P.length - 1; i < P.length; j = i++) { const [ax, ay] = P[j], [bx, by] = P[i], c = y + 0.5; if (ay <= c !== by <= c) cut.push(ax + ((c - ay) / (by - ay)) * (bx - ax)); }
      cut.sort((a, b) => a - b);
      for (let i = 0; i + 1 < cut.length; i += 2) for (let x = Math.max(0, Math.ceil(cut[i] - 0.5)); x <= Math.min(W - 1, Math.floor(cut[i + 1] - 0.5)); x++) f[y * W + x] = v;
    }
  }
  return f;
}
// what to cut out of a w×h picture to work on: the painted part with room around it, so the new piece fits in
function area(strokes, w, h) {
  const k = Math.min(1, 512 / Math.max(w, h)), W = Math.max(1, Math.round(w * k)), H = Math.max(1, Math.round(h * k)), f = raster(strokes, w, h, undefined, W, H);
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (f[y * W + x]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < 0) throw new Error(NOTHING);
  const m = { x: (x0 / W) * w, y: (y0 / H) * h, w: ((x1 - x0 + 1) / W) * w, h: ((y1 - y0 + 1) / H) * h };
  const pad = Math.max(Math.max(w, h) * 0.08, Math.max(m.w, m.h) * 0.6), X = Math.max(0, Math.floor(m.x - pad)), Y = Math.max(0, Math.floor(m.y - pad));
  return { x: X, y: Y, w: Math.min(w, Math.ceil(m.x + m.w + pad)) - X, h: Math.min(h, Math.ceil(m.y + m.h + pad)) - Y, painted: Math.max(m.w, m.h) };
}
const png = (f, W, H) => { const b = Buffer.alloc(W * H * 4, 255); for (let i = 0; i < f.length; i++) if (!f[i]) b[i * 4] = b[i * 4 + 1] = b[i * 4 + 2] = 0; return require('electron').nativeImage.createFromBitmap(b, { width: W, height: H }).toPNG(); };
// "remove it", or no words at all: the painted thing goes, and what is behind it is made up
const OUT = /^\s*(?:please\s+)?(?:remove|delete|erase|get rid of|take (?:it|this|that|them|out|away)|clear)\b/i, ELSE = /\b(?:with|replace|instead|put|add|and (?:make|show|draw|give))\b/i;
const removes = (words) => { const t = String(words || '').trim(); return !t || (OUT.test(t) && !ELSE.test(t)); };
module.exports = { check, raster, area, png, removes, NOTHING, room };
