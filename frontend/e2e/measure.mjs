/** Verifies that measuring actually reports a value, on the map and to the caller. */
import { launch, clickMap, moveMap, rightClickMap } from './harness.mjs';

const { browser, page } = await launch();
const results = [];
const record = (n, ok, d='') => { results.push(ok); console.log(`${ok?'PASS':'FAIL'}  ${n}${d?'  — '+d:''}`); };

const distancePromise = page.evaluate(() => window.__cesium.measurement.measure('distance'));
await page.waitForTimeout(500);
for (const [x,y] of [[200,300],[400,350],[600,300]]) { await moveMap(page,x,y); await clickMap(page,x,y); }

const live = await page.evaluate(() => {
  const e = window.__cesium.viewer.entities.getById('__measure_live__');
  return e ? e.label.text.getValue(Cesium.JulianDate.now()) : null;
});
record('live readout appears while measuring', Boolean(live && /km|\bm\b/.test(live)), `text="${live}"`);

await rightClickMap(page, 600, 300);
const distance = await distancePromise;
record('distance measurement returns a value', Boolean(distance?.text),
  JSON.stringify(distance && { text: distance.text, detail: distance.detail }));

const labelOnMap = await page.evaluate(id => {
  const e = id ? window.__cesium.viewer.entities.getById(id) : null;
  return e?.label ? e.label.text.getValue(Cesium.JulianDate.now()) : null;
}, distance?.id ?? null);
record('result is pinned to the map as a label', Boolean(labelOnMap), `label="${labelOnMap}"`);

record('live readout is cleaned up', await page.evaluate(
  () => !window.__cesium.viewer.entities.getById('__measure_live__')));

const areaPromise = page.evaluate(() => window.__cesium.measurement.measure('area'));
await page.waitForTimeout(500);
for (const [x,y] of [[200,600],[400,610],[390,760],[190,750]]) { await moveMap(page,x,y); await clickMap(page,x,y); }
await rightClickMap(page, 190, 750);
const area = await areaPromise;
record('area measurement returns a value', Boolean(area?.text && /m²|ha|km²/.test(area.text)),
  JSON.stringify(area && { text: area.text, detail: area.detail }));

const bearingPromise = page.evaluate(() => window.__cesium.measurement.measure('bearing'));
await page.waitForTimeout(500);
for (const [x,y] of [[700,600],[700,400]]) { await moveMap(page,x,y); await clickMap(page,x,y); }
await rightClickMap(page, 700, 400);
const bearing = await bearingPromise;
record('bearing measurement returns degrees', Boolean(bearing?.text?.includes('°')),
  JSON.stringify(bearing && { text: bearing.text }));

console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
await browser.close();
