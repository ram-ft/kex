# Installs the kex command on Windows. No Node.js needed (Git is).
#
#   irm https://raw.githubusercontent.com/ram-ft/kex/main/install.ps1 | iex
#
# Downloads kex.exe from the latest GitHub release, checks its SHA-256 against the
# release's SHA256SUMS.txt, puts it in %LOCALAPPDATA%\Programs\kex and adds that
# folder to your user PATH.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$repo = 'ram-ft/kex'
$asset = 'kex-windows-x64.exe'
$base = "https://github.com/$repo/releases/latest/download"
$dir = Join-Path $env:LOCALAPPDATA 'Programs\kex'
$exe = Join-Path $dir 'kex.exe'
$tmp = "$exe.download"

if (-not [Environment]::Is64BitOperatingSystem) { throw 'kex needs 64-bit Windows.' }
New-Item -ItemType Directory -Force -Path $dir | Out-Null

Write-Host "Downloading kex..."
Invoke-WebRequest -Uri "$base/$asset" -OutFile $tmp -UseBasicParsing
$sums = (Invoke-WebRequest -Uri "$base/SHA256SUMS.txt" -UseBasicParsing).Content
if ($sums -is [byte[]]) { $sums = [Text.Encoding]::UTF8.GetString($sums) }
$expected = ($sums -split "`n" | Where-Object { $_ -match "\s\*?$([regex]::Escape($asset))\s*$" } | ForEach-Object { ($_ -split '\s+')[0] }) | Select-Object -First 1
$actual = (Get-FileHash -Algorithm SHA256 -Path $tmp).Hash.ToLower()
if (-not $expected -or $expected.ToLower() -ne $actual) {
  Remove-Item -Force $tmp
  throw "Checksum check failed for $asset; nothing was installed."
}
Move-Item -Force $tmp $exe

$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
if (-not $userPath) { $userPath = '' }
if (($userPath -split ';') -notcontains $dir) {
  [Environment]::SetEnvironmentVariable('Path', (($userPath.TrimEnd(';') + ';' + $dir).TrimStart(';')), 'User')
}
if (($env:Path -split ';') -notcontains $dir) { $env:Path = "$env:Path;$dir" }

$version = & $exe --version
Write-Host "Installed kex $version to $exe" -ForegroundColor Green
if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  Write-Warning 'Git is not installed. kex needs it: download from https://git-scm.com, then open a new terminal.'
}
Write-Host 'Next: open a new terminal and run   kex help'
