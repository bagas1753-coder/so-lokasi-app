const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const cloudflaredBin = path.join(__dirname, '..', '..', 'cloudflared.exe');

if (!fs.existsSync(cloudflaredBin)) {
  console.error('Binary cloudflared.exe tidak ditemukan di folder root.');
  process.exit(1);
}

console.log('Menghubungkan aplikasi ke Cloudflare Tunnel (HTTPS Gratis)...');

const child = spawn(cloudflaredBin, ['tunnel', '--url', 'http://127.0.0.1:3000'], {
  stdio: ['ignore', 'pipe', 'pipe']
});

let foundUrl = false;

function processOutput(data) {
  const text = data.toString();
  const match = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
  if (match && !foundUrl) {
    foundUrl = true;
    const tunnelUrl = match[0];
    fs.writeFileSync(path.join(__dirname, '..', '..', 'public_url.txt'), tunnelUrl);
    console.log('\n======================================================');
    console.log('🚀 APLIKASI SO LOKASI BERHASIL ONLINE VIA CLOUDFLARE!');
    console.log('======================================================');
    console.log(`\n👉 LINK HTTPS (Bisa dibuka dari HP/Laptop mana saja):`);
    console.log(`   ${tunnelUrl}`);
    console.log('\nFitur:');
    console.log(' - 100% Gratis & Tanpa Kartu Kredit');
    console.log(' - SSL/HTTPS Aktif Otomatis (Kamera Scanner HP Langsung Berfungsi)');
    console.log(' - Database SQLite Aman & Tersimpan di Laptop Ini');
    console.log('======================================================\n');
  }
}

child.stdout.on('data', processOutput);
child.stderr.on('data', processOutput);

child.on('close', (code) => {
  console.log(`Cloudflare Tunnel ditutup (code: ${code})`);
});

process.on('SIGINT', () => {
  child.kill();
  process.exit(0);
});
