param(
  [ValidateSet('docker', 'node')]
  [string]$Mode = 'docker',
  [switch]$Restart,
  [switch]$LogToFile
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'common.ps1')

$repoDir = Get-LfcRepoDir -ScriptPath $MyInvocation.MyCommand.Path
Set-Location $repoDir

Import-LfcEnvFiles -RepoDir $repoDir

$upstreamUrl = if ($env:LFC_TV_GIT_URL) { $env:LFC_TV_GIT_URL } else { 'https://github.com/wuputah/50r-weather.git' }
$taskName = if ($env:LFC_TV_TASK_NAME) { $env:LFC_TV_TASK_NAME } else { 'LFC-TV' }
$lockFile = Join-Path $env:TEMP 'lfc-tv-update.lock'

$logFile = $null
if ($LogToFile) {
  $logDir = Get-LfcLogDir
  $logFile = Join-Path $logDir 'lfc-tv-updater.log'
  if ((Test-Path $logFile) -and ((Get-Item $logFile).Length -gt 2MB)) {
    Move-Item -Path $logFile -Destination ($logFile + '.old') -Force
  }
}

function Write-UpdateLog {
  param([string]$Message)
  $line = '[{0}] {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message
  Write-Output $line
  if ($script:logFile) {
    Add-Content -Path $script:logFile -Value $line -Encoding UTF8
  }
}

function Invoke-NativeChecked {
  param(
    [string]$FilePath,
    [string[]]$Arguments
  )
  $prevPref = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $output = & $FilePath @Arguments 2>&1
    $exitCode = $LASTEXITCODE
    foreach ($item in $output) {
      if ($null -eq $item) { continue }
      $text = $item.ToString()
      Write-Output $text
      if ($script:logFile) {
        Add-Content -Path $script:logFile -Value $text -Encoding UTF8
      }
    }
    if ($exitCode -ne 0) {
      throw ("Command failed ({0}): {1} {2}" -f $exitCode, $FilePath, ($Arguments -join ' '))
    }
  } finally {
    $ErrorActionPreference = $prevPref
  }
}

function Restart-LfcTarget {
  if ($Mode -eq 'docker') {
    Write-UpdateLog 'Recreating Docker container via docker compose...'
    Invoke-NativeChecked -FilePath 'docker' -Arguments @('compose', 'up', '-d', '--force-recreate')
    return
  }

  $task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  if ($null -eq $task) {
    Write-UpdateLog "Warning: Scheduled task '$taskName' not found; updated build is ready on disk."
    return
  }

  Write-UpdateLog "Restarting scheduled task '$taskName'..."
  if ($task.State -eq 'Running') {
    Stop-ScheduledTask -TaskName $taskName
    Start-Sleep -Seconds 2
  }
  Start-ScheduledTask -TaskName $taskName
}

function Enter-UpdateLock {
  if (Test-Path $lockFile) {
    $oldPid = (Get-Content -Path $lockFile -ErrorAction SilentlyContinue | Select-Object -First 1)
    if ($oldPid -and ($oldPid -match '^\d+$')) {
      $proc = Get-Process -Id ([int]$oldPid) -ErrorAction SilentlyContinue
      if ($null -ne $proc) {
        Write-UpdateLog 'Another update check is already running; skipping.'
        exit 0
      }
    }
    Remove-Item -Path $lockFile -Force -ErrorAction SilentlyContinue
  }
  Set-Content -Path $lockFile -Value $PID -Encoding ASCII
}

Enter-UpdateLock

try {
  $env:GIT_TERMINAL_PROMPT = '0'

  if (-not (Test-Path (Join-Path $repoDir '.git'))) {
    throw "Error: $repoDir is not a git checkout."
  }
  if (-not (Test-LfcCommand 'git')) {
    throw 'Error: git not found in PATH.'
  }

  if ($Mode -eq 'docker') {
    if (-not (Test-LfcCommand 'docker')) {
      throw 'Error: docker not found in PATH.'
    }
    $prevPref = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    & docker info *> $null
    $dockerOk = ($LASTEXITCODE -eq 0)
    $ErrorActionPreference = $prevPref
    if (-not $dockerOk) {
      throw 'Error: Docker daemon is not running (start Docker Desktop and retry).'
    }
  } else {
    if (-not (Test-LfcNodeMinVersion)) {
      throw 'Error: node (>= 22.12) not found in PATH.'
    }
    if (-not (Test-LfcCommand 'pnpm')) {
      throw 'Error: pnpm not found in PATH.'
    }
  }

  $branch = ((& git rev-parse --abbrev-ref HEAD) -join "`n").Trim()
  if ($LASTEXITCODE -ne 0 -or -not $branch -or $branch -eq 'HEAD') {
    throw "Error: detached HEAD in $repoDir; check out a branch (e.g. main) before enabling auto-updates."
  }

  $oldHead = ((& git rev-parse HEAD) -join "`n").Trim()
  Write-UpdateLog "Checking $upstreamUrl ($branch) from $oldHead [mode=$Mode]"
  Invoke-NativeChecked -FilePath 'git' -Arguments @('fetch', '--tags', $upstreamUrl, $branch)

  $newHead = ((& git rev-parse FETCH_HEAD) -join "`n").Trim()
  if ($oldHead -eq $newHead) {
    Write-UpdateLog 'Already up to date.'
    if ($Restart) {
      Restart-LfcTarget
    }
    exit 0
  }

  Write-UpdateLog "Update found ($oldHead -> $newHead); pulling changes..."
  Invoke-NativeChecked -FilePath 'git' -Arguments @('merge', '--ff-only', 'FETCH_HEAD')

  if ($Mode -eq 'docker') {
    Write-UpdateLog 'Rebuilding and updating Docker container...'
    Invoke-NativeChecked -FilePath 'docker' -Arguments @('compose', 'up', '-d', '--build')

    $prevPref = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    & docker image prune -f *> $null
    $ErrorActionPreference = $prevPref
  } else {
    $nodeModulesDir = Join-Path $repoDir 'node_modules'
    $depsChanged = -not (Test-Path $nodeModulesDir)
    if (-not $depsChanged) {
      $prevPref = $ErrorActionPreference
      $ErrorActionPreference = 'Continue'
      & git diff --quiet $oldHead $newHead -- package.json pnpm-lock.yaml
      $depsChanged = ($LASTEXITCODE -ne 0)
      $ErrorActionPreference = $prevPref
    }

    if ($depsChanged) {
      Write-UpdateLog 'Dependencies changed; running pnpm install --frozen-lockfile...'
      Invoke-NativeChecked -FilePath 'pnpm' -Arguments @('install', '--frozen-lockfile')
    }

    Write-UpdateLog 'Building production bundle...'
    Invoke-NativeChecked -FilePath 'pnpm' -Arguments @('build')
    Restart-LfcTarget
  }

  Write-UpdateLog "Update complete ($newHead)."
} catch {
  Write-UpdateLog ("ERROR: " + $_.Exception.Message)
  throw
} finally {
  Remove-Item -Path $lockFile -Force -ErrorAction SilentlyContinue
}
