@echo off
REM Registers the hourly settled archive task and its daily health check.
REM Re-run any time - it replaces both.
REM
REM Uninstall:  schtasks /Delete /TN "settled-archive" /F
REM             schtasks /Delete /TN "settled-doctor"  /F
REM Run now:    schtasks /Run    /TN "settled-archive"
REM Inspect:    schtasks /Query  /TN "settled-archive" /V /FO LIST
REM Last run:   type %LOCALAPPDATA%\settled\archive-last-run.log
REM             type %LOCALAPPDATA%\settled\doctor-last-run.log

setlocal
set "TASK=settled-archive"
set "VBS=%~dp0archive-hidden.vbs"
set "DTASK=settled-doctor"
set "DVBS=%~dp0doctor-hidden.vbs"
set "POWER=%~dp0patch-task-power.cmd"

REM Step 1: the archiver. Runs as the logged-on user with no stored credentials,
REM hence the .vbs shim to keep the console window hidden. /RL LIMITED because
REM copying files needs no elevation and this must never run as admin.
schtasks /Create /TN "%TASK%" /SC HOURLY /RL LIMITED /F /TR "wscript.exe //nologo \"%VBS%\""
if errorlevel 1 (
    echo.
    echo FAILED to create "%TASK%".
    exit /b 1
)
call "%POWER%" "%TASK%"

REM Step 2: the health check. Daily rather than hourly - the archiver's own log
REM is the fast signal; this is the one that notices the archiver stopped.
schtasks /Create /TN "%DTASK%" /SC DAILY /ST 09:00 /RL LIMITED /F /TR "wscript.exe //nologo \"%DVBS%\"" >nul
if errorlevel 1 (
    echo WARNING: could not register "%DTASK%".
) else (
    echo Registered "%DTASK%" - daily at 09:00.
)

REM The watchdog needs the same power treatment as the job it watches, and for
REM five days it did not have it. Registered 2026-08-25 without this line, it
REM kept Windows' "don't start on battery" default and silently skipped every
REM 09:00 the machine happened to be unplugged: last clean run 2026-08-30, then
REM 0x800710E0 - "the operator or administrator has refused the request", which
REM is what Task Scheduler reports when a power condition blocks the start - on
REM 2026-09-03. The archiver was patched from the first version because losing
REM sessions was the obvious risk; nobody asked what watches the watchman. A
REM health check that goes quiet when it fails is worse than none, because its
REM silence is indistinguishable from good news.
call "%POWER%" "%DTASK%"

echo.
echo Registered "%TASK%" - hourly.
echo   Last run output: %%LOCALAPPDATA%%\settled\archive-last-run.log
echo   Per-run history: %%LOCALAPPDATA%%\settled\archive\_runs\
exit /b 0
