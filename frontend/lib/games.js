'use strict';

// The arcade's games: its settings, the names shown on screen and the scan of
// every system's folder. One scan for everything that lists games: the menu
// (/api/games), the activity catalogue (state/catalog.json), the game list
// (GAMES.txt, lib/game-list.js) and tools/game-list.js. Moved here unchanged
// from server.js (27 Dec 2026) so the list can be made without starting the
// server; only the folder paths are now passed in.

const fs = require('fs');
const path = require('path');
// PlayStation 3 games run in RPCS3, not RetroArch (lib/ps3.js).
const ps3 = require('./ps3');
// Native Windows games: game FOLDERS on the PC shelf (lib/pcgames.js).
const pcgames = require('./pcgames');

const FRONTEND = path.join(__dirname, '..');

// config.json holds the shared settings. An optional, git-ignored
// config.local.json next to it is merged on top (per system, key by key) for
// personal, per-install settings - e.g. coreOverrides or cabinetToggles that
// name specific ROM files.
function loadConfig(frontendDir = FRONTEND) {
  const base = JSON.parse(fs.readFileSync(path.join(frontendDir, 'config.json'), 'utf8'));
  const localPath = path.join(frontendDir, 'config.local.json');
  if (!fs.existsSync(localPath)) return base;
  let local;
  try {
    local = JSON.parse(fs.readFileSync(localPath, 'utf8'));
  } catch (err) {
    console.error(`config.local.json ignored - it isn't valid JSON (${err.message})`);
    return base;
  }
  for (const [key, value] of Object.entries(local || {})) {
    if (key === 'systems') {
      if (!value || typeof value !== 'object') continue;
      for (const [sys, sysValue] of Object.entries(value)) {
        base.systems[sys] = { ...(base.systems[sys] || {}), ...sysValue };
      }
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      base[key] = { ...(base[key] || {}), ...value };
    } else {
      base[key] = value;
    }
  }
  return base;
}

// A .gdi (Dreamcast GD-ROM) is an index that references one file per disc track
// sitting beside it in the same folder. Those track files are disc innards, not
// separately launchable games, so they are hidden the way sidecars are - but
// they can't be matched by the basename rule below, since each carries its own
// "_trackNN" suffix rather than sharing the index's basename.
const GDI_TRACK_RE = /_track\d+\.(bin|raw)$/i;

