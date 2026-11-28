# Sunshine runs this as the "Liria's Arcade" app (not detached), so the Moonlight
# stream lasts exactly as long as the arcade: it opens the arcade, waits until its
# server is up, then waits until the arcade is exited (the server stops), and returns.
# When this script ends, Sunshine ends the stream on the Mac.
$ErrorActionPreference = 'SilentlyContinue'
$root = Split-Path -Parent $PSScriptRoot
$url = 'http://localhost:8080/api/games'

function Test-Arcade {
  try { Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 2 | Out-Null; return $true } catch { return $false }
}

# Open the arcade (or bring the open one to the front) exactly as the desktop shortcut does.
Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', "`"$root\Launch-Arcade.bat`"" -WorkingDirectory $root -WindowStyle Hidden

# Wait up to 60 s for the arcade to answer.
$deadline = (Get-Date).AddSeconds(60)
while (-not (Test-Arcade)) {
  if ((Get-Date) -gt $deadline) { exit 1 }
  Start-Sleep -Seconds 1
}

# Stay alive while the arcade runs. Two misses in a row (about 6 s) count as exited,
# so a single slow answer never ends the stream.
$misses = 0
while ($misses -lt 2) {
  Start-Sleep -Seconds 3
  if (Test-Arcade) { $misses = 0 } else { $misses++ }
}
exit 0
