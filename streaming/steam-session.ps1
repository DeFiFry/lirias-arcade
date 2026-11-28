# Sunshine runs this as the "Steam" app (not detached), so the Moonlight stream lasts
# exactly as long as Steam Big Picture: it opens Big Picture, waits until its window is
# up, then waits until Big Picture is exited, shuts Steam down (tray included) and
# returns. When this script ends, Sunshine ends the stream on the Mac.
$ErrorActionPreference = 'SilentlyContinue'
$title = 'Steam Big Picture Mode'

$steamExe = (Get-ItemProperty 'HKCU:\Software\Valve\Steam').SteamExe
if (-not $steamExe) { $steamExe = 'E:\Program Files\Steam\steam.exe' }
$steamExe = $steamExe -replace '/', '\'

function Test-BigPicture {
  [bool](Get-Process | Where-Object { $_.MainWindowTitle -eq $title })
}

# Open Big Picture (starts Steam first if it isn't running).
Start-Process 'steam://open/bigpicture'

# Wait up to 2 minutes for the Big Picture window (Steam can take a while to start).
$deadline = (Get-Date).AddSeconds(120)
while (-not (Test-BigPicture)) {
  if ((Get-Date) -gt $deadline) { exit 1 }
  Start-Sleep -Seconds 2
}

# Stay alive while Big Picture is open. Two misses in a row (about 6 s) count as exited,
# so a moment where the window is being redrawn never ends the stream.
$misses = 0
while ($misses -lt 2) {
  Start-Sleep -Seconds 3
  if (Test-BigPicture) { $misses = 0 } else { $misses++ }
}

# Paul's choice (2026-11-29): exiting on the Mac also closes Steam on the PC, tray included.
Start-Process -FilePath $steamExe -ArgumentList '-shutdown' -WindowStyle Hidden
exit 0