function humanize(name) {
  return name
    .replace(/\.[^/.]+$/, '')
    // Wii/GameCube dumps are commonly '<title>.nkit.iso' - stripping the real
    // extension above leaves a trailing '.nkit', which is a container-format
    // tag rather than part of the game's name.
    .replace(/\.nkit$/i, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

// ---- The names shown on screen ----
// Files are never renamed: cue/gdi track lists, saves, save states and
// per-game settings all depend on the exact file names. titles.json maps each
// '<system>/<file>' to the name shown instead (plus a small info line and an
// optional sort key); anything not listed gets cleanTitle() below.
const TITLES_PATH = path.join(FRONTEND, 'titles.json');
const PATCH_EXTS = ['.ips', '.bps', '.ups'];

function loadTitles() {
  try {
    return JSON.parse(fs.readFileSync(TITLES_PATH, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('[titles] titles.json unreadable, using file names:', err.message);
    return {};
  }
}

// A readable name from a file name: no extension, no (USA)/[T-En]/(Rev A)
// style tags, underscores as spaces, and only the first letter of each word
// raised (never the s after an apostrophe, as in "Tyson's").
function cleanTitle(file) {
  const tags = [];
  let name = file
    .replace(/\.[^/.]+$/, '')
    .replace(/\.nkit$/i, '')
    .replace(/\s*[([]([^)\]]*)[)\]]/g, (m, tag) => { tags.push(tag.trim()); return ''; })
    .replace(/_+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/(^|\s)([a-z])/g, (m, sp, c) => sp + c.toUpperCase());
  const disc = tags.find((t) => /^disc\s*\d+$/i.test(t));
  if (disc) name += ` (Disc ${disc.match(/\d+/)[0]})`;
  return { title: name || file, info: tags.filter((t) => t !== disc).join(', ') };
}

function displayName(titles, system, file) {
  const entry = titles[`${system}/${file}`];
  if (entry && entry.title) return { title: entry.title, info: entry.info || '', sort: entry.sort || '' };
  const clean = cleanTitle(file);
  return { title: clean.title, info: clean.info, sort: '' };
}

// Alphabetical, with a series in release order: II/III count as 2/3 and
// numbers compare as numbers, and a game comes right before its own
// subtitled or modded versions ("Golden Axe", "Golden Axe - Mod",
// "Golden Axe II"). A 'sort' key in titles.json overrides the title.
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
const ROMAN = { ii: 2, iii: 3, iv: 4, vi: 6, vii: 7, viii: 8, ix: 9 };
function sortParts(text) {
  const t = String(text).toLowerCase().replace(/\b(ii|iii|iv|vi|vii|viii|ix)\b/g, (r) => ROMAN[r]);
  const cut = t.search(/: | - | \(/);
  return cut === -1 ? [t, ''] : [t.slice(0, cut), t.slice(cut).replace(/^[:\s-]+|^ \(/, '')];
}
function compareGames(a, b) {
  const [am, ar] = sortParts(a.sortKey || a.title);
  const [bm, br] = sortParts(b.sortKey || b.title);
  return collator.compare(am, bm) || (ar === '' ? 0 : 1) - (br === '' ? 0 : 1) || collator.compare(ar, br);
}

// A Windows game's name: titles.json first (as for every game), then the
// "title" in its arcade-game.json, then the folder name tidied up (a folder
// name has no extension, so a dot in it is kept).
function windowsGameName(titles, system, folder, game) {
  const entry = titles[`${system}/${folder}`];
  if (entry && entry.title) return { title: entry.title, info: entry.info || '', sort: entry.sort || '' };
  if (game && game.title) return { title: game.title, info: game.info || '', sort: '' };
  const clean = cleanTitle(`${folder}.folder`);
  return { title: clean.title, info: clean.info, sort: '' };
}


// The scans, for one settings object and rom folder (the arcade's own, or a
// test's temp folder).
function createGames({ config, romsDir, collectionDir }) {
  const CONFIG = config;
  const ROMS_DIR = romsDir;
  const COLLECTION_DIR = collectionDir;

  function scanRoms() {
    const games = [];
    const titles = loadTitles();
    for (const system of Object.keys(CONFIG.systems)) {
      const dir = path.join(ROMS_DIR, system);
      if (!fs.existsSync(dir)) continue;
      // RPCS3 systems (PS3): .iso files and decrypted game folders, see lib/ps3.js.
      if (CONFIG.systems[system].emulator === 'rpcs3') {
        for (const file of ps3.scanEntries(dir, CONFIG.systems[system].fileExts)) {
          const shown = displayName(titles, system, file);
          games.push({
            id: `rom:${system}:${file}`,
            title: shown.title,
            info: shown.info,
            sortKey: shown.sort,
            type: 'rom',
            system,
            systemLabel: CONFIG.systems[system].label,
            file,
          });
        }
        continue;
      }
      // Multi-track disc systems (e.g. psx) keep the .cue/.toc/.ccd/.sub sidecar
      // files that reference a .bin next to it in the same folder - RetroArch
      // reads the sidecar automatically from the .bin path, so only the .bin
      // itself should show up as a selectable game.
      //
      // Flycast is the opposite: its cue/bin loader needs the .cue itself to
      // get the track layout (the raw .bin alone has no table of contents), so
      // systems opting into launchSidecar list the sidecar file and hide the
      // .bin it describes instead.
      const sidecarExts = CONFIG.systems[system].discSidecarExts || [];
      const launchSidecar = !!CONFIG.systems[system].launchSidecar;
      const files = fs.readdirSync(dir).filter((file) => {
        if (file.startsWith('.')) return false;
        return fs.statSync(path.join(dir, file)).isFile();
      });
      for (const file of files) {
        const ext = path.extname(file).toLowerCase();
        const isSidecar = sidecarExts.includes(ext);
        if (launchSidecar && GDI_TRACK_RE.test(file)) continue;
        if (launchSidecar) {
          const base = path.parse(file).name;
          const hasSidecar = sidecarExts.some((sidecarExt) => files.includes(base + sidecarExt));
          if (!isSidecar && hasSidecar) continue;
        } else if (isSidecar) {
          continue;
        }
        // A .ips/.bps/.ups is a patch RetroArch applies to the ROM of the same
        // name, never a game of its own: launching one only fails.
        if (PATCH_EXTS.includes(ext)) continue;
        const shown = displayName(titles, system, file);
        games.push({
          id: `rom:${system}:${file}`,
          title: shown.title,
          info: shown.info,
          sortKey: shown.sort,
          type: 'rom',
          system,
          systemLabel: CONFIG.systems[system].label,
          file,
        });
      }
      // Systems with "windowsGames" (PC): each game FOLDER is a native Windows
      // game (lib/pcgames.js). The files above are untouched by this.
      if (CONFIG.systems[system].windowsGames) {
        for (const { name, game } of pcgames.scanFolders(dir, (msg) => console.error(`[pc] ${msg}`))) {
          const shown = windowsGameName(titles, system, name, game);
          games.push({
            id: `rom:${system}:${name}`,
            title: shown.title,
            info: shown.info,
            sortKey: shown.sort,
            type: 'rom',
            system,
            systemLabel: CONFIG.systems[system].label,
            file: name,
            native: true,
          });
        }
      }
    }
    return games;
  }

  function scanHtml5() {
    const games = [];
    if (!fs.existsSync(COLLECTION_DIR)) return games;
    for (const entry of fs.readdirSync(COLLECTION_DIR)) {
      const full = path.join(COLLECTION_DIR, entry);
      if (!fs.statSync(full).isDirectory()) continue;
      const indexFile = path.join(full, 'index.html');
      if (!fs.existsSync(indexFile)) continue;
      games.push({
        id: `html5:${entry}`,
        title: humanize(entry),
        type: 'html5',
        folder: entry,
        url: `/games/${entry}/index.html`,
      });
    }
    return games;
  }

  function allGames() {
    return [...scanHtml5(), ...scanRoms()].sort(compareGames);
  }

  return { scanRoms, scanHtml5, allGames };
}

module.exports = { loadConfig, loadTitles, cleanTitle, displayName, windowsGameName, compareGames, humanize, createGames, TITLES_PATH };
