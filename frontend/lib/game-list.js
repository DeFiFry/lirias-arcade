'use strict';

// GAMES.txt in the arcade's root folder: every game in the arcade, in the menu's
// own order (each system as the Choose Game screen lists it, its games sorted
// the way the menu sorts them), the way Liria Cinema keeps FILMS.txt (Paul,
// 27 Dec 2026). Built from the same scan as the menu (lib/games.js) and the
// same categories as the menu (CATEGORY_ORDER in app.js), so it can never
// disagree with what the arcade shows. Rewritten only when the list changes
// (a game added, removed or renamed), never on every scan.
//
// GAMES.txt names Paul's own games, so it is git-ignored: this repo is public.

const fs = require('fs');

const clean = (s) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * games: the sorted list /api/games returns. order: the menu's categories
 * [{ key, label }] in menu order. Only games the menu shows (ROMs and PC games
 * of a system in the menu). Returns { lines, games, systems }.
 */
function buildGameList(games, order) {
  const lines = [];
  let count = 0;
  let systems = 0;
  for (const { key, label } of order || []) {
    const items = (games || []).filter((g) => g && g.type === 'rom' && g.system === key);
    if (!items.length) continue;
    if (lines.length) lines.push('');
    systems++;
    count += items.length;
    lines.push(`${clean(label)} (${plural(items.length, 'game')})`);
    for (const g of items) {
      const info = clean(g.info);
      lines.push(`    ${clean(g.title)}${info ? ` (${info})` : ''}`);
    }
  }
  return { lines, games: count, systems };
}

function stamp(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()];
  return `${d.getDate()} ${mon} ${d.getFullYear()}, ${p(d.getHours())}:${p(d.getMinutes())}`;
}

class GameListWriter {
  constructor(file, { now = Date.now, by = 'the arcade itself' } = {}) {
    this.file = file;
    this.now = now;
    this.by = by;
    this.lastKey = null;
    this.warned = false;
  }

  /** Writes GAMES.txt when the list differs from the last one written. Never throws. Returns true when written. */
  update(games, order) {
    try {
      const { lines, games: count, systems } = buildGameList(games, order);
      const key = lines.join('\n');
      if (key === this.lastKey && fs.existsSync(this.file)) return false;
      if (this.lastKey === null && fs.existsSync(this.file)) {
        // After a restart: leave the file alone if its list is already this one.
        const old = fs.readFileSync(this.file, 'utf8').split(/\r?\n/);
        const at = old.indexOf('');
        if (at >= 0 && old.slice(at + 1).filter((l, i, a) => i < a.length - 1 || l).join('\n') === key) { this.lastKey = key; return false; }
      }
      const head = [
        "LIRIA'S ARCADE: EVERY GAME",
        `${plural(count, 'game')} on ${plural(systems, 'system')}. In the menu's own order: each system, its games as the menu lists them.`,
        `Updated ${stamp(this.now())} by ${this.by}, whenever a game is added, removed or renamed.`,
      ];
      const text = `${head.join('\r\n')}\r\n\r\n${lines.join('\r\n')}\r\n`;
      const tmp = `${this.file}.partial`;
      fs.writeFileSync(tmp, text, 'utf8');
      fs.renameSync(tmp, this.file);
      this.lastKey = key;
      return true;
    } catch (err) {
      if (!this.warned) { this.warned = true; console.error('[game-list] could not save:', err && err.message); }
      return false;
    }
  }
}

module.exports = { buildGameList, GameListWriter };
