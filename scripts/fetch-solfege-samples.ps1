# 获取本地重建所需的原始 WAV（发布版只包含打包后的 JSON）
#
# 用法：
#   powershell -File scripts/fetch-solfege-samples.ps1
#   powershell -File scripts/fetch-solfege-samples.ps1 -Voice jennifer
#
# 产物：samples/<voice>/<MIDI 音高>.wav
# 上游：https://github.com/wcgbg/solfege-samples （GPL-3.0）
# 上游给的是整段半音阶录音（jennifer 为 scale48-83.wav，chengu 为 scale36-81.wav），
# 需要切成单音；切分规则见 scripts/split-solfege.py。

param(
    [ValidateSet('jennifer', 'chengu')]
    [string[]]$Voice = @('jennifer', 'chengu'),
    [ValidatePattern('^(master|[0-9a-fA-F]{40})$')]
    [string]$Revision = 'master'
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$raw = "https://raw.githubusercontent.com/wcgbg/solfege-samples/$Revision/samples"
$tmp = Join-Path $env:TEMP "solfege-samples-dl-$Revision"

$python = $null
foreach ($c in @('python', 'python3', 'py')) {
    $cmd = Get-Command $c -ErrorAction SilentlyContinue
    if ($cmd) { $python = $cmd.Source; break }
}
if (-not $python) { throw '需要 Python 3（只用于切分音频，标准库即可）。' }

if (-not (Test-Path $tmp)) { New-Item -ItemType Directory -Path $tmp | Out-Null }

foreach ($v in $Voice) {
    $outDir = Join-Path $root "samples/$v"
    if (-not (Test-Path $outDir)) { New-Item -ItemType Directory -Path $outDir | Out-Null }

    # 上游各声库的录音起止不同，按已知命名逐个尝试
    $names = @('scale48-83.wav', 'scale36-81.wav')
    $wav = $null
    foreach ($n in $names) {
        $cand = Join-Path $tmp "$v-$n"
        if (Test-Path $cand) { $wav = $cand; break }
        try {
            Write-Host "下载 $v/$n ..."
            Invoke-WebRequest "$raw/$v/$n" -OutFile $cand -UseBasicParsing
            $wav = $cand
            break
        } catch {
            Remove-Item $cand -ErrorAction SilentlyContinue
        }
    }
    if (-not $wav) { throw "$v 的录音下载失败，请检查上游是否改名" }

    Write-Host "上游 $Revision / $v / $n  SHA256 $((Get-FileHash -LiteralPath $wav -Algorithm SHA256).Hash)"
    # 切分脚本按文件名里的 scale<起>-<止> 判定音域，所以落盘名要保持原名
    $named = Join-Path $tmp (Split-Path $wav -Leaf)
    if ($named -ne $wav) {
        Copy-Item $wav $named -Force
    }

    Write-Host "切分 $v ..."
    & $python (Join-Path $PSScriptRoot 'split-solfege.py') $named $outDir
    if ($LASTEXITCODE -ne 0) { throw "切分失败：$v" }
}

Write-Host ''
Write-Host '单音 WAV 已写入 samples/。发布用 JSON 请另行打包，并保留对应许可和来源记录。'
