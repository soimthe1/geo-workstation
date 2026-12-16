/**
 * Regenerates the README screenshots from a running quick start, so they always show the public
 * brand, the demo data and nothing from anybody's own installation.
 *
 *   docker compose -f docker-compose.quickstart.yaml up -d --build
 *   cd frontend && APP_URL=http://localhost:8080 node e2e/screenshots.mjs
 *
 * Writes docs/images/*.png and the 1280x640 docs/images/social-preview.png.
 */
import { readFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { launch, APP_URL } from './harness.mjs';

const OUT = path.resolve('..', 'docs', 'images');
mkdirSync(OUT, { recursive: true });
const example = JSON.parse(readFileSync(path.resolve('..', 'examples', 'alpine-rescue.json'), 'utf8'));

const { browser, page } = await launch();
// SwiftShader draws about a frame a second; tiles need several frames to arrive and settle.
const settle = (ms = 12000) => page.waitForTimeout(ms);
const shot = async name => { await page.screenshot({ path: path.join(OUT, `${name}.png`) }); console.log('wrote', name); };
const view = (lon, lat, height, heading, pitch) => page.evaluate(([lon, lat, height, heading, pitch]) => {
  const C = window.Cesium;
  window.__cesium.viewer.camera.setView({
    destination: C.Cartesian3.fromDegrees(lon, lat, height),
    orientation: { heading: C.Math.toRadians(heading), pitch: C.Math.toRadians(pitch), roll: 0 },
  });
}, [lon, lat, height, heading, pitch]);
const ui = fn => page.evaluate(fn);

// 1. The demo workspace over Zurich, layers panel open.
await ui(async () => {
  const list = await (await fetch('/api/workspaces')).json();
  const demo = await (await fetch(`/api/workspaces/${list[0].id}`)).json();
  window.__store.getState().loadWorkspace(demo);
  window.__store.getState().setActivePanel('layers');
});
await view(8.53, 47.28, 22000, 10, -38);
await settle();
await shot('hero');

// 2. The example scenario, compiled by the server and playing over the Matterhorn.
await page.evaluate(async scenario => {
  const result = await (await fetch('/api/scenarios/validate', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(scenario),
  })).json();
  window.__store.getState().setScenario(result.scenario, result.czml);
  await window.__cesium.scenario.load(result.czml);
  window.__store.getState().setActivePanel('scenario');
  window.__store.getState().setTimelineVisible(true);
  const clock = window.__cesium.viewer.clock;
  clock.currentTime = window.Cesium.JulianDate.addMinutes(clock.startTime, 25, new window.Cesium.JulianDate());
}, example);
await view(7.70, 45.93, 9000, 20, -32);
await settle();
await shot('scenario');

// 3. Terrain analysis tools.
await ui(() => window.__store.getState().setActivePanel('analysis'));
await settle(4000);
await shot('analysis');

// 4. Tactical symbology.
await ui(() => window.__store.getState().setActivePanel('symbology'));
await settle(4000);
await shot('symbology');

// 5. MGRS grid and the coordinate tools.
await ui(() => { window.__store.getState().setGraticule('mgrs'); window.__store.getState().openDialog('coordinates'); });
await view(7.45, 46.95, 30000, 0, -90);
await settle();
await shot('coordinates');
await ui(() => { window.__store.getState().closeDialog('coordinates'); window.__store.getState().setGraticule('off'); });

// 6. Settings > Connections.
await ui(() => window.__store.getState().openDialog('settings'));
await settle(3000);
await shot('connections');
await ui(() => window.__store.getState().closeDialog('settings'));

// Social preview: logo, name and tagline beside the hero picture.
const b64 = file => readFileSync(file).toString('base64');
const brand = JSON.parse(readFileSync(path.resolve('..', 'branding', 'brand.example', 'brand.json'), 'utf8'));
await page.setViewportSize({ width: 1280, height: 640 });
await page.setContent(`<!doctype html><html><body style="margin:0;width:1280px;height:640px;display:flex;
  background:linear-gradient(135deg,#14304A,#0A1322 60%);font-family:Segoe UI,Arial,sans-serif;color:#EAF3F8;overflow:hidden">
  <div style="width:520px;padding:64px 48px;display:flex;flex-direction:column;justify-content:center;gap:18px">
    <img src="data:image/png;base64,${b64(path.resolve('..', 'branding', 'brand.example', 'logo.png'))}" style="width:96px;height:96px">
    <div style="font-size:54px;font-weight:700;line-height:1.05">${brand.name}</div>
    <div style="font-size:26px;color:#36D6B8">${brand.tagline}</div>
    <div style="font-size:19px;color:#93A4B8;margin-top:12px">Open-source, self-hosted 3D mission planning on CesiumJS.<br>Runs fully offline.</div>
  </div>
  <img src="data:image/png;base64,${b64(path.join(OUT, 'scenario.png'))}" style="flex:1;object-fit:cover;object-position:60% 50%">
</body></html>`);
await page.waitForTimeout(500);
await page.screenshot({ path: path.join(OUT, 'social-preview.png') });
console.log('wrote social-preview', 'from', APP_URL);
await browser.close();
