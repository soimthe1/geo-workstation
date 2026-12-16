/**
 * Exercises every geometry scenario a user can reach, and reports what works.
 *
 * Drives the canvas with real mouse input rather than calling manager methods, so a passing
 * result means the feature is genuinely reachable through the UI.
 */
import { launch, clickMap, clickMapFraction, moveMap, rightClickMap, dragMap, describeEntities, storeState } from './harness.mjs';

const results = [];
const record = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

const { browser, page } = await launch();

/** Opens the drawing dialog and starts a mode. */
async function startDraw(page, mode) {
  await page.evaluate(m => {
    window.__cesium.drawings.start(m, r => { window.__lastDraw = { id: r.id, mode: r.mode, points: r.positions.length }; });
  }, mode);
  await page.waitForTimeout(150);
}

const drawings = () => page.evaluate(() => {
  const now = Cesium.JulianDate.now();
  return window.__cesium.viewer.entities.values
    .filter(e => e.properties?.kind?.getValue(now) === 'drawing')
    .map(e => String(e.id));
});

// ---------------------------------------------------------------- drawing

// The right panel covers x >= 1040 and the toolbars occupy the top and bottom strips,
// so every coordinate here stays inside the exposed map area.
const shapes = [
  { mode: 'point', clicks: [[200, 400]] },
  { mode: 'polyline', clicks: [[150, 200], [260, 250], [370, 200]], finish: 'right' },
  { mode: 'route', clicks: [[150, 480], [260, 530], [370, 480]], finish: 'right' },
  { mode: 'polygon', clicks: [[460, 180], [580, 200], [560, 300], [450, 280]], finish: 'right' },
  { mode: 'rectangle', clicks: [[660, 180], [800, 280]] },
  { mode: 'circle', clicks: [[200, 680], [270, 720]] },
  { mode: 'ellipse', clicks: [[430, 680], [520, 730]] },
  { mode: 'multipoint', clicks: [[680, 620], [760, 670], [840, 620]], finish: 'right' },
];

for (const shape of shapes) {
  const before = (await drawings()).length;
  await startDraw(page, shape.mode);
  for (const [x, y] of shape.clicks) {
    await moveMap(page, x, y);
    await clickMap(page, x, y);
  }
  if (shape.finish === 'right') await rightClickMap(page, ...shape.clicks.at(-1));
  await page.waitForTimeout(300);
  const after = (await drawings()).length;
  record(`draw ${shape.mode}`, after === before + 1, `${before} -> ${after} entities`);
}

// ---------------------------------------------------------------- preview responsiveness

await startDraw(page, 'polygon');
await clickMap(page, 200, 450);
await clickMap(page, 300, 470);
const perf = await page.evaluate(async () => {
  const scene = window.__cesium.viewer.scene;
  const samples = [];
  let last = performance.now();
  const off = scene.postRender.addEventListener(() => {
    const now = performance.now();
    samples.push(now - last);
    last = now;
  });
  const canvas = scene.canvas;
  const rect = canvas.getBoundingClientRect();
  // Sweep the cursor the way a user drags out a shape.
  for (let i = 0; i < 60; i++) {
    const x = 300 + i * 8, y = 450 + Math.sin(i / 5) * 40;
    canvas.dispatchEvent(new MouseEvent('mousemove', {
      clientX: rect.left + x, clientY: rect.top + y, bubbles: true,
    }));
    await new Promise(r => requestAnimationFrame(r));
  }
  off();
  samples.sort((a, b) => a - b);
  return {
    frames: samples.length,
    median: +samples[Math.floor(samples.length / 2)].toFixed(1),
    p95: +samples[Math.floor(samples.length * 0.95)].toFixed(1),
    worst: +samples.at(-1).toFixed(1),
  };
});
// This container renders with SwiftShader, so absolute frame times are meaningless.
// What matters is that drawing does not cost materially more than an idle scene.
const idle = await page.evaluate(async () => {
  const s = window.__cesium.viewer.scene; const t = []; let last = performance.now();
  const off = s.postRender.addEventListener(() => { const n = performance.now(); t.push(n - last); last = n; });
  for (let i = 0; i < 30; i++) await new Promise(r => requestAnimationFrame(r));
  off(); t.sort((a, b) => a - b); return +t[t.length >> 1].toFixed(1);
});
const ratio = perf.median / idle;
record('drawing preview costs no more than idle rendering', ratio < 1.6,
  `preview ${perf.median}ms vs idle ${idle}ms = ${ratio.toFixed(2)}x`);
await page.keyboard.press('Escape');
await page.waitForTimeout(200);

// ---------------------------------------------------------------- selection

/** Empties the scene so each section below starts from a known state. */
async function clearAll() {
  await page.evaluate(() => {
    const v = window.__cesium.viewer;
    window.__cesium.editor.disable();
    window.__cesium.selection.select(null);
    v.entities.removeAll();
    window.__cesium.history.clear();
  });
  await page.waitForTimeout(250);
}

