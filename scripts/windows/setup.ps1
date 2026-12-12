param(
  [ValidateSet('docker', 'node')]
  [string]$Mode = 'docker'
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'common.ps1')

$repoDir = Get-LfcRepoDir -ScriptPath $MyInvocation.MyCommand.Path
$logDir = Get-LfcLogDir
Set-Location $repoDir

function Write-Step {
  param([string]$Message)
  Write-Host "`n==> $Message" -ForegroundColor Cyan
}

Write-Step "Checking prerequisites [mode=$Mode]"
if (-not (Test-LfcCommand 'git')) {
  throw 'Error: git is required. Install with: winget install Git.Git'
}

if ($Mode -eq 'docker') {
  if (-not (Test-LfcCommand 'docker')) {
    throw 'Error: docker is required for docker mode. Install Docker Desktop or re-run with: .\scripts\windows\setup.ps1 -Mode node'
  }
  $prevPref = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  & docker info *> $null
  $dockerOk = ($LASTEXITCODE -eq 0)
  $ErrorActionPreference = $prevPref
  if (-not $dockerOk) {
    throw 'Error: Docker daemon is not running. Start Docker Desktop first, then re-run this script.'
  }
} else {
  if (-not (Test-LfcNodeMinVersion)) {
    throw 'Error: Node.js >= 22.12 is required. Install Node 24 from https://nodejs.org/ or run: winget install OpenJS.NodeJS.LTS'
  }
  if (-not (Test-LfcCommand 'pnpm')) {
    throw 'Error: pnpm not found. Enable it with: corepack enable pnpm (or npm install -g pnpm)'
  }
}

$envDefault = Join-Path $repoDir '.env'
$envLocal = Join-Path $repoDir '.env.local'
if (-not (Test-Path $envDefault) -and -not (Test-Path $envLocal)) {
  Write-Step 'Creating starter .env.local (optional clubhouse settings)'
  @'
# Optional LFC TV clubhouse configuration (not tracked by git).
# Uncomment and edit as needed, then restart LFC TV:
#   Docker mode: docker compose up -d --force-recreate
#   Node mode:   Restart-ScheduledTask (Stop-ScheduledTask -TaskName LFC-TV; Start-ScheduledTask -TaskName LFC-TV)

# ROKU_TV_IP=192.168.1.50
# ROKU_HDMI_INPUT=HDMI1
# ADSB_API_URL=https://opendata.adsb.fi/api/v3/lat/29.8503/lon/-97.6724/dist/50
'@ | Set-Content -Path $envLocal -Encoding UTF8
  Write-Host "Created $envLocal"
}

$serverTaskName = 'LFC-TV'
$updaterTaskName = 'LFC-TV-Updater'
$psExe = (Get-Command powershell.exe).Source

