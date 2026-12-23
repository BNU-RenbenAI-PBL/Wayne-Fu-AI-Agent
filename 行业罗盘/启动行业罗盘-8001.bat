@echo off
chcp 65001 >nul
title Career Compass (port 8001)
setlocal
cd /d "%~dp0"

set PORT=8001

rem Pick the first Python that really has fastapi + uvicorn installed.
set "PY="
for %%P in (python "D:\Python3102\python.exe" py) do (
  if not defined PY (
    "%%~P" -c "import fastapi, uvicorn" >nul 2>nul
    if not errorlevel 1 set "PY=%%~P"
  )
)

if not defined PY (
  echo.
  echo [FAILED] No Python with fastapi + uvicorn was found.
  echo Install the packages first:
  echo   python -m pip install -r web\requirements.txt
  echo.
  pause
  exit /b 1
)

rem The upload endpoint needs python-multipart, otherwise FastAPI refuses to start.
"%PY%" -c "import python_multipart" >nul 2>nul
if errorlevel 1 (
  echo.
  echo [FAILED] Missing "python-multipart" ^(needed by the file upload feature^).
  echo Fix it with:
  echo   "%PY%" -m pip install python-multipart
  echo.
  pause
  exit /b 1
)

echo Starting Career Compass on port 8001 ...
echo Address: http://127.0.0.1:8001  (the browser should open by itself)
echo The server window must stay open. Press Ctrl+C to stop it.
echo.

"%PY%" "web\api.py"

if errorlevel 1 (
  echo.
  echo [FAILED] The app did not start. Common causes:
  echo   1. Port 8001 in use : set PORT=8002 ^&^& run this file again
  echo   2. Missing API key  : check that .env exists in this folder
  echo.
  pause
)
