const fs = require('fs');
const path = require('path');

const dir = path.join(__dirname, '..', 'public', 'icons');
fs.mkdirSync(dir, { recursive: true });

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

const pngPath = path.join(dir, 'app-icon.png');
fs.writeFileSync(pngPath, png);
fs.writeFileSync(path.join(dir, 'favicon.ico'), png);
fs.writeFileSync(path.join(dir, 'apple-touch-icon.png'), png);
console.log('Wrote icons to', dir);
