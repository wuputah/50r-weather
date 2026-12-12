param(
  [switch]$LogToFile
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'common.ps1')

$repoDir = Get-LfcRepoDir -ScriptPath $MyInvocation.MyCommand.Path
Set-Location $repoDir

Import-LfcEnvFiles -RepoDir $repoDir

if (-not (Test-LfcNodeMinVersion)) {
  throw 'Error: node (>= 22.12) not found in PATH.'
}

$nodeModulesDir = Join-Path $repoDir 'node_modules'
if (-not (Test-Path $nodeModulesDir)) {
  if (-not (Test-LfcCommand 'pnpm')) {
    throw 'Error: pnpm not found and node_modules is missing.'
  }
  & pnpm install --frozen-lockfile
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

$serverEntry = Join-Path (Join-Path (Join-Path $repoDir '.output') 'server') 'index.mjs'
if (-not (Test-Path $serverEntry)) {
  if (-not (Test-LfcCommand 'pnpm')) {
    throw 'Error: pnpm not found and production bundle is missing.'
  }
  & pnpm build
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

if (-not $env:NODE_ENV) { $env:NODE_ENV = 'production' }
if (-not $env:HOST) { $env:HOST = '0.0.0.0' }
if (-not $env:PORT) { $env:PORT = '8780' }

if ($LogToFile) {
  $logDir = Get-LfcLogDir
  $logFile = Join-Path $logDir 'lfc-tv.log'
  if ((Test-Path $logFile) -and ((Get-Item $logFile).Length -gt 5MB)) {
    Move-Item -Path $logFile -Destination ($logFile + '.old') -Force
  }
  & node $serverEntry *>> $logFile
} else {
  & node $serverEntry
}
exit $LASTEXITCODE
