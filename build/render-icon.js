// Draws the app icon (black square, metallic silver "A" and "I", metallic green "S") and saves it as PNGs.
// Run once with:  node_modules/.bin/electron build/render-icon.js   (the PNGs are kept in src/assets)
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const SIZES = [16, 24, 32, 48, 64, 96, 128, 192, 256, 512];
const out = path.join(__dirname, '..', 'src', 'assets');

const PAGE = `<!doctype html><body><script>
const FONT = "900 455px 'Arial Black', 'Segoe UI Black', Arial, sans-serif";
function svg() {
  const c = document.createElement('canvas').getContext('2d'); c.font = FONT;
  const w = (t) => c.measureText(t).width, gap = 24;
  const ws = ['A', 'I', 'S'].map(w), total = ws[0] + ws[1] + ws[2] + gap * 2;
  let x = (1024 - total) / 2; const xs = [];
  for (const k of ws) { xs.push(x); x += k + gap; }
  const cap = 0.716 * 455, y = 512 + cap / 2; // centred on the square
  const stops = (a) => a.map(([o, col]) => '<stop offset="' + o + '" stop-color="' + col + '"/>').join('');
  const silver = [[0, '#fbfcfd'], [0.22, '#c9ced4'], [0.46, '#6f767f'], [0.5, '#3f444b'], [0.56, '#aab1b9'], [0.8, '#e6eaee'], [1, '#9aa1a9']];
  const green = [[0, '#e4ffee'], [0.22, '#4be28c'], [0.46, '#0c8a45'], [0.5, '#06512a'], [0.56, '#22b565'], [0.8, '#7df5b0'], [1, '#12924c']];
  const txt = (ch, i, fill) => '<text x="' + xs[i] + '" y="' + y + '" font="' + FONT + '" style="font:' + FONT + '" fill="' + fill + '" stroke="#0b0c0d" stroke-width="10" paint-order="stroke" stroke-linejoin="round">' + ch + '</text>';
  const shine = (ch, i) => '<text x="' + xs[i] + '" y="' + (y - 4) + '" style="font:' + FONT + '" fill="none" stroke="#ffffff" stroke-opacity="0.35" stroke-width="3" clip-path="url(#top)">' + ch + '</text>';
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">' +
    '<defs>' +
    '<linearGradient id="si" gradientUnits="userSpaceOnUse" x1="0" y1="' + (y - cap) + '" x2="0" y2="' + y + '">' + stops(silver) + '</linearGradient>' +
    '<linearGradient id="gr" gradientUnits="userSpaceOnUse" x1="0" y1="' + (y - cap) + '" x2="0" y2="' + y + '">' + stops(green) + '</linearGradient>' +
    '<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#101113"/><stop offset="1" stop-color="#000"/></linearGradient>' +
    '<clipPath id="top"><rect x="0" y="0" width="1024" height="' + (y - cap / 2) + '"/></clipPath>' +
    '</defs>' +
    '<rect width="1024" height="1024" rx="225" fill="url(#bg)"/>' +
    '<rect x="6" y="6" width="1012" height="1012" rx="220" fill="none" stroke="#3b3f45" stroke-width="5"/>' +
    txt('A', 0, 'url(#si)') + txt('I', 1, 'url(#si)') + txt('S', 2, 'url(#gr)') +
    shine('A', 0) + shine('I', 1) + shine('S', 2) +
    '</svg>';
}
async function draw(size) {
  const img = new Image();
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg());
  await img.decode();
  const cv = document.createElement('canvas'); cv.width = cv.height = size;
  const g = cv.getContext('2d'); g.imageSmoothingQuality = 'high';
  g.drawImage(img, 0, 0, size, size);
  return cv.toDataURL('image/png');
}
</script></body>`;

app.whenReady().then(async () => {
  try {
  const win = new BrowserWindow({ show: false, width: 1100, height: 1100, webPreferences: { offscreen: true } });
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(PAGE));
  fs.mkdirSync(out, { recursive: true });
  for (const s of [...SIZES, 1024]) {
    const url = await win.webContents.executeJavaScript(`draw(${s})`, true);
    const buf = Buffer.from(url.split(',')[1], 'base64');
    fs.writeFileSync(s === 1024 ? path.join(__dirname, 'icon-preview.png') : path.join(out, `icon-${s}.png`), buf);
  }
  } catch (e) { console.error('icon failed:', e && (e.message || JSON.stringify(e))); process.exitCode = 1; }
  app.quit();
});
