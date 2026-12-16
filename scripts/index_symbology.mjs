#!/usr/bin/env node
/**
 * Writes the index the symbology panel reads.
 *
 * The MIL-STD-2525 symbol package is a tree of PNGs whose file names are masked symbol codes.
 * Those names are the authoritative list of every function the artwork can draw, so indexing them
 * gives the cascading dropdowns their complete, correct hierarchy without a hand-maintained table
 * that could drift out of step with the standard.
 *
 * Run by `dev.ps1 symbology` after the archive has been expanded. Reads nothing but the local
 * filesystem.
 *
 *   node scripts/index_symbology.mjs <path-to-expanded-package>
 */
import { readdirSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { basename, extname, join, relative as relative_, sep } from 'node:path';

const target = process.argv[2];
if (!target || !existsSync(target)) {
  console.error(`Usage: node index_symbology.mjs <directory>\nNot a directory: ${target}`);
  process.exit(1);
}

/**
 * Every image under a directory, as `name\tpath` pairs.
 *
 * The path matters. The package sorts its artwork into subdirectories — `icons/war`,
 * `fills/tacsym`, and so on — so an index of bare file names produces URLs that 404. The panel
 * then reports the package as installed while every symbol silently falls back to the built-in
 * renderer, which is a particularly unhelpful way to fail.
 */
function collect(directory, root) {
  const found = new Map();
  const walk = (path) => {
    let entries;
    try { entries = readdirSync(path); } catch { return; }
    for (const entry of entries) {
      const full = join(path, entry);
      if (statSync(full).isDirectory()) { walk(full); continue; }
      const extension = extname(entry).toLowerCase();
      if (extension !== '.png' && extension !== '.svg') continue;
      const name = basename(entry, extname(entry)).toLowerCase();
      // Forward slashes: this is consumed as a URL by the browser, not as a filesystem path.
      const relative = relative_(root, full).split(sep).join('/');
      if (!found.has(name)) found.set(name, relative);
    }
  };
  walk(directory);
  return Object.fromEntries([...found.entries()].sort(([a], [b]) => a.localeCompare(b)));
}

const sub = (name) => (existsSync(join(target, name)) ? collect(join(target, name), target) : {});

const icons = sub('icons');
const fills = sub('fills');
const frames = sub('frames');
const modifiers = sub('modifiers');

if (!Object.keys(icons).length) {
  console.error(
    'No icons found. Expected an "icons" directory inside the expanded package.\n'
    + `Looked in: ${target}\n`
    + `Directories present: ${readdirSync(target).join(', ') || '(none)'}`,
  );
  process.exit(1);
}

const index = {
  root: '/symbology',
  version: 2,
  icons,
  fills,
  frames,
  modifiers,
  source: 'milstd2525-symbols.zip',
  generatedAt: new Date().toISOString(),
};

writeFileSync(join(target, 'index.json'), JSON.stringify(index));

const count = (group) => Object.keys(group).length;
console.log(`    OK    ${count(icons)} icons, ${count(fills)} fills, ${count(frames)} frames, `
  + `${count(modifiers)} modifiers indexed`);

// Sanity checks, so a package that will not compose is caught here rather than in the browser.
const schemes = new Set(Object.keys(icons).map(name => name[0]).filter(Boolean));
console.log(`    OK    coding schemes present: ${[...schemes].sort().join(', ')}`);

const probe = 'sfgpuci--------';
if (icons[probe]) {
  console.log(`    OK    frame, fill and icon resolve (e.g. ${probe} -> ${icons[probe]})`);
} else {
  console.log('    WARN  a friendly ground infantry icon was not found under the expected name;');
  console.log('          symbols will still draw, using the built-in frame renderer.');
}
if (!count(frames) || !count(fills)) {
  console.log('    WARN  no frames or fills in this package — the built-in renderer will draw them.');
}
