@echo off
rem Keeps the WebPulse worker running: restarts it 10 seconds after it stops.
title WebPulse worker
cd /d "%~dp0.."
:loop
call npm run worker
echo Worker stopped - restarting in 10 seconds...
timeout /t 10 /nobreak >nul
goto loop
