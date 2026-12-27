'use strict';

const express = require('express');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
// ARCADE_ROMS_DIR / ARCADE_RPCS3_PATH / ARCADE_TEST_NO_FOCUS are only for the
// tests (a temp rom folder, a stand-in emulator, no focus script); the arcade
// itself never sets them.
const ROMS_DIR = process.env.ARCADE_ROMS_DIR || path.join(ROOT, 'roms');
const COLLECTION_DIR = path.join(ROOT, 'arcade-collection');
const MUSIC_DIR = path.join(ROOT, 'Music');
const RETROARCH_CONFIG_PATH = path.join(ROOT, 'retroarch.cfg');
// The settings, the names shown on screen and the scan of every system's
// folder live in lib/games.js (one scan for the menu, the catalogue and GAMES.txt).
const gamesLib = require('./lib/games');
const CONFIG = gamesLib.loadConfig(__dirname);
const { loadTitles, displayName, windowsGameName, TITLES_PATH } = gamesLib;
const { allGames } = gamesLib.createGames({ config: CONFIG, romsDir: ROMS_DIR, collectionDir: COLLECTION_DIR });
const cabinet = require('./cabinet');
// PlayStation 3 games run in RPCS3, not RetroArch (lib/ps3.js).
const ps3 = require('./lib/ps3');
// Native Windows games: game FOLDERS on the PC shelf (lib/pcgames.js). Files
// there still go to ScummVM in RetroArch.
const pcgames = require('./lib/pcgames');
try { cabinet.init(CONFIG.cabinet); } catch (err) { console.error('[cabinet] init failed:', err.message); }

// state/now-playing.json + state/catalog.json for Amarin's activity report
// (see now-playing.js). Never allowed to stop a game launching.
const nowPlayingLib = require('./now-playing');
const STATE_DIR = process.env.ARCADE_STATE_DIR || path.join(ROOT, 'state');

// GAMES.txt: every game in the menu's order, like Liria Cinema's FILMS.txt
// (lib/game-list.js; Paul, 27 Dec 2026). Git-ignored (this repo is public).
// Only for the arcade itself: a test copy (a temp rom or state folder,
// ARCADE_ROMS_DIR / ARCADE_STATE_DIR) never touches it unless ARCADE_GAME_LIST
// names a file.
const { GameListWriter } = require('./lib/game-list');
const GAME_LIST_FILE = process.env.ARCADE_GAME_LIST
  || (process.env.ARCADE_ROMS_DIR || process.env.ARCADE_STATE_DIR ? null : path.join(ROOT, 'GAMES.txt'));
const gameList = GAME_LIST_FILE ? new GameListWriter(GAME_LIST_FILE) : null;
const nowPlaying = nowPlayingLib.create({ stateDir: STATE_DIR });

// A double press can fire two launch requests before the first RetroArch
// window appears; two instances would fight over the same command port.
let lastRomLaunch = 0;

// The RetroArch game running right now (null when none). While one is open the
// arcade page ignores its controller and a second launch is refused: Chrome
// still reads the pad in the background, so without this every button press in
// the game could open the same game again.
let runningRom = null; // { pid, title }

// Home network mode (lib/living-room.js), off until an Arcade PIN is set with
// "Set Arcade PIN.bat": a SEPARATE, read-only listener on 0.0.0.0:6969 for the
// Living Room page on the Mac (status + Moonlight steps). It has none of this
// app's routes, so nothing here (launch, shutdown, games, music) is reachable
// from another device through it. This app's own listener below is unchanged.
// Any failure here only switches the Living Room page off; the arcade runs on.
let livingRoom = null;
try {
  livingRoom = require('./lib/living-room').createLivingRoom({
    stateDir: STATE_DIR,
    port: Number(process.env.ARCADE_LAN_PORT || 6969),
    getGame: () => ({ romRunning: !!runningRom, title: runningRom ? runningRom.title : null }),
  });
} catch (err) {
  console.error('[living-room] off:', err.message);
  livingRoom = null;
}
function closeLivingRoom() {
  try { if (livingRoom) livingRoom.close(); } catch (err) { /* best effort */ }
}