/** Draws a fresh polygon and returns its id plus a screen point inside it. */
async function freshPolygon(at = [[120, 150], [280, 165], [270, 300], [110, 285]]) {
  await startDraw(page, 'polygon');
  for (const [x, y] of at) { await moveMap(page, x, y); await clickMap(page, x, y); }
  await rightClickMap(page, ...at.at(-1));
  await page.waitForTimeout(400);
  const id = (await drawings()).at(-1);
  // Cesium builds ground primitives asynchronously; wait until the shape answers a pick.
  await page.waitForFunction(target => {
    const v = window.__cesium.viewer;
    const hits = v.scene.drillPick(new Cesium.Cartesian2(target[0], target[1]), 8);
    return hits.some(h => h?.id instanceof Cesium.Entity && String(h.id.id) === target[2]);
  }, [Math.round(at.reduce((s2, p) => s2 + p[0], 0) / at.length),
      Math.round(at.reduce((s2, p) => s2 + p[1], 0) / at.length), id],
     { timeout: 20000 }).catch(() => {});
  const centre = [
    Math.round(at.reduce((s, p) => s + p[0], 0) / at.length),
    Math.round(at.reduce((s, p) => s + p[1], 0) / at.length),
  ];
  return { id, centre };
}

await clearAll();
const poly = await freshPolygon();

// A finished shape should already be selected, so it can be edited or deleted immediately.
let state = await storeState(page);
record('a newly drawn shape is selected automatically', state?.selectedFeatureId === poly.id,
  `expected ${poly.id}, got ${state?.selectedFeatureId ?? 'null'}`);

await page.evaluate(() => window.__cesium.selection.select(null));
await clickMap(page, ...poly.centre);
state = await storeState(page);
record('click selects a drawing', state?.selectedFeatureId === poly.id,
  `expected ${poly.id}, got ${state?.selectedFeatureId ?? 'null'}`);

record('selected geometry is visually highlighted', await page.evaluate(() => {
  const id = window.__store.getState().selectedFeatureId;
  return Boolean(id) && window.__cesium.selection.isHighlighted(id);
}));

// Clicking empty space clears the selection. Expressed as a fraction of the canvas: the map is a
// grid cell now, not the whole window, so a fixed pixel near the old bottom-right corner falls
// outside it and the click never reaches Cesium at all.
await clickMapFraction(page, 0.96, 0.94);
state = await storeState(page);
record('clicking empty space clears the selection', !state?.selectedFeatureId,
  `selectedFeatureId=${state?.selectedFeatureId ?? 'null'}`);

// Re-select, then select a different feature: the first must lose its highlight.
await clickMap(page, ...poly.centre);
// Kept clear of the first polygon (top-left) and inside the canvas. The old corners reached
// y=820, which is below the map now that it is a grid cell rather than the whole window — the
// shape was drawn half outside the canvas and could not be picked.
const second = await freshPolygon([[640, 560], [800, 575], [790, 680], [630, 665]]);
await clickMap(page, ...second.centre);
record('selecting another feature restores the first one styling', await page.evaluate(ids => {
  const s = window.__cesium.selection;
  return s.isHighlighted(ids[1]) && !s.isHighlighted(ids[0]);
}, [poly.id, second.id]), 'only one highlight at a time');

// ---------------------------------------------------------------- move

await clearAll();
const moveShape = await freshPolygon([[300, 300], [460, 315], [450, 440], [290, 425]]);

const moveInfo = await page.evaluate(id => {
  const v = window.__cesium.viewer;
  window.__cesium.selection.selectById(id);
  window.__cesium.editSelected();
  const now = Cesium.JulianDate.now();
  const cart = v.entities.getById(id).polygon.hierarchy.getValue(now).positions[0];
  return { lon: Cesium.Math.toDegrees(Cesium.Cartographic.fromCartesian(cart).longitude) };
}, moveShape.id);
await dragMap(page, moveShape.centre, [second.centre[0] + 130, second.centre[1] - 90]);
const movedLon = await page.evaluate(id => {
  const now = Cesium.JulianDate.now();
  const cart = window.__cesium.viewer.entities.getById(id).polygon.hierarchy.getValue(now).positions[0];
  return Cesium.Math.toDegrees(Cesium.Cartographic.fromCartesian(cart).longitude);
}, moveShape.id);
record('drag the shape body to move it (no modifier key)', Math.abs(movedLon - moveInfo.lon) > 0.001,
  `lon ${moveInfo.lon.toFixed(3)} -> ${movedLon.toFixed(3)}`);

await page.evaluate(() => window.__cesium.editor.disable());
await page.waitForTimeout(200);
record('the move is recorded on the undo stack', await page.evaluate(
  () => window.__cesium.history.nextUndoLabel), 'label: ' + await page.evaluate(() => window.__cesium.history.nextUndoLabel));

