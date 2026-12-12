Set-StrictMode -Version Latest

function Get-LfcRepoDir {
  param([string]$ScriptPath)
  $scriptsWinDir = Split-Path -Parent $ScriptPath
  $scriptsDir = Split-Path -Parent $scriptsWinDir
  return (Split-Path -Parent $scriptsDir)
}

function Get-LfcLogDir {
  $base = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { $env:TEMP }
  $dir = Join-Path $base 'LFC-TV'
  if (-not (Test-Path $dir)) {
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
  }
  return $dir
}

function Import-LfcEnvFiles {
  param([string]$RepoDir)

  foreach ($name in @('.env', '.env.local')) {
    $envPath = Join-Path $RepoDir $name
    if (-not (Test-Path $envPath)) { continue }

    foreach ($rawLine in Get-Content -Path $envPath -Encoding UTF8) {
      $line = $rawLine.Trim()
      if (-not $line -or $line.StartsWith('#')) { continue }

      $eqIdx = $line.IndexOf('=')
      if ($eqIdx -lt 1) { continue }

      $key = $line.Substring(0, $eqIdx).Trim()
      if ($key.StartsWith('export ')) {
        $key = $key.Substring(7).Trim()
      }
      if (-not $key) { continue }

      $val = $line.Substring($eqIdx + 1).Trim()
      if ($val.Length -ge 2) {
        if (($val.StartsWith('"') -and $val.EndsWith('"')) -or ($val.StartsWith("'") -and $val.EndsWith("'"))) {
          $val = $val.Substring(1, $val.Length - 2)
        }
      }

      [Environment]::SetEnvironmentVariable($key, $val, 'Process')
    }
  }
}

function Test-LfcCommand {
  param([string]$Name)
  return $null -ne (Get-Command $Name -ErrorAction SilentlyContinue)
}

function Test-LfcNodeMinVersion {
  if (-not (Test-LfcCommand 'node')) { return $false }
  & node -e "const [maj, min] = process.versions.node.split('.').map(Number); process.exit(maj > 22 || (maj === 22 && min >= 12) ? 0 : 1);" 2>$null
  return ($LASTEXITCODE -eq 0)
}

function Test-LfcAdmin {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($identity)
  return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Wait-LfcServerHealthy {
  param(
    [string]$Url = 'http://127.0.0.1:8780/',
    [int]$TimeoutSeconds = 20
  )

  $healthUrl = $Url.TrimEnd('/') + '/api/version'
  for ($i = 0; $i -lt $TimeoutSeconds; $i++) {
    try {
      $resp = Invoke-WebRequest -Uri $healthUrl -UseBasicParsing -TimeoutSec 2
      if ($resp.StatusCode -ge 200 -and $resp.StatusCode -lt 300) {
        return $true
      }
    } catch {
      # Retry until timeout.
    }
    Start-Sleep -Seconds 1
  }
  return $false
}
