@echo off
title Agro-VPD Monitor - Avvio Locale
cd /d "%~dp0"

for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":8095 " ^| findstr "LISTENING"') do (
    taskkill /PID %%a /F >nul 2>&1
)

echo ===================================================
echo   AGRO-VPD MONITOR - AVVIO LOCALE
echo ===================================================
echo   Avvio server su http://127.0.0.1:8095 ...
echo   Alla chiusura della scheda Chrome si chiudera tutto.
echo ===================================================
echo.

start /b "" cmd /c "timeout /t 2 /nobreak >nul && start "" "http://127.0.0.1:8095/k/uhnk5yrd6k/index.html""
python execution\local_preview_server.py
