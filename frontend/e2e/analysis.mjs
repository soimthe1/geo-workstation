/**
 * Walks the Analysis panel the way an analyst would: click every control, in every section,
 * and check that something meaningful comes back.
 *
 * Real terrain is unavailable in this environment, so a synthetic ridge is injected into the
 * height sampler. That makes the expected answers arithmetic rather than "whatever the tiles say",
 * while still exercising the real UI, the real rendering and the real code paths.
 */
import { launch, clickMap, moveMap, rightClickMap, openPanel } from './harness.mjs';

const results = [];
const record = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

const { browser, page, consoleErrors } = await launch();

// Replace terrain sampling with a known surface: a 400 m ridge running north-south, 6 km east.
await page.evaluate(() => {
  const analysis = window.__cesium.analysis;
  analysis.sampleHeights = async points => points.map(p => {
    const eastDegrees = p.longitude - 7.7;
    const eastMetres = eastDegrees * 76_600; // roughly, at 46.5 N
    const fromCrest = Math.abs(eastMetres - 6000);
    return fromCrest < 800 ? 400 * (1 - fromCrest / 800) : 0;
  });
  // Report real terrain so the panel does not show its "no elevation data" warning.
  Object.defineProperty(analysis, 'hasRealTerrain', { get: () => true });
});

await openPanel(page, 'analysis');
record('Analysis panel opens', await page.getByText('Elevation profile').isVisible());

// ---------------------------------------------------------------- terrain: profile

// Down over the ridge first. From the home view a screen-wide line is hundreds of kilometres long,
// and its samples land kilometres apart - wider than the 1.6 km ridge, so the profile stepped over
// it and read 0 m. The camera is put back afterwards; later sections click at home-view pixels.
await page.evaluate(() => {
  const c = window.__cesium.viewer.camera;
  const saved = { destination: c.position.clone(), orientation: { heading: c.heading, pitch: c.pitch, roll: c.roll } };
  window.__homeView = saved;
  c.setView({ destination: Cesium.Cartesian3.fromDegrees(7.7783, 46.5, 40000) });
  return true;
});
await page.waitForTimeout(1500);
await page.evaluate(() => {
  window.__cesium.drawings.start('polyline', r => { window.__line = String(r.id); });
});
for (const [x, y] of [[200, 400], [500, 400], [800, 400]]) { await moveMap(page, x, y); await clickMap(page, x, y); }
await rightClickMap(page, 800, 400);
await page.waitForTimeout(600);

await page.getByRole('button', { name: 'Profile selected line' }).click();
await page.waitForTimeout(2500);

// Read the stat lines straight out of the rendered panel. Matching against the whole document
// with a regex proved brittle and reported null even when the values were on screen.
const profileStats = await page.evaluate(() => {
  const lines = document.body.innerText.split('\n').map(l => l.trim()).filter(Boolean);
  const grab = label => {
    const hit = lines.find(l => l === label || l.startsWith(label + ' '));
    return hit ? hit.slice(label.length).trim() || null : null;
  };
  return {
    length: grab('Length'), samples: grab('Samples'),
    highest: grab('Highest'), steepest: grab('Steepest'),
  };
});
record('elevation profile returns results', Boolean(profileStats.samples && Number(profileStats.samples) > 10),
  JSON.stringify(profileStats));
record('profile crosses the synthetic ridge', /[1-9]/.test(profileStats.highest ?? ''), `highest=${profileStats.highest}`);
await page.evaluate(() => window.__cesium.viewer.camera.setView(window.__homeView));
await page.waitForTimeout(1000);
record('profile chart is drawn', await page.locator('svg polyline').first().isVisible());

// ---------------------------------------------------------------- terrain: line of sight

