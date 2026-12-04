@echo off
setlocal
title SONORA — Installer, Builder & Launcher

echo ============================================================
echo   SONORA — Interactive Acoustic Engineering Studio
echo   Installing dependencies, building, and launching servers
echo ============================================================
echo.

set "ROOT_DIR=%~dp0"

echo [1/4] Installing Python backend dependencies...
cd /d "%ROOT_DIR%backend"
python -m pip install -r requirements.txt
if errorlevel 1 (
    echo [ERROR] Failed to install Python dependencies.
    pause
    exit /b 1
)

echo.
echo [2/4] Installing Frontend Node dependencies...
cd /d "%ROOT_DIR%frontend"
call npm.cmd install
if errorlevel 1 (
    echo [ERROR] Failed to install frontend dependencies.
    pause
    exit /b 1
)

echo.
echo [3/4] Compiling TypeScript & building Vite bundle...
call npm.cmd run build
if errorlevel 1 (
    echo [ERROR] Frontend build failed.
    pause
    exit /b 1
)

echo.
echo [4/4] Starting SONORA Backend & Frontend servers...
start "SONORA Backend (FastAPI)" cmd /k "cd /d "%ROOT_DIR%backend" && python -m uvicorn app.main:app --host 127.0.0.1 --port 8000"
start "SONORA Frontend (Vite)" cmd /k "cd /d "%ROOT_DIR%frontend" && npm.cmd run dev -- --host 127.0.0.1 --port 5173"

echo.
echo ============================================================
echo   SONORA IS RUNNING!
echo.
echo   Frontend App:   http://127.0.0.1:5173/
echo   Backend API:    http://127.0.0.1:8000/
echo   API Docs:       http://127.0.0.1:8000/docs
echo ============================================================
echo.
pause
