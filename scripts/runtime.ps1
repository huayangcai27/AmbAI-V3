#requires -Version 7.0
param([Parameter(Mandatory)][string]$ElectronZip)
$ErrorActionPreference = 'Stop'
$base = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$package = Join-Path $base 'node_modules/electron'
$version = (Get-Content -LiteralPath (Join-Path $package 'package.json') -Raw | ConvertFrom-Json).version
$key = 'electron-v' + $version + '-win32-x64.zip'
$checks = Get-Content -LiteralPath (Join-Path $package 'checksums.json') -Raw | ConvertFrom-Json
$expected = $checks.$key
$zip = (Resolve-Path -LiteralPath $ElectronZip).Path
if (-not $expected -or (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $expected) {
  throw "Electron 压缩包校验失败，需要 $key"
}
$runtime = Join-Path $base 'runtime'
if (Test-Path -LiteralPath $runtime) {throw 'runtime 已存在，请在新的源码目录中装配。'}
[System.IO.Compression.ZipFile]::ExtractToDirectory($zip,$runtime)
if ((Get-Content -LiteralPath (Join-Path $runtime 'version') -Raw).Trim() -ne $version) {throw '运行时版本不一致'}
Write-Output "Electron $version · $expected"
