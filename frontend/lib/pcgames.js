'use strict';

// Native Windows games on the PC shelf. Only systems with "windowsGames": true
// in config.json use this (the PC system). FILES in roms/PC still go to the
// ScummVM core in RetroArch exactly as before; a FOLDER in roms/PC that holds a
// Windows game becomes a game of its own, started straight from its .exe.
//
//   roms/PC/
//     Monkey Island.zip                      <- a file: ScummVM, as always
//     BioShock Infinite/                     <- a folder: a Windows game
//       arcade-game.json                        (optional, see below)
//       Binaries/Win32/BioShockInfinite.exe
//
// Which .exe starts the game:
//   1. arcade-game.json in the game folder, when it is there:
//        { "exe": "Binaries\\Win32\\BioShockInfinite.exe", "args": [],
//          "title": "BioShock Infinite", "info": "", "env": {} }
//      "exe" is relative to the game folder and must stay inside it. "args",
//      "title", "info" and "env" are optional. "env" is added to the game's
//      environment (a hook for per-game controller settings; empty by default).
//      A broken arcade-game.json leaves the game off the menu (never a guess).
//   2. Otherwise auto-detect, and only when it is unambiguous: a known main exe
//      (KNOWN_EXES), else the one game .exe in the folder's top three levels,
//      else the one whose name matches the folder's name. Installers,
//      redistributables and crash reporters never count.
//   A folder with no game .exe (or two equally likely ones and no
//   arcade-game.json) is left off the menu.

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const CONFIG_FILE = 'arcade-game.json';
const MAX_DEPTH = 3; // the folder itself, then two levels of subfolders

// Main exes of games we know, relative to the game folder (forward slashes).
const KNOWN_EXES = [
  'Binaries/Win32/BioShockInfinite.exe',
];

// Folders that only hold installers or redistributables: never searched.
const IGNORED_DIRS = [
  /^_?commonredist$/i, /^redist(ributables?)?$/i, /^_?redist$/i, /^vcredist/i, /^vc_?redist/i,
  /^directx/i, /^dxsetup/i, /^dotnet/i, /^dotnetfx/i, /^physx/i, /^openal/i,
  /^__?installer/i, /^installers?$/i, /^_?support$/i, /^prereq/i, /^ue4prereq/i,
  /^easyanticheat/i, /^battleye/i, /^crash/i, /^\$/,
];

// .exe files that are never the game.
const IGNORED_EXES = [
  /^unins/i, /^setup/i, /^install/i, /installer/i, /^update/i, /^patch/i,
  /redist/i, /vcredist/i, /vc_redist/i, /^dxsetup/i, /^dxwebsetup/i, /^dotnet/i,
  /^oalinst/i, /^physx/i, /prereq/i, /crash/i, /bugreport/i, /errorreport/i,
  /^easyanticheat/i, /^battleye/i, /^be(service|launcher)/i, /^cefprocess/i,
  /^dxdiag/i, /^7z/i, /^touchup/i, /^activation/i, /^register/i,
];

function isFile(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

function isDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

function isGameExeName(name) {
  return /\.exe$/i.test(name) && !IGNORED_EXES.some((re) => re.test(name));
}

function simplify(text) {
  return String(text).toLowerCase().replace(/\.exe$/i, '').replace(/[^a-z0-9]/g, '');
}

// True when `child` is `dir` itself or inside it (no "..", no other drive).
function inside(dir, child) {
  const rel = path.relative(dir, child);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

// Every game-looking .exe in the folder's top MAX_DEPTH levels, as full paths.
function findExes(folder) {
  const found = [];
  const walk = (dir, depth) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const full = path.join(dir, e.name);
      if (e.isFile()) {
        if (isGameExeName(e.name)) found.push(full);
      } else if (e.isDirectory() && depth + 1 < MAX_DEPTH && !IGNORED_DIRS.some((re) => re.test(e.name))) {
        walk(full, depth + 1);
      }
    }
  };
  walk(folder, 0);
  return found;
}

// The main exe by auto-detect, or null when there is none or it is ambiguous.
function detectExe(folder) {
  for (const rel of KNOWN_EXES) {
    const p = path.join(folder, ...rel.split('/'));
    if (isFile(p)) return p;
  }
  const exes = findExes(folder);
  if (exes.length === 1) return exes[0];
  if (exes.length === 0) return null;
  const name = simplify(path.basename(folder));
  const matches = exes.filter((exe) => {
    const base = simplify(path.basename(exe));
    return base.length >= 3 && (name === base || name.includes(base) || base.includes(name));
  });
  if (matches.length === 1) return matches[0];
  // Several matches: an exact name match still settles it.
  const exact = matches.filter((exe) => simplify(path.basename(exe)) === name);
  return exact.length === 1 ? exact[0] : null;
}

function readSettings(folder) {
  const file = path.join(folder, CONFIG_FILE);
  if (!isFile(file)) return null;
  try {
    let text = fs.readFileSync(file, 'utf8');
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    const data = JSON.parse(text);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('not an object');
    return data;
  } catch (err) {
    return { error: err.message };
  }
}