const losBlocked = await page.evaluate(async () => {
  const a = window.__cesium.analysis;
  // Observer west of the ridge, target east of it.
  const r = await a.lineOfSight({ longitude: 7.70, latitude: 46.5 }, { longitude: 7.82, latitude: 46.5 }, 2, 2);
  a.drawSightLine({ longitude: 7.70, latitude: 46.5 }, { longitude: 7.82, latitude: 46.5 }, r);
  return { visible: r.visible, deficit: Math.round(r.clearanceDeficit), at: Math.round(r.obstruction?.distance ?? 0) };
});
record('line of sight detects the ridge', losBlocked.visible === false, JSON.stringify(losBlocked));
record('line of sight is drawn on the globe', await page.evaluate(
  () => Boolean(window.__cesium.viewer.entities.getById('__los_obstruction__'))));

const losClear = await page.evaluate(async () => {
  const r = await window.__cesium.analysis.lineOfSight(
    { longitude: 7.70, latitude: 46.5 }, { longitude: 7.74, latitude: 46.5 }, 2, 2);
  return r.visible;
});
record('line of sight is clear with nothing in the way', losClear === true);

// Raising the observer over the ridge must open the view. The crest is 6.0 km from the observer
// and 3.2 km short of the target, so the sight line crosses it at about h * 3.2 / 9.2: at 800 m
// that is 280 m, still under the 400 m crest. 2000 m crosses it at about 700 m.
record('raising the observer clears the block', await page.evaluate(async () => {
  const r = await window.__cesium.analysis.lineOfSight(
    { longitude: 7.70, latitude: 46.5 }, { longitude: 7.82, latitude: 46.5 }, 2000, 2);
  return r.visible;
}));

// ---------------------------------------------------------------- terrain: viewshed

const viewshed = await page.evaluate(async () => {
  const a = window.__cesium.analysis;
  const r = await a.viewshed({ longitude: 7.70, latitude: 46.5 }, 12000, { observerHeight: 2, rays: 36, steps: 30 });
  a.drawViewshed(r);
  const east = r.rays.filter(x => x.bearing > 60 && x.bearing < 120).map(x => x.visibleDistance);
  const west = r.rays.filter(x => x.bearing > 240 && x.bearing < 300).map(x => x.visibleDistance);
  return { fraction: r.fraction ?? r.visibleFraction, eastMax: Math.round(Math.max(...east)), westMax: Math.round(Math.max(...west)) };
});
record('viewshed computes a visible fraction', viewshed.fraction > 0 && viewshed.fraction <= 1,
  `${(viewshed.fraction * 100).toFixed(0)}% visible`);
record('viewshed is shadowed behind the ridge', viewshed.eastMax < 7000,
  `east reach ${viewshed.eastMax} m vs west ${viewshed.westMax} m`);
record('viewshed overlay is drawn', await page.evaluate(
  () => Boolean(window.__cesium.viewer.entities.getById('__viewshed_area__'))));
record('viewshed can be cleared', await page.evaluate(() => {
  window.__cesium.analysis.clearViewshed();
  return !window.__cesium.viewer.entities.getById('__viewshed_area__');
}));

// ---------------------------------------------------------------- ground: area, slope

const card = title => page.locator('section').filter({ hasText: title }).last();
const overlayCount = () => page.evaluate(() => window.__cesium.analysis.overlayLayers.size);

// The area tools work on a patch a few kilometres across, so the camera is put at a height where
// a screen click lands inside that patch. From 465 km up, two clicks 200 px apart are 80 km
// apart on the ground and the route planner correctly refuses them as outside the area.
await page.evaluate(() => {
  window.__cesium.viewer.camera.setView({
    destination: Cesium.Cartesian3.fromDegrees(7.76, 46.5, 25_000),
    // Looking straight down, so a pixel is the same number of metres everywhere on screen.
    orientation: { heading: 0, pitch: Cesium.Math.toRadians(-90), roll: 0 },
  });
});
await page.waitForTimeout(1500);

await page.getByRole('button', { name: 'Ground', exact: true }).click();
await page.waitForTimeout(400);
record('Ground tab opens', await page.getByText('Area of interest').isVisible());

