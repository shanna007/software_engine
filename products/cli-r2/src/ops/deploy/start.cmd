@echo off
rem P2.T14 FR-16 one-click resilient launcher for Windows.
rem Usage:  set DB_PATH=.\data\app.db  &&  src\ops\deploy\start.cmd
rem The supervisor restarts src\web\server.mjs automatically after a crash
rem and waits for /healthz + /readyz before reporting the deployment ready.
if "%DB_PATH%"=="" (
  echo DB_PATH is required, e.g. set DB_PATH=.\data\app.db
  exit /b 1
)
cd /d "%~dp0..\..\.."
node src\ops\start.mjs %*
