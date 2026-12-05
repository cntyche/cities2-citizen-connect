const fs = require('node:fs');
const path = require('node:path');
const gameDir = process.env.CS2_GAME_DIR;
if (!gameDir) throw new Error('Set CS2_GAME_DIR to the game installation directory.');
const text = fs.readFileSync(path.join(gameDir, 'Cities2_Data', 'Content', 'Game', 'UI', 'index.js'), 'utf8');
for (const key of ['chirper.Chirp', 'LINK_${', 'function sd', 'ChirpMessage']) {
  const at = text.indexOf(key);
  console.log(key + ': ' + (at >= 0 ? text.slice(Math.max(0, at - 300), at + 1600) : 'not found'));
}
const matches = [...text.matchAll(/messageId.{0,450}/g)].slice(-15);
for (const match of matches) console.log(match[0]);
