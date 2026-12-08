// Generates build/icon.ico (PNG-in-ICO) from the runtime icon. Run automatically before `npm run dist`.
const icon = require('../src/icon'), fs = require('fs'), path = require('path');
const png = icon.png(256);
const h = Buffer.alloc(22);
h.writeUInt16LE(1, 2); h.writeUInt16LE(1, 4); h.writeUInt16LE(1, 10); h.writeUInt16LE(32, 12); h.writeUInt32LE(png.length, 14); h.writeUInt32LE(22, 18);
fs.writeFileSync(path.join(__dirname, 'icon.ico'), Buffer.concat([h, png]));
