# Tubedrop helper installer for Windows.
# Installs yt-dlp in a private Python environment and registers the helper
# with Chrome, Edge, Brave and Chromium for the current user (no admin needed).

param(
    [string[]]$ExtensionId = @(),
    [switch]$SkipTools,
    [switch]$Yes  # install missing Python, ffmpeg and Deno without asking
)

$ErrorActionPreference = 'Stop'
$HostName = 'io.github.mkanabi.tubedrop'
$DefaultId = 'epbediiikioglomoknadgefojkolfnoi'
$InstallDir = Join-Path $env:LOCALAPPDATA 'Tubedrop'
$Here = Split-Path -Parent $MyInvocation.MyCommand.Path

function Confirm-Install($question) {
    if ($Yes) { Write-Host "  $question Yes"; return $true }
    return (Read-Host "  $question [Y/n]") -notmatch '^[nN]'
}

function Step($text) { Write-Host "`n> $text" -ForegroundColor Cyan }
function Ok($text) { Write-Host "  $text" -ForegroundColor Green }
function Warn($text) { Write-Host "  $text" -ForegroundColor Yellow }

function Refresh-Path {
    $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
    $user = [Environment]::GetEnvironmentVariable('Path', 'User')
    $env:Path = "$machine;$user;$env:LOCALAPPDATA\Microsoft\WinGet\Links"
}

function Find-Python {
    $candidates = @(@('py', '-3'), @('python'), @('python3'))
    foreach ($c in $candidates) {
        $exe = $c[0]
        if (-not (Get-Command $exe -ErrorAction SilentlyContinue)) { continue }
        try {
            $pyArgs = @($c | Select-Object -Skip 1) + @('-c', 'import sys; print(sys.executable if sys.version_info >= (3, 9) else 0)')
            $path = (& $exe @pyArgs 2>$null | Select-Object -Last 1)
            if ($LASTEXITCODE -eq 0 -and $path -and (Test-Path $path)) { return $path.Trim() }
        } catch { }
    }
    # Python installed by winget isn't always on PATH yet: look in the usual places.
    $dirs = @("$env:LOCALAPPDATA\Programs\Python", "$env:ProgramFiles")
    foreach ($exe in (Get-ChildItem -Path $dirs -Filter 'Python3*' -Directory -ErrorAction SilentlyContinue |
            Sort-Object Name -Descending | ForEach-Object { Join-Path $_.FullName 'python.exe' })) {
        if (Test-Path $exe) { return $exe }
    }
    return $null
}

$HasWinget = [bool](Get-Command winget -ErrorAction SilentlyContinue)

Write-Host 'Tubedrop helper setup' -ForegroundColor White

# 1. Python ------------------------------------------------------------------
Step 'Looking for Python 3.9 or newer'
$Python = Find-Python
if (-not $Python -and $HasWinget) {
    if (Confirm-Install 'Python was not found. Install it now with winget?') {
        winget install -e --id Python.Python.3.13 --scope user --accept-source-agreements --accept-package-agreements
        Refresh-Path
        $Python = Find-Python
    }
}
if (-not $Python) {
    Write-Host '  Python 3.9+ is required. Get it from https://www.python.org/downloads/ (tick "Add python.exe to PATH"), then run this again.' -ForegroundColor Red
    exit 1
}
Ok "Using $Python"

# 2. Private environment with yt-dlp -----------------------------------------
Step "Installing yt-dlp into $InstallDir"
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
$Venv = Join-Path $InstallDir 'venv'
$VenvPython = Join-Path $Venv 'Scripts\python.exe'
if (-not (Test-Path $VenvPython)) {
    & $Python -m venv $Venv
    if ($LASTEXITCODE -ne 0) { throw 'Could not create the Python environment.' }
}
& $VenvPython -m pip install --disable-pip-version-check -q -U pip 'yt-dlp[default]'
if ($LASTEXITCODE -ne 0) { throw 'pip could not install yt-dlp. Check your internet connection and try again.' }
$YtVersion = & $VenvPython -c 'import yt_dlp; print(yt_dlp.version.__version__)'
Ok "yt-dlp $YtVersion"

# 3. Helper files ------------------------------------------------------------
Step 'Installing the helper'
Copy-Item -Force (Join-Path $Here 'tubedrop_host.py') $InstallDir
$Launcher = Join-Path $InstallDir 'tubedrop_host.cmd'
Set-Content -Path $Launcher -Encoding ASCII -Value "@echo off`r`n`"%~dp0venv\Scripts\python.exe`" -u `"%~dp0tubedrop_host.py`" %*"

$ids = @($DefaultId) + $ExtensionId | Where-Object { $_ } | Select-Object -Unique
$Manifest = [ordered]@{
    name            = $HostName
    description     = 'Tubedrop download helper'
    path            = $Launcher
    type            = 'stdio'
    allowed_origins = @($ids | ForEach-Object { "chrome-extension://$_/" })
}
$ManifestPath = Join-Path $InstallDir "$HostName.json"
# Write without a byte-order mark so every browser can parse it.
[IO.File]::WriteAllText($ManifestPath, ($Manifest | ConvertTo-Json), (New-Object Text.UTF8Encoding $false))
Ok "Helper at $Launcher"

# 4. Register with the browsers ----------------------------------------------
Step 'Registering with your browsers'
$browsers = [ordered]@{
    'Chrome'   = 'HKCU:\Software\Google\Chrome\NativeMessagingHosts'
    'Edge'     = 'HKCU:\Software\Microsoft\Edge\NativeMessagingHosts'
    'Brave'    = 'HKCU:\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts'
    'Chromium' = 'HKCU:\Software\Chromium\NativeMessagingHosts'
}
foreach ($b in $browsers.GetEnumerator()) {
    $key = Join-Path $b.Value $HostName
    New-Item -Path $key -Force | Out-Null
    Set-Item -Path $key -Value $ManifestPath
}
Ok 'Chrome, Edge, Brave and Chromium'

# 5. ffmpeg and Deno ---------------------------------------------------------
if (-not $SkipTools) {
    Step 'Checking ffmpeg (needed for HD video and MP3) and Deno (needed by yt-dlp for YouTube)'
    Refresh-Path
    $missing = @()
    if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) { $missing += @{ name = 'ffmpeg'; id = 'Gyan.FFmpeg' } }
    if (-not (Get-Command deno -ErrorAction SilentlyContinue)) { $missing += @{ name = 'Deno'; id = 'DenoLand.Deno' } }
    if ($missing.Count -eq 0) {
        Ok 'Both found'
    } elseif ($HasWinget) {
        $names = ($missing | ForEach-Object { $_.name }) -join ' and '
        if (Confirm-Install "$names not found. Install with winget now?") {
            foreach ($m in $missing) {
                winget install -e --id $m.id --accept-source-agreements --accept-package-agreements
            }
            Ok 'Done. The helper picks them up automatically.'
        } else {
            Warn "Skipped. Without ffmpeg, videos are limited to 360p."
        }
    } else {
        Warn 'Install ffmpeg (https://ffmpeg.org) and Deno (https://deno.com) for the best results.'
    }
}

Write-Host "`nAll set. The Tubedrop settings page updates by itself (or press 'Check again')." -ForegroundColor Green
