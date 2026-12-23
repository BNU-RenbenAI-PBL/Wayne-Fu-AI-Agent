@echo off
chcp 65001 >nul
title Career Compass
setlocal
cd /d "%~dp0"

where python >nul 2>nul
if errorlevel 1 (
  echo.
  echo [FAILED] Python was not found on PATH.
  echo Install Python 3.10+ and tick "Add python.exe to PATH", then try again.
  echo.
  pause
  exit /b 1
)

echo Starting Career Compass ...
echo The server window must stay open. Press Ctrl+C to stop it.
echo.

python api.py

if errorlevel 1 (
  echo.
  echo [FAILED] The app did not start. Common causes:
  echo   1. Missing packages : python -m pip install -r requirements.txt
  echo   2. Port 8000 in use : set PORT=8001 ^&^& python api.py
  echo   3. Missing API key  : check ..\.env
  echo.
  pause
)
