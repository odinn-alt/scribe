' Starts the Scribe server with no window, logging to %LOCALAPPDATA%\Scribe\server.log.
' Used by the "Scribe server" logon task (runbook, docs/wiki/05-runbook.md).
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
root = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
logDir = sh.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\Scribe"
If Not fso.FolderExists(logDir) Then fso.CreateFolder(logDir)
sh.CurrentDirectory = root
sh.Run "cmd /c node server\server.mjs >> """ & logDir & "\server.log"" 2>&1", 0, False
