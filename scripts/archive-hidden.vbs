' Launches archive.cmd with no visible console window.
'
' Why this shim exists: a scheduled task running as the logged-on user shows a
' console window every time it fires. Hourly, forever, that is intolerable.
' Running "whether the user is logged on or not" would hide it but requires
' storing account credentials in Task Scheduler, which is worse. This is the
' cheapest option that needs no password and shows nothing.

Dim shell, here, cmd
Set shell = CreateObject("WScript.Shell")
here = Left(WScript.ScriptFullName, InStrRev(WScript.ScriptFullName, "\"))
cmd = """" & here & "archive.cmd" & """"

' 0 = hidden window, False = do not wait for it to finish
shell.Run cmd, 0, False
