// Packs the icon pictures in src/assets into build/icon.ico (several sizes, so Windows picks a sharp one). Run automatically before `npm run dist`.
const icon = require('../src/icon'), fs = require('fs'), path = require('path');
const sizes = icon.SIZES.filter((s) => s <= 256);
const pngs = sizes.map((s) => icon.png(s));
const head = Buffer.alloc(6);
head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
let offset = 6 + 16 * sizes.length;
const dir = sizes.map((s, i) => {
  const e = Buffer.alloc(16);
  e[0] = s === 256 ? 0 : s; e[1] = s === 256 ? 0 : s; e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6);
  e.writeUInt32LE(pngs[i].length, 8); e.writeUInt32LE(offset, 12); offset += pngs[i].length;
  return e;
});
fs.writeFileSync(path.join(__dirname, 'icon.ico'), Buffer.concat([head, ...dir, ...pngs]));
