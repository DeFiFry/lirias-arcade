'use strict';

// Native Windows games on the PC shelf (lib/pcgames.js): the folder scan, exe
// detection, the ignore lists, arcade-game.json and the launch command, then a
// TEST COPY of server.js on a spare port with a temp rom folder whose "games"
// are copies of node.exe running tiny scripts (one quits at once, one relaunches
// itself through a "launcher" like some real games do). The real arcade, port
// 8080, roms\, state\, RetroArch and every real game are never touched; no
// ScummVM file is ever launched. Every temp folder is deleted at the end.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const net = require('net');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const pc = require('../lib/pcgames');

const FRONTEND = path.join(__dirname, '..');

function tempDir(t, label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `arcade-pc-${label}-`));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
  return dir;
}

function write(file, text = 'x') {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

// ---- scan and detection ----

test('auto-detect: BioShock Infinite\'s Binaries\\Win32 exe, even beside other exes', (t) => {
  const g = path.join(tempDir(t, 'bio'), 'BioShock Infinite');
  write(path.join(g, 'Binaries', 'Win32', 'BioShockInfinite.exe'));
  write(path.join(g, 'Binaries', 'Win32', 'AwesomiumProcess.exe'));
  write(path.join(g, 'Binaries', 'Win32', 'CrashReportClient.exe'));
  write(path.join(g, '_CommonRedist', 'vcredist', 'vcredist_x86.exe'));
  write(path.join(g, 'Redist', 'DXSETUP.exe'));
  write(path.join(g, 'unins000.exe'));
  write(path.join(g, 'setup.exe'));
  const game = pc.findGame(g);
  assert.equal(game.exe, path.join(g, 'Binaries', 'Win32', 'BioShockInfinite.exe'));
  assert.equal(game.cwd, path.join(g, 'Binaries', 'Win32'));
  assert.deepEqual(game.args, []);
  assert.deepEqual(game.env, {});
});

test('auto-detect: one game exe; installers, redists and crash reporters never count', (t) => {
  const root = tempDir(t, 'detect');
  const one = path.join(root, 'One Exe');
  write(path.join(one, 'bin', 'Game.exe'));
  write(path.join(one, 'unins000.exe'));
  write(path.join(one, 'Setup.exe'));
  write(path.join(one, 'CrashReporter.exe'));
  write(path.join(one, 'vc_redist.x64.exe'));
  write(path.join(one, '_CommonRedist', 'DirectX', 'Other.exe'));
  write(path.join(one, 'DirectX', 'Jun2010', 'Another.exe'));
  write(path.join(one, 'readme.txt'));
  assert.equal(pc.detectExe(one), path.join(one, 'bin', 'Game.exe'));

  const two = path.join(root, 'Two Exes');
  write(path.join(two, 'alpha.exe'));
  write(path.join(two, 'beta.exe'));
  assert.equal(pc.detectExe(two), null, 'ambiguous: left off, never a guess');
  assert.equal(pc.findGame(two), null);

  const named = path.join(root, 'Cool Game');
  write(path.join(named, 'CoolGame.exe'));
  write(path.join(named, 'tools', 'editor.exe'));
  assert.equal(pc.detectExe(named), path.join(named, 'CoolGame.exe'), 'the exe named like the folder');

  const deep = path.join(root, 'Too Deep');
  write(path.join(deep, 'a', 'b', 'c', 'Game.exe'));
  assert.equal(pc.detectExe(deep), null, 'only the top three levels are searched');

  const onlyInstallers = path.join(root, 'Installers Only');
  write(path.join(onlyInstallers, 'setup.exe'));
  write(path.join(onlyInstallers, '_CommonRedist', 'vcredist_x64.exe'));
  write(path.join(onlyInstallers, 'unins001.exe'));
  assert.equal(pc.findGame(onlyInstallers), null);

  for (const name of ['unins000.exe', 'setup.exe', 'vcredist_x86.exe', 'VC_redist.x64.exe', 'DXSETUP.exe', 'CrashReporter.exe', 'UnityCrashHandler64.exe', 'dotNetFx40_Full_setup.exe', 'oalinst.exe', 'UE4PrereqSetup_x64.exe', 'readme.txt']) {
    assert.equal(pc.isGameExeName(name), false, name);
  }
  for (const name of ['BioShockInfinite.exe', 'Game.EXE', 'hl2.exe']) assert.equal(pc.isGameExeName(name), true, name);
});

test('arcade-game.json: exe, args, title, env; broken or outside the folder = left off', (t) => {
  const root = tempDir(t, 'json');
  const g = path.join(root, 'Some Game');
  write(path.join(g, 'x86', 'launcher.exe'));
  write(path.join(g, 'x64', 'real.exe'));
  write(path.join(g, pc.CONFIG_FILE), '\ufeff' + JSON.stringify({ exe: 'x64\\real.exe', args: ['-windowed', 2], title: ' Some Game: Remastered ', info: 'Steam', env: { SDL_HINT: 1 } }));
  const game = pc.findGame(g);
  assert.equal(game.exe, path.join(g, 'x64', 'real.exe'));
  assert.equal(game.cwd, path.join(g, 'x64'));
  assert.deepEqual(game.args, ['-windowed', '2']);
  assert.equal(game.title, 'Some Game: Remastered');
  assert.equal(game.info, 'Steam');
  assert.deepEqual(game.env, { SDL_HINT: '1' });

  const titleOnly = path.join(root, 'Title Only');
  write(path.join(titleOnly, 'Game.exe'));
  write(path.join(titleOnly, pc.CONFIG_FILE), JSON.stringify({ title: 'Nice Name' }));
  assert.equal(pc.findGame(titleOnly).exe, path.join(titleOnly, 'Game.exe'));
  assert.equal(pc.findGame(titleOnly).title, 'Nice Name');

  const logs = [];
  const log = (m) => logs.push(m);
  const bad = (name, json, files = ['Game.exe']) => {
    const dir = path.join(root, name);
    for (const f of files) write(path.join(dir, f));
    write(path.join(dir, pc.CONFIG_FILE), json);
    return pc.findGame(dir, log);
  };
  assert.equal(bad('Bad Json', '{ nope'), null);
  assert.equal(bad('Missing Exe', JSON.stringify({ exe: 'nope.exe' })), null);
  assert.equal(bad('Escapes', JSON.stringify({ exe: '..\\Some Game\\x64\\real.exe' })), null);
  assert.equal(bad('Absolute', JSON.stringify({ exe: path.join(g, 'x64', 'real.exe') })), null);
  assert.equal(bad('Not Exe', JSON.stringify({ exe: 'readme.txt' }), ['Game.exe', 'readme.txt']), null);
  assert.equal(bad('Bad Args', JSON.stringify({ exe: 'Game.exe', args: '-x' })), null);
  assert.equal(bad('Bad Env', JSON.stringify({ exe: 'Game.exe', env: ['A'] })), null);
  assert.equal(bad('Array', '[]'), null);
  assert.equal(logs.length, 8, logs.join('\n'));
});

test('scanFolders: game folders only, sorted; files and dot folders are not its business', (t) => {
  const dir = path.join(tempDir(t, 'scan'), 'PC');
  write(path.join(dir, 'Monkey Island.zip'));
  write(path.join(dir, 'Loom.exe'), 'a file stays with ScummVM');
  write(path.join(dir, 'Zed Game', 'zed.exe'));
  write(path.join(dir, 'BioShock Infinite', 'Binaries', 'Win32', 'BioShockInfinite.exe'));
  write(path.join(dir, 'Empty Folder', 'notes.txt'));
  write(path.join(dir, '.hidden', 'game.exe'));
  write(path.join(dir, '.gitkeep'), '');
  assert.deepEqual(pc.scanFolders(dir).map((x) => x.name), ['BioShock Infinite', 'Zed Game']);
  assert.deepEqual(pc.scanFolders(path.join(dir, 'missing')), []);
});

test('buildLaunch: the exe itself, from its own folder, detached, env on top', () => {
  const game = { exe: 'E:\\g\\Bio Shock\\Binaries\\Win32\\BioShockInfinite.exe', cwd: 'E:\\g\\Bio Shock\\Binaries\\Win32', args: ['-a'], env: { X: '1' } };
  const l = pc.buildLaunch(game, { PATH: 'p', X: '0' });
  assert.equal(l.command, game.exe);
  assert.deepEqual(l.args, ['-a']);
  assert.equal(l.options.cwd, game.cwd);
  assert.equal(l.options.detached, true);
  assert.equal(l.options.stdio, 'ignore');
  assert.equal(l.options.shell, undefined, 'never through a shell');
  assert.deepEqual(l.options.env, { PATH: 'p', X: '1' });
  assert.throws(() => pc.buildLaunch(null));
});

test('config.json: PC keeps ScummVM for files and gains windowsGames', () => {
  const config = JSON.parse(fs.readFileSync(path.join(FRONTEND, 'config.json'), 'utf8'));
  assert.deepEqual(config.systems.PC, { label: 'PC', core: 'scummvm_libretro', players: 2, windowsGames: true });
  for (const [key, sys] of Object.entries(config.systems)) if (key !== 'PC') assert.equal(sys.windowsGames, undefined, key);
});

// ---- the server itself ----

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

function req(method, port, url, body) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: url, method, agent: false, headers: body ? { 'Content-Type': 'application/json' } : {} }, (res) => {
      const chunks = [];
      res.on('data', (d) => chunks.push(d));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
        resolve({ status: res.statusCode, json });
      });
    });
    r.on('error', reject);
    r.setTimeout(10000, () => r.destroy(new Error('timeout')));
    r.end(body ? JSON.stringify(body) : undefined);
  });
}

