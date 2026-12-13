@echo off
rem AI Job Search dashboard - start it in this window (close the window to stop it).
chcp 65001 >nul
cd /d "%~dp0.."
title AI Job Search dashboard
echo.
echo   AI Job Search dashboard: http://127.0.0.1:8765/
echo   Keep this window open while you use it. Close it to stop.
echo   (To run it in the background at every login: install-autostart.bat)
echo.
where py >nul 2>nul
if %errorlevel%==0 (
  py -3 dashboard\server.py %*
) else (
  python dashboard\server.py %*
)
if errorlevel 1 (
  echo.
  echo   Python 3.10+ was not found or the dashboard stopped with an error.
  echo   Install Python from https://www.python.org/downloads/ and tick "Add python.exe to PATH".
  pause
)
