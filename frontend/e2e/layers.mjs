/**
 * The map-source manager and the sketch pad, in a real browser.
 *
 * Both are almost entirely things a unit test cannot see. The manager's whole purpose is that a
 * change made in the Layers panel reaches the server — so this suite keeps a journal of the
 * requests the page actually sent, not the screen. The sketch pad is pixels on a canvas produced by pointer
 * events; there is no state to assert, so it asserts pixels.
 *
 *   node e2e/layers.mjs      (any running app: dev server or the quick start, via APP_URL)
 *
 * It needs an installation with no saved map sources (a fresh quick start), because it counts
 * and reorders them; it refuses to run otherwise rather than reorder somebody's real base maps.
 * The two sources it creates are deleted again at the end.
 */
import { launch, storeState } from './harness.mjs';

let passed = 0;
const failures = [];

function check(name, condition, detail = '') {
  if (condition) { passed += 1; console.log(`  ok   ${name}`); }
  else { failures.push(`${name}${detail ? ` — ${detail}` : ''}`); console.log(`  FAIL ${name} ${detail}`); }
}

// Read off the wire, not off a stub: a stub that accepted a write and forgot it would pass, and
// the journal of what the panel sent is the same against a stub, a dev backend or the quick start.
const sent = [];
const journal = async () => sent.slice();
function listen(page) {
  page.on('request', request => {
    const url = new URL(request.url());
    if (!url.pathname.startsWith('/api/map-sources')) return;
    const body = (() => { try { return request.postDataJSON(); } catch { return null; } })();
    const method = request.method();
    if (url.pathname === '/api/map-sources/reorder') sent.push({ op: 'reorder', ids: body?.ids ?? [] });
    else if (method === 'POST') sent.push({ op: 'create', name: body?.name });
    else if (method === 'PUT') sent.push({ op: 'update', id: url.pathname.split('/').pop(), patch: body });
    else if (method === 'DELETE') sent.push({ op: 'delete', id: url.pathname.split('/').pop() });
  });
}

const listSources = page => page.evaluate(() => fetch('/api/map-sources').then(r => r.json()));
const deleteSources = (page, ids) => page.evaluate(
  ids => Promise.all(ids.map(id => fetch(`/api/map-sources/${id}`, { method: 'DELETE' }))), ids);
const ours = sources => sources.filter(s => s.name === 'Site imagery' || s.name === 'Contours');

