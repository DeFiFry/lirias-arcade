'use strict';

// GAMES.txt (lib/game-list.js, Paul 27 Dec 2026): every game in the menu's
// order, rewritten only when the list changes, kept up to date by the running
// arcade and by tools/game-list.js, and never touched by a test copy of the
// server unless it names its own file. Temp folders only; all removed after.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const http = require('http');
const { spawn, execFileSync } = require('child_process');
const { buildGameList, GameListWriter } = require('../lib/game-list');
const gamesLib = require('../lib/games');

const FRONTEND = path.join(__dirname, '..');
const ROOT = path.join(FRONTEND, '..');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arcade-gl-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
    s.on('error', reject);
  });
}
function get(port, p) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: p }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve(JSON.parse(body)));
    }).on('error', reject);
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 10000) {
  for (let i = 0; i < ms / 100; i++) { if (fn()) return true; await sleep(100); }
  return false;
}

const ORDER = [{ key: 'atari', label: 'Atari' }, { key: 'genesis', label: 'Sega Genesis' }, { key: 'snes', label: 'Super Nintendo' }];
const G = (system, title, info = '') => ({ type: 'rom', system, title, info });

test('buildGameList: menu order, counts, info in brackets, only what the menu shows', () => {
  const games = [
    G('genesis', 'Golden Axe'), G('genesis', 'Golden Axe - Mod'), G('atari', 'Asteroids', 'USA'),
    G('wii', 'Not In The Menu'), { type: 'html5', title: 'A web toy' }, G('genesis', 'Streets of Rage\u0007', 'Rev A'),
  ];
  const r = buildGameList(games, ORDER);
  assert.deepStrictEqual(r.lines, [
    'Atari (1 game)',
    '    Asteroids (USA)',
    '',
    'Sega Genesis (3 games)',
    '    Golden Axe',
    '    Golden Axe - Mod',
    '    Streets of Rage (Rev A)',
  ]);
  assert.strictEqual(r.games, 4);
  assert.strictEqual(r.systems, 2);
  assert.deepStrictEqual(buildGameList([], ORDER), { lines: [], games: 0, systems: 0 });
});

test('GameListWriter: writes on change only, and leaves an unchanged file alone after a restart', (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'GAMES.txt');
  let clock = Date.UTC(2026, 11, 27, 10, 0);
  const w = new GameListWriter(file, { now: () => clock });
  const games = [G('atari', 'Asteroids'), G('genesis', 'Golden Axe')];
  assert.strictEqual(w.update(games, ORDER), true);
  const first = fs.readFileSync(file, 'utf8');
  assert.match(first, /^LIRIA'S ARCADE: EVERY GAME\r\n2 games on 2 systems\. /);
  assert.match(first, /\r\n\r\nAtari \(1 game\)\r\n    Asteroids\r\n\r\nSega Genesis \(1 game\)\r\n    Golden Axe\r\n$/);
  assert.ok(!fs.existsSync(`${file}.partial`));
  clock += 60000;
  assert.strictEqual(w.update(games, ORDER), false, 'same list: not rewritten');
  // a new process (the arcade restarted) with the same list: the file stays as it was
  const w2 = new GameListWriter(file, { now: () => clock });
  assert.strictEqual(w2.update(games, ORDER), false);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), first);
  // a game added: rewritten
  assert.strictEqual(w2.update([...games, G('snes', 'Super Mario World')], ORDER), true);
  assert.match(fs.readFileSync(file, 'utf8'), /3 games on 3 systems[\s\S]*Super Nintendo \(1 game\)\r\n    Super Mario World\r\n$/);
  // a folder it cannot write: no throw, false
  const bad = new GameListWriter(path.join(dir, 'missing', 'deeper', 'GAMES.txt'));
  assert.strictEqual(bad.update(games, ORDER), false);
});

test('lib/games: the same scan as before the move (temp rom folder, real settings and titles)', (t) => {
  const roms = tempDir(t);
  fs.mkdirSync(path.join(roms, 'genesis'));
  for (const f of ['Golden Axe II (World).md', 'Golden Axe (World).md', 'golden_axe_iii.md', 'Golden Axe (World).ips', '.hidden.md']) fs.writeFileSync(path.join(roms, 'genesis', f), '');
  const { allGames } = gamesLib.createGames({ config: gamesLib.loadConfig(FRONTEND), romsDir: roms, collectionDir: path.join(roms, 'none') });
  const titles = gamesLib.loadTitles();
  const shown = allGames().map((g) => [g.title, g.info, g.id]);
  const expect = ['Golden Axe (World).md', 'Golden Axe II (World).md', 'golden_axe_iii.md']
    .map((f) => { const d = gamesLib.displayName(titles, 'genesis', f); return [d.title, d.info, `rom:genesis:${f}`]; });
  assert.deepStrictEqual(shown, expect, 'patches and hidden files skipped, series in release order');
});

