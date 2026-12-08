' Double-click to start Local Studio without a console window.
Set sh = CreateObject("WScript.Shell")
dir = Left(WScript.ScriptFullName, InStrRev(WScript.ScriptFullName, "\"))
sh.CurrentDirectory = dir
sh.Run """" & dir & "node_modules\electron\dist\electron.exe"" .", 0, False
