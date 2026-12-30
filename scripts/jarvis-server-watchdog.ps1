# JARVIS server watchdog.
# Keeps exactly one bun server.ts listening on port 3000.
# Started at logon by a Scheduled Task (fallback: Startup folder shortcut).
# ASCII only: Windows PowerShell 5.1 misreads UTF-8 without BOM.

$ErrorActionPreference = 'Continue'

$repo    = 'C:\Users\fabri\AndroidStudioProjects\jarvis'
$bun     = 'C:\Users\fabri\.bun\bin\bun.exe'
$logDir  = 'C:\Users\fabri\AppData\Local\Temp\opencode'
$logOut  = Join-Path $logDir 'jarvis-server.out.log'
$logErr  = Join-Path $logDir 'jarvis-server.err.log'
$lockFile = Join-Path $logDir 'jarvis-watchdog.lock'
$port    = 3000
$staleSeconds = 45
# Logs uniques par demarrage : Start-Process echoue si un ancien processus
# ecrit encore dans le meme fichier, ce qui empechait le redemarrage.
$bootTag = Get-Date -Format 'yyyyMMdd-HHmmss'
$logOutBoot = Join-Path $logDir "jarvis-server-$bootTag.out.log"
$logErrBoot = Join-Path $logDir "jarvis-server-$bootTag.err.log"

$env:PORT = "$port"

New-Item -ItemType Directory -Force -Path $logDir | Out-Null

# Single instance: hold an exclusive lock for the whole lifetime.
try {
    $lock = [System.IO.File]::Open($lockFile, 'OpenOrCreate', 'ReadWrite', 'None')
} catch {
    exit 0
}

function Get-Listener {
    try {
        return @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction Stop)
    } catch {
        return @()
    }
}

function Get-ServerProcesses {
    return @(
        Get-CimInstance Win32_Process -Filter "Name='bun.exe'" -ErrorAction SilentlyContinue |
            Where-Object { $_.CommandLine -like '*server.ts*' }
    )
}

while ($true) {
    $listener = Get-Listener
    if ($listener.Count -eq 0) {
        $procs = Get-ServerProcesses
        if ($procs.Count -eq 0) {
            Start-Process -FilePath $bun `
                -ArgumentList 'server.ts' `
                -WorkingDirectory $repo `
                -RedirectStandardOutput $logOutBoot `
                -RedirectStandardError $logErrBoot `
                -WindowStyle Hidden
        } else {
            # A bun process exists but nothing listens: give it time, then replace it.
            $now = Get-Date
            foreach ($p in $procs) {
                $age = ($now - $p.CreationDate).TotalSeconds
                if ($age -gt $staleSeconds) {
                    Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
                }
            }
        }
    }
    Start-Sleep -Seconds 15
}
