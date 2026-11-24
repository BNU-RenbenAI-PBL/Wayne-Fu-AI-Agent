<#
.SYNOPSIS
    把「期末同行」项目安全上传到 GitHub。

.DESCRIPTION
    这个脚本会做的 7 件事：
      1. 检查 git 并在需要时初始化仓库
      2. 把「副本 / 无关 zip / 编辑器配置 / Python 缓存」挡在本地（写进 .git\info\exclude，不污染你的 .gitignore）
      3. 设置本仓库专用的提交身份（不修改全局 git 配置）
      4. 暂存文件后立刻安检：一旦发现 .env 被暂存就中止
      5. 打印将被上传的完整清单和体积
      6. 提交、绑定远端地址、必要时先合并远端已有内容
      7. 推送并给出仓库地址

    可以反复运行：以后改了代码，再跑一次就是增量提交。

.PARAMETER DryRun
    预演：只列出「将会上传哪些文件」，不提交、不推送。

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\上传到GitHub.ps1 -DryRun

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\上传到GitHub.ps1
#>
[CmdletBinding()]
param(
    [switch]$DryRun,
    [switch]$SkipPush,
    [string]$RemoteUrl = 'https://github.com/BNU-RenbenAI-PBL/Wayne-Fu-AI-Agent.git',
    [string]$Branch    = 'main',
    [string]$UserName  = 'Wayne Fu',
    [string]$UserEmail = 'shandianluwei@qq.com',
    [string]$Message   = '期末同行：复习与压力支持 Agent + 网页前端（FastAPI）'
)

# 注意：不能设成 Stop —— git 把提示写到 stderr 时会被当成致命错误。
# 这里统一改成检查 $LASTEXITCODE + Die，更可控。
$ErrorActionPreference = 'Continue'
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Root

function Step($n, $text) { Write-Host "`n[$n] $text" -ForegroundColor Cyan }
function Ok($text)       { Write-Host "    OK  $text" -ForegroundColor Green }
function Warn($text)     { Write-Host "    !   $text" -ForegroundColor Yellow }
function Die($text)      { Write-Host "`n[中止] $text`n" -ForegroundColor Red; exit 1 }

$mode = if ($DryRun) { '预演（不提交、不推送）' } elseif ($SkipPush) { '只提交，不推送' } else { '完整上传' }
Write-Host ""
Write-Host "============================================================" -ForegroundColor White
Write-Host "  期末同行  ->  $RemoteUrl" -ForegroundColor White
Write-Host "  目录：$Root" -ForegroundColor White
Write-Host "  模式：$mode" -ForegroundColor White
Write-Host "============================================================" -ForegroundColor White

# ---------------- 1. 检查 git ----------------
Step 1 '检查 git'
if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    Die '找不到 git。请先安装 Git for Windows：https://git-scm.com/download/win'
}
$gitVersion = git --version 2>&1
if ($LASTEXITCODE -ne 0) {
    Die 'git 无法运行，请检查安装是否完整。'
}
Ok "$gitVersion"

# ---------------- 2. 初始化仓库 ----------------
Step 2 '初始化仓库'
if (Test-Path (Join-Path $Root '.git')) {
    Ok '已经是 git 仓库，继续'
} else {
    git init --quiet 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) { Die 'git init 失败' }
    Ok '已创建 .git'
}

# 首次提交前没有 HEAD，需要手动把分支名定下来
git rev-parse --verify --quiet HEAD 2>&1 | Out-Null
if ($LASTEXITCODE -ne 0) {
    git symbolic-ref HEAD "refs/heads/$Branch"
} else {
    git checkout -B $Branch --quiet 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) { git symbolic-ref HEAD "refs/heads/$Branch" }
}
Ok "分支：$Branch"

# ---------------- 3. 本地排除无关文件 ----------------
Step 3 '设置本地排除（不动你的 .gitignore）'
$excludePath = Join-Path $Root '.git\info\exclude'
$junk = @(
    '# ---- 上传时自动跳过（只在本机生效）----',
    's7_psy_agent - 副本.py',
    '111222.code-workspace',
    'new-pc-dev-env-setup.zip',
    '__pycache__/',
    '*.pyc',
    '_srv.*.log',
    '.env'
)
$existing = @()
if (Test-Path $excludePath) { $existing = @(Get-Content -LiteralPath $excludePath -Encoding UTF8) }
$missing = @($junk | Where-Object { $existing -notcontains $_ })
if ($missing.Count -gt 0) {
    Add-Content -LiteralPath $excludePath -Value $missing -Encoding UTF8
    Ok ("已排除：" + (($missing | Where-Object { $_ -notmatch '^#' }) -join '、'))
} else {
    Ok '排除规则已存在'
}

# ---------------- 4. 提交身份（只作用于本仓库）----------------
Step 4 '设置提交身份'
git config user.name  $UserName
git config user.email $UserEmail
git config core.quotepath false
Ok ("{0} <{1}>" -f $UserName, $UserEmail)

# ---------------- 5. 暂存并安检 ----------------
Step 5 '暂存文件并做安全检查'
git add -A 2>&1 | Out-Null
if ($LASTEXITCODE -ne 0) { Die 'git add 失败' }

$staged = @(git diff --cached --name-only)
if ($staged.Count -eq 0) {
    Warn '没有需要提交的变化'
}

