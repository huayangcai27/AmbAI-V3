#requires -Version 7.0
# 离线装配官方 @openai/codex@0.177.4-win32-x64。只取 Agent 使用的 CLI 入口和配套沙箱。
param([Parameter(Mandatory)][string]$Cache)
$ErrorActionPreference = 'Stop'
$source = (Resolve-Path -LiteralPath $Cache).Path
$dest = Join-Path $PSScriptRoot '../runtime/tools/codex'
if (Test-Path -LiteralPath $dest) { throw 'Codex 目录已存在，请在全新运行时中装配。' }
$inputs = @{
  'verified-cli.tgz' = '1974A4C0F4D21B92F01A957C4F98B638ABF82C98232C66830743048E4DCBFFB1'
  'LICENSE' = 'D17F227E4DF5DA1600391338865CE0F3055211760A36688F816941D58232D8DC'
  'NOTICE' = '9D71575ECFD9A843FC1677B0EFB08053C6BA9FD686A0DE1A6F5382FD3C220915'
}
foreach ($name in $inputs.Keys) {
  if ((Get-FileHash -LiteralPath (Join-Path $source $name) -Algorithm SHA256).Hash -ne $inputs[$name]) {
    throw "Codex 0.177.4 文件校验失败 $name"
  }
}
$files = @('bin/codex.exe','codex-package.json','codex-resources/codex-command-runner.exe','codex-resources/codex-windows-sandbox-setup.exe')
$members = $files | ForEach-Object { 'package/vendor/x86_64-pc-windows-msvc/' + $_ }
New-Item -ItemType Directory -Path $dest | Out-Null
tar.exe -xzf (Join-Path $source 'verified-cli.tgz') -C $dest --strip-components=3 @members
if ($LASTEXITCODE) { throw 'Codex 解包失败' }
New-Item -ItemType Directory -Path (Join-Path $dest 'codex-path') | Out-Null
foreach ($name in 'LICENSE','NOTICE') { Copy-Item -LiteralPath (Join-Path $source $name) -Destination $dest }
foreach ($name in $files) {
  if (!(Test-Path -LiteralPath (Join-Path $dest $name) -PathType Leaf)) { throw "缺少 $name" }
}
$version = & (Join-Path $dest 'bin/codex.exe') --version
if ($LASTEXITCODE -or $version -ne 'codex-cli 0.177.4') { throw "CLI 版本异常 $version" }
Write-Output $version
