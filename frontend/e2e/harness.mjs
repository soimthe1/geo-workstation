/**
 * Browser harness for exercising the map against a real CesiumJS scene.
 *
 * Cesium needs WebGL, so headless Chromium is launched with SwiftShader software rendering.
 * Everything here talks to the app the way a user does — screen coordinates on the canvas —
 * rather than reaching into internals, so the results reflect what actually happens on screen.
 */
import { createRequire } from 'node:module';

// Playwright is installed globally in this container and is CommonJS, so it is required
// rather than imported. It is a test-only dependency and is not part of the application.
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

export const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5173';

export async function launch({ headless = true } = {}) {
  const browser = await chromium.launch({
    headless,
    // Set PLAYWRIGHT_CHROMIUM to override; otherwise Playwright's bundled build is used.
    executablePath: process.env.PLAYWRIGHT_CHROMIUM || undefined,
    args: [
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--ignore-gpu-blocklist',
      '--no-sandbox',
      '--disable-dev-shm-usage',
    ],
  });
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });

  const consoleErrors = [];
  page.on('console', message => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', error => consoleErrors.push(`pageerror: ${error.message}`));

  await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });

  // Wait for CesiumManager to finish constructing the viewer.
  await page.waitForFunction(
    () => Boolean(window.__cesium?.viewer?.scene),
    null,
    { timeout: 90_000 },
  );
  // Let the first frames render so picking has a depth buffer to work with.
  await page.waitForTimeout(3000);

  return { browser, page, consoleErrors };
}

/** Canvas-relative click at a screen position. */
export async function clickMap(page, x, y) {
  const box = await page.locator('canvas').first().boundingBox();
  await page.mouse.click(box.x + x, box.y + y);
  await page.waitForTimeout(120);
}

/**
 * Clicks a point given as a fraction of the canvas, rather than in pixels.
 *
 * Absolute coordinates encode an assumption about how big the map is. When the shell became a
 * grid the canvas stopped being the whole window, and a "click empty space" at (960, 820) landed
 * *outside* it — the test then failed on a selection that had never been clicked away. A fraction
 * means the same place on the map whatever the surrounding chrome does.
 */
export async function clickMapFraction(page, fx, fy) {
  const box = await page.locator('canvas').first().boundingBox();
  await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
  await page.waitForTimeout(120);
}

export async function moveMap(page, x, y) {
  const box = await page.locator('canvas').first().boundingBox();
  await page.mouse.move(box.x + x, box.y + y);
  await page.waitForTimeout(40);
}

export async function rightClickMap(page, x, y) {
  const box = await page.locator('canvas').first().boundingBox();
  await page.mouse.click(box.x + x, box.y + y, { button: 'right' });
  await page.waitForTimeout(200);
}

/** Drags across the canvas with intermediate moves so Cesium sees a real gesture. */
export async function dragMap(page, from, to, steps = 12) {
  const box = await page.locator('canvas').first().boundingBox();
  await page.mouse.move(box.x + from[0], box.y + from[1]);
  await page.mouse.down();
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    await page.mouse.move(
      box.x + from[0] + (to[0] - from[0]) * t,
      box.y + from[1] + (to[1] - from[1]) * t,
    );
    await page.waitForTimeout(16);
  }
  await page.mouse.up();
  await page.waitForTimeout(200);
}

/** Counts entities the workstation created, ignoring editor handles. */
export function countDrawings(page) {
  return page.evaluate(() => {
    const values = window.__cesium.viewer.entities.values;
    const now = Cesium.JulianDate.now();
    return values.filter(e => {
      const kind = e.properties?.kind?.getValue(now);
      return kind === 'drawing' || kind === 'model';
    }).length;
  });
}

export function describeEntities(page) {
  return page.evaluate(() => {
    const now = Cesium.JulianDate.now();
    return window.__cesium.viewer.entities.values.map(e => ({
      id: String(e.id),
      kind: e.properties?.kind?.getValue(now) ?? null,
      drawMode: e.properties?.drawMode?.getValue(now) ?? null,
      hasPolyline: Boolean(e.polyline),
      hasPolygon: Boolean(e.polygon),
      hasRectangle: Boolean(e.rectangle),
      hasEllipse: Boolean(e.ellipse),
      hasPoint: Boolean(e.point),
    }));
  });
}

export function storeState(page) {
  return page.evaluate(() => window.__store?.getState?.() ?? null);
}

/** Opens a right-panel tab by its visible label. */
export async function openPanel(page, name) {
  await page.getByRole('button', { name, exact: true }).first().click();
  await page.waitForTimeout(300);
}