// The game in one folder of roms/PC: { exe, cwd, args, env, title, info,
// folder }, or null when the folder is not a game.
function findGame(folder, log = () => {}) {
  if (!isDir(folder)) return null;
  const settings = readSettings(folder);
  let exe = null;
  let args = [];
  let env = {};
  let title = '';
  let info = '';
  if (settings) {
    const where = `${path.basename(folder)}/${CONFIG_FILE}`;
    if (settings.error) { log(`${where} ignored, it isn't valid JSON (${settings.error})`); return null; }
    if (settings.args !== undefined) {
      if (!Array.isArray(settings.args)) { log(`${where}: "args" must be a list`); return null; }
      args = settings.args.map(String);
    }
    if (settings.env !== undefined) {
      if (!settings.env || typeof settings.env !== 'object' || Array.isArray(settings.env)) { log(`${where}: "env" must be an object`); return null; }
      for (const [k, v] of Object.entries(settings.env)) env[k] = String(v);
    }
    if (typeof settings.title === 'string') title = settings.title.trim();
    if (typeof settings.info === 'string') info = settings.info.trim();
    if (settings.exe !== undefined) {
      if (typeof settings.exe !== 'string' || !settings.exe.trim()) { log(`${where}: "exe" must be a path`); return null; }
      const p = path.resolve(folder, settings.exe.trim());
      if (!inside(folder, p) || !/\.exe$/i.test(p) || !isFile(p)) { log(`${where}: exe not found in the game folder: ${settings.exe}`); return null; }
      exe = p;
    }
  }
  if (!exe) exe = detectExe(folder);
  if (!exe) return null;
  return { exe, cwd: path.dirname(exe), args, env, title, info, folder: path.resolve(folder) };
}

// The game folders of one rom folder, sorted by name, each with its game.
function scanFolders(dir, log) {
  let names;
  try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  return names
    .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
    .map((e) => ({ name: e.name, game: findGame(path.join(dir, e.name), log) }))
    .filter((x) => x.game)
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

// How the game is started: the exe itself (never through a shell), from its
// own folder, detached, with the per-game env on top of the server's.
function buildLaunch(game, baseEnv = process.env) {
  if (!game || !game.exe) throw new Error('No Windows game');
  return {
    command: game.exe,
    args: [...(game.args || [])],
    options: {
      cwd: game.cwd || path.dirname(game.exe),
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
      env: { ...baseEnv, ...(game.env || {}) },
    },
  };
}

// Some games start through a launcher that opens the real game and quits at
// once. When the process we started exits, this watches for any process whose
// image is inside the game folder: the game counts as running while one is,
// for up to `graceSec` seconds for the first one to show, then until none has
// been seen for two checks in a row. Calls onFound(pid) once when it first sees
// one (to bring its window to the front) and onDone() at the end. One small
// hidden PowerShell runs only during this; a game that never relaunches itself
// never starts it.
const WATCH_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
$dir = $env:ARCADE_WATCH_DIR.TrimEnd('\\') + '\\'
$grace = [double]$env:ARCADE_WATCH_GRACE
$every = [int]$env:ARCADE_WATCH_EVERY_MS
$start = Get-Date
$seen = $false
$misses = 0
while ($true) {
  $hit = @(Get-CimInstance Win32_Process -Property ProcessId,ExecutablePath | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($dir, [StringComparison]::OrdinalIgnoreCase) })
  if ($hit.Count -gt 0) {
    if (-not $seen) { [Console]::Out.WriteLine([string]$hit[0].ProcessId); [Console]::Out.Flush() }
    $seen = $true
    $misses = 0
  } elseif ($seen) {
    $misses++
    if ($misses -ge 2) { break }
  } elseif (((Get-Date) - $start).TotalSeconds -ge $grace) {
    break
  }
  Start-Sleep -Milliseconds $every
}
`;

function watchFolder(folder, { graceSec = 12, everyMs = 2000, onFound = () => {}, onDone = () => {} } = {}) {
  let finished = false;
  const done = () => { if (!finished) { finished = true; onDone(); } };
  if (process.platform !== 'win32') { done(); return null; }
  let child;
  try {
    child = spawn('powershell', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', WATCH_SCRIPT], {
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
      env: { ...process.env, ARCADE_WATCH_DIR: path.resolve(folder), ARCADE_WATCH_GRACE: String(graceSec), ARCADE_WATCH_EVERY_MS: String(everyMs) },
    });
  } catch { done(); return null; }
  let buf = '';
  let reported = false;
  child.stdout.on('data', (d) => {
    buf += d;
    const m = buf.match(/(\d+)\s*\n/);
    if (m && !reported) { reported = true; try { onFound(Number(m[1])); } catch { /* best effort */ } }
  });
  child.on('exit', done);
  child.on('error', done);
  return child;
}

module.exports = {
  CONFIG_FILE, KNOWN_EXES, IGNORED_DIRS, IGNORED_EXES,
  isGameExeName, findExes, detectExe, findGame, scanFolders, buildLaunch, watchFolder,
};
