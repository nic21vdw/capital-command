$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
$log = Join-Path $root "stream-video.log"
Set-Location $root

if ((Test-Path $log) -and ((Get-Item $log).Length -gt 2MB)) {
  Move-Item $log "$log.old" -Force
}

$stamp = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
Add-Content -Path $log -Value "=== stream video $stamp ===" -Encoding utf8

$tsx = Join-Path $root "node_modules\tsx\dist\cli.mjs"
$ErrorActionPreference = "Continue"
& node $tsx "scripts\stream-video.ts" tick 2>&1 | ForEach-Object { Add-Content -Path $log -Value "$_" -Encoding utf8 }
exit $LASTEXITCODE