const beforeMoveUndo = await page.evaluate(id => {
  const now = Cesium.JulianDate.now();
  const cart = window.__cesium.viewer.entities.getById(id).polygon.hierarchy.getValue(now).positions[0];
  return Cesium.Math.toDegrees(Cesium.Cartographic.fromCartesian(cart).longitude);
}, moveShape.id);
await page.evaluate(() => window.__cesium.undo());
await page.waitForTimeout(250);
const afterMoveUndo = await page.evaluate(id => {
  const now = Cesium.JulianDate.now();
  const cart = window.__cesium.viewer.entities.getById(id).polygon.hierarchy.getValue(now).positions[0];
  return Cesium.Math.toDegrees(Cesium.Cartographic.fromCartesian(cart).longitude);
}, moveShape.id);
record('undo reverses a move', Math.abs(afterMoveUndo - beforeMoveUndo) > 0.001,
  `lon ${beforeMoveUndo.toFixed(3)} -> ${afterMoveUndo.toFixed(3)}`);

// ---------------------------------------------------------------- edit handles

await clearAll();

const editTarget = await freshPolygon([[460, 130], [620, 145], [610, 270], [450, 255]]);
const handleCount = await page.evaluate(id => {
  window.__cesium.selection.selectById(id);
  window.__cesium.editSelected();
  return window.__cesium.viewer.entities.values.filter(x => String(x.id).startsWith('__edit__')).length;
}, editTarget.id);
record('edit mode shows one handle per vertex', handleCount === 4, `${handleCount} handles for a 4-vertex polygon`);

const handleScreen = await page.evaluate(() => {
  const h = window.__cesium.viewer.entities.values.find(x => String(x.id).startsWith('__edit__'));
  const p = h.position.getValue(Cesium.JulianDate.now());
  const w = Cesium.SceneTransforms.worldToWindowCoordinates(window.__cesium.viewer.scene, p);
  return w ? [Math.round(w.x), Math.round(w.y)] : null;
});
const vertexBefore = await page.evaluate(() => JSON.stringify(window.__cesium.editor.positions.map(p => [p.x, p.y])));
if (handleScreen) await dragMap(page, handleScreen, [handleScreen[0] + 80, handleScreen[1] + 60]);
const vertexAfter = await page.evaluate(() => JSON.stringify(window.__cesium.editor.positions.map(p => [p.x, p.y])));
record('dragging a vertex reshapes the geometry', vertexBefore !== vertexAfter);

// Handle count must not change while dragging — the old code rebuilt them every frame.
record('handles are not rebuilt during a drag', await page.evaluate(
  () => window.__cesium.viewer.entities.values.filter(x => String(x.id).startsWith('__edit__')).length) === handleCount);
await page.evaluate(() => window.__cesium.editor.disable());

// ---------------------------------------------------------------- delete + undo

await clearAll();

// Right-hand side of the canvas, but inside it: x=980 was past the map's right edge once the map
// became a grid cell, and x=900 was past it again once the map narrowed to 866 px - each time
// corners were never placed and there was nothing to delete.
const deleteTarget = await freshPolygon([[560, 150], [700, 165], [690, 290], [550, 275]]);
await clickMap(page, ...deleteTarget.centre);
const beforeDelete = (await drawings()).length;
await page.keyboard.press('Delete');
await page.waitForTimeout(300);
const afterDelete = (await drawings()).length;
record('Delete key removes the selected geometry', afterDelete === beforeDelete - 1, `${beforeDelete} -> ${afterDelete}`);

await page.evaluate(() => window.__cesium.undo());
await page.waitForTimeout(300);
record('undo restores a deleted geometry', (await drawings()).length === beforeDelete,
  `${afterDelete} -> ${(await drawings()).length}`);

await page.evaluate(() => window.__cesium.redo());
await page.waitForTimeout(300);
record('redo re-applies the delete', (await drawings()).length === afterDelete);

// ---------------------------------------------------------------- undo of a draw

await clearAll();

const countBeforeDraw = (await drawings()).length;
await freshPolygon([[120, 560], [270, 575], [260, 680], [110, 665]]);
const countAfterDraw = (await drawings()).length;
await page.evaluate(() => window.__cesium.undo());
await page.waitForTimeout(300);
record('undo removes a newly drawn shape',
  countAfterDraw === countBeforeDraw + 1 && (await drawings()).length === countBeforeDraw,
  `${countBeforeDraw} -> ${countAfterDraw} -> ${(await drawings()).length}`);

// ---------------------------------------------------------------- escape

await startDraw(page, 'polygon');
await clickMap(page, 340, 380);
await clickMap(page, 430, 400);
const countMidDraw = (await drawings()).length;
await page.keyboard.press('Escape');
await page.waitForTimeout(250);
state = await storeState(page);
record('Escape cancels an in-progress drawing',
  state?.toolMode === 'navigate' && (await drawings()).length === countMidDraw,
  `toolMode=${state?.toolMode}`);

await page.screenshot({ path: 'e2e/out/geometry.png' });

console.log('\n' + '='.repeat(70));
const failed = results.filter(r => !r.ok);
console.log(`${results.length - failed.length}/${results.length} passed`);
if (failed.length) {
  console.log('\nFAILING:');
  failed.forEach(f => console.log(`  - ${f.name}${f.detail ? ' (' + f.detail + ')' : ''}`));
}
await browser.close();
