/**
 * Placing a picture on the ground: import, select, edit, finish, come back to it.
 *
 * Every defect this suite pins down was reported from use and none of them was visible to a type
 * check or a unit test:
 *
 *   - selecting the overlay painted over the image with a flat colour, so you placed a photograph
 *     by dragging a yellow box across ground you could no longer see
 *   - the entity id began `__`, which is this application's mark for scene furniture, so clicking
 *     the picture did nothing at all and the only route back to it was a dialog
 *   - the edit session bound a per-frame geometry rebuild that lasted as long as the session, not
 *     as long as the drag, and nothing on the map said how to end the session
 *
 *   node e2e/overlay.mjs
 */
import { clickMapFraction, launch, storeState } from './harness.mjs';

let passed = 0;
const failures = [];
const check = (name, ok, detail = '') => {
  if (ok) { passed += 1; console.log(`  ok   ${name}`); }
  else { failures.push(`${name}${detail ? ` — ${detail}` : ''}`); console.log(`  FAIL ${name} ${detail}`); }
};

/** A tiny PNG, built in the page so no fixture file is needed. */
const IMAGE_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAHElEQVQoz2P8z4A'
  + 'HMOFVMKp4VPGo4lHFo4qHmWIAaAgBqQOEZQEAAAAASUVORK5CYII=';

/** The overlay entity as the scene sees it. */
const overlayInfo = page => page.evaluate(() => {
  const now = Cesium.JulianDate.now();
  const entity = window.__cesium.viewer.entities.values
    .find(e => String(e.id).startsWith('__overlay:'));
  if (!entity) return null;
  const material = entity.rectangle && entity.rectangle.material;
  const colour = material && material.color ? material.color.getValue(now) : null;
  return {
    id: String(entity.id),
    kind: entity.properties && entity.properties.kind
      ? entity.properties.kind.getValue(now) : null,
    // instanceof, not constructor.name: a production build minifies class names away.
    isImageMaterial: material instanceof Cesium.ImageMaterialProperty,
    tint: colour ? [colour.red, colour.green, colour.blue, colour.alpha] : null,
    // Non-constant coordinates mean Cesium rebuilds the geometry every frame.
    coordinatesAreDynamic: Boolean(
      entity.rectangle && entity.rectangle.coordinates
      && entity.rectangle.coordinates.isConstant === false,
    ),
  };
});

