/**
 * Drives the MIL-STD-2525C symbology panel the way an operator would: work down the cascading
 * dropdowns, watch the fifteen-character code assemble itself, and put the result on the globe.
 *
 * A small stand-in symbol package is served at `/symbology/` for this run, from memory through
 * the browser's request routing, so the package-driven path — the cascade being built from the installed artwork rather than from the
 * starter list — is exercised as well as the fallback renderer.
 */
import { deflateSync } from 'node:zlib';
import { launch, clickMap, openPanel } from './harness.mjs';

/**
 * A minimal PNG writer, so the stand-in artwork can have real shapes.
 *
 * The package's images are pure white with the shape carried entirely in the alpha channel — they
 * are stencils to be tinted at draw time. A one-pixel placeholder cannot show whether the tinting
 * happens, so the fixture paints actual masks and the test reads the composed pixels back.
 */
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buffer) => {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
};

/** `opaque(x, y)` decides whether that pixel is part of the mask. White everywhere it is. */
function whiteMask(width, height, opaque) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 4 + 1);
    raw[row] = 0; // no per-row filter
    for (let x = 0; x < width; x++) {
      const at = row + 1 + x * 4;
      raw[at] = 255; raw[at + 1] = 255; raw[at + 2] = 255;
      raw[at + 3] = opaque(x, y) ? 255 : 0;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;   // bit depth
  header[9] = 6;   // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Installs a stand-in symbol package for the duration of this run.
 *
 * The real artwork is licensed and is not in the repository, but the package-driven path is worth
 * testing: the cascade is built from whatever icons are installed, so a run with no package would
 * only ever exercise the starter list. A handful of 1x1 PNGs named the way the package names them
 * is enough to drive that code path honestly.
 */
// Served from memory, never written to public/: the old fixture deleted public/symbology before
// and after the run, which on an installation with the licensed artwork expanded there removed it.
// Routing also works against a built image, where public/ is not served live at all.
const PACKAGE = new Map();
// Distinct regions, so a composed symbol can be told apart layer by layer: the fill covers the
// square, the frame is a border ring, the icon is a block in the middle.
const FILL_PNG = whiteMask(128, 128, (x, y) => x >= 6 && x <= 121 && y >= 25 && y <= 103);
// The frame occupies rows 25-103 in the real artwork, so the stand-in does too. A frame drawn to
// the edge of the canvas would paint ink into the very bands the echelon and staff tests measure.
const FRAME_PNG = whiteMask(128, 128, (x, y) => {
  const inside = x >= 6 && x <= 121 && y >= 25 && y <= 103;
  const core = x >= 11 && x <= 116 && y >= 30 && y <= 98;
  return inside && !core;
});
const ICON_PNG = whiteMask(128, 128, (x, y) => x > 48 && x < 80 && y > 50 && y < 78);
const MODIFIER_PNG = whiteMask(13, 12, () => true);

/**
 * Mirrors the real package's layout, which is what makes this worth testing.
 *
 * The artwork is nested — `icons/war`, `fills/tacsym` — and an index of bare file names produces
 * URLs that 404, leaving the panel reporting a package it cannot actually draw from. So the
 * fixture nests its files too, and the index records paths.
 */
function buildTestPackage() {
  PACKAGE.clear();

  const layout = {
    icons: {
      folder: 'icons/war',
      names: ['sfgpuci--------', 'sfgpuca--------', 'sfgpucat-------',
              'sfgpus---------', 'sfgpuu---------', 'sfapmf---------', 'sfapmh---------',
              'shgpuci--------', 'sfgauci--------', 'sfgpe----------'],
    },
    fills: { folder: 'fills/tacsym', names: ['-fg-u----------', '-fg-e----------', '-fg------------',
                                            '-fa------------', '-hg-u----------'] },
    frames: { folder: 'frames/tacsym', names: ['-fgpu----------', '-fgpe----------', '-fgau----------', '-fap-----------', '-hgpu----------'] },
    modifiers: { folder: 'modifiers', names: ['-f', '-i', 'e-', 'ef', 'f-_114', 'mq'] },
  };

  const index = { root: '/symbology', version: 2, icons: {}, fills: {}, frames: {}, modifiers: {},
                  source: 'e2e stand-in' };

  for (const [group, { folder, names }] of Object.entries(layout)) {
    const art = { icons: ICON_PNG, fills: FILL_PNG, frames: FRAME_PNG, modifiers: MODIFIER_PNG }[group];
    for (const name of names) {
      PACKAGE.set(`${folder}/${name}.png`, Buffer.from(art));
      index[group][name] = `${folder}/${name}.png`;
    }
  }

  PACKAGE.set('index.json', Buffer.from(JSON.stringify(index)));
}

buildTestPackage();

const results = [];
const record = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

const { browser, page, consoleErrors } = await launch();
await page.route(/\/symbology\//, route => {
  const key = decodeURIComponent(new URL(route.request().url()).pathname.replace(/^.*?\/symbology\//, ''));
  const body = PACKAGE.get(key);
  return body
    ? route.fulfill({ status: 200, body, contentType: key.endsWith('.json') ? 'application/json' : 'image/png' })
    : route.fulfill({ status: 404, body: 'not in the stand-in package' });
});
// The package is read at start-up, before the route existed; start again with it in place.
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => Boolean(window.__cesium?.viewer?.scene), null, { timeout: 120000 });
await page.waitForTimeout(3000);

// Read the code from the element that renders it rather than by pattern-matching the page: a
// SIDC ends in dashes, which defeats a word-boundary regex.
const codeOnScreen = () => page.evaluate(() =>
  document.querySelector('[data-testid="sidc"]')?.textContent?.trim() ?? null);

const select = (label) =>
  page.locator('label').filter({ hasText: label }).locator('select').first();

await openPanel(page, 'symbology');
record('symbology panel opens', await page.getByText('Tactical symbology').isVisible());

// ---------------------------------------------------------------- the fixed positions

record('a default code is shown', /^SFGP/.test(await codeOnScreen() ?? ''), await codeOnScreen());

await select('Affiliation').selectOption('H');
await page.waitForTimeout(300);
record('affiliation rewrites position 2', (await codeOnScreen())?.[1] === 'H', await codeOnScreen());

await select('Battle dimension').selectOption('A');
await page.waitForTimeout(300);
record('battle dimension rewrites position 3', (await codeOnScreen())?.[2] === 'A', await codeOnScreen());

await select('Status').selectOption('A');
await page.waitForTimeout(300);
record('status rewrites position 4', (await codeOnScreen())?.[3] === 'A', await codeOnScreen());

record('the preview redraws as the code changes', await page.evaluate(() => {
  const image = [...document.querySelectorAll('img')].find(i => i.width === 96);
  // A planned symbol is drawn with a dashed frame; the data URL carries the SVG source.
  return Boolean(image && decodeURIComponent(image.src).includes('stroke-dasharray'));
}));

// ---------------------------------------------------------------- the cascade

await select('Battle dimension').selectOption('G');
await select('Status').selectOption('P');
await select('Affiliation').selectOption('F');
await page.waitForTimeout(400);

const categories = await select('Category').evaluate(el =>
  [...el.options].map(o => ({ value: o.value, label: o.textContent })));
record('the cascade offers categories drawn from the installed package',
  categories.some(o => o.value === 'U' && o.label === 'Unit'),
  categories.map(o => o.label).join(', '));

await select('Category').selectOption('U');
await page.waitForTimeout(400);
record('choosing a category opens the next level',
  await page.locator('label').filter({ hasText: 'Level 2' }).locator('select').first().isVisible());

const level2 = await page.locator('label').filter({ hasText: 'Level 2' }).locator('select').first()
  .evaluate(el => [...el.options].map(o => o.textContent));
record('the next level is narrowed to what sits under the category',
  level2.includes('Combat') && level2.includes('Combat support'), level2.join(', '));

await page.locator('label').filter({ hasText: 'Level 2' }).locator('select').first().selectOption('UC');
await page.waitForTimeout(400);
record('the chosen path is written into positions 5-10',
  (await codeOnScreen())?.slice(4, 10) === 'UC----', await codeOnScreen());
record('the chosen path is shown in words',
  /Chosen:\s*Unit\s*›\s*Combat/.test(await page.evaluate(() => document.body.innerText)));

// Going one level deeper must narrow the code further, not replace it.
const level3 = page.locator('label').filter({ hasText: 'Level 3' }).locator('select').first();
if (await level3.count()) {
  await level3.selectOption('UCA');
  await page.waitForTimeout(400);
  record('a deeper choice narrows the function id further',
    (await codeOnScreen())?.slice(4, 10) === 'UCA---', await codeOnScreen());
}

// ---------------------------------------------------------------- size, role, manual entry

await select('Echelon (size)').selectOption('F');
await page.waitForTimeout(300);
record('echelon writes position 12', (await codeOnScreen())?.[11] === 'F', await codeOnScreen());

await select('Headquarters / task force / feint').selectOption('A');
await page.waitForTimeout(300);
record('headquarters writes position 11', (await codeOnScreen())?.[10] === 'A', await codeOnScreen());

await page.getByPlaceholder('UCI---').fill('UCRVA-');
await page.getByRole('button', { name: 'Apply' }).click();
await page.waitForTimeout(400);
record('a function id can be typed in directly, bypassing the dropdowns',
  (await codeOnScreen())?.slice(4, 10) === 'UCRVA-', await codeOnScreen());

const described = await page.evaluate(() => document.body.innerText);
record('the code is described in plain English',
  /Friend ground/.test(described) && /battalion/.test(described));

record('the assembled code is always fifteen characters', (await codeOnScreen())?.length === 15);
record('no validation problems for a well-formed code', await page.evaluate(() =>
  !/A SIDC is 15 characters|Unknown affiliation|dashes, not spaces/.test(document.body.innerText)));

// ---------------------------------------------------------------- placing on the map

const before = await page.evaluate(() => window.__cesium.symbols.count);
await page.getByRole('button', { name: 'Place on map' }).click();
await page.waitForTimeout(600);
await clickMap(page, 500, 400);
await page.waitForTimeout(1200);

record('a symbol is placed on the globe',
  (await page.evaluate(() => window.__cesium.symbols.count)) === before + 1);
record('the placed symbol is a billboard, not geometry', await page.evaluate(() => {
  const now = Cesium.JulianDate.now();
  return window.__cesium.viewer.entities.values.some(e =>
    e.properties?.kind?.getValue(now) === 'symbol' && Boolean(e.billboard));
}));
record('the placed symbol is clamped to the terrain like every other marker', await page.evaluate(() => {
  const now = Cesium.JulianDate.now();
  const symbol = window.__cesium.viewer.entities.values.find(e =>
    e.properties?.kind?.getValue(now) === 'symbol');
  return symbol?.billboard?.heightReference?.getValue(now) === Cesium.HeightReference.CLAMP_TO_GROUND;
}));
record('the placed symbol carries its code for later re-rendering', await page.evaluate(() => {
  const now = Cesium.JulianDate.now();
  const symbol = window.__cesium.viewer.entities.values.find(e =>
    e.properties?.kind?.getValue(now) === 'symbol');
  return typeof symbol?.properties?.sidc?.getValue(now) === 'string';
}));
record('the placed symbol is listed in the panel',
  /On the map \(1\)/.test(await page.evaluate(() => document.body.innerText)));

// ---------------------------------------------------------------- selection and moving

record('the selected symbol is ringed on the globe', await page.evaluate(() =>
  Boolean(window.__cesium.viewer.entities.getById('__selection_marker__'))));
record('the status bar names what is selected',
  /Selected:\s*symbol\s*S/.test(await page.evaluate(() => document.body.innerText)),
  (await page.evaluate(() => document.body.innerText)).match(/Selected:[^\n]*/)?.[0]);

const positionOf = () => page.evaluate(() => {
  const now = Cesium.JulianDate.now();
  const symbol = window.__cesium.viewer.entities.values.find(e =>
    e.properties?.kind?.getValue(now) === 'symbol');
  if (!symbol) {
    return { error: 'no symbol entity', ids: window.__cesium.viewer.entities.values.map(e => String(e.id)) };
  }
  const carto = Cesium.Cartographic.fromCartesian(symbol.position.getValue(now));
  return [Cesium.Math.toDegrees(carto.longitude), Cesium.Math.toDegrees(carto.latitude)];
});

const originalPosition = await positionOf();
// Exact match: "Remove this symbol" contains "Move", and role-name matching is a
// case-insensitive substring by default — which silently clicked delete instead.
await page.getByRole('button', { name: 'Move symbol', exact: true }).first().click();
await page.waitForTimeout(600);
await clickMap(page, 700, 550);
await page.waitForTimeout(900);
const movedPosition = await positionOf();
const moved = Array.isArray(movedPosition)
  && (Math.abs(movedPosition[0] - originalPosition[0]) > 1e-4
      || Math.abs(movedPosition[1] - originalPosition[1]) > 1e-4);
record('a placed symbol can be moved by picking a new point', moved,
  `${JSON.stringify(originalPosition)} -> ${JSON.stringify(movedPosition)}`);
record('moving keeps the same symbol rather than making a second one',
  (await page.evaluate(() => window.__cesium.symbols.count)) === 1);
// Five places, as the panel prints them: four places of a rounded value is not a prefix of five.
record('the panel shows the new position', moved
  && new RegExp(movedPosition[1].toFixed(5)).test(await page.evaluate(() => document.body.innerText)));

record('the selection ring goes away when nothing is selected', await page.evaluate(() => {
  window.__cesium.selection.select(null);
  return !window.__cesium.viewer.entities.getById('__selection_marker__');
}));

// ---------------------------------------------------------------- presets and the package

// The thumbnail carries the same title as its button, so the role narrows it.
await page.getByRole('button', { name: 'Hostile division' }).click();
await page.waitForTimeout(400);
record('a ready-made symbol loads into the builder',
  (await codeOnScreen())?.startsWith('SHGP'), await codeOnScreen());

record('the panel reports the installed artwork package',
  /Installed: .*function icons/.test(await page.evaluate(() => document.body.innerText)));

// The whole point of installing artwork is that it gets used. A composed symbol is a PNG drawn
// on a canvas; the built-in fallback is an SVG data URL. So the prefix says which one ran.
record('artwork paths resolve rather than silently 404ing', await page.evaluate(async () => {
  const loaded = await window.__milstd.SymbolPackage.load();
  return loaded.iconFor('SFGPUCI--------') === '/symbology/icons/war/sfgpuci--------.png'
    && loaded.fillFor('SFGPUCI--------') === '/symbology/fills/tacsym/-fg-u----------.png'
    && loaded.frameFor('SFGPUCI--------') === '/symbology/frames/tacsym/-fgpu----------.png';
}));

record('a placed symbol is composed from the artwork, not drawn as a fallback', await page.evaluate(() => {
  const now = Cesium.JulianDate.now();
  const symbol = window.__cesium.viewer.entities.values.find(e =>
    e.properties?.kind?.getValue(now) === 'symbol');
  const image = symbol?.billboard?.image?.getValue(now);
  return typeof image === 'string' && image.startsWith('data:image/png');
}));

// The package's artwork is white stencils; the colour comes from tinting them at draw time.
// Drawing them untinted stacks white on white and yields a blank box — which is exactly what
// shipped once, so this reads the composed pixels rather than trusting that a PNG came back.
const pixels = await page.evaluate(async () => {
  const url = await window.__milstd.composeSymbol('SFGPUCI---AF---');
  const image = await new Promise(resolve => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.src = url;
  });
  const canvas = document.createElement('canvas');
  canvas.width = image.width; canvas.height = image.height;
  const context = canvas.getContext('2d');
  context.drawImage(image, 0, 0);
  const at = (x, y) => [...context.getImageData(x, y, 1, 1).data];
  const all = context.getImageData(0, 0, canvas.width, canvas.height).data;
  let white = 0, coloured = 0;
  for (let i = 0; i < all.length; i += 4) {
    if (all[i + 3] < 10) continue;
    if (all[i] > 245 && all[i + 1] > 245 && all[i + 2] > 245) white += 1; else coloured += 1;
  }
  return { interior: at(30, 64), border: at(2, 64), centre: at(64, 64), white, coloured };
});

