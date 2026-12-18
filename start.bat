@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Download the LTS version from https://nodejs.org, install it, then run this again.
  pause
  exit /b
)
if "%PORT%"=="" set PORT=3000
start "" http://localhost:%PORT%
node server.js
pause
