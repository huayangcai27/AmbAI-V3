#requires -Version 7.0
$ErrorActionPreference='Stop'
$base = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$exe = (Resolve-Path -LiteralPath (Join-Path $base 'runtime/electron.exe')).Path
$icon = (Resolve-Path -LiteralPath (Join-Path $base 'out/AmbAI.ico')).Path
$null = Resolve-Path -LiteralPath (Join-Path $base 'out/main.cjs')
$link = Join-Path (Split-Path -Parent $base) 'AmbAI Next P4 目标选项版.lnk'
$ws = New-Object -ComObject WScript.Shell
$shortcut = $ws.CreateShortcut($link)
if ((Test-Path -LiteralPath $link) -and $shortcut.TargetPath -ne $exe) {
    throw "已有其他快捷方式，已保留原件：$link"
}
$shortcut.TargetPath = $exe
$shortcut.Arguments = '"' + $base + '"'
$shortcut.IconLocation = $icon + ',0'
$shortcut.WorkingDirectory = $base
$shortcut.Description = 'AmbAI Next P4 目标选项版 · 经典工程配置与调试工作区'
$shortcut.WindowStyle = 1
$shortcut.Save()
$check = $ws.CreateShortcut($link)
if ($check.TargetPath -ne $exe -or $check.WorkingDirectory -ne $base -or $check.Arguments -ne ('"'+$base+'"')) {throw '快捷方式校验失败'}
Write-Output $link