async function startCopy(t, env) {
  const port = await freePort();
  const lanPort = await freePort();
  const child = spawn(process.execPath, ['server.js'], {
    cwd: FRONTEND,
    env: { ...process.env, PORT: String(port), ARCADE_LAN_PORT: String(lanPort), ARCADE_TEST_NO_FOCUS: '1', ARCADE_PC_WATCH_GRACE: '3', ARCADE_PC_WATCH_EVERY_MS: '300', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const exited = new Promise((r) => child.once('exit', r));
  t.after(async () => { if (child.exitCode === null) { child.kill(); await exited; } });
  const deadline = Date.now() + 20000;
  for (;;) {
    try { if ((await req('GET', port, '/api/status')).status === 200) break; } catch { /* not yet */ }
    if (Date.now() > deadline) throw new Error(`test copy did not start:\n${out}`);
    await new Promise((r) => setTimeout(r, 150));
  }
  return port;
}

async function statusOverTime(port, ms) {
  const seen = [];
  const end = Date.now() + ms;
  while (Date.now() < end) {
    seen.push((await req('GET', port, '/api/status')).json);
    if (!seen[seen.length - 1].romRunning) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  return seen;
}

test('server: Windows game folders are listed, launched, tracked (launchers too) and hand the menu back', { skip: process.platform !== 'win32' }, async (t) => {
  const roms = tempDir(t, 'roms');
  const pcDir = path.join(roms, 'PC');
  write(path.join(pcDir, 'Monkey Island (CD DOS).zip'));
  // "Quick Game": auto-detected bin\quick.exe (node with no script, exits at once).
  write(path.join(pcDir, 'Quick Game', 'readme.txt'));
  fs.mkdirSync(path.join(pcDir, 'Quick Game', 'bin'), { recursive: true });
  fs.copyFileSync(process.execPath, path.join(pcDir, 'Quick Game', 'bin', 'quick.exe'));
  write(path.join(pcDir, 'Quick Game', '_CommonRedist', 'vcredist_x64.exe'));
  // "Launcher Game": the exe starts a second copy of itself and quits; the
  // second copy (the "game") keeps running for about 3 seconds.
  const lg = path.join(pcDir, 'launcher-game');
  fs.mkdirSync(lg, { recursive: true });
  fs.copyFileSync(process.execPath, path.join(lg, 'Game.exe'));
  write(path.join(lg, 'launcher.js'), "require('child_process').spawn(process.execPath, [require('path').join(__dirname, 'game.js')], { detached: true, stdio: 'ignore' }).unref();\n");
  write(path.join(lg, 'game.js'), "require('fs').writeFileSync(require('path').join(__dirname, 'ran.json'), JSON.stringify({ cwd: process.cwd(), env: process.env.ARCADE_TEST_GAME_ENV })); setTimeout(() => {}, 3000);\n");
  write(path.join(lg, pc.CONFIG_FILE), JSON.stringify({ exe: 'Game.exe', args: ['launcher.js'], title: 'Launcher Game', env: { ARCADE_TEST_GAME_ENV: 'yes' } }));
  write(path.join(pcDir, 'Not A Game', 'notes.txt'));
  write(path.join(roms, 'snes', 'Some Game (USA).sfc'));
  const stateDir = tempDir(t, 'state');
  const port = await startCopy(t, { ARCADE_ROMS_DIR: roms, ARCADE_STATE_DIR: stateDir });

  const { json } = await req('GET', port, '/api/games');
  const pcGames = json.games.filter((g) => g.system === 'PC');
  assert.deepEqual(pcGames.map((g) => [g.file, g.title, !!g.native]).sort(), [
    ['Monkey Island (CD DOS).zip', 'Monkey Island', false],
    ['Quick Game', 'Quick Game', true],
    ['launcher-game', 'Launcher Game', true],
  ].sort());
  const monkey = pcGames.find((g) => !g.native);
  assert.deepEqual(Object.keys(monkey).sort(), ['file', 'id', 'info', 'sortKey', 'system', 'systemLabel', 'title', 'type'], 'ScummVM files look exactly as before');
  for (const g of pcGames) { assert.equal(g.systemLabel, 'PC'); assert.equal(g.id, `rom:PC:${g.file}`); assert.equal(g.type, 'rom'); }
  assert.equal(json.games.filter((g) => g.system === 'snes').length, 1);

  // Not a game, or a sneaky name: refused, nothing started.
  for (const id of ['rom:PC:Not A Game', 'rom:PC:..', 'rom:PC:.']) {
    const bad = await req('POST', port, '/api/launch', { id });
    assert.equal(bad.status, 404, id);
    assert.equal((await req('GET', port, '/api/status')).json.romRunning, false);
  }

  // Quick Game: starts, is tracked, exits; no process stays in its folder, so
  // after the short grace the menu has the pad back.
  const ok = await req('POST', port, '/api/launch', { id: 'rom:PC:Quick Game' });
  assert.deepEqual(ok.json, { type: 'rom', launched: true, native: true });
  assert.deepEqual((await req('GET', port, '/api/status')).json, { romRunning: true, title: 'Quick Game' });
  let seen = await statusOverTime(port, 15000);
  assert.equal(seen[seen.length - 1].romRunning, false);
  assert.equal(fs.existsSync(path.join(stateDir, 'now-playing.json')), false);

  // Launcher Game: the first process quits at once, but the game stays "open"
  // while its second process runs, and only then hands the menu back.
  await new Promise((r) => setTimeout(r, 3100)); // the double-press guard
  const t0 = Date.now();
  const ok2 = await req('POST', port, '/api/launch', { id: 'rom:PC:launcher-game' });
  assert.deepEqual(ok2.json, { type: 'rom', launched: true, native: true });
  const np = JSON.parse(fs.readFileSync(path.join(stateDir, 'now-playing.json'), 'utf8'));
  assert.equal(np.title, 'Launcher Game');
  // A second launch while it runs is refused.
  await new Promise((r) => setTimeout(r, 1500));
  assert.deepEqual((await req('GET', port, '/api/status')).json, { romRunning: true, title: 'Launcher Game' });
  const again = await req('POST', port, '/api/launch', { id: 'rom:PC:Quick Game' });
  assert.equal(again.json.ignored, 'game running');
  seen = await statusOverTime(port, 20000);
  const took = Date.now() - t0;
  assert.equal(seen[seen.length - 1].romRunning, false);
  assert.ok(took >= 3000, `tracked until the relaunched game closed (${took} ms)`);
  const ran = JSON.parse(fs.readFileSync(path.join(lg, 'ran.json'), 'utf8'));
  assert.equal(ran.cwd.toLowerCase(), lg.toLowerCase(), 'started from the exe\'s own folder');
  assert.equal(ran.env, 'yes', 'arcade-game.json "env" reaches the game');
  assert.equal(fs.existsSync(path.join(stateDir, 'now-playing.json')), false);
});

// ---- gentle focus for Windows games (2026-11-29, BioShock Infinite black screen) ----
// Never run against a real window: only a pid that has exited and a windowless
// node process, so nothing on Paul's screen is ever focused or moved.

function sourceOf(fnName, text) {
  const start = text.indexOf(`function ${fnName}(`);
  assert.ok(start >= 0, `${fnName} found`);
  const next = text.indexOf('\nfunction ', start + 10);
  return text.slice(start, next === -1 ? undefined : next);
}

test('gentle focus: no key taps, no topmost or z-order changes, restore only when minimized', () => {
  const s = pc.gentleFocusScript(1234, 5);
  for (const bad of ['keybd_event', 'SendInput', 'SetWindowPos', 'TOPMOST', 'BringWindowToTop', 'MainWindowHandle']) {
    assert.ok(!s.includes(bad), `no ${bad}`);
  }
  const shows = s.split('\n').filter((l) => /ShowWindow\(\$hwnd/.test(l));
  assert.equal(shows.length, 1, 'one ShowWindow call');
  assert.match(shows[0], /IsIconic\(\$hwnd\)\)\s*\{\s*\[ArcadeGentleFocus\]::ShowWindow\(\$hwnd, 9\)/, 'SW_RESTORE only when minimized');
  assert.match(s, /OwnsForeground\(\$gamePid\)\) \{ Done 'foreground' \}/, 'stops once the game is in front');
  assert.match(s, /\$attempts -ge 3/, 'at most 3 activations');
  assert.match(s, /\$attempts -ge 1 -and \[ArcadeGentleFocus\]::FullScreen/, 'a full-screen window is activated at most once');
  assert.match(s, /\$gamePid = \[uint32\]1234\r?\n/);
  assert.match(s, /AddSeconds\(5\)/);
  assert.throws(() => pc.gentleFocusScript('x; rm'), /pid/);
  assert.throws(() => pc.gentleFocusScript(0), /pid/);
});

test('server: Windows games use the gentle focus; RetroArch keeps bringToForeground', () => {
  const text = fs.readFileSync(path.join(FRONTEND, 'server.js'), 'utf8');
  const win = sourceOf('launchWindowsGame', text);
  assert.ok(!/bringToForeground\(/.test(win), 'launchWindowsGame never calls bringToForeground');
  assert.equal((win.match(/pcgames\.focusGame\(/g) || []).length, 2, 'started exe and relaunched game both get the gentle focus');
  assert.match(text, /bringToForeground\(child\.pid, title\);/, 'RetroArch launch unchanged');
  const bring = sourceOf('bringToForeground', text);
  assert.match(bring, /keybd_event\(\$VK_MENU/, 'RetroArch focus itself unchanged');
});

const win32 = process.platform === 'win32';

function outcome(child, ms) {
  return new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error(`no outcome in ${ms} ms: ${out}`)); }, ms);
    child.stdout.on('data', (d) => { out += d; });
    child.on('exit', (code) => { clearTimeout(timer); resolve({ code, out: out.trim() }); });
  });
}

test('gentle focus: a game that already closed is left alone at once', { skip: !win32 }, async () => {
  const gone = spawn(process.execPath, ['-e', ''], { stdio: 'ignore', windowsHide: true });
  await new Promise((r) => gone.on('exit', r));
  const { code, out } = await outcome(pc.focusGame(gone.pid, { waitSec: 5 }), 30000);
  assert.equal(code, 0);
  assert.equal(out, 'gentle-focus: no-process');
});

test('gentle focus: a process with no window gives up after waitSec, touching nothing', { skip: !win32 }, async (t) => {
  const quiet = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', windowsHide: true });
  t.after(() => quiet.kill());
  const t0 = Date.now();
  const { code, out } = await outcome(pc.focusGame(quiet.pid, { waitSec: 2 }), 30000);
  assert.equal(code, 0);
  assert.equal(out, 'gentle-focus: no-window');
  assert.ok(Date.now() - t0 >= 2000, 'waited the whole waitSec');
});
