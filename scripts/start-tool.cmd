@echo off
rem Starts the whole tool for the team: worker (own window) + website on port 8765, reachable from the office network.
rem Auto-start: put a shortcut to this file in the Startup folder (Win+R, shell:startup). Close both windows to stop.
title WebPulse website
cd /d "%~dp0.."
start "WebPulse worker" /min cmd /c "%~dp0worker-loop.cmd"
echo Building the website (about 1 minute)...
call npm run build
:loop
call npx next start -p 8765 -H 0.0.0.0
echo Website stopped - restarting in 10 seconds...
timeout /t 10 /nobreak >nul
goto loop
