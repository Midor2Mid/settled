' Launches doctor.cmd with no visible console window, for the same reason
' archive-hidden.vbs exists: a scheduled task running as the logged-on user
' shows a console every time it fires, and the alternative (run whether logged
' on or not) means storing account credentials in Task Scheduler.
Dim shell, here, cmd
Set shell = CreateObject("WScript.Shell")
here = Left(WScript.ScriptFullName, InStrRev(WScript.ScriptFullName, "\"))
cmd = """" & here & "doctor.cmd" & """"
shell.Run cmd, 0, False
