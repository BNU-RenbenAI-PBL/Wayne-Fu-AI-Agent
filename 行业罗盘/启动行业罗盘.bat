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

rem The upload endpoint needs python-multipart, otherwise FastAPI refuses to start.
python -c "import python_multipart" >nul 2>nul
if errorlevel 1 (
  echo [FAILED] Missing "python-multipart" ^(needed by the file upload feature^).
  echo Fix it with:
  echo   python -m pip install python-multipart
  echo.
  pause
  exit /b 1
)

python "web\api.py"

if errorlevel 1 (
  echo.
  echo [FAILED] The app did not start. Common causes:
  echo   1. Missing packages : python -m pip install -r web\requirements.txt
  echo   2. Port 8000 in use : set PORT=8001 ^&^& python "web\api.py"
  echo   3. Missing API key  : check that .env exists in this folder
  echo.
  pause
)