if ($Mode -eq 'docker') {
  $existingNodeTask = Get-ScheduledTask -TaskName $serverTaskName -ErrorAction SilentlyContinue
  if ($null -ne $existingNodeTask) {
    Write-Step "Removing previous native '$serverTaskName' scheduled task"
    if ($existingNodeTask.State -eq 'Running') {
      Stop-ScheduledTask -TaskName $serverTaskName -ErrorAction SilentlyContinue
    }
    Unregister-ScheduledTask -TaskName $serverTaskName -Confirm:$false
  }

  Write-Step 'Building and starting LFC TV container (docker compose up -d --build)'
  & docker compose up -d --build
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} else {
  Write-Step 'Installing npm dependencies and building production server'
  & pnpm install --frozen-lockfile
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  & pnpm build
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

  Write-Step "Registering '$serverTaskName' scheduled task"
  $runScript = Join-Path $PSScriptRoot 'run-lfc-tv.ps1'
  $runArgs = "-WindowStyle Hidden -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$runScript`" -LogToFile"
  $runAction = New-ScheduledTaskAction -Execute $psExe -Argument $runArgs -WorkingDirectory $repoDir
  $runTrigger = New-ScheduledTaskTrigger -AtLogOn
  $runSettings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 3 `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -MultipleInstances IgnoreNew

  Register-ScheduledTask -TaskName $serverTaskName -Action $runAction -Trigger $runTrigger -Settings $runSettings -Force | Out-Null

  $existing = Get-ScheduledTask -TaskName $serverTaskName
  if ($existing.State -eq 'Running') {
    Stop-ScheduledTask -TaskName $serverTaskName
    Start-Sleep -Seconds 2
  }
  Start-ScheduledTask -TaskName $serverTaskName
}

Write-Step "Registering 6-hour auto-update scheduled task '$updaterTaskName'"
$updateScript = Join-Path $PSScriptRoot 'update-lfc-tv.ps1'
$updateArgs = "-WindowStyle Hidden -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$updateScript`" -Mode $Mode -LogToFile"
$updateAction = New-ScheduledTaskAction -Execute $psExe -Argument $updateArgs -WorkingDirectory $repoDir

$logonTrigger = New-ScheduledTaskTrigger -AtLogOn
$logonTrigger.Delay = 'PT2M'
$repeatTrigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddHours(6) -RepetitionInterval (New-TimeSpan -Hours 6)

$updateSettings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -StartWhenAvailable `
  -MultipleInstances IgnoreNew

Register-ScheduledTask -TaskName $updaterTaskName -Action $updateAction -Trigger @($logonTrigger, $repeatTrigger) -Settings $updateSettings -Force | Out-Null

Write-Step 'Checking Windows Firewall rule for TCP port 8780'
$fwRuleName = 'LFC-TV (TCP 8780)'
$fwRule = Get-NetFirewallRule -DisplayName $fwRuleName -ErrorAction SilentlyContinue
if ($null -eq $fwRule) {
  if (Test-LfcAdmin) {
    New-NetFirewallRule -DisplayName $fwRuleName -Direction Inbound -Protocol TCP -LocalPort 8780 -Action Allow -Profile Private | Out-Null
    Write-Host "Added Windows Firewall inbound rule '$fwRuleName' (Private profile)."
  } else {
    Write-Warning "Not running as Administrator; skipping firewall rule. To allow the MacBook Pro to connect over the LAN, run PowerShell as Administrator and execute:`n  New-NetFirewallRule -DisplayName '$fwRuleName' -Direction Inbound -Protocol TCP -LocalPort 8780 -Action Allow -Profile Private"
  }
} else {
  Write-Host "Firewall rule '$fwRuleName' already exists."
}

Write-Step 'Verifying LFC TV server health at http://127.0.0.1:8780/api/version'
if (Wait-LfcServerHealthy -Url 'http://127.0.0.1:8780/' -TimeoutSeconds 30) {
  Write-Host 'Server is healthy!' -ForegroundColor Green
} else {
  Write-Warning "Server did not respond yet at http://127.0.0.1:8780/api/version. Check logs in $logDir (or 'docker logs lfc-tv' in docker mode)."
}

$lanIps = @(
  Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object { $_.IPAddress -ne '127.0.0.1' -and -not $_.IPAddress.StartsWith('169.254.') } |
    Select-Object -ExpandProperty IPAddress -Unique
)

Write-Host "`nSetup complete!" -ForegroundColor Green
Write-Host "Updater logs: $logDir\lfc-tv-updater.log"
Write-Host "Manual update: .\scripts\windows\update-lfc-tv.ps1 -Mode $Mode"
if ($lanIps.Count -gt 0) {
  Write-Host "`nOpen on the MacBook Pro browser:"
  foreach ($ip in $lanIps) {
    Write-Host "  http://${ip}:8780/"
  }
}
if ($Mode -eq 'docker') {
  Write-Host "`nOne-time Windows & Docker settings:"
  Write-Host "  1. In Docker Desktop Settings -> General, enable 'Start Docker Desktop when you sign in to your computer'."
} else {
  Write-Host "`nOne-time Windows settings:"
}
Write-Host "  - Keep the PC awake on AC power (Settings -> System -> Power & sleep -> Never sleep when plugged in)."
Write-Host "  - Give this PC a static IP / router DHCP reservation so the MacBook Pro bookmark doesn't change."