const run = async () => {
  const { browser, page, consoleErrors } = await launch();

  try {
    // A run that died half-way leaves its own two sources behind; anything else is real.
    const leftovers = ours(await listSources(page)).map(s => s.id);
    const existing = (await listSources(page)).length - leftovers.length;
    if (existing) {
      console.log(`  skip: this installation has ${existing} saved map source(s); run against a fresh quick start`);
      return;
    }
    if (leftovers.length) {
      await deleteSources(page, leftovers);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => Boolean(window.__cesium?.viewer?.scene), null, { timeout: 120000 });
    }
    listen(page);

    // ---------------------------------------------------------------- the manager dialog
    await page.getByRole('button', { name: /map sources/i }).first().click();
    await page.waitForTimeout(400);
    // Scoped to the dialog throughout: the page's first `.input` is the search box, and an
    // unscoped fill types the source's name into it instead — which is how this suite first
    // "passed" while never touching the form at all.
    const dialog = page.getByRole('dialog', { name: 'Saved map sources' });
    check('the Map sources dialog opens', await dialog.isVisible());

    await dialog.getByRole('button', { name: /add a source/i }).click();
    await page.waitForTimeout(200);

    // The form must change with the type. XYZ asks for a maximum zoom level; WMS asks for layer
    // names and offers neither field to the other — that adaptation is the reason the form exists.
    check('the XYZ form asks for a tile template',
      await dialog.getByText('Tile template').isVisible());
    await dialog.locator('select.input').selectOption('wms');
    await page.waitForTimeout(150);
    check('choosing WMS asks for layer names instead',
      await dialog.getByText('Layer name(s)').isVisible());
    check('and drops the XYZ-only field',
      !(await dialog.getByText('Maximum zoom level').isVisible().catch(() => false)));

    await dialog.locator('select.input').selectOption('xyz');
    await page.waitForTimeout(150);
    await dialog.locator('input.input').first().fill('Site imagery');
    await dialog.locator('input.input').nth(1).fill('http://127.0.0.1:8000/tiles/{z}/{x}/{y}.png');
    await dialog.getByRole('button', { name: /save source/i }).click();
    await page.waitForTimeout(600);

    const afterCreate = await journal();
    check('saving writes the source to the server',
      afterCreate.some(e => e.op === 'create' && e.name === 'Site imagery'),
      JSON.stringify(afterCreate));
    // Waited for, not sampled: the list re-renders after the server answers, which under
    // SwiftShader can take longer than any fixed pause.
    check('and the saved source is listed',
      await dialog.getByText('http://127.0.0.1:8000/tiles/{z}/{x}/{y}.png')
        .waitFor({ timeout: 15000 }).then(() => true, () => false));

    await dialog.getByRole('button', { name: /add a source/i }).click();
    await page.waitForTimeout(200);
    await dialog.locator('input.input').first().fill('Contours');
    await dialog.locator('input.input').nth(1).fill('http://127.0.0.1:8000/contours/{z}/{x}/{y}.png');
    await dialog.getByRole('button', { name: /save source/i }).click();
    await page.waitForTimeout(600);

    // --------------------------------------------------------------- the tile grid
    // A diagnostic, not a layer: it must reach the globe and must not reach the layer tree.
    const imageryCount = () => page.evaluate(() => window.__cesium.viewer.imageryLayers.length);
    const beforeGrid = await imageryCount();
    await dialog.getByRole('button', { name: 'Web Mercator' }).click();
    await page.waitForTimeout(700);
    check('the tile grid adds an imagery layer', (await imageryCount()) === beforeGrid + 1);
    check('and does not become a workspace layer',
      (await storeState(page)).layers.every(l => !/tile|grid/i.test(l.name)));

    await dialog.getByRole('button', { name: 'Geographic' }).click();
    await page.waitForTimeout(700);
    check('switching scheme swaps it rather than stacking a second one',
      (await imageryCount()) === beforeGrid + 1);

    await dialog.getByRole('button', { name: 'Off', exact: true }).click();
    await page.waitForTimeout(700);
    check('and Off takes it back off the globe', (await imageryCount()) === beforeGrid);

    // Apply puts it on the map now. The tile server is not real, so tiles will 404 — what is
    // being tested is that the layer is registered, not that imagery appears.
    await dialog.getByRole('button', { name: 'Apply', exact: true }).first().click();
    await page.waitForTimeout(700);
    await dialog.getByRole('button', { name: 'Apply', exact: true }).nth(1).click();
    await page.waitForTimeout(900);

    await page.keyboard.press('Escape');
    await page.mouse.click(5, 5);
    await page.waitForTimeout(300);

    // ---------------------------------------------------------------- the Layers panel
    // The rail button carries the long explanatory title the design package asks for, so it is
    // matched by prefix rather than exactly.
    await page.getByRole('button', { name: /^Layers —/ }).first().click();
    await page.waitForTimeout(400);
    const state = await storeState(page);
    const saved = state.layers.filter(l => l.metadata?.sourceId);
    check('both saved sources appear as layers', saved.length === 2, JSON.stringify(state.layers.map(l => l.id)));
    check('filed under the base-map overlay', saved[0]?.overlay_id === 'basemaps', saved[0]?.overlay_id);
    check('the Base maps group is shown', await page.getByText('Base maps').first().isVisible());

    // The write-back. Switching a saved layer off must reach the server, or it is on again
    // tomorrow morning and the panel has quietly lied.
    // The eye is titled by what it will do; scoped to the saved row so a session layer below it
    // cannot take the click.
    const siteCard = page.locator('div').filter({ has: page.getByTitle('Site imagery', { exact: true }) })
      .filter({ has: page.getByRole('button', { name: 'Hide', exact: true }) }).last();
    await siteCard.getByRole('button', { name: 'Hide', exact: true }).click();
    await page.waitForTimeout(600);

    const afterToggle = await journal();
    const visibilityWrite = afterToggle.find(e => e.op === 'update' && 'visible' in (e.patch || {}));
    check('switching a saved layer off is written back',
      visibilityWrite?.patch.visible === false, JSON.stringify(afterToggle.slice(-3)));

    // Opacity is debounced, so a drag must produce exactly one write rather than one per pixel.
    const slider = page.getByLabel('Opacity of Site imagery', { exact: true });
    await slider.evaluate(element => {
      const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      for (const value of ['0.9', '0.7', '0.5', '0.3']) {
        set.call(element, value);
        element.dispatchEvent(new Event('input', { bubbles: true }));
        element.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    await page.waitForTimeout(1200);

    const afterOpacity = await journal();
    const opacityWrites = afterOpacity.filter(e => e.op === 'update' && 'opacity' in (e.patch || {}));
    check('dragging the opacity slider writes once, not once per step',
      opacityWrites.length === 1, `${opacityWrites.length} writes`);
    check('and writes where the slider was let go',
      Math.abs((opacityWrites.at(-1)?.patch.opacity ?? 0) - 0.3) < 0.001,
      JSON.stringify(opacityWrites));

    // Reordering must send source ids only, in their new order. The endpoint has no idea session
    // layers exist, so interleaving one would renumber the wrong things.
    // Move is in the row's action menu since the redesign.
    await page.locator('div').filter({ has: page.getByTitle('Site imagery', { exact: true }) })
      .filter({ has: page.getByRole('button', { name: 'More actions' }) }).last()
      .getByRole('button', { name: 'More actions' }).click();
    await page.getByRole('menuitem', { name: 'Move down' }).click();
    await page.waitForTimeout(700);
    const afterMove = (await journal()).filter(e => e.op === 'reorder');
    const savedIds = saved.map(l => l.metadata.sourceId);
    check('moving a saved layer writes the new order back',
      afterMove.length === 1 && afterMove[0].ids.length === 2, JSON.stringify(afterMove));
    check('and sends the two source ids swapped',
      afterMove[0]?.ids[0] === savedIds[1] && afterMove[0]?.ids[1] === savedIds[0],
      `${JSON.stringify(afterMove[0]?.ids)} vs ${JSON.stringify(savedIds)}`);

    check('no layer row is missing its source link',
      (await storeState(page)).layers.filter(l => l.id.startsWith('source:')).every(l => l.metadata?.sourceId),
      'a layer lost its sourceId');

    // ---------------------------------------------------------------- the sketch pad
    await page.getByRole('button', { name: /sketch/i }).first().click();
    await page.waitForTimeout(400);
    const pad = page.locator('canvas[aria-label="Sketch layer"]');
    check('the sketch canvas appears', await pad.count() === 1);

    const box = await pad.boundingBox();
    const sample = () => pad.evaluate(element => {
      const context = element.getContext('2d');
      const { data } = context.getImageData(0, 0, element.width, element.height);
      let painted = 0;
      for (let i = 3; i < data.length; i += 4) if (data[i] > 20) painted += 1;
      return painted;
    });

    check('the pad starts blank', await sample() === 0);

    await page.mouse.move(box.x + 200, box.y + 200);
    await page.mouse.down();
    for (let i = 1; i <= 20; i++) await page.mouse.move(box.x + 200 + i * 10, box.y + 200 + i * 5);
    await page.mouse.up();
    await page.waitForTimeout(250);

    const drawn = await sample();
    check('a drag leaves ink on the pad', drawn > 200, `${drawn} pixels`);

    // Nothing drawn here may become a feature, a layer or an entity. That is the entire promise
    // the sketch pad makes, and the only way to break it is silently.
    const after = await storeState(page);
    check('sketching creates no layer', after.layers.length === state.layers.length);
    const entities = await page.evaluate(() => window.__cesium.viewer.entities.values.length);
    check('sketching creates no entity', entities === await page.evaluate(
      () => window.__cesium.viewer.entities.values.filter(e => !String(e.id).startsWith('__sketch')).length,
    ));

    await page.getByRole('button', { name: /clear/i }).first().click();
    await page.waitForTimeout(250);
    check('Clear wipes the pad', await sample() === 0);

    await page.mouse.move(box.x + 300, box.y + 300);
    await page.mouse.down();
    for (let i = 1; i <= 12; i++) await page.mouse.move(box.x + 300 + i * 8, box.y + 300);
    await page.mouse.up();
    await page.waitForTimeout(200);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    check('Escape puts the pen down', await page.locator('canvas[aria-label="Sketch layer"]').count() === 0);

    // ---------------------------------------------------------------- deleting
    await page.getByRole('button', { name: /map sources/i }).first().click();
    await page.waitForTimeout(400);
    page.once('dialog', prompt => void prompt.accept());
    await page.getByRole('dialog', { name: 'Saved map sources' })
      .getByRole('button', { name: 'Delete permanently' }).first().click();
    await page.waitForTimeout(700);
    const afterDelete = await journal();
    check('deleting a source is written back', afterDelete.some(e => e.op === 'delete'));

    const noise = consoleErrors.filter(text =>
      !/tile|404|Failed to load resource|imagery|ERR_|WebSocket/i.test(text));
    check('no unexpected console errors', noise.length === 0, noise.slice(0, 3).join(' | '));
  } finally {
    await deleteSources(page, ours(await listSources(page).catch(() => [])).map(s => s.id)).catch(() => {});
    await browser.close();
  }

  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) { failures.forEach(f => console.log(`  - ${f}`)); process.exit(1); }
};

run().catch(error => { console.error(error); process.exit(1); });
