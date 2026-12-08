@echo off
REM Double-click to copy Samsung Clock alarms into Google Clock.
REM Needs Python (python.org) and adb (Android Platform Tools) - see README.txt
cd /d "%~dp0"
set ADBARG=
if exist "%~dp0platform-tools\adb.exe" set ADBARG=--adb "%~dp0platform-tools\adb.exe"
where py >nul 2>nul && (py -3 port_alarms.py all %ADBARG%) || (python port_alarms.py all %ADBARG%)
echo.
pause
