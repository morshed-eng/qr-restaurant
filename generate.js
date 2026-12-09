// Usage: node generate.js <restaurant-slug> <tables> <frontend-url>
// Example: node generate.js demo 10 https://yourname.github.io/qr-restaurant
const QRCode = require('qrcode');
const fs = require('fs');

const slug = process.argv[2] || 'demo';
const tables = parseInt(process.argv[3] || '10', 10);
const base = (process.argv[4] || 'https://YOURNAME.github.io/qr-restaurant').replace(/\/$/, '');

fs.mkdirSync('qrcodes', { recursive: true });
(async () => {
  for (let t = 1; t <= tables; t++) {
    const url = `${base}/index.html?r=${slug}&table=${t}`;
    await QRCode.toFile(`qrcodes/${slug}-table-${t}.png`, url, { width: 600, margin: 2 });
    console.log(`Table ${t}: ${url}`);
  }
  console.log(`\nDone. ${tables} QR codes saved in ./qrcodes`);
})();