const run = async () => {
  const { browser, page, consoleErrors } = await launch();

  try {
    // Put the camera on the ground: `add` refuses when the view takes in space, which is correct
    // but would make every check below a false negative.
    await page.evaluate(() => window.__cesium.viewer.camera.setView({
      destination: Cesium.Cartesian3.fromDegrees(8.0, 46.5, 200000),
      orientation: { heading: 0, pitch: Cesium.Math.toRadians(-90), roll: 0 },
    }));
    await page.waitForTimeout(1500);

    const added = await page.evaluate(
      url => Boolean(window.__cesium.overlays.add('Test sheet', url)), IMAGE_DATA_URL,
    );
    check('an image can be placed on the ground', added);

    // A rectangle draped on terrain becomes pickable only once its ground primitive has been
    // built, which takes a frame or two — and SwiftShader draws about one frame a second. Without
    // this wait the click below misses and every check after it fails for the wrong reason.
    await page.waitForTimeout(5000);

    const placed = await overlayInfo(page);
    check('it is drawn with an image material', placed && placed.isImageMaterial);
    check('and is not filed as an ordinary drawing', placed && placed.kind === 'imageOverlay',
      placed && placed.kind);

    // Filing it as a drawing was why a saved workspace came back with a cyan box where the
    // photograph had been.
    const saved = await page.evaluate(
      () => window.__cesium.persistence.serializeUserEntities().length,
    );
    check('so a workspace save does not pick it up as a rectangle', saved === 0, `${saved} features`);

    // ---------------------------------------------------------------- selecting
    await page.evaluate(() => {
      const viewer = window.__cesium.viewer;
      const entity = viewer.entities.values.find(e => String(e.id).startsWith('__overlay:'));
      window.__cesium.selection.select(entity);
    });
    await page.waitForTimeout(400);

    const selected = await overlayInfo(page);
    check('selecting keeps the image rather than painting over it',
      selected && selected.isImageMaterial, selected && String(selected.isImageMaterial));
    check('and shows selection as a tint instead',
      selected && selected.tint && selected.tint[0] > 0.9 && selected.tint[2] < 0.5,
      JSON.stringify(selected && selected.tint));
    check('without changing the opacity the operator set',
      selected && Math.abs(selected.tint[3] - 0.75) < 0.01, JSON.stringify(selected && selected.tint));

    // A real click on the canvas, not `select()` — the defect was in the pick filter, and calling
    // `select` directly walks straight past the line that was wrong.
    await page.evaluate(() => window.__cesium.selection.select(null));
    // Until the picture answers a pick at that spot: a fixed pause was enough on a quiet machine and
    // missed on a loaded one, and the miss then failed everything after it for the wrong reason.
    await page.waitForFunction(() => {
      const scene = window.__cesium.viewer.scene;
      const canvas = scene.canvas;
      const hit = scene.pick(new Cesium.Cartesian2(canvas.clientWidth / 2, canvas.clientHeight / 2));
      return Boolean(hit && hit.id && String(hit.id.id).startsWith('__overlay:'));
    }, null, { timeout: 60000, polling: 1000 }).catch(() => undefined);
    await clickMapFraction(page, 0.5, 0.5);
    await page.waitForTimeout(1500);
    const clickedId = await page.evaluate(() => window.__cesium.selection.selectedEntityId);
    check('clicking the picture on the map selects it',
      typeof clickedId === 'string' && clickedId.startsWith('__overlay:'), String(clickedId));

    // ---------------------------------------------------------------- editing
    await page.evaluate(() => window.__cesium.editSelected());
    await page.waitForTimeout(600);

    const handles = await page.evaluate(
      () => window.__cesium.viewer.entities.values.filter(e => String(e.id).startsWith('__edit__')).length,
    );
    check('editing puts corner handles on the map', handles === 2, `${handles} handles`);

    const editBar = page.locator('text=Editing').first();
    check('and the map says an edit session is open', await editBar.isVisible());

    const editing = await overlayInfo(page);
    check('the geometry stays static until something is actually dragged',
      editing && !editing.coordinatesAreDynamic,
      'a per-frame rebuild was left bound for the whole session');

    const stillImage = await overlayInfo(page);
    check('and the picture is still a picture while being placed',
      stillImage && stillImage.isImageMaterial);

    // Dragging must bind the live geometry — that is what makes the shape follow the pointer —
    // and must let go of it again the moment the button comes up.
    const box = await page.locator('canvas').first().boundingBox();
    const before = await page.evaluate(() => {
      const now = Cesium.JulianDate.now();
      const entity = window.__cesium.viewer.entities.values
        .find(e => String(e.id).startsWith('__overlay:'));
      const r = entity.rectangle.coordinates.getValue(now);
      return [r.west, r.south, r.east, r.north];
    });
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) {
      await page.mouse.move(box.x + box.width * 0.5 + i * 6, box.y + box.height * 0.5 + i * 4);
      await page.waitForTimeout(40);
    }
    const duringDrag = await overlayInfo(page);
    check('the geometry goes live while the pointer is down',
      duringDrag && duringDrag.coordinatesAreDynamic,
      'without this the shape does not follow the drag');
    await page.mouse.up();
    await page.waitForTimeout(600);

    const afterDrag = await page.evaluate(() => {
      const now = Cesium.JulianDate.now();
      const entity = window.__cesium.viewer.entities.values
        .find(e => String(e.id).startsWith('__overlay:'));
      const r = entity.rectangle.coordinates.getValue(now);
      return [r.west, r.south, r.east, r.north];
    });
    check('and is frozen again as soon as it is released',
      !(await overlayInfo(page)).coordinatesAreDynamic);
    check('the drag actually moved the picture',
      afterDrag.some((v, i) => Math.abs(v - before[i]) > 1e-6),
      `${JSON.stringify(before)} -> ${JSON.stringify(afterDrag)}`);

    // ---------------------------------------------------------------- finishing
    await page.getByRole('button', { name: 'Done' }).first().click();
    await page.waitForTimeout(600);

    const after = await page.evaluate(() => ({
      handles: window.__cesium.viewer.entities.values.filter(e => String(e.id).startsWith('__edit__')).length,
      mode: window.__store.getState().toolMode,
      selected: window.__cesium.selection.selectedEntityId,
    }));
    check('Done removes the handles', after.handles === 0, `${after.handles}`);
    check('and returns the map to navigation', after.mode === 'navigate', after.mode);
    check('and clears the selection, so the tint comes off', after.selected === null, String(after.selected));

    const restored = await overlayInfo(page);
    check('the picture is back to its own colours',
      restored && restored.tint && restored.tint[0] > 0.99 && restored.tint[1] > 0.99
      && restored.tint[2] > 0.99 && Math.abs(restored.tint[3] - 0.75) < 0.01,
      JSON.stringify(restored && restored.tint));
    check('and nothing is left bound to a per-frame rebuild',
      restored && !restored.coordinatesAreDynamic);

    // ---------------------------------------------------------------- coming back to it
    const reselect = await page.evaluate(() => {
      const entity = window.__cesium.viewer.entities.values
        .find(e => String(e.id).startsWith('__overlay:'));
      window.__cesium.selection.select(entity);
      return window.__cesium.editSelected();
    });
    check('it can be edited again after finishing', reselect);
    await page.getByRole('button', { name: 'Done' }).first().click();
    await page.waitForTimeout(400);

    // ---------------------------------------------------------------- delete and undo
    await page.evaluate(() => {
      const entity = window.__cesium.viewer.entities.values
        .find(e => String(e.id).startsWith('__overlay:'));
      window.__cesium.selection.select(entity);
      window.__cesium.deleteSelected();
    });
    await page.waitForTimeout(400);
    check('deleting removes it from the panel list too',
      (await page.evaluate(() => window.__cesium.overlays.list().length)) === 0);

    await page.evaluate(() => window.__cesium.undo());
    await page.waitForTimeout(400);
    check('and undo brings back both the picture and its entry',
      (await page.evaluate(() => window.__cesium.overlays.list().length)) === 1,
      'the list used to forget the overlay permanently on delete');

    // Not "no layers at all" — the stub may hold saved map sources from another suite. What
    // matters is that placing and editing a picture created none of them.
    check('no workspace layer was created along the way',
      (await storeState(page)).layers.every(layer => !/overlay|sheet/i.test(`${layer.id} ${layer.name}`)),
      JSON.stringify((await storeState(page)).layers.map(l => l.id)));

    const noise = consoleErrors.filter(text =>
      !/tile|404|Failed to load resource|imagery|ERR_|WebSocket/i.test(text));
    check('no unexpected console errors', noise.length === 0, noise.slice(0, 3).join(' | '));
  } finally {
    await browser.close();
  }

  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) { failures.forEach(f => console.log(`  - ${f}`)); process.exit(1); }
};

run().catch(error => { console.error(error); process.exit(1); });
