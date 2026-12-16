/**
 * Imported and bundled geodata in a real browser: the Base-maps rows, terrain exclusivity, the
 * building tiles, provenance, and a workspace load that must not take any of it away.
 *
 * Needs the REAL backend (not the stub) with at least one geodata bundle published
 * (`.\scripts\dev.ps1 geodata-import`), because what is under test is the published data itself.
 * The bundle's terrain and buildings must cover Bern and the Bern-Belp airfield south of it: the
 * height checks sample there and the building check looks down on the old town.
 * The suite switches rows through the panel, so it leaves the visibility it found: it restores
 * every row at the end.
 *
 *   node e2e/geodata.mjs      (any running app, via APP_URL; skips where no bundle is published)
 */
import { launch, APP_URL } from './harness.mjs';

// The app's own origin answers /api in development (Vite proxy) and in the quick start (nginx).
const API = process.env.API_URL || APP_URL;
let passed = 0;
const failures = [];

function check(name, condition, detail = '') {
  if (condition) { passed += 1; console.log(`  ok   ${name}`); }
  else { failures.push(`${name}${detail ? ` — ${detail}` : ''}`); console.log(`  FAIL ${name} ${detail}`); }
}

const sources = () => fetch(`${API}/api/map-sources`).then(r => r.json());