// For a PowerShell single-quoted string: double the quotes, drop anything odd.
function psQuote(text) {
  return String(text).replace(/[\r\n\0`$"]/g, '').replace(/'/g, "''").slice(0, 200);
}


const PORT = process.env.PORT || 8080;

const app = express();
app.use(express.json());
app.use(express.static(__dirname));
app.use('/games', express.static(COLLECTION_DIR));
app.use('/music', express.static(MUSIC_DIR));


function coreExtension() {
  if (process.platform === 'win32') return '.dll';
  if (process.platform === 'darwin') return '.dylib';
  return '.so';
}

// The arcade server itself runs hidden/backgrounded (see Launch-Arcade.bat),
// so Windows denies it foreground-activation rights - a plain SetForegroundWindow
// call from it is silently ignored by Windows' foreground-lock protection, and
// any window a spawned game opens comes up unfocused (often minimized to the
// taskbar) instead of being brought to the front. Attaching our thread's input
// queue to the current foreground thread before calling SetForegroundWindow is
// the standard way around that lock. Polling for the child's main window handle
// this way fixes focus without touching how the game itself is launched.
function bringToForeground(pid, title) {
  if (process.platform !== 'win32') return;
  const script = `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class ArcadeFocus {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, IntPtr lpdwProcessId);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern bool SetWindowText(IntPtr hWnd, string lpString);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
}
"@
# The game's name as the window title (taskbar / Alt-Tab), instead of
# RetroArch's own. RetroArch can set its title again at any time (slow PS2
# boots, video re-inits), so after focusing, keep putting it back for as long
# as this RetroArch is running. One title read every second costs nothing.
$title = '${psQuote(title || '')}'
$HWND_TOPMOST = [IntPtr]::new(-1)
$HWND_NOTOPMOST = [IntPtr]::new(-2)
$SWP_NOMOVE_NOSIZE = 0x3
$VK_MENU = 0x12
$KEYEVENTF_KEYUP = 0x2

# Try repeatedly for a while, and re-check after a short pause even once it
# looks successful - RetroArch's own fullscreen-mode startup can briefly hand
# focus elsewhere again a moment after our first attempt lands.
$deadline = (Get-Date).AddSeconds(20)
while ((Get-Date) -lt $deadline) {
  $p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue
  if ($p -and $p.MainWindowHandle -ne 0) {
    $hwnd = $p.MainWindowHandle
    $confirmed = 0
    while ((Get-Date) -lt $deadline -and $confirmed -lt 2) {
      $foreThread = [ArcadeFocus]::GetWindowThreadProcessId([ArcadeFocus]::GetForegroundWindow(), [IntPtr]::Zero)
      $appThread = [ArcadeFocus]::GetCurrentThreadId()
      $attached = $false
      if ($foreThread -ne 0 -and $foreThread -ne $appThread) {
        $attached = [ArcadeFocus]::AttachThreadInput($appThread, $foreThread, $true)
      }
      # A synthetic Alt tap satisfies one of Windows' own conditions for
      # allowing a foreground switch, on top of the thread-input attach.
      [ArcadeFocus]::keybd_event($VK_MENU, 0, 0, [UIntPtr]::Zero)
      [ArcadeFocus]::ShowWindow($hwnd, 9) | Out-Null
      [ArcadeFocus]::SetWindowPos($hwnd, $HWND_TOPMOST, 0, 0, 0, 0, $SWP_NOMOVE_NOSIZE) | Out-Null
      [ArcadeFocus]::SetWindowPos($hwnd, $HWND_NOTOPMOST, 0, 0, 0, 0, $SWP_NOMOVE_NOSIZE) | Out-Null
      [ArcadeFocus]::BringWindowToTop($hwnd) | Out-Null
      [ArcadeFocus]::SetForegroundWindow($hwnd) | Out-Null
      [ArcadeFocus]::keybd_event($VK_MENU, 0, $KEYEVENTF_KEYUP, [UIntPtr]::Zero)
      if ($attached) {
        [ArcadeFocus]::AttachThreadInput($appThread, $foreThread, $false) | Out-Null
      }
      Start-Sleep -Milliseconds 250
      if ([ArcadeFocus]::GetForegroundWindow() -eq $hwnd) { $confirmed++ } else { $confirmed = 0 }
    }
    break
  }
  Start-Sleep -Milliseconds 200
}
if ($title) {
  $sb = New-Object System.Text.StringBuilder 512
  $started = $null
  $i = 0
  while ($true) {
    $p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue
    # Stop when this game closes. The start-time check means a later process
    # that happens to reuse the same id is never renamed.
    if (-not $p -or $p.ProcessName -ne 'retroarch') { break }
    if ($null -eq $started) { $started = $p.StartTime } elseif ($p.StartTime -ne $started) { break }
    if ($p.MainWindowHandle -ne 0) {
      [void]$sb.Clear()
      [ArcadeFocus]::GetWindowText($p.MainWindowHandle, $sb, 512) | Out-Null
      if ($sb.ToString() -ne $title) { [ArcadeFocus]::SetWindowText($p.MainWindowHandle, $title) | Out-Null }
    }
    # Twice a second for the first minute (startup), then once a second.
    if ($i -lt 120) { $i++; Start-Sleep -Milliseconds 500 } else { Start-Sleep -Milliseconds 1000 }
  }
}
`;
  // detached:true is deliberately NOT used here (unlike the game spawn below) -
  // on Windows it applies the DETACHED_PROCESS creation flag, which starves
  // powershell.exe of a console and makes it die immediately/silently before
  // running any of the script above. .unref() alone is enough to keep this
  // from blocking the server's own process lifetime.
  spawn('powershell', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', script], {
    stdio: 'ignore',
    windowsHide: true,
  }).unref();
}


// The menu's categories in its own order (CATEGORY_ORDER in app.js), so
// state/catalog.json lists exactly what the menu shows.
function menuOrder() {
  return nowPlayingLib.readMenuOrder(path.join(__dirname, 'app.js'))
    || Object.keys(CONFIG.systems).map((key) => ({ key, label: CONFIG.systems[key].label || key }));
}

function updateCatalog(games) {
  let list = games;
  try { list = list || allGames(); } catch (err) { console.error('[now-playing] catalog skipped:', err.message); return; }
  const order = menuOrder();
  try { nowPlaying.writeCatalog(list, order); } catch (err) { console.error('[now-playing] catalog skipped:', err.message); }
  if (gameList) gameList.update(list, order);
}

// While the arcade is open, a game copied into (or removed from, or renamed in)
// a system's folder, or a name changed in titles.json, reaches GAMES.txt and the
// catalogue about 30 seconds after the last change (a big copy settles first).
// Never while a game is running: it waits until the game is closed. Each
// system folder is watched on its own (not the PC games' insides, which write
// saves and logs while they run). A watch that fails only means the list
// catches up at the next start or menu load.
const LIST_SETTLE_MS = Number(process.env.ARCADE_LIST_SETTLE_MS || 30000);
let listTimer = null;
function listChanged() {
  clearTimeout(listTimer);
  listTimer = setTimeout(function rescan() {
    if (runningRom) { listTimer = setTimeout(rescan, LIST_SETTLE_MS); return; }
    listTimer = null;
    updateCatalog();
  }, LIST_SETTLE_MS);
  if (listTimer.unref) listTimer.unref();
}
function watchForNewGames() {
  if (!gameList) return;
  const targets = [ROMS_DIR, TITLES_PATH, ...Object.keys(CONFIG.systems).map((s) => path.join(ROMS_DIR, s))];
  for (const target of targets) {
    try {
      if (!fs.existsSync(target)) continue;
      const w = fs.watch(target, { persistent: false }, listChanged);
      w.on('error', () => { try { w.close(); } catch (err) { /* already closed */ } });
    } catch (err) {
      console.error(`[game-list] not watching ${path.basename(target)}: ${err.message}`);
    }
  }
}

app.get('/api/games', (req, res) => {
  const games = allGames();
  res.json({ games });
  updateCatalog(games);
});

app.post('/api/launch', (req, res) => {
  const { id } = req.body || {};
  if (!id) return res.status(400).json({ error: 'Missing id' });

  const parts = id.split(':');
  const type = parts[0];

  if (type === 'html5') {
    const folder = parts[1];
    return res.json({ type: 'html5', url: `/games/${folder}/index.html` });
  }

  if (type === 'rom') {
    const [, system, file] = parts;
    const systemConfig = CONFIG.systems[system];
    if (!systemConfig) return res.status(400).json({ error: `Unknown system: ${system}` });

    const romPath = path.join(ROMS_DIR, system, file);
    if (!fs.existsSync(romPath)) return res.status(404).json({ error: `ROM not found: ${file}` });
    if (runningRom) return res.json({ type: 'rom', launched: false, ignored: 'game running', title: runningRom.title });
    if (Date.now() - lastRomLaunch < 3000) return res.json({ type: 'rom', launched: false, ignored: 'already launching' });
    lastRomLaunch = Date.now();

    if (systemConfig.emulator === 'rpcs3') return launchRpcs3(res, system, file, romPath, systemConfig);
    if (systemConfig.windowsGames && fs.statSync(romPath).isDirectory()) return launchWindowsGame(res, system, file, romPath);

    // Optional per-game core, matched by exact file name (e.g. the widescreen
    // Genesis core for one modded ROM); every other game uses the system core.
    const coreName = (systemConfig.coreOverrides && systemConfig.coreOverrides[file]) || systemConfig.core;
    const corePath = path.join(CONFIG.coresDir, `${coreName}${coreExtension()}`);
    if (!fs.existsSync(corePath)) {
      return res.status(500).json({
        error: `Core not found at ${corePath}. Edit frontend/config.json coresDir to point at your RetroArch cores folder.`,
      });
    }

    // --appendconfig layers Lirias-Arcade's own retroarch.cfg (fullscreen,
    // BIOS/system_directory, control bindings) on top of whatever the local
    // RetroArch install's own default config has, without needing every
    // setting duplicated here or the user's global config touched.
    const args = ['-L', corePath, romPath];
    const appendConfigs = [];
    if (fs.existsSync(RETROARCH_CONFIG_PATH)) appendConfigs.push(RETROARCH_CONFIG_PATH);

    // Arcade-cabinet side art over the black bars (see cabinet.js). A failure
    // here must never stop the game from launching.
    try {
      const toggle = systemConfig.cabinetToggles && systemConfig.cabinetToggles[file];
      const cabinetCfg = cabinet.prepareLaunch({ system, file, core: coreName, systemConfig, toggle });
      if (cabinetCfg) appendConfigs.push(cabinetCfg);
    } catch (err) {
      console.error('[cabinet] disabled for this launch:', err.message);
    }
    // RetroArch layers several --appendconfig files separated by '|'.
    if (appendConfigs.length) args.push(`--appendconfig=${appendConfigs.join('|')}`);

    try {
      const child = spawn(CONFIG.retroarchPath, args, {
        detached: true,
        stdio: 'ignore',
        // The PS5 (DualSense) pad goes through SDL2, which drops controller input whenever the
        // RetroArch window loses focus and may not pick it back up after an alt-tab or a click
        // elsewhere. This SDL hint keeps the pad live regardless of focus (an Xbox/XInput pad
        // never had this problem).
        env: { ...process.env, SDL_JOYSTICK_ALLOW_BACKGROUND_EVENTS: '1' },
      });
      child.unref();
      const title = displayName(loadTitles(), system, file).title;
      const running = { pid: child.pid, title };
      runningRom = running;
      nowPlaying.start({ title, pid: child.pid });
      const ended = () => {
        if (runningRom === running) {
          runningRom = null;
          nowPlaying.stop();
        }
      };
      child.on('exit', ended);
      child.on('error', ended);
      bringToForeground(child.pid, title);
      try { cabinet.watch(child); } catch (err) { console.error('[cabinet] watch failed:', err.message); }
      return res.json({ type: 'rom', launched: true });
    } catch (err) {
      return res.status(500).json({ error: `Failed to launch RetroArch: ${err.message}` });
    }
  }

  return res.status(400).json({ error: `Unknown game id: ${id}` });
});

// A PS3 game in RPCS3 (lib/ps3.js). Tracked exactly like a RetroArch game
// (runningRom, now-playing, the page leaving the controller alone), so it
// returns to the arcade the same way: when RPCS3 closes (the PS button's home
// menu > Exit Game, or the game quitting), the menu takes the pad back. No
// cabinet side art (that drives RetroArch's overlay) and no window renaming
// (RPCS3's own title is set to the game's name in its config.yml).
function launchRpcs3(res, system, file, romPath, systemConfig) {
  const target = ps3.bootTarget(romPath, systemConfig.fileExts);
  if (!target) {
    lastRomLaunch = 0;
    return res.status(404).json({ error: `Not a PS3 game (no .iso or PS3_GAME/USRDIR/EBOOT.BIN): ${file}` });
  }
  const exe = process.env.ARCADE_RPCS3_PATH || CONFIG.rpcs3Path;
  if (!exe || !fs.existsSync(exe)) {
    lastRomLaunch = 0;
    return res.status(500).json({ error: `RPCS3 not found at ${exe}. Edit frontend/config.json rpcs3Path.` });
  }
  try {
    const child = spawn(exe, ps3.buildArgs({ target, inputConfig: systemConfig.inputConfig }), {
      cwd: path.dirname(exe),
      detached: true,
      stdio: 'ignore',
      // Pads go through RPCS3's SDL3 handler (rpcs3/config/input_configs/global/Default.yml).
      // SDL only drops pad events on focus loss when it owns windows, and RPCS3 draws with Qt,
      // so this is belt and braces (RPCS3's own "Background input enabled" is on by default).
      // Same hint as RetroArch above, so a pad never goes dead after a click elsewhere.
      env: { ...process.env, SDL_JOYSTICK_ALLOW_BACKGROUND_EVENTS: '1' },
    });
    child.unref();
    const title = displayName(loadTitles(), system, file).title;
    const running = { pid: child.pid, title };
    runningRom = running;
    nowPlaying.start({ title, pid: child.pid });
    const ended = () => {
      if (runningRom === running) {
        runningRom = null;
        nowPlaying.stop();
      }
    };
    child.on('exit', ended);
    child.on('error', ended);
    if (!process.env.ARCADE_TEST_NO_FOCUS) bringToForeground(child.pid, '');
    return res.json({ type: 'rom', launched: true, emulator: 'RPCS3' });
  } catch (err) {
    return res.status(500).json({ error: `Failed to launch RPCS3: ${err.message}` });
  }
}

// A native Windows game from a folder on the PC shelf (lib/pcgames.js). Tracked
// like RPCS3 above (runningRom, now-playing, the page leaving the controller
// alone). When the exe we started exits, a game that relaunched itself through
// a launcher is still followed: while any process from inside the game folder
// runs, the game counts as open (pcgames.watchFolder). Then the menu takes the
// pad back. No cabinet art and no window renaming, and only a gentle focus.
function launchWindowsGame(res, system, file, folder) {
  const game = (file && file !== '.' && file !== '..' && path.basename(file) === file) ? pcgames.findGame(folder) : null;
  if (!game) {
    lastRomLaunch = 0;
    return res.status(404).json({ error: `No Windows game found in ${system}/${file} (add an ${pcgames.CONFIG_FILE} naming its exe)` });
  }
  const launch = pcgames.buildLaunch(game);
  let child;
  try {
    child = spawn(launch.command, launch.args, launch.options);
  } catch (err) {
    lastRomLaunch = 0;
    return res.status(500).json({ error: `Failed to launch ${file}: ${err.message}` });
  }
  child.unref();
  const title = windowsGameName(loadTitles(), system, file, game).title;
  const running = { pid: child.pid, title };
  runningRom = running;
  nowPlaying.start({ title, pid: child.pid });
  const focus = !process.env.ARCADE_TEST_NO_FOCUS;
  const ended = () => {
    if (runningRom === running) {
      runningRom = null;
      nowPlaying.stop();
    }
  };
  let exitedOnce = false;
  const exited = () => {
    if (exitedOnce) return;
    exitedOnce = true;
    if (runningRom !== running) return;
    pcgames.watchFolder(game.folder, {
      graceSec: Number(process.env.ARCADE_PC_WATCH_GRACE || 12),
      everyMs: Number(process.env.ARCADE_PC_WATCH_EVERY_MS || 2000),
      onFound: (pid) => { if (focus && runningRom === running) pcgames.focusGame(pid); },
      onDone: ended,
    });
  };
  child.on('exit', exited);
  child.on('error', (err) => {
    console.error(`[pc] ${file} could not start: ${err.message}`);
    exitedOnce = true;
    ended();
  });
  // A gentle focus only (pcgames.focusGame), never RetroArch's bringToForeground:
  // its 20 s of restore / topmost / Alt taps hung BioShock Infinite on a black
  // full screen (2026-11-29).
  if (focus && child.pid) pcgames.focusGame(child.pid);
  return res.json({ type: 'rom', launched: true, native: true });
}

// The arcade page asks this while a RetroArch game is open, and takes the
// controller back once it says nothing is running.
app.get('/api/status', (req, res) => {
  res.json({ romRunning: !!runningRom, title: runningRom ? runningRom.title : null });
});

app.post('/api/shutdown', (req, res) => {
  res.json({ ok: true });
  console.log('Shutdown requested from UI — stopping server.');
  nowPlaying.stop();
  closeLivingRoom();
  setTimeout(() => process.exit(0), 200);
});

const server = app.listen(PORT, () => {
  console.log(`Lirias-Arcade frontend running at http://localhost:${PORT}`);
  // Only once the port is ours: a second server that fails with EADDRINUSE
  // must not delete the running server's file.
  nowPlaying.clearLeftover();
  updateCatalog();
  watchForNewGames();
  // Then, only if an Arcade PIN is set, the Living Room page for the home network.
  if (livingRoom) {
    livingRoom.start().then((lanPort) => {
      if (lanPort) console.log(`Living Room page on the home network (Arcade PIN needed): http://lirias-arcade.local:${lanPort}`);
    }).catch((err) => console.error('[living-room] off:', err.message));
  }
});

// Best effort: a server killed outright leaves its file to go stale (the
// report ignores it after 90 s). stop() only removes a file this process wrote.
process.on('exit', () => nowPlaying.stop());
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
  try { process.on(sig, () => { nowPlaying.stop(); closeLivingRoom(); process.exit(0); }); } catch (err) { /* signal not on this platform */ }
}

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\nPort ${PORT} is already in use — the arcade server may already be running.`);
    console.error(`Open http://localhost:${PORT} in your browser, or close the other server window first.\n`);
    process.exit(1);
  }
  throw err;
});