$envLeak = @($staged | Where-Object { $_ -match '(^|/)\.env$' })
if ($envLeak.Count -gt 0) {
    git reset --quiet
    Write-Host ''
    Write-Host '[中止] 检测到 .env 被暂存，已取消暂存。' -ForegroundColor Red
    Write-Host '       .env 里有你的 API key，推到公开仓库几分钟内就会被扫描机器人抓走。' -ForegroundColor Red
    Write-Host '       请确认项目根目录的 .gitignore 里有 .env 这一行。' -ForegroundColor Red
    exit 1
}
Ok '.env 没有被暂存'

$tooBig = @(Get-ChildItem -LiteralPath $Root -Recurse -File -ErrorAction SilentlyContinue |
    Where-Object { $_.FullName -notlike '*\.git\*' -and $_.Length -gt 50MB })
if ($tooBig.Count -gt 0) {
    Warn ('超过 50MB 的文件：' + (($tooBig | ForEach-Object { $_.Name }) -join '、'))
}

# ---------------- 6. 打印清单 ----------------
Step 6 '将要上传的文件'
$totalBytes = 0
foreach ($f in $staged) {
    $full = Join-Path $Root $f
    if (Test-Path -LiteralPath $full) {
        $size = (Get-Item -LiteralPath $full).Length
        $totalBytes += $size
        Write-Host ("    {0,10:N0} B  {1}" -f $size, $f) -ForegroundColor DarkGray
    } else {
        Write-Host ("    {0,10}    {1}" -f '删除', $f) -ForegroundColor DarkGray
    }
}
Write-Host ''
Ok ("共 {0} 个文件，合计 {1:N1} KB" -f $staged.Count, ($totalBytes / 1KB))

if ($DryRun) {
    Write-Host ''
    Warn '这是预演模式，没有提交、也没有推送。'
    Warn '确认清单没问题后，去掉 -DryRun 再运行一次即可真正上传。'
    exit 0
}

# ---------------- 7. 提交 ----------------
Step 7 '提交'
$dirty = @(git status --porcelain)
if ($dirty.Count -gt 0) {
    git commit --quiet -m $Message 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) { Die '提交失败' }
    Ok ("已提交：" + (git log -1 --pretty=format:'%h %s'))
} else {
    Ok '没有新变化，跳过提交'
}

# ---------------- 8. 绑定远端 ----------------
Step 8 '绑定远端仓库'
$currentUrl = git remote get-url origin 2>&1
if ($LASTEXITCODE -eq 0 -and $currentUrl) {
    git remote set-url origin $RemoteUrl
    Ok "origin 已更新为 $RemoteUrl"
} else {
    git remote add origin $RemoteUrl
    if ($LASTEXITCODE -ne 0) { Die '添加 remote 失败' }
    Ok "origin -> $RemoteUrl"
}

# ---------------- 9. 远端已有内容时先合并 ----------------
Step 9 '检查远端是否为空'
$heads = git ls-remote --heads $RemoteUrl 2>&1
if ($LASTEXITCODE -ne 0) {
    Warn '读不到远端（可能需要先登录，或仓库地址/权限有问题）'
} elseif ($heads -match [regex]::Escape("refs/heads/$Branch")) {
    Warn "远端已有 $Branch 分支，先合并再推送"
    git fetch origin $Branch --quiet 2>&1 | Out-Null
    git merge --allow-unrelated-histories --no-edit "origin/$Branch" 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) {
        Die '合并冲突：请手动解决后再运行本脚本（git status 可以看到冲突文件）'
    }
    Ok '已合并远端内容'
} else {
    Ok '远端是空仓库，可以直接推送'
}

if ($SkipPush) {
    Write-Host ''
    Warn '已按要求只提交、不推送。'
    exit 0
}

# ---------------- 10. 推送 ----------------
Step 10 '推送到 GitHub'
Write-Host '    如果弹出登录窗口，选 "Sign in with your browser" 并在浏览器里授权即可。' -ForegroundColor DarkGray
Write-Host '    如果要求输入密码：密码位置要填 Personal Access Token（不是账号密码）。' -ForegroundColor DarkGray

git push -u origin $Branch
if ($LASTEXITCODE -ne 0) {
    Write-Host ''
    Write-Host '推送失败。常见原因和处理：' -ForegroundColor Yellow
    Write-Host '  1) 没登录 / token 过期  ->  git credential-manager configure  然后重跑本脚本'
    Write-Host '  2) 没有写权限           ->  确认你是 BNU-RenbenAI-PBL 组织成员，或已被邀请进这个仓库'
    Write-Host '  3) 需要 token           ->  https://github.com/settings/tokens 生成 classic token，勾选 repo'
    Write-Host '     用户名填 GitHub 用户名，密码填 token'
    Write-Host '  4) 远端被别人的提交挡住 ->  重跑本脚本（第 9 步会自动合并）'
    Die '推送未完成'
}

$repoUrl = $RemoteUrl -replace '\.git$', ''
$lastCommit = git log -1 --pretty=format:'%h  %an  %s'
Write-Host ''
Write-Host '============================================================' -ForegroundColor Green
Write-Host '  上传成功' -ForegroundColor Green
Write-Host "  仓库：$repoUrl" -ForegroundColor Green
Write-Host "  分支：$Branch" -ForegroundColor Green
Write-Host "  提交：$lastCommit" -ForegroundColor Green
Write-Host '============================================================' -ForegroundColor Green
Write-Host ''
Write-Host '提醒：' -ForegroundColor Yellow
Write-Host '  · .env 没有被上传，clone 后需要自己把 .env.example 复制成 .env 再填自己的 key'
Write-Host '  · 提交信息里带作者邮箱，仓库页面上会公开；不想暴露就改脚本顶部的 $UserEmail'
Write-Host '  · 以后改了代码，重新运行本脚本即可增量提交'
