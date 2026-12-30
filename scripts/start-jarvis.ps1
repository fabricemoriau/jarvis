# Démarre le serveur JARVIS une seule fois, sans fenêtre.
# Appelé par la tâche planifiée « JARVIS Server » à l'ouverture de session.
# Ne fait rien si le port 3000 écoute déjà : aucun doublon.

$ErrorActionPreference = 'Stop'
$root = 'C:\Users\fabri\AndroidStudioProjects\jarvis'
$bun = 'C:\Users\fabri\.bun\bin\bun.exe'
$logDir = Join-Path $root 'data\logs'
$log = Join-Path $logDir 'server.log'

New-Item -ItemType Directory -Force -Path $logDir | Out-Null

$listener = Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue
if ($listener) {
  "[$(Get-Date -Format o)] Serveur déjà actif : rien à faire." | Out-File -FilePath $log -Append -Encoding UTF8
  exit 0
}

Set-Location $root
"[$(Get-Date -Format o)] Démarrage du serveur JARVIS." | Out-File -FilePath $log -Append -Encoding UTF8
# Bloquant : la tâche reste active tant que le serveur vit, et Task Scheduler
# peut le relancer si bun se termine en erreur.
& $bun server.ts *>> $log
exit $LASTEXITCODE