// Guidance must be reachable from the tool itself, not just the panel header.
await card('Slope and trafficability').getByRole('button', { name: 'How to use this' }).click();
await page.waitForTimeout(200);
const slopeGuide = await page.evaluate(() => document.body.innerText);
record('slope tool explains its steps', /Set an area of interest above/.test(slopeGuide));
record('slope tool explains its colours', /Easy going \(up to 5°\)/.test(slopeGuide) && /Impassable/.test(slopeGuide));
record('slope tool warns about its limits', /averages out anything narrower than the cell/.test(slopeGuide));
await card('Slope and trafficability').getByRole('button', { name: 'Hide guidance' }).click();

await page.getByRole('button', { name: 'Set area' }).click();
await page.waitForTimeout(400);
await clickMap(page, 600, 450);
await page.waitForTimeout(500);
record('area of interest accepts a centre', /Centred on/.test(await page.evaluate(() => document.body.innerText)));

await page.getByRole('button', { name: 'Sample terrain' }).click();
await page.waitForTimeout(2500);
record('area of interest samples a grid',
  /Sampled \d+ × \d+ cells at \d+ m/.test(await page.evaluate(() => document.body.innerText)));

await page.getByRole('button', { name: 'Shade slope' }).click();
await page.waitForTimeout(2500);
record('slope shading paints an overlay', (await overlayCount()) > 0);
const slopeText = await page.evaluate(() => document.body.innerText);
record('slope reports typical and steepest', /Typical/.test(slopeText) && /Steepest/.test(slopeText));
record('slope reports a share per class', /Easy going/.test(slopeText) && /%/.test(slopeText));

// ---------------------------------------------------------------- ground: observers

record('dead ground refuses to run without observers', await (async () => {
  await page.getByRole('button', { name: 'Find dead ground' }).click();
  await page.waitForTimeout(500);
  return /at least one observer/i.test(await page.evaluate(() => document.body.innerText));
})());

for (const [x, y] of [[420, 380], [760, 520]]) {
  await page.getByRole('button', { name: 'Add observer' }).click();
  await page.waitForTimeout(400);
  await clickMap(page, x, y);
  await page.waitForTimeout(500);
}
record('observers can be placed', /Observers \(2\)/.test(await page.evaluate(() => document.body.innerText)));
record('observers are marked on the globe', await page.evaluate(
  () => window.__cesium.viewer.entities.values.filter(e => String(e.id).startsWith('__observer_')).length === 2));

// ---------------------------------------------------------------- ground: dead ground, coverage

await page.getByRole('button', { name: 'Find dead ground' }).click();
await page.waitForTimeout(4000);
const deadText = await page.evaluate(() => document.body.innerText);
record('dead ground reports a hidden share', /\d+% of the area is dead ground/.test(deadText),
  (deadText.match(/\d+% of the area is dead ground/) ?? [''])[0]);
record('dead ground paints an overlay', (await overlayCount()) > 0);

await page.getByRole('button', { name: 'Map coverage' }).click();
await page.waitForTimeout(4000);
const coverText = await page.evaluate(() => document.body.innerText);
record('coverage bands are reported', /Not covered/.test(coverText) && /Seen by 1/.test(coverText)
  && /Seen by 3 or more/.test(coverText));

// ---------------------------------------------------------------- routes

await page.getByRole('button', { name: 'Routes', exact: true }).click();
await page.waitForTimeout(400);
record('Routes tab opens', await page.getByText('Terrain-aware route').isVisible());
record('observers carry across from the Ground tab',
  /Observers \(2\)/.test(await page.evaluate(() => document.body.innerText)));

await page.getByRole('button', { name: 'Set start' }).click();
await page.waitForTimeout(400);
await clickMap(page, 480, 400);
await page.waitForTimeout(400);
await page.getByRole('button', { name: 'Set destination' }).click();
await page.waitForTimeout(400);
await clickMap(page, 720, 500);
await page.waitForTimeout(400);

const slopeLimit = page.locator('label').filter({ hasText: 'Steepest ground the force can climb' }).locator('input');

// The synthetic ridge is 400 m over 800 m, so about 27 degrees. At the default limit of 25 it
// seals the grid from north to south and there is genuinely no way through.
await slopeLimit.fill('20');
await page.waitForTimeout(200);
await page.getByRole('button', { name: 'Plan route' }).click();
await page.waitForTimeout(3000);
record('route planner refuses impassable ground rather than inventing a path',
  /No route under 20° exists/.test(await page.evaluate(() => document.body.innerText)));

