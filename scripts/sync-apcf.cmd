@echo off
setlocal
cd /d "%~dp0.."
call npm run sync:apcf -- %*
echo.
pause