record('the composed symbol is not a white box',
  pixels.white === 0 && pixels.coloured > 1000, JSON.stringify({ white: pixels.white, coloured: pixels.coloured }));
record('the interior is tinted with the affiliation colour',
  pixels.interior[0] === 0x80 && pixels.interior[1] === 0xe0 && pixels.interior[2] === 0xff,
  `rgb(${pixels.interior.slice(0, 3)})`);
record('the frame outline is drawn over the fill in ink',
  pixels.border[0] < 40 && pixels.border[1] < 40 && pixels.border[2] < 40,
  `rgb(${pixels.border.slice(0, 3)})`);
record('the function icon is drawn over the fill in ink',
  pixels.centre[0] < 40 && pixels.centre[1] < 40 && pixels.centre[2] < 40,
  `rgb(${pixels.centre.slice(0, 3)})`);

record('a hostile symbol is tinted red rather than blue', await page.evaluate(async () => {
  const url = await window.__milstd.composeSymbol('SHGPUCI--------');
  const image = await new Promise(resolve => {
    const img = new Image(); img.onload = () => resolve(img); img.src = url;
  });
  const canvas = document.createElement('canvas');
  canvas.width = 128; canvas.height = 128;
  const context = canvas.getContext('2d');
  context.drawImage(image, 0, 0);
  const [r, g, b] = context.getImageData(30, 64, 1, 1).data;
  return r === 0xff && g === 0x80 && b === 0x80;
}));

