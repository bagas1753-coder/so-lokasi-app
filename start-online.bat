@echo off
title SO Lokasi - Online Launcher (Cloudflare HTTPS)
cd /d "%~dp0"

echo ===================================================
echo     APLIKASI SO LOKASI - CLOUDFLARE LAUNCHER
echo ===================================================
echo.
echo 1. Memeriksa server backend Node.js di port 3000...
powershell -Command "if (-not (Get-NetTCPConnection -LocalPort 3000 -ErrorAction SilentlyContinue)) { Start-Process -WindowStyle Hidden node src/server.js; Start-Sleep -Seconds 2 }"

echo 2. Menghubungkan ke Cloudflare Tunnel (HTTPS Otomatis)...
node src/scripts/start-tunnel.js

pause
