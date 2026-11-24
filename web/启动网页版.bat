@echo off
chcp 65001 >nul
title QimoTongxing Web
cd /d "%~dp0"
python api.py
if errorlevel 1 (
  echo.
  echo [FAILED] missing fastapi?  python -m pip install fastapi uvicorn
  echo [FAILED] port busy?      set PORT=8001 ^&^& python api.py
  echo.
  pause
)
