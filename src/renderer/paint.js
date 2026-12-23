// Painting over the part of a picture that should change, with the mouse or a finger. Shared by the PC window and the phone page.
// What comes out is a short list of strokes (see mask.js), not a picture.
'use strict';
const BRUSHES = [['s', 'Thin', 0.03], ['m', 'Medium', 0.07], ['l', 'Thick', 0.14]];
function paintPad(img, onChange) {
  const canvas = h('canvas', { class: 'paintlayer', dataset: { paintLayer: '1' }, 'aria-label': 'Paint over the part to change' }), ring = h('div', { class: 'paintring', hidden: true });
  let on = false, size = 0.07, erase = false, strokes = [], now = null, pid = null;
  const W = () => canvas.clientWidth, H = () => canvas.clientHeight, long = () => Math.max(W(), H());
  const say = () => onChange?.(pad);
  function line(g, s) {
    const w = canvas.width, hh = canvas.height, p = s.points;
    g.globalCompositeOperation = s.erase ? 'destination-out' : 'source-over'; g.strokeStyle = g.fillStyle = '#ff5a36'; g.lineCap = g.lineJoin = 'round'; g.lineWidth = s.size * Math.max(w, hh);
    g.beginPath(); g.moveTo(p[0] * w, p[1] * hh); if (p.length === 2) g.lineTo(p[0] * w + 0.01, p[1] * hh); for (let i = 2; i < p.length; i += 2) g.lineTo(p[i] * w, p[i + 1] * hh);
    if (s.fill) { g.closePath(); g.fill('evenodd'); } g.stroke();
  }
  function draw() {
    const k = Math.min(2, window.devicePixelRatio || 1), w = Math.round(W() * k), hh = Math.round(H() * k); if (!w || !hh) return;
    if (canvas.width !== w || canvas.height !== hh) { canvas.width = w; canvas.height = hh; }
    const g = canvas.getContext('2d'); g.globalCompositeOperation = 'source-over'; g.clearRect(0, 0, w, hh);
    for (const s of now ? [...strokes, now] : strokes) line(g, s);
  }
  const at = (e) => { const r = canvas.getBoundingClientRect(); return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height].map((n) => Math.round(Math.max(-0.1, Math.min(1.1, n)) * 1e4) / 1e4); };
  const showRing = (e) => { const d = size * long(), r = canvas.getBoundingClientRect(); ring.hidden = e.pointerType === 'touch'; Object.assign(ring.style, { width: d + 'px', height: d + 'px', left: e.clientX - r.left - d / 2 + 'px', top: e.clientY - r.top - d / 2 + 'px' }); };
  // a line drawn around something: it ends near where it began and has an inside
  function closed(s) {
    const p = s.points, w = W(), hh = H(), n = p.length; if (n < 16 || s.erase) return false;
    let x0 = 9, x1 = -9, y0 = 9, y1 = -9; for (let i = 0; i < n; i += 2) { x0 = Math.min(x0, p[i]); x1 = Math.max(x1, p[i]); y0 = Math.min(y0, p[i + 1]); y1 = Math.max(y1, p[i + 1]); }
    const bw = (x1 - x0) * w, bh = (y1 - y0) * hh, gap = Math.hypot((p[0] - p[n - 2]) * w, (p[1] - p[n - 1]) * hh), b = s.size * long();
    let a = 0; for (let i = 0, j = n - 2; i < n; j = i, i += 2) a += p[j] * w * p[i + 1] * hh - p[i] * w * p[j + 1] * hh;
    return Math.min(bw, bh) > b * 1.4 && gap < Math.max(b * 1.5, Math.max(bw, bh) * 0.3) && Math.abs(a / 2) > bw * bh * 0.35;
  }
  canvas.addEventListener('pointerdown', (e) => { if (!on || pid !== null || e.button > 0) return; e.preventDefault(); pid = e.pointerId; try { canvas.setPointerCapture(pid); } catch {} now = { size, points: at(e), ...(erase ? { erase: true } : {}) }; showRing(e); draw(); });
  canvas.addEventListener('pointermove', (e) => {
    if (!on) return; showRing(e); if (e.pointerId !== pid || !now) return;
    for (const c of e.getCoalescedEvents?.().length ? e.getCoalescedEvents() : [e]) { const p = at(c), q = now.points, n = q.length; if (Math.hypot((p[0] - q[n - 2]) * W(), (p[1] - q[n - 1]) * H()) >= Math.max(2, size * long() * 0.12)) q.push(p[0], p[1]); }
    draw();
  });
  const end = (e) => { if (e.pointerId !== pid) return; pid = null; const s = now; now = null; if (s && e.type !== 'pointercancel' && (!s.erase || strokes.length)) { if (closed(s)) s.fill = true; strokes.push(s); } draw(); say(); };
  canvas.addEventListener('pointerup', end); canvas.addEventListener('pointercancel', end); canvas.addEventListener('pointerleave', () => { ring.hidden = true; });
  // is anything still painted, after erasing?
  function some() {
    if (!strokes.some((s) => !s.erase)) return false; if (!strokes.some((s) => s.erase)) return true;
    const c = document.createElement('canvas'); c.width = canvas.width || 200; c.height = canvas.height || 200; const g = c.getContext('2d'); for (const s of strokes) line(g, s);
    const d = g.getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 16) if (d[i] > 128 && ++n > 6) return true; return false;
  }
  const pad = {
    el: h('div', { class: 'paintpic' }, img, canvas, ring), draw,
    get on() { return on; }, set on(v) { on = !!v; canvas.classList.toggle('on', on); ring.hidden = true; if (!on) { strokes = []; now = null; pid = null; } draw(); say(); },
    get size() { return size; }, set size(v) { size = v; erase = false; say(); }, get erase() { return erase; }, set erase(v) { erase = !!v; say(); },
    undo() { strokes.pop(); draw(); say(); }, clear() { strokes = []; draw(); say(); }, get strokes() { return on && some() ? strokes : null; }, get count() { return strokes.length; },
  };
  img.addEventListener('load', draw); if (window.ResizeObserver) new ResizeObserver(draw).observe(canvas);
  return pad;
}
// the picture with its brushes, for the "Change this picture" screen; `ask` is the text field, `go` tells the button what it will do
function paintBox(img, ask, go) {
  const tools = h('div', { class: 'painttools' }), about = h('div', { class: 'faint muted' });
  const b = (label, name, onclick, o = {}) => h('button', { type: 'button', class: 'btn sm' + (o.on ? ' primary' : ''), disabled: !!o.off, 'aria-pressed': o.on === undefined ? null : String(!!o.on), dataset: { [name]: o.value || '1' }, onclick }, label);
  const pad = paintPad(img, () => show());
  function show() {
    const has = !!pad.strokes; clear(tools);
    if (!pad.on) { tools.append(b('Paint only a part…', 'paintOn', () => { pad.on = true; })); about.textContent = 'Or say below what to change in the whole picture.'; }
    else {
      tools.append(...BRUSHES.map(([id, label, s]) => b(label, 'paintSize', () => { pad.size = s; }, { on: !pad.erase && pad.size === s, value: id })), b('Erase', 'paintErase', () => { pad.erase = !pad.erase; }, { on: pad.erase, off: !pad.count }),
        b('Undo', 'paintUndo', () => pad.undo(), { off: !pad.count }), b('Clear', 'paintClear', () => pad.clear(), { off: !pad.count }), b('Whole picture', 'paintOff', () => { pad.on = false; }));
      about.textContent = has ? 'Only this part is redrawn; the rest stays exactly the same.' : 'Paint over the thing, or draw a line around it. Go a little past its edges, and take its shadow too.';
    }
    ask.placeholder = pad.on ? 'What should be here? For example: a yellow lemon, or: make it blue. Leave this empty to remove what you painted.' : CHANGE.edit.hint;
    go?.(pad.on && !ask.value.trim() && has ? 'Remove it' : pad.on ? 'Change this part' : CHANGE.edit.go);
  }
  ask.addEventListener('input', show); pad.show = show; show();
  // what goes along with the request; asks for what is missing first
  pad.ready = () => { const s = pad.strokes; if (pad.on && !s) throw new Error('Paint over the part to change first, or press “Whole picture”.'); if (!s && !ask.value.trim()) throw new Error(CHANGE.edit.need); return s ? { paint: s } : {}; };
  pad.box = h('div', { class: 'paintbox' }, pad.el, tools, about);
  return pad;
}
