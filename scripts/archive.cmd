@echo off
REM settled archive — scheduled run.
REM
REM Writes only the LAST run's output here; the durable per-run history lives in
REM the archive itself under _runs\*.json, so this log can never grow unbounded.
REM
REM Node path is C:\nvm4w\nodejs (nvm4w's "current" symlink), which stays valid
REM across node version switches. Change it here if node moves.

set "NODE_EXE=C:\nvm4w\nodejs\node.exe"
set "CLI=%~dp0..\dist\cli.js"
set "LOGDIR=%LOCALAPPDATA%\settled"

if not exist "%LOGDIR%" mkdir "%LOGDIR%"

echo [%DATE% %TIME%] settled archive starting > "%LOGDIR%\archive-last-run.log"
"%NODE_EXE%" "%CLI%" archive >> "%LOGDIR%\archive-last-run.log" 2>&1
echo [%DATE% %TIME%] exit code %ERRORLEVEL% >> "%LOGDIR%\archive-last-run.log"
exit /b %ERRORLEVEL%
