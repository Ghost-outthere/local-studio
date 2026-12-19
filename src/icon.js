// The app icon: the pictures drawn by build/render-icon.js (black square, silver "A" and "I", green "S"), kept in src/assets.
const fs = require('fs');
const path = require('path');

const SIZES = [16, 24, 32, 48, 64, 96, 128, 192, 256, 512];
const cache = new Map();

// png(size) gives the picture of exactly that size, or the nearest bigger one (the biggest if none is bigger)
function png(size) {
  const want = SIZES.find((s) => s >= size) || SIZES[SIZES.length - 1];
  if (!cache.has(want)) cache.set(want, fs.readFileSync(path.join(__dirname, 'assets', `icon-${want}.png`)));
  return cache.get(want);
}

module.exports = { png, SIZES };
