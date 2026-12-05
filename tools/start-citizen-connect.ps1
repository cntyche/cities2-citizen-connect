$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$port = if ($env:PORT) { $env:PORT } else { 3210 }
$baseUrl = "http://127.0.0.1:$port"

function Test-BackendReady {
  try {
    $status = Invoke-RestMethod -Uri "$baseUrl/api/v1/status" -TimeoutSec 2
    return ($status.data.backendOnline -eq $true)
  } catch {
    return $false
  }
}

if (Test-BackendReady) {
  Write-Output "Citizen Connect already running at $baseUrl"
  return
}
$node = (Get-Command node.exe -ErrorAction Stop).Source
$logs = Join-Path $root 'artifacts\runtime'
New-Item -ItemType Directory -Force -Path $logs | Out-Null
$stamp = '{0}-{1}' -f (Get-Date -Format 'yyyyMMdd-HHmmss-fff'), $PID
$stdoutLog = Join-Path $logs "backend-$stamp.log"
$stderrLog = Join-Path $logs "backend-$stamp.error.log"
$process = Start-Process -FilePath $node -ArgumentList 'backend/server.js' -WorkingDirectory $root -RedirectStandardOutput $stdoutLog -RedirectStandardError $stderrLog -WindowStyle Hidden -PassThru

$wait = [Diagnostics.Stopwatch]::StartNew()
while ($wait.Elapsed.TotalSeconds -lt 20) {
  if (Test-BackendReady) {
    Write-Output "Citizen Connect ready at $baseUrl"
    Write-Output "Startup logs are in $logs"
    return
  }
  if ($process.HasExited) {
    throw "Citizen Connect exited with code $($process.ExitCode). See $stderrLog and $stdoutLog."
  }
  Start-Sleep -Milliseconds 250
}
throw "Citizen Connect did not respond at $baseUrl within 20 seconds. See $stderrLog and $stdoutLog."