test('server: a game copied in while the arcade is open reaches the list (and the catalogue); removing it too', async (t) => {
  const roms = tempDir(t);
  const state = tempDir(t);
  fs.mkdirSync(path.join(roms, 'genesis'));
  fs.writeFileSync(path.join(roms, 'genesis', 'Golden Axe (World).md'), '');
  const list = path.join(state, 'GAMES.txt');
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(FRONTEND, 'server.js')], {
    env: { ...process.env, PORT: String(port), ARCADE_LAN_PORT: String(await freePort()), ARCADE_ROMS_DIR: roms, ARCADE_STATE_DIR: state, ARCADE_GAME_LIST: list, ARCADE_LIST_SETTLE_MS: '300' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  t.after(() => { try { child.kill(); } catch (e) { /* gone */ } });
  assert.ok(await until(() => fs.existsSync(list)), 'written on start');
  assert.match(fs.readFileSync(list, 'utf8'), /1 game on 1 system/);
  fs.writeFileSync(path.join(roms, 'genesis', 'Streets of Rage (World).md'), '');
  assert.ok(await until(() => /2 games on 1 system/.test(fs.readFileSync(list, 'utf8'))), 'the new game is listed');
  const { games } = await get(port, '/api/games');
  assert.ok(fs.readFileSync(list, 'utf8').includes(`    ${games.find((g) => g.file === 'Streets of Rage (World).md').title}`));
  assert.ok(JSON.parse(fs.readFileSync(path.join(state, 'catalog.json'), 'utf8')).groups[0].items.length === 2, 'catalogue too');
  fs.unlinkSync(path.join(roms, 'genesis', 'Streets of Rage (World).md'));
  assert.ok(await until(() => /1 game on 1 system/.test(fs.readFileSync(list, 'utf8'))), 'a removed game leaves the list');
  const exited = new Promise((r) => child.on('exit', r));
  child.kill();
  await exited;
});

test('server: a test copy (temp state folder, real roms) never writes the real GAMES.txt', async (t) => {
  const state = tempDir(t);
  const real = path.join(ROOT, 'GAMES.txt');
  const before = fs.existsSync(real) ? fs.statSync(real).mtimeMs : null;
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(FRONTEND, 'server.js')], {
    env: { ...process.env, PORT: String(port), ARCADE_LAN_PORT: String(await freePort()), ARCADE_STATE_DIR: state },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  t.after(() => { try { child.kill(); } catch (e) { /* gone */ } });
  assert.ok(await until(() => fs.existsSync(path.join(state, 'catalog.json'))), 'server up');
  await get(port, '/api/games');
  const after = fs.existsSync(real) ? fs.statSync(real).mtimeMs : null;
  assert.strictEqual(after, before);
  const exited = new Promise((r) => child.on('exit', r));
  child.kill();
  await exited;
});

test('tools/game-list.js: writes the named file and prints it; --print writes nothing', (t) => {
  const roms = tempDir(t);
  const out = tempDir(t);
  fs.mkdirSync(path.join(roms, 'snes'));
  fs.writeFileSync(path.join(roms, 'snes', 'Super Mario World (USA).sfc'), '');
  const file = path.join(out, 'GAMES.txt');
  const env = { ...process.env, ARCADE_ROMS_DIR: roms, ARCADE_GAME_LIST: file };
  const printed = execFileSync(process.execPath, [path.join(FRONTEND, 'tools', 'game-list.js'), '--print'], { env, encoding: 'utf8', windowsHide: true });
  assert.match(printed, /^1 games? on 1 system/);
  assert.ok(!fs.existsSync(file), '--print writes nothing');
  const shown = execFileSync(process.execPath, [path.join(FRONTEND, 'tools', 'game-list.js')], { env, encoding: 'utf8', windowsHide: true });
  assert.ok(fs.existsSync(file));
  assert.match(shown, /Super Nintendo \(1 game\)\n    Super Mario World/);
  assert.match(shown, /\(written: /);
  const again = execFileSync(process.execPath, [path.join(FRONTEND, 'tools', 'game-list.js')], { env, encoding: 'utf8', windowsHide: true });
  assert.match(again, /\(unchanged: /);
});
