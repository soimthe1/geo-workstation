/** Confirms the scene renders under software WebGL and that map picking works at all. */
import { launch, clickMap, describeEntities } from './harness.mjs';

const { browser, page, consoleErrors } = await launch();

const info = await page.evaluate(() => {
  const scene = window.__cesium.viewer.scene;
  const gl = scene.context._gl;
  return {
    renderer: gl.getParameter(gl.RENDERER),
    pickPositionSupported: scene.pickPositionSupported,
    globeReady: Boolean(scene.globe),
    canvas: [scene.canvas.clientWidth, scene.canvas.clientHeight],
  };
});
console.log('WebGL renderer      :', info.renderer);
console.log('pickPosition support:', info.pickPositionSupported);
console.log('canvas              :', info.canvas.join(' x '));

// Does a click on the globe resolve to a world position? Everything else depends on this.
const picked = await page.evaluate(() => {
  const viewer = window.__cesium.viewer;
  const screen = new Cesium.Cartesian2(700, 450);
  const ray = viewer.camera.getPickRay(screen);
  const pos = ray ? viewer.scene.globe.pick(ray, viewer.scene) : undefined;
  if (!pos) return null;
  const c = Cesium.Cartographic.fromCartesian(pos);
  return [Cesium.Math.toDegrees(c.longitude).toFixed(3), Cesium.Math.toDegrees(c.latitude).toFixed(3)];
});
console.log('globe pick at 700,450:', picked ?? 'NULL — nothing under cursor');

await page.screenshot({ path: 'e2e/out/smoke.png' });
console.log('entities before      :', (await describeEntities(page)).length);
console.log('console errors       :', consoleErrors.length);
consoleErrors.slice(0, 5).forEach(e => console.log('   ', e.slice(0, 160)));

await browser.close();
