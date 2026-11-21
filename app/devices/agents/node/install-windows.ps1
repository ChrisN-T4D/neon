# Installs the Neon node on this Windows PC. Run once, as the logged-in user (the code comes from Settings > Devices):
#   powershell -ExecutionPolicy Bypass -File install-windows.ps1 -NeonUrl https://neon.example.com -Code 1234-5678
# Leave both out to reinstall or update an already paired PC.
# What it does (and nothing else):
#   1. pairs this PC (first time) and keeps the agent in  %USERPROFILE%\neon-node\   (agent.mjs, lib, ops, sandbox-iso.sh, neon-guard.ps1)
#   2. restricts %USERPROFILE%\.neon-node\ (it holds this device's token) to this user only
#   3. registers a scheduled task "NeonNode" that starts the agent hidden at logon and restarts it if it stops;
#      log: %USERPROFILE%\.neon-node\agent.log
# Undo:
#   Unregister-ScheduledTask -TaskName NeonNode -Confirm:$false
#   Remove-Item -Recurse $env:USERPROFILE\neon-node, $env:USERPROFILE\.neon-node, $env:USERPROFILE\neon-install
param([string]$NeonUrl, [string]$Code)
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$dest = Join-Path $env:USERPROFILE 'neon-node'
$cfgDir = Join-Path $env:USERPROFILE '.neon-node'
New-Item -ItemType Directory -Force -Path $dest, $cfgDir | Out-Null
Remove-Item -Recurse -Force (Join-Path $dest 'lib'), (Join-Path $dest 'ops') -ErrorAction SilentlyContinue
Copy-Item (Join-Path $here 'agent.mjs'), (Join-Path $here 'lib'), (Join-Path $here 'ops'), (Join-Path $here 'sandbox-iso.sh'), (Join-Path $here 'neon-guard.ps1') -Destination $dest -Recurse -Force
$node = (Get-Command node -ErrorAction Stop).Source
if (-not (Test-Path (Join-Path $cfgDir 'config.json'))) {
  if (-not $NeonUrl -or -not $Code) { throw 'not paired yet: run with -NeonUrl <Neon address> -Code <pairing code>' }
  & $node (Join-Path $dest 'agent.mjs') pair $NeonUrl $Code
  if ($LASTEXITCODE -ne 0) { throw 'pairing failed (see the message above)' }
}
icacls $cfgDir /inheritance:r /grant:r "$($env:USERNAME):(OI)(CI)F" | Out-Null
$log = Join-Path $cfgDir 'agent.log'
$cmd = "& '$node' '$dest\agent.mjs' *>> '$log'"
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-WindowStyle Hidden -NoProfile -ExecutionPolicy Bypass -Command `"$cmd`""
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName 'NeonNode' -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
Stop-ScheduledTask -TaskName 'NeonNode' -ErrorAction SilentlyContinue
# stopping the task does not always end the running program, so an update would keep running the old code: end any running agent first
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*neon-node*agent.mjs*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Start-Sleep -Seconds 2
Start-ScheduledTask -TaskName 'NeonNode'
Write-Output "installed: task NeonNode started; node at $node; log $log"