const run = async () => {
  const before = await sources();
  const { browser, page, consoleErrors } = await launch();
  const rows = () => page.evaluate(() => window.__store.getState().layers
    .filter(l => String(l.id).startsWith('source:'))
    .map(l => ({ id: l.id, name: l.name, type: l.layer_type, visible: l.visible, bundled: Boolean(l.config.bundled) })));
  // Ellipsoidal height on the Bern-Belp airfield from whatever terrain the globe has now. An
  // airfield because it is flat and open: a surface model reads the ground there, not a roof.
  const heightAtBelp = () => page.evaluate(async () =>
    (await window.__cesium.terrain.sampleMostDetailed([{ longitude: 7.4992, latitude: 46.9128 }]))[0].height);
  const toggleRow = async name => {
    // The eye is titled by what it will do next.
    await page.locator('div.border-t', { hasText: name }).first().getByTitle(/^(Hide|Show)$/).click();
    await page.waitForTimeout(1500);
  };

  try {
    // Sources load one after another at start-up; wait until every enabled one is on the globe
    // rather than for a fixed time (SwiftShader makes that time anything from 5 to 40 seconds).
    const expected = before.filter(s => s.enabled).map(s => `source:${s.id}`);
    await page.waitForFunction(ids => ids.every(id => window.__cesium?.layers.has(id)), expected, { timeout: 120_000 })
      .catch(() => undefined);
    const all = await rows();
    const imported = all.find(r => r.type === 'terrain' && !r.bundled);
    const world = all.find(r => r.type === 'terrain' && r.bundled);
    const buildings = all.find(r => r.type === '3dtiles');
    if (!imported) {
      console.log('  skip: no published geodata bundle here (.\\scripts\\dev.ps1 geodata-import); nothing to test');
      return;
    }
    check('the bundled world terrain has a Base-maps row', Boolean(world), JSON.stringify(all));
    // Blue Marble is the always-on floor since 2026-10-29, not a row: a row could switch it off.
    check('Blue Marble has no Base-maps row', !all.some(r => /blue marble/i.test(r.name)));
    check('the imported terrain and buildings have rows', Boolean(imported && buildings));
    check('exactly one terrain row is switched on', all.filter(r => r.type === 'terrain' && r.visible).length === 1,
      JSON.stringify(all.filter(r => r.type === 'terrain')));

    // ---------------------------------------------------------------- terrain heights
    // Ellipsoidal, not orthometric: the airfield is 510 m above sea level (published aerodrome
    // elevation, 1,674 ft) and the geoid there is ~49 m above the ellipsoid (EGM2008), so the ground
    // reads ~559 m. A terrain that skipped the geoid would read about 510 m here; one at "altitude
    // zero" would read exactly 0. Both are the defect this guards against.
    const hImported = await heightAtBelp();
    check('imported terrain reads ellipsoidal height at Bern-Belp (545..575 m)', hImported > 545 && hImported < 575, String(hImported));
    check('Analysis knows it is a surface model', await page.evaluate(() => window.__cesium.terrain.surfaceModel) === 'DSM');

    // ---------------------------------------------------------------- exclusivity
    await toggleRow(world.name);
    const afterWorld = await rows();
    check('switching the world terrain on switches the imported terrain off',
      afterWorld.find(r => r.id === world.id).visible && !afterWorld.find(r => r.id === imported.id).visible);
    // The write is fire-and-forget from the panel, and under SwiftShader the page's event loop can
    // be seconds behind - so poll the server rather than read it once.
    let savedOff = false;
    for (let i = 0; i < 20 && !savedOff; i += 1) {
      savedOff = (await sources()).find(s => `source:${s.id}` === imported.id)?.visible === false;
      if (!savedOff) await new Promise(r => setTimeout(r, 500));
    }
    check('and that is saved on the server, not only on screen', savedOff);
    const hWorld = await heightAtBelp();
    check('the world terrain is what the globe now samples (also ellipsoidal)', hWorld > 545 && hWorld < 575 && hWorld !== hImported, String(hWorld));
    check('a world terrain is not flagged as a DSM', await page.evaluate(() => window.__cesium.terrain.surfaceModel) === null);

    await toggleRow(world.name);
    const terrainName = await page.evaluate(() => window.__cesium.viewer.terrainProvider.constructor.name);
    check('switching the last terrain off leaves the globe its default terrain, not a dangling provider',
      (await rows()).every(r => r.type !== 'terrain' || !r.visible), terrainName);

    await toggleRow(imported.name);
    check('switching the imported terrain back on restores its heights', Math.abs(await heightAtBelp() - hImported) < 0.5);

    // ---------------------------------------------------------------- buildings
    await page.evaluate(() => window.__cesium.viewer.camera.setView({
      destination: Cesium.Cartesian3.fromDegrees(7.4474, 46.948, 2100),
      orientation: { heading: 0.26, pitch: -0.5, roll: 0 } }));
    await page.waitForTimeout(15000);
    const tiles = () => page.evaluate(id => {
      const t = window.__cesium.layers.get(id)?.value;
      return { show: t?.show, selected: t?._selectedTiles?.length ?? 0 };
    }, buildings.id);
    check('building tiles are selected for drawing over the AOI', (await tiles()).selected > 0, JSON.stringify(await tiles()));
    await toggleRow(buildings.name);
    check('the buildings row switches the tileset off', (await tiles()).show === false);
    await toggleRow(buildings.name);
    check('and on again', (await tiles()).show === true);

    // ---------------------------------------------------------------- provenance
    const row = page.locator('div.border-t', { hasText: buildings.name }).first();
    await row.getByText('Source & licence').click();
    await page.waitForTimeout(300);
    check('provenance names the licence', await row.getByText(/ODbL/).first().isVisible());
    check('and how each building height is known', await row.getByText(/estimated: floors/).isVisible());
    const credits = await page.evaluate(() => document.querySelector('.cesium-widget-credits')?.textContent ?? '');
    check('the map credits Copernicus and OpenStreetMap while those layers are on',
      /COPERNICUS/.test(credits) && /OpenStreetMap/.test(credits), credits.slice(0, 200));

    // ---------------------------------------------------------------- a workspace load keeps them
    const demo = await fetch(`${API}/api/demo/seed`, { method: 'POST' }).then(r => r.json()).catch(() => null);
    if (demo?.workspace_id) {
      await page.evaluate(async id => {
        const ws = await fetch(`/api/workspaces/${id}`).then(r => r.json());
        const mod = await window.__modules.workspace();
        await mod.loadWorkspace(ws);
      }, demo.workspace_id);
      await page.waitForTimeout(1500);
      check('opening a workspace keeps every Base-maps row', (await rows()).length === all.length);
      check('and keeps the buildings on the globe', Boolean(await page.evaluate(id => window.__cesium.layers.has(id), buildings.id)));
    } else {
      console.log('  skip workspace-load checks (no /api/demo/seed)');
    }

    check('no console errors', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));
  } finally {
    // put every row back the way it was
    for (const s of before) {
      await fetch(`${API}/api/map-sources/${s.id}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ visible: s.visible }),
      }).catch(() => undefined);
    }
    await browser.close();
  }

  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) { failures.forEach(f => console.log(`  - ${f}`)); process.exit(1); }
};

run().catch(error => { console.error(error); process.exit(1); });
