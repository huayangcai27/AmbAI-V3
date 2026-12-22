#requires -Version 7.0
param([string]$TargetDirectory)
$ErrorActionPreference='Stop'
$base = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
if (-not $TargetDirectory) { $TargetDirectory=Join-Path $base 'target' }
Push-Location -LiteralPath $base
try {
    cargo test --locked --offline --target-dir $TargetDirectory
    if ($LASTEXITCODE) { throw 'Rust 测试失败' }
    # Windows MSVC 固定链接结果，避免时间戳和调试标识让同一源码产生不同的 SHA-256。
    cargo rustc --release --locked --offline -p ambai-trace --target-dir $TargetDirectory -- -C link-arg=/Brepro
    if ($LASTEXITCODE) { throw 'Rust 构建失败' }
    $tools=Join-Path $base 'runtime/tools'
    New-Item -Path $tools -ItemType Directory -Force | Out-Null
    $out=Join-Path $tools 'ambai-trace.exe'
    Copy-Item -LiteralPath (Join-Path $TargetDirectory 'release/ambai-trace.exe') -Destination $out
    Get-FileHash -LiteralPath $out
} finally { Pop-Location }
