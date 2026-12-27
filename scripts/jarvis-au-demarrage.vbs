' Demarre JARVIS a l'ouverture de session, sans fenetre visible.
' Le script PowerShell ne lance rien si le port 3000 ecoute deja.
Set shell = CreateObject("WScript.Shell")
shell.Run "powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File ""C:\Users\fabri\AndroidStudioProjects\jarvis\scripts\start-jarvis.ps1""", 0, False
