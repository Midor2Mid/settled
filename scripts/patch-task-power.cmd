@echo off
REM Fix one scheduled task's power defaults, in place.
REM
REM   patch-task-power.cmd settled-archive
REM
REM schtasks /Create applies Windows' default power policy: "don't start on
REM battery, and stop if the machine goes onto battery", and schtasks exposes no
REM flags to change them. The only route is export XML, patch, reimport — which
REM is what this does, delegating the edit to patch-task-power.mjs.
REM
REM Why this is a separate script rather than a subroutine inside
REM install-task.cmd: cmd.exe resolves `call :label` by byte offset, and every
REM .cmd in this repo is LF-only, which makes those offsets wrong. The first
REM attempt at a :patch_power subroutine mis-parsed so badly that the REM lines
REM in the header ran as commands and deleted the settled-doctor task. Two
REM scripts and no labels cannot fail that way, and this one is independently
REM runnable when a task needs fixing without reinstalling anything.
REM
REM Never fatal: a task with wrong power settings still beats no task, so every
REM failure path warns and exits 0.

setlocal
set "PT=%~1"
if "%PT%"=="" (
    echo usage: patch-task-power.cmd ^<task-name^>
    exit /b 2
)

set "PATCH=%~dp0patch-task-power.mjs"
set "XML=%TEMP%\settled-task-power.xml"
set "NODE_EXE=C:\nvm4w\nodejs\node.exe"

schtasks /Query /TN "%PT%" /XML > "%XML%" 2>nul
if errorlevel 1 (
    echo.
    echo WARNING: could not export XML for "%PT%"; power defaults left as-is.
    echo It will not run on battery. Fix by hand in Task Scheduler:
    echo   Conditions tab, clear "Start the task only if the computer is on AC power".
    exit /b 0
)

"%NODE_EXE%" "%PATCH%" "%XML%"
if errorlevel 1 (
    echo WARNING: patch step failed for "%PT%"; power defaults left as-is.
    del "%XML%" 2>nul
    exit /b 0
)

schtasks /Create /TN "%PT%" /XML "%XML%" /F >nul
if errorlevel 1 (
    echo WARNING: could not reimport patched XML for "%PT%"; power defaults left as-is.
) else (
    echo Power settings applied to "%PT%": runs on battery, survives unplugging, catches up missed runs.
)
del "%XML%" 2>nul
exit /b 0