// The panel and the globe must draw a code the same way. They did not: the panel used the
// built-in vector renderer while the map composed the package artwork, so the preview showed one
// symbol and the map another.
const agreement = await page.evaluate(async () => {
  const now = Cesium.JulianDate.now();
  const symbol = window.__cesium.viewer.entities.values.find(e =>
    e.properties?.kind?.getValue(now) === 'symbol');
  const placedCode = symbol.properties.sidc.getValue(now);
  const onMap = symbol.billboard.image.getValue(now);

  // The code the builder is showing right now, which is not necessarily the placed one.
  const builderCode = document.querySelector('[data-testid="sidc"]').textContent.trim();
  const preview = [...document.querySelectorAll('img')].find(i => i.width === 96);

  return {
    placedCode,
    builderCode,
    mapMatchesItsOwnCode: onMap === await window.__milstd.composeSymbol(placedCode),
    previewMatchesItsOwnCode:
      preview ? preview.src === await window.__milstd.composeSymbol(builderCode) : null,
    differentCodesDifferImages:
      await window.__milstd.composeSymbol('SFGPUCI--------')
      !== await window.__milstd.composeSymbol('SHGPUCI--------'),
    scale: symbol.billboard.scale.getValue(now),
  };
});

record('the globe draws the code the symbol actually carries',
  agreement.mapMatchesItsOwnCode, agreement.placedCode);
