/**
 * The search box: that it can be reached, and that it can always be put away again.
 *
 * Every check here exists because the thing it checks was broken and *nothing said so*. The box
 * renders three variants of its field and lets CSS choose between them, which is fine until code
 * reaches for "the field" — and a `display: none` element accepts `focus()`, accepts `blur()`, and
 * reports success. So Ctrl+K did nothing at all on any window wider than 1024px, with no error in
 * the console and no visible difference from a shortcut that had simply not been pressed.
 *
 * The collapse checks are here for the same reason at the other end: on a narrow window the
 * expanded field is out of flow, its container went zero-tall, and the results panel rendered on
 * top of the button that closes it. The box could be opened and not shut.
 *
 * None of this is reachable from a unit test — it is all layout, and layout only exists in a
 * browser. Run it like the others, one at a time:  node e2e/search.mjs
 */
import { launch, APP_URL } from './harness.mjs';

const { browser, page } = await launch();
const results = [];
const record = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

/** What is on screen right now, from the outside. */
const state = () => page.evaluate(() => {
  const active = document.activeElement;
  const visibleField = [...document.querySelectorAll('input[role="combobox"]')]
    .find(field => field.offsetParent !== null) ?? null;
  return {
    fieldVisible: Boolean(visibleField),
    glass: Boolean(document.querySelector('button[aria-label="Search"]')),
    close: Boolean(document.querySelector('button[aria-label="Close the search box"]')),
    dropdown: Boolean(document.querySelector('#search-results')),
    focusedIsField: active?.getAttribute('role') === 'combobox',
    // A hidden element accepts focus and reports nothing, so "focused" alone proves nothing.
    focusedIsVisible: active instanceof HTMLElement ? active.offsetParent !== null : false,
  };
});

const reload = async (width, height = 850) => {
  await page.setViewportSize({ width, height });
  await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(window.__cesium?.viewer?.scene), null, { timeout: 90_000 });
  await page.waitForTimeout(1500);
};

// --------------------------------------------------------------- reaching it

for (const width of [1600, 1100, 900]) {
  await reload(width);
  await page.keyboard.press('Control+k');
  await page.waitForTimeout(600);
  const after = await state();
  record(
    `Ctrl+K focuses a field that is actually on screen at ${width}px`,
    after.focusedIsField && after.focusedIsVisible,
    `focusedIsField=${after.focusedIsField} visible=${after.focusedIsVisible}`,
  );
}

// The shortcut has to work while the cursor is already in a text field — that is the usual reason
// to reach for it, and the "?" shortcut beside it is deliberately suppressed there.
await reload(1600);
await page.evaluate(() => {
  const scratch = document.createElement('input');
  scratch.id = 'scratch';
  document.body.appendChild(scratch);
  scratch.focus();
});
await page.keyboard.press('Control+k');
await page.waitForTimeout(800);
record('Ctrl+K works from inside another text field', (await state()).focusedIsField);

// --------------------------------------------------------------- putting it away

await reload(900);
const rest = await state();
record('narrow window shows a magnifier, not a field', rest.glass && !rest.fieldVisible);

const open = async () => {
  await page.locator('button[aria-label="Search"]').click();
  await page.waitForTimeout(500);
};

await open();
const opened = await state();
record('pressing the magnifier opens the box', opened.fieldVisible && opened.close);

// The results panel must not cover the control that closes the box. It did: the expanded field is
// absolutely positioned, so its container measured zero and the panel's `top-full` put it over the
// field rather than under it.
record(
  'the close button is not covered by the results panel',
  await page.locator('button[aria-label="Close the search box"]').isVisible()
    && await page.evaluate(() => {
      const close = document.querySelector('button[aria-label="Close the search box"]');
      const box = close.getBoundingClientRect();
      const onTop = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return close.contains(onTop) || onTop === close;
    }),
);

await page.locator('button[aria-label="Close the search box"]').click();
await page.waitForTimeout(400);
let closed = await state();
record('pressing the magnifier again puts it away', !closed.fieldVisible && !closed.dropdown);

await open();
await page.keyboard.press('Escape');
await page.waitForTimeout(400);
closed = await state();
record('Escape puts it away', !closed.fieldVisible && !closed.dropdown);

// With the dropdown shut but the box still open, the outside-click listener used to be
// unregistered — leaving Escape, which nothing on screen mentions, as the only way out.
await open();
await page.keyboard.press('Escape');
await open();
await page.mouse.click(450, 600);
await page.waitForTimeout(500);
closed = await state();
record('clicking the map puts it away', !closed.fieldVisible && !closed.dropdown);

console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
await browser.close();
process.exit(results.every(Boolean) ? 0 : 1);
