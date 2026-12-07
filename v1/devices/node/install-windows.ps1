# Installs Neon on this Windows PC. Run once, as the logged-in user (the code comes from Settings > Devices):
#   powershell -ExecutionPolicy Bypass -File install-windows.ps1 -NeonUrl https://neon.example.com -Code 1234-5678
# Leave both out to reinstall or update an already paired PC. Add -NodeOnly for the node alone, without the tray app.
# By default Neon is ONE app: the tray app (quick chat, quick note, the full window), which runs the node as its child and starts it
# again whenever it stops. It expects the tray app beside this folder (..\tray: main.js, link.js, package.json, icons), as in the repo.
# What it does (and nothing else):
#   1. pairs this PC (first time) and keeps the agent in  %USERPROFILE%\neon-node\   (agent.mjs, lib, ops, sandbox-iso.sh, neon-guard.ps1)
#      An upgrade stops the old tray-app layout in %USERPROFILE%\tray-app\ (and its node child) before starting the new tray.
#      If both -NeonUrl and -Code are supplied while already paired, it moves the old .neon-node\ aside to a timestamped backup
#      and pairs again; with neither supplied, it updates in place as before.
#   2. restricts %USERPROFILE%\.neon-node\ (it holds this device's token) to this user only
#   3. tray (default): copies the tray app to %USERPROFILE%\neon-tray\, runs npm install there if Electron is missing, removes the
#      old "NeonNode" task, and registers a task "NeonTray" that starts the app at logon
#      -NodeOnly: registers a task "NeonNode" that starts the agent hidden at logon and restarts it if it stops (and removes NeonTray)
#   logs: %USERPROFILE%\.neon-node\agent.log (the node; with the tray also [tray] lines for starts and exits) and tray.log
# Undo:
#   Unregister-ScheduledTask -TaskName NeonTray -Confirm:$false; Unregister-ScheduledTask -TaskName NeonNode -Confirm:$false
#   Remove-Item -Recurse $env:USERPROFILE\neon-node, $env:USERPROFILE\neon-tray, $env:USERPROFILE\.neon-node, $env:USERPROFILE\neon-install
#   A re-pair leaves the old config in %USERPROFILE%\.neon-node.bak-yyyyMMdd-HHmmss (restore it manually to undo the re-pair; backups are never overwritten or deleted by this script).
param([string]$NeonUrl, [string]$Code, [switch]$NodeOnly)
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$dest = Join-Path $env:USERPROFILE 'neon-node'
$cfgDir = Join-Path $env:USERPROFILE '.neon-node'
$traySrc = Join-Path (Split-Path -Parent $here) 'tray'
$trayDest = Join-Path $env:USERPROFILE 'neon-tray'
if (-not $NodeOnly -and -not (Test-Path (Join-Path $traySrc 'main.js'))) { throw "missing $traySrc\main.js (copy the tray folder beside this one, or run with -NodeOnly)" }
$rePairWanted = $NeonUrl -and $Code -and (Test-Path (Join-Path $cfgDir 'config.json'))
New-Item -ItemType Directory -Force -Path $dest | Out-Null
Remove-Item -Recurse -Force (Join-Path $dest 'lib'), (Join-Path $dest 'ops') -ErrorAction SilentlyContinue
Copy-Item (Join-Path $here 'agent.mjs'), (Join-Path $here 'lib'), (Join-Path $here 'ops'), (Join-Path $here 'sandbox-iso.sh'), (Join-Path $here 'neon-guard.ps1') -Destination $dest -Recurse -Force
$node = (Get-Command node -ErrorAction Stop).Source

# stop whichever way Neon ran before, and end any agent (or tray app) still running, so an update never keeps old code or two links
foreach ($t in 'NeonNode', 'NeonTray') { Stop-ScheduledTask -TaskName $t -ErrorAction SilentlyContinue }
Get-CimInstance Win32_Process | Where-Object {
  (($_.Name -eq 'node.exe' -or $_.Name -eq 'electron.exe') -and $_.CommandLine -like '*neon-node*agent.mjs*') -or
  ($_.Name -eq 'electron.exe' -and $_.CommandLine -like '*neon-tray*') -or
  (($_.Name -eq 'node.exe' -or $_.Name -eq 'electron.exe') -and
    ($_.CommandLine -like '*\tray-app\*' -or $_.Path -like '*\tray-app\*'))
} | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Seconds 2

if ($rePairWanted) {
  $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
  $backup = Join-Path $env:USERPROFILE ".neon-node.bak-$stamp"
  $n = 1
  while (Test-Path $backup) {
    $backup = Join-Path $env:USERPROFILE ".neon-node.bak-$stamp-$n"
    $n++
  }
  Move-Item -Path $cfgDir -Destination $backup
  Write-Output "moved old pairing: $cfgDir -> $backup"
}
New-Item -ItemType Directory -Force -Path $cfgDir | Out-Null
if (-not (Test-Path (Join-Path $cfgDir 'config.json'))) {
  if (-not $NeonUrl -or -not $Code) { throw 'not paired yet: run with -NeonUrl <Neon address> -Code <pairing code>' }
  & $node (Join-Path $dest 'agent.mjs') pair $NeonUrl $Code
  if ($LASTEXITCODE -ne 0) { throw 'pairing failed (see the message above)' }
}
icacls $cfgDir /inheritance:r /grant:r "$($env:USERNAME):(OI)(CI)F" | Out-Null
$log = Join-Path $cfgDir 'agent.log'
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME

if ($NodeOnly) {
  if (Get-ScheduledTask -TaskName 'NeonTray' -ErrorAction SilentlyContinue) { Unregister-ScheduledTask -TaskName 'NeonTray' -Confirm:$false }
  $cmd = "& '$node' '$dest\agent.mjs' *>> '$log'"
  $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-WindowStyle Hidden -NoProfile -ExecutionPolicy Bypass -Command `"$cmd`""
  $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
  Register-ScheduledTask -TaskName 'NeonNode' -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
  Start-ScheduledTask -TaskName 'NeonNode'
  Write-Output "installed: task NeonNode started; node at $node; log $log"
  return
}

New-Item -ItemType Directory -Force -Path $trayDest | Out-Null
Copy-Item (Join-Path $traySrc '*') -Destination $trayDest -Recurse -Force -Exclude 'node_modules'
$exe = Join-Path $trayDest 'node_modules\electron\dist\electron.exe'
if (-not (Test-Path $exe)) { Push-Location $trayDest; try { npm install --no-audit --no-fund } finally { Pop-Location } }
if (-not (Test-Path $exe)) { throw "Electron did not install in $trayDest" }
if (Get-ScheduledTask -TaskName 'NeonNode' -ErrorAction SilentlyContinue) { Unregister-ScheduledTask -TaskName 'NeonNode' -Confirm:$false }
$action = New-ScheduledTaskAction -Execute $exe -Argument '.' -WorkingDirectory $trayDest
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName 'NeonTray' -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName 'NeonTray'
Write-Output "installed: NeonTray started (the tray app runs the node from $dest); app $trayDest; log $log"
