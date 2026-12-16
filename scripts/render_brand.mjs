// Renders branding/brand.example/logo.svg to logo.png (512 px) and favicon.png (64 px) with the
// Chromium the browser suites already use, so the brand needs no image tool or new package.
//   cd frontend && node ../scripts/render_brand.mjs
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const require = createRequire(path.resolve('package.json'));
const { chromium } = require('playwright');
const dir = path.resolve('..', 'branding', 'brand.example');
const svg = readFileSync(path.join(dir, 'logo.svg'), 'utf8');
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM || undefined });
for (const [name, size] of [['logo.png', 512], ['favicon.png', 64]]) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  await page.setContent(`<html><body style="margin:0;background:transparent">${svg.replace('width="512" height="512"', `width="${size}" height="${size}"`)}</body></html>`);
  await page.screenshot({ path: path.join(dir, name), omitBackground: true });
  console.log('wrote', name);
}
await browser.close();
