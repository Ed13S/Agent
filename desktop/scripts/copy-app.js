const fs = require('fs'), path = require('path');
const src = path.join(__dirname, '..', '..', 'index.html'), dir = path.join(__dirname, '..', 'app');
fs.mkdirSync(dir, { recursive: true });
fs.copyFileSync(src, path.join(dir, 'index.html'));
console.log('Copied index.html into app/');