record('the panel preview draws the code the builder is showing',
  agreement.previewMatchesItsOwnCode === true, agreement.builderCode);
record('both come from the one renderer, so a code means one image everywhere',
  agreement.differentCodesDifferImages);

// 128 px is the artwork's authoring resolution, not a display size. Drawing at 1:1 swamped the
// map, so the billboard is scaled to a readable fixed size instead.
record('symbols are drawn at a medium fixed size, not the artwork resolution',
  Math.abs(agreement.scale * 128 - 44) < 0.5, `${(agreement.scale * 128).toFixed(0)} px`);

record('changing the size setting resizes symbols already on the map', await page.evaluate(() => {
  const now = Cesium.JulianDate.now();
  window.__store.getState().patchSymbology({ symbolSize: 64 });
  window.__cesium.symbols.applySize();
  const symbol = window.__cesium.viewer.entities.values.find(e =>
    e.properties?.kind?.getValue(now) === 'symbol');
  const resized = Math.abs(symbol.billboard.scale.getValue(now) * 128 - 64) < 0.5;
  window.__store.getState().patchSymbology({ symbolSize: 44 });
  window.__cesium.symbols.applySize();
  return resized;
}));

// ---------------------------------------------------------------- echelon and headquarters

// Setting a headquarters used to erase the echelon: positions 11 and 12 were joined into one file
// name ("af"), the package has no such artwork, and the mark was silently dropped.
const marks = await page.evaluate(async () => {
  const ink = async (code) => {
    const url = await window.__milstd.composeSymbol(code);
    const image = await new Promise(resolve => {
      const img = new Image(); img.onload = () => resolve(img); img.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = 128; canvas.height = 128;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    const data = context.getImageData(0, 0, 128, 128).data;
    const count = (x0, y0, x1, y1) => {
      let n = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const i = (y * 128 + x) * 4;
        if (data[i + 3] > 40 && data[i] < 60 && data[i + 1] < 60 && data[i + 2] < 60) n += 1;
      }
      return n;
    };
    // Above the frame is where echelon and feint marks live; the staff hangs below its left edge.
    return { above: count(0, 0, 128, 24), staff: count(0, 106, 24, 128) };
  };
  return {
    plain: await ink('SFGPUCI--------'),
    battalion: await ink('SFGPUCI----F---'),
    hq: await ink('SFGPUCI---A----'),
    hqBattalion: await ink('SFGPUCI---AF---'),
    taskForce: await ink('SFGPUCI---EF---'),
    feint: await ink('SFGPUCI---FF---'),
  };
});

record('a plain symbol has no marks above the frame and no staff',
  marks.plain.above === 0 && marks.plain.staff === 0, JSON.stringify(marks.plain));
record('an echelon is drawn above the frame',
  marks.battalion.above > 0, JSON.stringify(marks.battalion));
record('a headquarters draws a staff below the frame',
  marks.hq.staff > 0, JSON.stringify(marks.hq));
record('a headquarters keeps its echelon — the mark that used to vanish',
  marks.hqBattalion.above > 0 && marks.hqBattalion.staff > 0, JSON.stringify(marks.hqBattalion));
record('the echelon is the same mark with or without the headquarters',
  marks.hqBattalion.above === marks.battalion.above,
  `${marks.hqBattalion.above} vs ${marks.battalion.above}`);
record('a task force draws its own combined mark',
  marks.taskForce.above > 0, JSON.stringify(marks.taskForce));
// The stand-in uses one shape for every modifier, so two marks stacked on top of each other cover
// the same pixels. What can be checked here is that both layers are actually asked for; the file
// names themselves are covered by the unit tests.
record('a feint asks for its chevron as well as the echelon', await page.evaluate(async () => {
  const pkg = await window.__milstd.SymbolPackage.load();
  const layers = pkg.modifierLayersFor('SFGPUCI---FF---');
  return layers.length === 2 && layers.every(l => l.place === 'above');
}));

// ---------------------------------------------------------------- editing in place

const beforeEdit = await page.evaluate(() => {
  const now = Cesium.JulianDate.now();
  const symbol = window.__cesium.viewer.entities.values.find(e =>
    e.properties?.kind?.getValue(now) === 'symbol');
  const carto = Cesium.Cartographic.fromCartesian(symbol.position.getValue(now));
  return { id: String(symbol.id), sidc: symbol.properties.sidc.getValue(now),
           lon: Cesium.Math.toDegrees(carto.longitude) };
});

await page.getByRole('button', { name: 'Edit symbol' }).first().click();
await page.waitForTimeout(600);
record('editing loads the placed symbol back into the builder',
  (await codeOnScreen()) === beforeEdit.sidc, `${await codeOnScreen()} vs ${beforeEdit.sidc}`);

await select('Affiliation').selectOption('H');
await page.getByPlaceholder('2 PARA').fill('RENAMED');
await page.waitForTimeout(300);
await page.getByRole('button', { name: 'Apply changes' }).click();
await page.waitForTimeout(1200);

const afterEdit = await page.evaluate(() => {
  const now = Cesium.JulianDate.now();
  const symbol = window.__cesium.viewer.entities.values.find(e =>
    e.properties?.kind?.getValue(now) === 'symbol');
  const carto = Cesium.Cartographic.fromCartesian(symbol.position.getValue(now));
  return {
    id: String(symbol.id),
    sidc: symbol.properties.sidc.getValue(now),
    designation: symbol.properties.designation?.getValue(now),
    label: symbol.label?.text?.getValue(now),
    lon: Cesium.Math.toDegrees(carto.longitude),
  };
});

record('editing changes the code on the map', afterEdit.sidc[1] === 'H', afterEdit.sidc);
record('editing keeps the symbol in exactly the same place',
  Math.abs(afterEdit.lon - beforeEdit.lon) < 1e-9);
record('editing keeps the same symbol rather than making a new one',
  afterEdit.id === beforeEdit.id
  && (await page.evaluate(() => window.__cesium.symbols.count)) === 1);
record('editing updates the designation and its label on the globe',
  afterEdit.designation === 'RENAMED' && afterEdit.label === 'RENAMED',
  `${afterEdit.designation} / ${afterEdit.label}`);

// ---------------------------------------------------------------- searching the package

await page.getByPlaceholder('Search function ids, e.g. uca').fill('UCA');
await page.waitForTimeout(900);
const hits = await page.evaluate(() =>
  [...document.querySelectorAll('button[title]')].map(b => b.title).filter(t => /^UCA/.test(t)));
record('searching finds symbols by code', hits.length >= 2, hits.join(', '));

await page.getByTitle('UCAT--', { exact: true }).click();
await page.waitForTimeout(500);
record('picking a search hit loads it into the builder',
  (await codeOnScreen())?.slice(4, 10) === 'UCAT--', await codeOnScreen());

// ---------------------------------------------------------------- state survives a panel switch

await openPanel(page, 'layers');
await page.waitForTimeout(300);
await openPanel(page, 'symbology');
await page.waitForTimeout(500);
record('the code being built survives leaving and returning to the panel',
  (await codeOnScreen())?.startsWith('SHGP'), await codeOnScreen());

await page.screenshot({ path: 'e2e/out/symbology.png' });

const realErrors = consoleErrors.filter(e => !/ERR_TUNNEL|ERR_CONNECTION|Failed to load resource/.test(e));
record('no unexpected console errors', realErrors.length === 0, realErrors.slice(0, 2).join(' | '));

console.log('\n' + '='.repeat(70));
const failed = results.filter(r => !r.ok);
console.log(`${results.length - failed.length}/${results.length} passed`);
failed.forEach(f => console.log(`  - ${f.name}`));
await browser.close();
