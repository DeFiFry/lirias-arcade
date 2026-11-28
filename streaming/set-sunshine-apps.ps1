# Makes Moonlight list only "Liria's Arcade" and end the stream when the arcade is exited.
# Run via "Arcade Only In Moonlight.bat" (needs admin: Sunshine's config is in Program Files).
$ErrorActionPreference = 'Stop'
$cfgDir = Join-Path $env:ProgramFiles 'Sunshine\config'
$apps = Join-Path $cfgDir 'apps.json'
if (-not (Test-Path $apps)) { Write-Host "Sunshine's apps.json not found at $apps"; exit 1 }

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
Copy-Item $apps "$apps.bak-$stamp"
Write-Host "Backed up apps.json to apps.json.bak-$stamp"

$root = Split-Path -Parent $PSScriptRoot
$session = Join-Path $PSScriptRoot 'arcade-session.ps1'
$data = Get-Content $apps -Raw | ConvertFrom-Json
$old = $data.apps | Where-Object { $_.name -eq "Liria's Arcade" } | Select-Object -First 1
$image = if ($old -and $old.'image-path') { $old.'image-path' } else { Join-Path $root 'frontend\assets\icon-512.png' }

$arcade = [ordered]@{
  'name'                   = "Liria's Arcade"
  'output'                 = ''
  'cmd'                    = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$session`""
  'working-dir'            = $root
  'image-path'             = $image
  'exclude-global-prep-cmd'= 'false'
  'elevated'               = 'false'
  'auto-detach'            = 'false'
  'wait-all'               = 'true'
}
$steamSession = Join-Path $PSScriptRoot 'steam-session.ps1'
$steam = [ordered]@{
  'name'                   = 'Steam'
  'output'                 = ''
  'cmd'                    = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$steamSession`""
  'working-dir'            = $PSScriptRoot
  'image-path'             = 'steam.png'
  'exclude-global-prep-cmd'= 'false'
  'elevated'               = 'false'
  'auto-detach'            = 'false'
  'wait-all'               = 'true'
}
$out = [ordered]@{ 'env' = $data.env; 'apps' = @($arcade, $steam) }
# UTF-8 without a BOM (Windows PowerShell's -Encoding UTF8 adds one, which Sunshine may reject).
[System.IO.File]::WriteAllText($apps, ($out | ConvertTo-Json -Depth 10), (New-Object System.Text.UTF8Encoding($false)))
Write-Host "Moonlight now lists Liria's Arcade and Steam (exiting either ends the stream; exiting Steam also closes Steam on the PC)."

$svc = Get-Service -Name 'SunshineService' -ErrorAction SilentlyContinue
if ($svc) { Restart-Service -Name 'SunshineService' -Force; Write-Host 'Sunshine restarted.' }
else { Write-Host 'Restart Sunshine from its tray icon so it picks this up.' }
