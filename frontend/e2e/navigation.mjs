/**
 * The compass, the tilt/zoom stack, and putting the search box away.
 *
 * All layout and camera behaviour, none of which a unit test can see. The compass in particular
 * only earns its place if it is *correct* — a dial that points the wrong way is worse than no dial,
 * because somebody will read a bearing off it.
 *
 *   node e2e/navigation.mjs
 */
import { launch } from './harness.mjs';

let passed = 0;
const failures = [];
const check = (name, ok, detail = '') => {
  if (ok) { passed += 1; console.log(`  ok   ${name}`); }
  else { failures.push(`${name}${detail ? ` — ${detail}` : ''}`); console.log(`  FAIL ${name} ${detail}`); }
};

const heading = page => page.evaluate(
  () => (Cesium.Math.toDegrees(window.__cesium.viewer.camera.heading) + 360) % 360,
);
const pitch = page => page.evaluate(() => Cesium.Math.toDegrees(window.__cesium.viewer.camera.pitch));
/**
 * The ground point in the MIDDLE OF THE SCREEN, which is the thing that must not move.
 *
 * The camera's own position is expected to swing a long way when the view orbits — asserting on
 * that was asserting the opposite of the requirement.
 */
const screenCentreGround = page => page.evaluate(() => {
  const viewer = window.__cesium.viewer;
  const canvas = viewer.scene.canvas;
  const point = viewer.camera.pickEllipsoid(
    new Cesium.Cartesian2(canvas.clientWidth / 2, canvas.clientHeight / 2),
    viewer.scene.globe.ellipsoid,
  );
  if (!point) return null;
  const c = Cesium.Cartographic.fromCartesian(point);
  return [Cesium.Math.toDegrees(c.longitude), Cesium.Math.toDegrees(c.latitude)];
});

const run = async () => {
  const { browser, page, consoleErrors } = await launch();

  try {
    // ---------------------------------------------------------------- the compass
    const dial = page.getByRole('button', { name: /^Compass/ });
    check('the compass is in the trailing corner', await dial.count() === 1);

    const box = await dial.boundingBox();
    const canvas = await page.locator('canvas').first().boundingBox();
    check('it is on the trailing side of the map', box.x > canvas.x + canvas.width / 2,
      `${Math.round(box.x)} vs canvas ${Math.round(canvas.x + canvas.width / 2)}`);

    // Turn the map away from north, then check the dial reports it and can put it back.
    await page.evaluate(() => window.__cesium.camera.setOrientation(70, -40));
    // The dial follows the rendered scene, and SwiftShader draws about one frame a second, so this
    // waits for frames rather than for the camera. Never assert wall-clock timing here.
    await page.waitForTimeout(3000);
    // Exact, not approximate. `lookAt` measures heading at the target and `camera.heading` at the
    // camera; before that was corrected, asking for 70 settled at 67 — a compass that is reliably
    // three degrees out is worse than none, because somebody will trust it.
    check('the map ends up on exactly the heading it was given',
      / 70°/.test(await dial.getAttribute('title')), await dial.getAttribute('title'));

    const before = await screenCentreGround(page);
    await dial.click();
    await page.waitForTimeout(1200);
    const after = await heading(page);
    check('pressing the dial faces the map north', after < 1 || after > 359, `${after}`);

    // The whole reason orientation goes through `orbitCentre` — a spin in place would drag the
    // ground under the middle of the screen sideways by kilometres at this tilt.
    const moved = await screenCentreGround(page);
    check('and turns about the middle of the screen, not the camera',
      before && moved && Math.abs(moved[0] - before[0]) < 0.5 && Math.abs(moved[1] - before[1]) < 0.5,
      `${before} -> ${moved}`);

    // ---------------------------------------------------------------- tilt and zoom
    const tiltStart = await pitch(page);
    const nav = page.getByRole('group', { name: 'Map navigation' });
    await nav.getByRole('button', { name: 'Tilt towards the horizon' }).click();
    await page.waitForTimeout(900);
    const tilted = await pitch(page);
    check('tilt raises the camera towards the horizon', tilted > tiltStart + 5,
      `${tiltStart.toFixed(1)} -> ${tilted.toFixed(1)}`);

    await nav.getByRole('button', { name: 'Look straight down' }).click();
    await page.waitForTimeout(900);
    check('and the other button puts it back down', (await pitch(page)) < tilted - 5);

    const height = () => page.evaluate(() => window.__cesium.viewer.camera.positionCartographic.height);
    const heightBefore = await height();
    await nav.getByRole('button', { name: 'Zoom in' }).click();
    await page.waitForTimeout(700);
    check('zoom in gets closer', (await height()) < heightBefore);

    // Pitch must never cross straight down, or the view flips upside down.
    for (let i = 0; i < 10; i++) await nav.getByRole('button', { name: 'Look straight down' }).click();
    await page.waitForTimeout(1200);
    check('tilting down stops at straight down rather than flipping over',
      (await pitch(page)) >= -90.5, `${(await pitch(page)).toFixed(1)}`);

    // ---------------------------------------------------------------- putting search away
    const field = page.getByRole('combobox', { name: 'Search' });
    check('the search box starts open on a wide window', await field.isVisible());
    // Clicking the map must NOT put it away on a wide window — it is map furniture there, and the
    // first version collapsed on every outside click, which made it vanish constantly.
    await page.mouse.click(canvas.x + canvas.width / 2, canvas.y + canvas.height * 0.7);
    await page.waitForTimeout(500);
    check('and clicking the map does not put it away', await field.isVisible());

    await page.getByRole('button', { name: 'Close the search box' }).click();
    await page.waitForTimeout(400);
    check('the leading glass puts it away on a wide window too',
      await field.count() === 0 || !(await field.isVisible()));
    check('and leaves a magnifier behind',
      await page.getByRole('button', { name: 'Search', exact: true }).isVisible());

    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await page.waitForTimeout(400);
    check('pressing the magnifier brings it back',
      await page.getByRole('combobox', { name: 'Search' }).isVisible());
    check('and focuses it, so you can just type',
      await page.evaluate(() => document.activeElement?.getAttribute('role') === 'combobox'));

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
