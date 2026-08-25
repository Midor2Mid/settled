@echo off
REM Registers the hourly settled archive task. Re-run any time — it replaces.
REM
REM Uninstall:  schtasks /Delete /TN "settled-archive" /F
REM Run now:    schtasks /Run    /TN "settled-archive"
REM Inspect:    schtasks /Query  /TN "settled-archive" /V /FO LIST
REM Last run:   type %LOCALAPPDATA%\settled\archive-last-run.log

setlocal
set "TASK=settled-archive"
set "VBS=%~dp0archive-hidden.vbs"
set "PATCH=%~dp0patch-task-power.mjs"
set "XML=%TEMP%\settled-archive-task.xml"
set "NODE_EXE=C:\nvm4w\nodejs\node.exe"

REM Step 1: create it. Runs as the logged-on user with no stored credentials,
REM hence the .vbs shim to keep the console window hidden. /RL LIMITED because
REM copying files needs no elevation and this must never run as admin.
schtasks /Create /TN "%TASK%" /SC HOURLY /RL LIMITED /F /TR "wscript.exe //nologo \"%VBS%\""
if errorlevel 1 (
    echo.
    echo FAILED to create "%TASK%".
    exit /b 1
)

REM Step 2: fix the power defaults. schtasks has no flags for these, so export,
REM patch, reimport. Without this the task refuses to start on battery and stops
REM if the machine unplugs — silently losing exactly the sessions done on battery.
schtasks /Query /TN "%TASK%" /XML > "%XML%" 2>nul
if errorlevel 1 (
    echo.
    echo WARNING: could not export task XML; power defaults left as-is.
    echo The task will not run on battery. Fix by hand in Task Scheduler:
    echo   Conditions tab, clear "Start the task only if the computer is on AC power".
    exit /b 0
)

"%NODE_EXE%" "%PATCH%" "%XML%"
if errorlevel 1 (
    echo WARNING: patch step failed; power defaults left as-is.
    del "%XML%" 2>nul
    exit /b 0
)

schtasks /Create /TN "%TASK%" /XML "%XML%" /F >nul
if errorlevel 1 (
    echo WARNING: could not reimport patched XML; power defaults left as-is.
) else (
    echo Power settings applied: runs on battery, survives unplugging, catches up missed runs.
)
del "%XML%" 2>nul

REM Step 3: the health check. Daily rather than hourly - the archiver's own log
REM is the fast signal; this is the one that notices the archiver stopped.
set "DTASK=settled-doctor"
set "DVBS=%~dp0doctor-hidden.vbs"
schtasks /Create /TN "%DTASK%" /SC DAILY /ST 09:00 /RL LIMITED /F /TR "wscript.exe //nologo \"%DVBS%\"" >nul
if errorlevel 1 (
    echo WARNING: could not register "%DTASK%".
) else (
    echo Registered "%DTASK%" — daily at 09:00.
)

echo.
echo Registered "%TASK%" — hourly.
echo   Last run output: %%LOCALAPPDATA%%\settled\archive-last-run.log
echo   Per-run history: %%LOCALAPPDATA%%\settled\archive\_runs\
exit /b 0