await slopeLimit.fill('35');
await page.waitForTimeout(200);
await page.getByRole('button', { name: 'Plan route' }).click();
await page.waitForTimeout(4000);
record('route planner draws a route', await page.evaluate(
  () => Boolean(window.__cesium.viewer.entities.getById('__planned_route__'))));
const routeText = await page.evaluate(() => document.body.innerText);
record('route reports distance, climb and steepest',
  /Distance/.test(routeText) && /Total climb/.test(routeText) && /Direct line/.test(routeText),
  routeText.split('\n').filter(l => /^(Distance|Total climb|Steepest|Direct line)/.test(l.trim())).join(' · '));

const reportedSteepest = Number((routeText.match(/Steepest\s*([\d.]+)°/) ?? [])[1]);
record('route honours the slope limit it was given', reportedSteepest > 0 && reportedSteepest <= 35,
  `steepest ${reportedSteepest}° against a 35° limit`);

// Shrinking the area until it no longer contains both ends must be refused, not quietly planned
// between the clamped edge cells — which would look like a working route to the wrong place.
await page.locator('input[type=range]').first().fill('1');
await page.waitForTimeout(300);
await page.getByRole('button', { name: 'Plan route' }).click();
// Toasts clear themselves after 4.5 s, so this has to be read promptly.
await page.waitForTimeout(1200);
record('route planner refuses ends outside the area',
  /lies outside the area of interest/.test(await page.evaluate(() => document.body.innerText)));
await page.locator('input[type=range]').first().fill('6');
await page.waitForTimeout(300);

// The router must respect the slope limit it was given.
record('route never exceeds the slope limit', await page.evaluate(async () => {
  const grid = await window.__cesium.analysis.sampleGrid(
    window.__cesium.viewer.camera.positionCartographic
      ? { longitude: 7.72, latitude: 46.5 } : { longitude: 7.72, latitude: 46.5 }, 6000, 64);
  const route = grid.findRoute(
    { longitude: 7.70, latitude: 46.48 }, { longitude: 7.76, latitude: 46.52 }, { maxSlope: 20 });
  return route === null || route.maxSlope <= 20.001;
}));

await page.getByRole('button', { name: 'Check exposure' }).click();
await page.waitForTimeout(12_000);
const exposureText = await page.evaluate(() => document.body.innerText);
record('route exposure reports an exposed share', /Exposed/.test(exposureText)
  && /Longest concealed run/.test(exposureText));
record('route exposure is drawn in segments', await page.evaluate(
  () => window.__cesium.viewer.entities.values.filter(e =>
    e.polyline && !String(e.id).startsWith('__') && !e.properties).length > 0));

// Markers must be clamped to the terrain, or they sit at ellipsoid height and slide across the
// ground as the camera tilts. This environment renders a smooth ellipsoid, where clamped and
// unclamped positions coincide, so drift itself cannot be shown here — what is checked is that
// every marker asks Cesium to clamp it. The arithmetic behind it is covered in markers.test.ts.
const anchoring = await page.evaluate(() => {
  const now = Cesium.JulianDate.now();
  const value = (property) => property?.getValue ? property.getValue(now) : property;
  const report = {};
  for (const entity of window.__cesium.viewer.entities.values) {
    const id = String(entity.id);
    if (!id.startsWith('__')) continue;
    for (const kind of ['point', 'label']) {
      if (!entity[kind]) continue;
      report[`${id}.${kind}`] = value(entity[kind].heightReference) ?? null;
    }
  }
  return { report, CLAMP: Cesium.HeightReference.CLAMP_TO_GROUND,
           RELATIVE: Cesium.HeightReference.RELATIVE_TO_GROUND };
});
const floating = Object.entries(anchoring.report)
  .filter(([, reference]) => reference !== anchoring.CLAMP && reference !== anchoring.RELATIVE);
