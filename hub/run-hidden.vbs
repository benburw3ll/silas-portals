' Runs a program with its console hidden (window style 0), the way start-hub.vbs starts the hub. Args: <exe> [args...]
' A console that starts hidden is never handed to Windows Terminal, so widgets get no terminal window in Alt+Tab.
Dim cmd, i, a
For i = 0 To WScript.Arguments.Count - 1
  a = WScript.Arguments(i)
  If a = "" Or InStr(a, " ") > 0 Then a = """" & a & """"
  cmd = cmd & " " & a
Next
CreateObject("WScript.Shell").Run Mid(cmd, 2), 0, False
