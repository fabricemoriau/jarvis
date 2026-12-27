$ErrorActionPreference = 'SilentlyContinue'
$root = Split-Path $PSScriptRoot -Parent
Set-Location $root
$log = Join-Path $root 'data\bureau.log'
$port = 3002

New-Item -ItemType Directory -Force -Path (Join-Path $root 'data') | Out-Null

function Write-Log([string]$message) {
    $line = '[{0}] {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $message
    Add-Content -Path $log -Value $line -Encoding UTF8
}

while ($true) {
    if ((Test-Path $log) -and ((Get-Item $log).Length -gt 5MB)) {
        Clear-Content -Path $log
        Write-Log 'journal purgé (5 Mo)'
    }

    $busy = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
    if ($busy) {
        Start-Sleep -Seconds 10
        continue
    }

    Write-Log 'démarrage du portail Bureau'
    & node --import tsx gateway.ts 2>&1 | ForEach-Object {
        Add-Content -Path $log -Value $_ -Encoding UTF8
    }
    Write-Log 'portail arrêté, relance dans 5 secondes'
    Start-Sleep -Seconds 5
}
