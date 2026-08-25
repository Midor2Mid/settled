@echo off
REM settled doctor - scheduled health check for the archiver.
REM
REM Writes a report every run, and on failure ALSO leaves a marker file that is
REM not overwritten by later healthy runs. A health check whose only output is a
REM log you never open has the same value as no health check: the point is that a
REM problem leaves something behind you will trip over.
REM
REM Uninstall: schtasks /Delete /TN "settled-doctor" /F
REM Run now:   schtasks /Run    /TN "settled-doctor"

set "NODE_EXE=C:\nvm4w\nodejs\node.exe"
set "CLI=%~dp0..\dist\cli.js"
set "LOGDIR=%LOCALAPPDATA%\settled"

if not exist "%LOGDIR%" mkdir "%LOGDIR%"

echo [%DATE% %TIME%] settled doctor > "%LOGDIR%\doctor-last-run.log"
"%NODE_EXE%" "%CLI%" doctor >> "%LOGDIR%\doctor-last-run.log" 2>&1
set "RC=%ERRORLEVEL%"
echo [%DATE% %TIME%] exit code %RC% >> "%LOGDIR%\doctor-last-run.log"

if not "%RC%"=="0" (
    REM Append, never overwrite: the history of failures is the signal, and a
    REM single bad night should still be visible a week later.
    echo [%DATE% %TIME%] ARCHIVER UNHEALTHY - see doctor-last-run.log >> "%LOGDIR%\ARCHIVER-UNHEALTHY.txt"
    type "%LOGDIR%\doctor-last-run.log" >> "%LOGDIR%\ARCHIVER-UNHEALTHY.txt"
)

exit /b %RC%
