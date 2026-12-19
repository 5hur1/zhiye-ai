@echo off
setlocal
cd /d "%~dp0"
chcp 65001 >nul
title Zhiye AI - 127.0.0.1:18765
set PYTHONUTF8=1
py -3 -c "import sys;sys.exit(sys.version_info < (3,10))" >nul 2>&1
if not errorlevel 1 goto usepy
python -c "import sys;sys.exit(sys.version_info < (3,10))" >nul 2>&1
if not errorlevel 1 goto usepython
echo Please install Python 3.10 or later from https://www.python.org/downloads/windows/
echo Enable "Add Python to PATH" during setup.
pause
exit /b 1
:usepy
py -3 -B server.py %*
goto done
:usepython
python -B server.py %*
:done
if errorlevel 1 pause