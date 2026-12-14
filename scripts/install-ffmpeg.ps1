<#
.SYNOPSIS
  Downloads a pinned, checksum-verified FFmpeg build into tools\ffmpeg.
  Called by install-vidaloom.bat. Safe to re-run.

  To upgrade FFmpeg: change $Version, $Url and $Sha256 together.
  Builds: https://github.com/GyanD/codexffmpeg/releases (gyan.dev "essentials" build)
#>
param(
  [Parameter(Mandatory = $true)][string]$Destination,
  [switch]$Force
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'   # Invoke-WebRequest is very slow with the progress bar
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$Version = '9.1'
$Url     = "https://github.com/GyanD/codexffmpeg/releases/download/$Version/ffmpeg-$Version-essentials_build.zip"
$Sha256  = 'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd'

$versionFile = Join-Path $Destination 'VERSION'
$ffmpegExe   = Join-Path $Destination 'bin\ffmpeg.exe'
$ffprobeExe  = Join-Path $Destination 'bin\ffprobe.exe'

if (-not $Force -and (Test-Path $ffmpegExe) -and (Test-Path $ffprobeExe) -and (Test-Path $versionFile)) {
  if ((Get-Content $versionFile -Raw).Trim() -eq $Version) {
    Write-Host "   FFmpeg $Version already installed."
    exit 0
  }
}

$toolsDir = Split-Path $Destination -Parent
$work     = Join-Path $toolsDir '.download'
$zip      = Join-Path $work "ffmpeg-$Version.zip"
$extract  = Join-Path $work 'extract'

try {
  New-Item -ItemType Directory -Force -Path $work | Out-Null

  Write-Host "   Downloading FFmpeg $Version (~115 MB)..."
  Invoke-WebRequest -Uri $Url -OutFile $zip -UseBasicParsing

  Write-Host '   Verifying checksum...'
  $actual = (Get-FileHash -Algorithm SHA256 -Path $zip).Hash.ToLowerInvariant()
  if ($actual -ne $Sha256) {
    throw "Checksum mismatch for FFmpeg download.`n   expected $Sha256`n   got      $actual"
  }

  Write-Host '   Extracting...'
  if (Test-Path $extract) { Remove-Item -Recurse -Force $extract }
  Expand-Archive -Path $zip -DestinationPath $extract -Force

  $root = Get-ChildItem -Path $extract -Directory | Where-Object {
    Test-Path (Join-Path $_.FullName 'bin\ffmpeg.exe')
  } | Select-Object -First 1
  if (-not $root) { throw 'ffmpeg.exe not found in the downloaded archive.' }

  if (Test-Path $Destination) { Remove-Item -Recurse -Force $Destination }
  Move-Item -Path $root.FullName -Destination $Destination
  Set-Content -Path $versionFile -Value $Version -Encoding ascii

  & $ffmpegExe -hide_banner -version | Select-Object -First 1 | ForEach-Object { Write-Host "   $_" }
  exit 0
}
catch {
  Write-Host ''
  Write-Host "   ERROR: $($_.Exception.Message)" -ForegroundColor Red
  exit 1
}
finally {
  if (Test-Path $work) { Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue }
}
