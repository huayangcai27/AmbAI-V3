#requires -Version 7.0
# 离线导入本机 µVision 5.35 的图标。仅处理 REA 已列出的两项 RT_BITMAP，应用启动不读取 UV4.exe。
param(
    [Parameter(Mandatory)][string]$Executable,
    [Parameter(Mandatory)][string]$ResourceIndex
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$index = Get-Content -LiteralPath $ResourceIndex -Raw -Encoding utf8 | ConvertFrom-Json
$pe = [IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $Executable).Path)
$hash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($pe)).ToLowerInvariant()
if ($hash -ne $index.normalized_result.artifact.sha256) { throw 'REA 的索引与所选程序不匹配。' }

# 同名程序其他版本的位图次序可能不同。只接受当前核过图形与命令的原始 DIB。
$checks = @{
    558 = 'fcfd709ba673fa9264f9595ed9027b7543004ec5784008e3ecd41bac43459c19'
    571 = '8e0bfd91611f68cea56a09bb2f1aff18ee66fc0035866b8655b48ef279838deb'
}
# 资源内位置从 0 起算。工具栏按 16×15、工程树按 16×16 排列。
$roles = @{
    558 = [ordered]@{
        new=0; open=1; save=2; saveAll=3; cut=4; copy=5; paste=6; undo=7; redo=8
        back=9; forward=10; bookmark=11; prevMark=12; nextMark=13; clearMarks=14
        findFiles=15; find=17; incremental=18; comment=19; uncomment=20; debug=21
        break=22; clearBreaks=23; enable=24; disableAll=25; project=26; tools=27
        translate=28; build=29; rebuild=30; stopBuild=32; flash=33; options=34
        manage=35; multiProject=36; reset=37; run=38; pause=39; into=40; over=41
        out=42; cursor=43; source=44; output=45; assembly=46; registers=47
        stack=48; watch=49; memory=50; svd=53; symbols=55; book=58
        functions=59; templates=64; outdent=69; indent=70; rte=78; pack=80; packs=83; batch=106
    }
    571 = [ordered]@{
        root=1; component=16; closedFolder=28; folder=29; closedTarget=30
        targetFolder=31; sourcePage=33; sourceLocked=37; file=46; fileLocked=51
    }
}
$dir = Join-Path (Split-Path -Parent $PSScriptRoot) 'runtime/icons/uv5'
$assets = [ordered]@{}
$evidence = foreach ($id in 558,571) {
    $entries = @($index.normalized_result.resources | Where-Object {
        $_.type.id -eq 2 -and $_.name.id -eq $id -and $_.language.id -eq 1033
    })
    if ($entries.Count -ne 1) { throw "未定位到唯一的 RT_BITMAP $id" }
    $entry = $entries[0]
    $range = $entry.payload.location
    if ($entry.payload.sha256 -ne $checks[$id] -or $range.offset -lt 0 -or $range.bytes -le 0 -or
        $range.offset + $range.bytes -gt $pe.Length) { throw "位图 $id 的资源记录不匹配" }
    $dib = [byte[]]::new([int]$range.bytes)
    [Array]::Copy($pe,[int]$range.offset,$dib,0,$dib.Length)
    if ([Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($dib)) -ne $checks[$id]) {
        throw "位图 $id 校验失败，未导入"
    }
    $header = [BitConverter]::ToUInt32($dib,0)
    $width = [BitConverter]::ToInt32($dib,4)
    $height = [BitConverter]::ToInt32($dib,8)
    $stride = ($width*3 + 3) -band -4
    if ($header -ne 40 -or [BitConverter]::ToUInt16($dib,14) -ne 24 -or
        [BitConverter]::ToUInt32($dib,16) -ne 0 -or $header + $height*$stride -ne $dib.Length) {
        throw "不支持的 DIB $id"
    }
    $mask = if ($id -eq 558) { 0xc0c0c0 } else { 0xff0000 }
    foreach ($role in $roles[$id].GetEnumerator()) {
        $x = 16 * $role.Value
        if ($x + 16 -gt $width) { throw "位置超出位图 $id" }
        $img = [Drawing.Bitmap]::new(16,$height,[Drawing.Imaging.PixelFormat]::Format32bppArgb)
        $stream = [IO.MemoryStream]::new()
        try {
            $opaque = 0
            for ($y = 0; $y -lt $height; $y++) {
                # Windows DIB 的首行存放在底部。色键设为透明，其余 BGR 值逐点保留。
                $start = $header + ($height-1-$y)*$stride + 3*$x
                for ($col = 0; $col -lt 16; $col++) {
                    $i = $start + 3*$col
                    $b = [int]$dib[$i]
                    $g = [int]$dib[$i+1]
                    $r = [int]$dib[$i+2]
                    if ($r*65536 + $g*256 + $b -eq $mask) { continue }
                    $img.SetPixel($col,$y,[Drawing.Color]::FromArgb(255,$r,$g,$b))
                    $opaque++
                }
            }
            $img.Save($stream,[Drawing.Imaging.ImageFormat]::Png)
            $png = $stream.ToArray()
        } finally {
            $img.Dispose()
            $stream.Dispose()
        }
        $assets[$role.Key] = $png
        [ordered]@{ name=$role.Key; resource=$id; slot=$role.Value; width=16; height=$height; pixels=$opaque
            sha256=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($png)).ToLowerInvariant() }
    }
}
$null = New-Item -Path $dir -ItemType Directory -Force
foreach ($entry in $assets.GetEnumerator()) {
    $to = Join-Path $dir ($entry.Key+'.png')
    if (Test-Path -LiteralPath $to) {
        if ((Get-FileHash -LiteralPath $to).Hash -ne [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($entry.Value))) {
            throw "已存在不同内容，保留原文件 $to"
        }
    }
}
foreach ($entry in $assets.GetEnumerator()) {
    $to = Join-Path $dir ($entry.Key+'.png')
    if (!(Test-Path -LiteralPath $to)) {
        $file = [IO.File]::Open($to,[IO.FileMode]::CreateNew)
        try { $file.Write($entry.Value,0,$entry.Value.Length) } finally { $file.Dispose() }
    }
}
[ordered]@{ evidence=$index.evidence_id; sourceSha256=$hash; resources=@{ "558"=$checks[558]; "571"=$checks[571] }
    count=$evidence.Count; icons=$evidence } | ConvertTo-Json -Depth 5