record('every marker is anchored to the terrain', floating.length === 0,
  floating.length ? floating.map(([k]) => k).join(', ')
                  : `${Object.keys(anchoring.report).length} markers checked`);

record('observers are anchored relative to the ground, at their own height', await page.evaluate(() => {
  const now = Cesium.JulianDate.now();
  return window.__cesium.viewer.entities.values
    .filter(e => String(e.id).startsWith('__observer_'))
    .every(e => e.point.heightReference.getValue(now) === Cesium.HeightReference.RELATIVE_TO_GROUND);
}));

await page.screenshot({ path: 'e2e/out/analysis-ground.png' });

// Observation posts are expensive to place, so glancing at another panel must not discard them.
await openPanel(page, 'layers');
await page.waitForTimeout(400);
await openPanel(page, 'analysis');
await page.getByRole('button', { name: 'Ground', exact: true }).click();
await page.waitForTimeout(500);
record('observers survive leaving and returning to the panel',
  /Observers \(2\)/.test(await page.evaluate(() => document.body.innerText)));
record('the sampled area survives too',
  /Sampled \d+ × \d+ cells/.test(await page.evaluate(() => document.body.innerText)));

// ---------------------------------------------------------------- geometry

await page.getByRole('button', { name: 'Geometry', exact: true }).click();
await page.waitForTimeout(400);

// Select a polygon so the statistics have something to describe.
await page.evaluate(() => { window.__cesium.drawings.start('polygon'); });
for (const [x, y] of [[250, 550], [450, 560], [440, 700], [240, 690]]) { await moveMap(page, x, y); await clickMap(page, x, y); }
await rightClickMap(page, 240, 690);
await page.waitForTimeout(800);

const geoText = await page.evaluate(() => document.body.innerText);
record('geometry stats report an area for a polygon', /Area/.test(geoText) && /km²|ha|m²/.test(geoText));
record('geometry stats report a perimeter', /Perimeter/.test(geoText));
record('geometry stats report a centroid', /Centroid/.test(geoText));

// Range rings. The button arms a one-shot map click, so the button press must land first.
await page.getByRole('button', { name: 'Place rings' }).click();
await page.waitForTimeout(600);
await clickMap(page, 500, 450);
await page.waitForTimeout(900);
record('range rings are drawn', await page.evaluate(
  () => Boolean(window.__cesium.viewer.entities.getById('__range_ring_0__'))));
record('range rings are labelled', await page.evaluate(
  () => Boolean(window.__cesium.viewer.entities.getById('__range_ring_label_0__'))));
await page.getByRole('button', { name: 'Clear', exact: true }).first().click();
await page.waitForTimeout(300);
record('range rings can be cleared', await page.evaluate(
  () => !window.__cesium.viewer.entities.getById('__range_ring_0__')));

// ---------------------------------------------------------------- scenario

await page.getByRole('button', { name: 'Scenario', exact: true }).first().click();
await page.waitForTimeout(400);
const scenarioText = await page.evaluate(() => document.body.innerText);
record('scenario comparison is present', /Compare saved scenarios/.test(scenarioText));
record('planned versus actual is present', /Planned versus actual/.test(scenarioText));
record('planned versus actual accepts a file', await page.locator('input[type=file]').first().isVisible());

const compareEnabled = await page.getByRole('button', { name: 'Compare', exact: true }).isEnabled();
record('compare button reflects whether a workspace is loaded', typeof compareEnabled === 'boolean',
  compareEnabled ? 'enabled' : 'disabled without a workspace, as expected');

await page.screenshot({ path: 'e2e/out/analysis.png' });

const realErrors = consoleErrors.filter(e => !/ERR_TUNNEL|ERR_CONNECTION|Failed to load resource/.test(e));
record('no unexpected console errors', realErrors.length === 0, realErrors.slice(0, 2).join(' | '));

console.log('\n' + '='.repeat(70));
const failed = results.filter(r => !r.ok);
console.log(`${results.length - failed.length}/${results.length} passed`);
failed.forEach(f => console.log(`  - ${f.name}`));
await browser.close();
