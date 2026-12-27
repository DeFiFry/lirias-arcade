'use strict';

// GAMES.txt without the arcade running: the same scan and the same order as the
// menu (lib/games.js, CATEGORY_ORDER in app.js), written by lib/game-list.js.
// The running arcade also keeps it up to date by itself; this is for adding a
// game while the arcade is closed (Claude runs it after adding one).
//
//   node tools/game-list.js            write GAMES.txt if the list changed, then print it
//   node tools/game-list.js --print    print the list only, write nothing
//   npm run games                      the same as the first

const fs = require('fs');
const path = require('path');
const gamesLib = require('../lib/games');
const { buildGameList, GameListWriter } = require('../lib/game-list');
const { readMenuOrder } = require('../now-playing');

const FRONTEND = path.join(__dirname, '..');
const ROOT = path.join(FRONTEND, '..');

function main(argv) {
  const config = gamesLib.loadConfig(FRONTEND);
  const { allGames } = gamesLib.createGames({
    config,
    romsDir: process.env.ARCADE_ROMS_DIR || path.join(ROOT, 'roms'),
    collectionDir: path.join(ROOT, 'arcade-collection'),
  });
  const order = readMenuOrder(path.join(FRONTEND, 'app.js'))
    || Object.keys(config.systems).map((key) => ({ key, label: config.systems[key].label || key }));
  const games = allGames();
  if (argv.includes('--print')) {
    const { lines, games: n, systems } = buildGameList(games, order);
    process.stdout.write(`${n} games on ${systems} systems\n\n${lines.join('\n')}\n`);
    return 0;
  }
  const file = process.env.ARCADE_GAME_LIST || path.join(ROOT, 'GAMES.txt');
  const wrote = new GameListWriter(file, { by: 'tools/game-list.js' }).update(games, order);
  process.stdout.write(fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n'));
  process.stdout.write(`\n(${wrote ? 'written' : 'unchanged'}: ${file})\n`);
  return 0;
}

process.exitCode = main(process.argv.slice(2));
