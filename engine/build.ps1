# Builds vbridge-engine.exe for Windows (amd64) using the bundled Go core.
# Requires Go 1.26+. Override GOROOT/GOPATH via env if not on PATH.
$ErrorActionPreference = 'Stop'
$Go = if ($env:GO_BIN) { $env:GO_BIN } elseif (Get-Command go -ErrorAction SilentlyContinue) { (Get-Command go).Source } else { Join-Path $PSScriptRoot '..\..\tools\go\bin\go.exe' }
$Core = Join-Path $PSScriptRoot 'core'
$Out  = Join-Path $PSScriptRoot 'bin\vbridge-engine.exe'

if (-not (Test-Path $Out)) { New-Item -ItemType Directory -Force -Path (Split-Path $Out) | Out-Null }
$env:GOOS = 'windows'
$env:GOARCH = 'amd64'
$env:CGO_ENABLED = '0'
& $Go build -trimpath -ldflags '-s -w' -o $Out "$Core\cmd\vbridge-engine"
Write-Host "Собрано: $Out"
