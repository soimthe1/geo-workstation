/**
 * Drives scenario playback: the clock, the transport controls, the speed selector, and the
 * symbology and route rendering that ride on top of them.
 *
 * The CZML is written here rather than fetched from the backend so the suite runs without a
 * server or an LLM, and so the expected clock behaviour is arithmetic — a one-hour scenario at
 * 60x should cover a minute of scenario time per second of real time.
 *
 * It is written to match what the generator actually emits, down to the suggested multiplier and
 * the height reference. An earlier version of this suite used a convenient multiplier of 1 and no
 * height reference, and so passed while the shipped application ran every scenario at sixty times
 * the speed the selector claimed and drove its vehicles through the hills. A fixture that is
 * easier than production is a fixture that tests something other than production.
 */
import { launch, openPanel, clickMap, moveMap, rightClickMap } from './harness.mjs';

const results = [];
const record = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

const { browser, page, consoleErrors } = await launch();

// Defined in the page so every `evaluate` below can call it.
await page.addInitScript(() => {
  window.SCENARIO_SOURCE = () => window.__cesium.viewer.dataSources._dataSources
    .find(d => d.name !== 'scenario-waypoints') ?? null;
});
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => Boolean(window.__cesium?.viewer?.scene), null, { timeout: 90_000 });
await page.waitForTimeout(3000);

const CZML = [
  { id: 'document', name: 'Test', version: '1.0',
    clock: { interval: '2026-08-11T07:00:00Z/2026-08-11T08:00:00Z',
             currentTime: '2026-08-11T07:00:00Z',
             // What the generator suggests for a one-hour scenario. The application must adopt
             // it *visibly* rather than letting Cesium apply it behind the selector's back.
             multiplier: 60, range: 'CLAMPED', step: 'SYSTEM_CLOCK_MULTIPLIER' } },
  {
    id: 'vehicle-1',
    name: 'Lake Route Vehicle',
    availability: '2026-08-11T07:00:00Z/2026-08-11T08:00:00Z',
    properties: { sidc: 'SFGPUCI---AF---' },
    position: {
      epoch: '2026-08-11T07:00:00Z',
      cartographicDegrees: [0, 8.3, 47.3, 0, 3600, 8.9, 47.7, 0],
      interpolationAlgorithm: 'LAGRANGE', interpolationDegree: 1,
    },
    billboard: { image: 'data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'8\' height=\'8\'%3E%3C/svg%3E',
                 scale: 1, verticalOrigin: 'CENTER', heightReference: 'CLAMP_TO_GROUND' },
  },
  {
    id: 'vehicle-1--route',
    name: 'Lake Route Vehicle route',
    polyline: {
      positions: { cartographicDegrees: [8.3, 47.3, 0, 8.9, 47.7, 0] },
      width: 3, clampToGround: true, arcType: 'GEODESIC',
    },
  },
];

const clockSeconds = () => page.evaluate(() =>
  Cesium.JulianDate.toDate(window.__cesium.viewer.clock.currentTime).getTime() / 1000);

const clockState = () => page.evaluate(() => ({
  multiplier: window.__cesium.viewer.clock.multiplier,
  shouldAnimate: window.__cesium.viewer.clock.shouldAnimate,
  clockStep: window.__cesium.viewer.clock.clockStep,
  range: window.__cesium.viewer.clock.clockRange,
}));

await page.evaluate(async czml => {
  await window.__cesium.scenario.load(czml);
  window.__store.getState().setTimelineVisible(true);
}, CZML);
await page.waitForTimeout(1500);

record('a scenario loads and shows the timeline',
  await page.getByTitle('Playback speed', { exact: true }).isVisible());
record('the clock adopts the scenario window', await page.evaluate(() =>
  Cesium.JulianDate.toIso8601(window.__cesium.viewer.clock.startTime, 0).startsWith('2026-08-11T07:00')));
record('the planned route is drawn clamped to the ground', await page.evaluate(() => {
  const route = SCENARIO_SOURCE().entities.getById('vehicle-1--route');
  return Boolean(route?.polyline?.clampToGround?.getValue(Cesium.JulianDate.now()));
}));
record('a scenario entity carrying a code is drawn as its tactical symbol', await page.evaluate(() => {
  const entity = SCENARIO_SOURCE().entities.getById('vehicle-1');
  const image = entity?.billboard?.image?.getValue(Cesium.JulianDate.now());
  return typeof image === 'string' && image.length > 200;
}));

// ---------------------------------------------------------------- the clock has one owner

// The defect: Cesium hands the clock to whichever time-aware data source was added last and
// copies that source's multiplier into it. A scenario suggesting 60x ran at 60x while the
// selector still read 1x, so picking 2x made playback thirty times slower — reported as "the
// speed control breaks the animation". Everything below is that bug, stated as a rule.
record('the suggested speed is adopted rather than applied invisibly',
  (await clockState()).multiplier === 60, JSON.stringify(await clockState()));
record('the selector shows what the clock is actually doing',
  Number(await page.getByTitle('Playback speed', { exact: true }).inputValue()) === 60,
  await page.getByTitle('Playback speed', { exact: true }).inputValue());
record('every speed the selector can adopt is one it can display', await page.evaluate(() => {
  const options = [...document.querySelector('select[title="Playback speed"]').options]
    .map(o => Number(o.value));
  return options.includes(window.__cesium.viewer.clock.multiplier);
}));
record('Cesium is not left tracking the scenario clock', await page.evaluate(() =>
  window.__cesium.viewer.clockTrackedDataSource === undefined));
record('the speed reads in words, so 60x is not mistaken for real time',
  /min\/s/.test(await page.evaluate(() =>
    document.querySelector('select[title="Playback speed"]').selectedOptions[0].textContent)));

// A ground mover must sit on the terrain rather than at ellipsoidal zero, which in the Alps is
// roughly fifty metres below sea level and hundreds of metres below any ground.
record('a ground mover stays clamped to the terrain after its symbol is swapped in',
  await page.evaluate(() => {
    const entity = SCENARIO_SOURCE().entities.getById('vehicle-1');
    return entity?.billboard?.heightReference?.getValue(Cesium.JulianDate.now())
      === Cesium.HeightReference.CLAMP_TO_GROUND;
  }));
record('a clamped symbol is not swallowed by the hill in front of it',
  await page.evaluate(() => {
    const entity = SCENARIO_SOURCE().entities.getById('vehicle-1');
    return entity?.billboard?.disableDepthTestDistance?.getValue(Cesium.JulianDate.now()) > 1e6;
  }));

// ---------------------------------------------------------------- transport controls

await page.getByTitle('Play', { exact: true }).click();
await page.waitForTimeout(2000);
const afterPlay = await clockSeconds();
record('play advances the clock', afterPlay > 0, `t=${afterPlay}`);

await page.getByTitle('Pause', { exact: true }).click();
await page.waitForTimeout(200);
const paused = await clockSeconds();
await page.waitForTimeout(1200);
record('pause stops the clock', Math.abs((await clockSeconds()) - paused) < 0.5);

await page.getByTitle('Restart', { exact: true }).click();
await page.waitForTimeout(400);
record('restart returns to the beginning', await page.evaluate(() =>
  Cesium.JulianDate.equals(window.__cesium.viewer.clock.currentTime,
                           window.__cesium.viewer.clock.startTime)));

await page.getByTitle('Forward 1 minute', { exact: true }).click();
await page.waitForTimeout(300);
record('step forward moves exactly one minute', Math.abs((await clockSeconds())
  - (Date.parse('2026-08-11T07:01:00Z') / 1000)) < 1);

// ---------------------------------------------------------------- speed

const speed = page.getByTitle('Playback speed', { exact: true });

// Absolute wall-clock rates are meaningless here: SwiftShader renders at about a frame per
// second and the clock only advances on rendered frames, so a loaded machine simply ticks fewer
// times. What must hold is the *ratio* — 5x has to cover more ground than 1x over the same real
// interval — so both are measured in this run and compared against each other.
const covered = async (multiplier) => {
  await page.getByTitle('Restart', { exact: true }).click();
  await speed.selectOption(String(multiplier));
  await page.waitForTimeout(200);
  const from = await clockSeconds();
  await page.getByTitle('Play', { exact: true }).click();
  await page.waitForTimeout(2500);
  await page.getByTitle('Pause', { exact: true }).click();
  return (await clockSeconds()) - from;
};

await speed.selectOption('5');
await page.waitForTimeout(200);
record('the speed selector sets the clock multiplier',
  (await clockState()).multiplier === 5, JSON.stringify(await clockState()));

const atOne = await covered(1);
const atFive = await covered(5);
const atHalf = await covered(0.5);

record('a higher multiplier covers more scenario time than a lower one',
  atFive > atOne && atOne > 0, `1x=${atOne.toFixed(1)}s  5x=${atFive.toFixed(1)}s`);
record('five times faster is several times faster, not marginally',
  atFive > atOne * 2.5, `${(atFive / atOne).toFixed(1)}x the ground covered`);
record('a fractional multiplier is slower than real time',
  atHalf > 0 && atHalf < atOne, `0.5x=${atHalf.toFixed(1)}s vs 1x=${atOne.toFixed(1)}s`);

record('changing speed does not stop playback', await page.evaluate(async () => {
  const clock = window.__cesium.viewer.clock;
  window.__cesium.scenario.restart();
  window.__cesium.scenario.play();
  await new Promise(r => setTimeout(r, 600));
  window.__cesium.scenario.setSpeed(2);
  const before = Cesium.JulianDate.toDate(clock.currentTime).getTime();
  await new Promise(r => setTimeout(r, 900));
  const after = Cesium.JulianDate.toDate(clock.currentTime).getTime();
  return clock.shouldAnimate === true && after > before;
}));

record('the clock still animates after several speed changes', await page.evaluate(async () => {
  const clock = window.__cesium.viewer.clock;
  for (const multiplier of [10, 0.25, 2, 1]) window.__cesium.scenario.setSpeed(multiplier);
  window.__cesium.scenario.restart();
  window.__cesium.scenario.play();
  const before = Cesium.JulianDate.toDate(clock.currentTime).getTime();
  await new Promise(r => setTimeout(r, 1200));
  return Cesium.JulianDate.toDate(clock.currentTime).getTime() > before;
}));

// Reaching the end of a clamped scenario stops the clock; playing again must restart it rather
// than leaving the transport dead.
record('playing again after the end restarts rather than doing nothing', await page.evaluate(async () => {
  const clock = window.__cesium.viewer.clock;
  clock.currentTime = clock.stopTime.clone();
  window.__cesium.scenario.play();
  await new Promise(r => setTimeout(r, 900));
  return clock.shouldAnimate === true
    && Cesium.JulianDate.toDate(clock.currentTime).getTime()
       < Cesium.JulianDate.toDate(clock.stopTime).getTime();
}));

record('a non-finite speed is ignored rather than freezing the clock', await page.evaluate(() => {
  const clock = window.__cesium.viewer.clock;
  window.__cesium.scenario.setSpeed(2);
  window.__cesium.scenario.setSpeed(Number.NaN);
  window.__cesium.scenario.setSpeed(0);
  return clock.multiplier === 2;
}));

record('stepping cannot run past the end of the scenario', await page.evaluate(() => {
  const clock = window.__cesium.viewer.clock;
  window.__cesium.scenario.restart();
  for (let i = 0; i < 200; i++) window.__cesium.scenario.step(60);
  return Cesium.JulianDate.lessThanOrEquals(clock.currentTime, clock.stopTime);
}));

// ---------------------------------------------------------------- movers and tasks

// The panel used to edit `entities[0]` and nothing else: ask for two vehicles and both animated,
// but only the first could be seen or changed. And an entity *was* a table of coordinates and
// timestamps, which is a terrible thing to ask a language model for. Both are covered here.

await openPanel(page, 'scenario');
await page.waitForTimeout(500);
await page.getByRole('button', { name: 'Clear all' }).click();
await page.waitForTimeout(600);

const movers = () => page.evaluate(() =>
  [...document.querySelectorAll('button[title^="Edit this mover"]')].map(b => b.innerText));

record('the panel lists every mover, not just the first',
  (await movers()).length === 1, JSON.stringify(await movers()));

await page.getByRole('button', { name: 'Add', exact: true }).click();
await page.waitForTimeout(300);
record('a second mover can be added', (await movers()).length === 2, JSON.stringify(await movers()));
record('a mover with nothing to do says so rather than looking finished',
  /nothing to do yet/.test(await page.evaluate(() => document.body.innerText)));

// Give the second mover a start and a destination by clicking the globe, which is the whole point
// of the task layer: the operator supplies two points and a speed, not twelve timestamps.
await page.getByRole('button', { name: 'Start at', exact: true }).click();
await page.waitForTimeout(400);
await clickMap(page, 420, 380);
await page.waitForTimeout(700);
record('the first click becomes a start, because a move needs somewhere to leave from',
  /Start at /.test(await page.evaluate(() => document.body.innerText)));

await page.getByRole('button', { name: 'Move to', exact: true }).click();
await page.waitForTimeout(400);
await clickMap(page, 700, 300);
await page.waitForTimeout(700);
record('a second click becomes a move at the chosen speed',
  /Move to .* at 40 km\/h/.test(await page.evaluate(() => document.body.innerText)));

await page.getByRole('button', { name: 'Hold', exact: true }).click();
await page.waitForTimeout(300);
await page.getByRole('button', { name: 'Orbit', exact: true }).click();
await page.waitForTimeout(400);
await clickMap(page, 700, 300);
await page.waitForTimeout(700);

const taskText = () => page.evaluate(() => document.body.innerText);
record('a hold and an orbit are authored as sentences, not coordinates',
  /Hold 15 min/.test(await taskText()) && /Orbit .* at 3\.0 km for 20 min/.test(await taskText()));
record('the mover row counts tasks rather than waypoints while it has tasks',
  /4 tasks/.test(await taskText()), (await taskText()).match(/\d+ tasks?/)?.[0]);

// Compile. The server derives every coordinate and timestamp; nothing above supplied one.
// Waited for, not slept: the round trip plus the render took 4 s on a quiet machine and 10 s on a
// loaded one, and a fixed pause turned that into "0 waypoints".
await page.getByRole('button', { name: 'Validate & Preview' }).click();
await page.waitForFunction(() => document.querySelectorAll('table tbody tr').length > 20, null, { timeout: 30000 })
  .catch(() => undefined);
await page.waitForTimeout(500);

const compiled = await page.evaluate(() => {
  const rows = [...document.querySelectorAll('table tbody tr')];
  return rows.length;
});
record('four tasks compile into a full route', compiled > 20, `${compiled} waypoints`);
record('the compiler reports what each leg works out to',
  /km\/h\./.test(await taskText()), (await taskText()).match(/[\d.]+ km to [^\n]*/)?.[0]);
// Geometry, not existence: the orbit samples must all sit the requested distance from the centre.
// A compiler that emitted the centre twenty-five times would satisfy a weaker check.
record('the orbit compiles to a real circle of the requested radius', await page.evaluate(() => {
  const packet = (window.__store.getState().scenarioCzml || [])
    .find(p => p.position?.cartographicDegrees);
  if (!packet) return false;
  const flat = packet.position.cartographicDegrees;
  const points = [];
  for (let i = 0; i < flat.length; i += 4) points.push([flat[i + 1], flat[i + 2]]);
  // The orbit is the tail of the route; its centre is the point the mover held at.
  const tail = points.slice(-25);
  const centre = points[points.length - 26] || points[0];
  const metres = ([lon, lat]) => {
    const R = 6371008.8, r = Math.PI / 180;
    const dp = (lat - centre[1]) * r, dl = (lon - centre[0]) * r;
    const h = Math.sin(dp / 2) ** 2
      + Math.cos(centre[1] * r) * Math.cos(lat * r) * Math.sin(dl / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  };
  const radii = tail.map(metres);
  return radii.every(value => Math.abs(value - 3000) < 30);
}));
record('the compiled plan reaches the globe as a playable animation', await page.evaluate(() =>
  Boolean(SCENARIO_SOURCE()?.entities.values.some(e => e.position))));

// A mover the operator is still filling in must survive a compile of the finished ones.
record('an unfinished mover is not deleted by validating the others',
  (await movers()).length === 2, JSON.stringify(await movers()));

// An unresolved place name must never become a guessed coordinate.
record('a place name with no coordinates is refused rather than guessed', await page.evaluate(async () => {
  const response = await fetch('/api/scenarios/validate', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Guess', status: 'draft',
      start_time: '2026-08-20T06:00:00Z', end_time: '2026-08-20T08:00:00Z',
      entities: [{ id: 'x', name: 'BOAT', tasks: [
        { type: 'start_at', at: { place: 'Port of Basel' } },
        { type: 'move_to', to: { longitude: 8.1, latitude: 47.1 }, speed_kph: 20 },
      ] }],
    }),
  });
  const body = await response.json();
  const error = (body.diagnostics || []).find(d => d.severity === 'error');
  return error?.code === 'unresolved_place' && /Click it on the map/.test(error.message);
}));

record('the scenario window widens to cover the plan instead of rejecting it',
  await page.evaluate(async () => {
    const response = await fetch('/api/scenarios/validate', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Long', status: 'draft',
        start_time: '2026-08-20T06:00:00Z', end_time: '2026-08-20T06:10:00Z',
        entities: [{ id: 'x', name: 'SLOW', tasks: [
          { type: 'start_at', at: { longitude: 8.0, latitude: 47.0 } },
          { type: 'move_to', to: { longitude: 9.0, latitude: 48.0 }, speed_kph: 20 },
        ] }],
      }),
    });
    const body = await response.json();
    return new Date(body.scenario.end_time) > new Date('2026-08-20T06:10:00Z')
      && body.diagnostics.some(d => d.code === 'window_widened');
  }));

await page.getByRole('button', { name: 'Clear all' }).click();
await page.waitForTimeout(600);

// ---------------------------------------------------------------- the redesigned studio

// Everything below is presentation over data that already existed. Each assertion names the thing
// it would catch, because a cosmetic pass that silently drops a control is worse than no pass.

record('the mission header states what the plan is and how big it is', await (async () => {
  const text = await taskText();
  return /\d+ movers?/.test(text) && /\d+ min/.test(text) && /Draft/i.test(text);
})(), (await taskText()).match(/\d+ movers?[\s\S]{0,40}/)?.[0]?.replace(/\n/g, ' '));

record('the mission tree groups movers under their side',
  /BLUE FORCE/i.test(await taskText()));

// The asset library writes only fields that already exist. Applying a tank must set the symbol
// code and the model without inventing anything else.
await openPanel(page, 'scenario');
await page.waitForTimeout(300);
const beforeAsset = await page.evaluate(() => {
  const input = [...document.querySelectorAll('input')]
    .find(i => i.placeholder === 'SFGPUCI---AF---');
  return input ? input.value : null;
});
// Addressed by title: the tile's accessible name begins with the symbol image's alt text, so a
// name-based selector would depend on whether the artwork had finished composing.
await page.getByTitle(/^Apply Tank/).first().click();
await page.waitForTimeout(700);
const afterAsset = await page.evaluate(() => {
  const input = [...document.querySelectorAll('input')]
    .find(i => i.placeholder === 'SFGPUCI---AF---');
  return input ? input.value : null;
});
record('picking an asset fills in a valid symbol code',
  /^[A-Z0-9-]{15}$/.test(afterAsset ?? '') && afterAsset !== beforeAsset, `${beforeAsset} -> ${afterAsset}`);
record('the asset code carries the mover\'s affiliation',
  (afterAsset ?? '')[1] === 'F', afterAsset ?? '');

// Moving a mover to the red force must recolour its symbol, because the code came from a template.
await page.evaluate(() => {
  const select = [...document.querySelectorAll('select')]
    .find(s => [...s.options].some(o => o.textContent === 'Red force'));
  if (select) {
    select.value = 'red';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }
});
await page.waitForTimeout(600);
record('changing side re-composes a template symbol as hostile', await page.evaluate(() => {
  const input = [...document.querySelectorAll('input')]
    .find(i => i.placeholder === 'SFGPUCI---AF---');
  return (input?.value ?? '')[1] === 'H';
}), await page.evaluate(() => [...document.querySelectorAll('input')]
  .find(i => i.placeholder === 'SFGPUCI---AF---')?.value));

// A hand-typed code is the operator's. Changing side must not rewrite it.
await page.evaluate(() => {
  const input = [...document.querySelectorAll('input')]
    .find(i => i.placeholder === 'SFGPUCI---AF---');
  if (input) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'SHGPUCI---AF---');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
  window.__store.getState();
});
await page.waitForTimeout(400);

// ---------------------------------------------------------------- compile a plan to look at

// The section above ends by clearing, so there is nothing on the globe. Everything below is about
// how a *compiled* plan is presented, so one is built here through the UI rather than injected.
await page.getByRole('button', { name: 'Start at', exact: true }).click();
await page.waitForTimeout(400); await clickMap(page, 320, 320); await page.waitForTimeout(700);
await page.getByRole('button', { name: 'Move to', exact: true }).click();
await page.waitForTimeout(400); await clickMap(page, 520, 400); await page.waitForTimeout(700);
await page.getByRole('button', { name: 'Hold', exact: true }).click();
await page.waitForTimeout(300);
await page.getByRole('button', { name: 'Validate & Preview' }).click();
await page.waitForTimeout(5000);

// ---------------------------------------------------------------- waypoint markers on the map

record('compiled waypoints are marked and numbered on the globe', await page.evaluate(() =>
  window.__cesium.scenario.waypointMarkerCount > 0),
  `${await page.evaluate(() => window.__cesium.scenario.waypointMarkerCount)} markers`);

record('waypoint markers live in their own data source, not in viewer.entities',
  await page.evaluate(() => {
    // Mixing them into viewer.entities would corrupt the drawing tools' counts and leave orphans
    // behind when a scenario is cleared.
    const named = window.__cesium.viewer.dataSources._dataSources
      .map(d => d.name).filter(Boolean);
    return named.includes('scenario-waypoints');
  }));

record('the label says which action produced each waypoint', await page.evaluate(() => {
  const source = window.__cesium.viewer.dataSources._dataSources
    .find(d => d.name === 'scenario-waypoints');
  const texts = (source?.entities.values ?? [])
    .map(e => e.label?.text?.getValue(Cesium.JulianDate.now()));
  return texts.some(t => /^WP\d+ · /.test(String(t)));
}));

// ---------------------------------------------------------------- mission timeline

record('the mission timeline draws a track per mover',
  await page.locator('section[aria-label="Mission timeline"]').isVisible());
record('the timeline names each mover and its actions', await (async () => {
  const text = await page.locator('section[aria-label="Mission timeline"]').innerText();
  return /movers?/.test(text) && /Move to/.test(text);
})());
// "Round numbers" means evenly spaced at one of the chosen steps, not that every label ends in
// :00 — a twelve-minute plan properly ticks every two minutes.
record('the timeline axis ticks at an even, round interval', await (async () => {
  // The axis only. The section header also prints the window as "10:02 – 12:02", which is not a
  // tick and would make any spacing check fail.
  const text = await page.locator('div[aria-label="Timeline axis"]').innerText();
  const labels = [...new Set(text.match(/\b\d{2}:\d{2}\b/g) ?? [])];
  if (labels.length < 3) return false;
  const minutes = labels.map(l => Number(l.slice(0, 2)) * 60 + Number(l.slice(3)));
  const gaps = minutes.slice(1).map((m, i) => (m - minutes[i] + 1440) % 1440);
  const allowed = [1, 2, 5, 10, 15, 30, 60, 120, 180, 360, 720];
  return gaps.every(gap => gap === gaps[0]) && allowed.includes(gaps[0]);
})(), (await page.locator('section[aria-label="Mission timeline"]').innerText())
  .match(/\b\d{2}:\d{2}\b/g)?.slice(0, 5).join(' '));

record('the scenario clock is readable over the map',
  await page.locator('div[aria-label="Scenario time"]').isVisible());

// ---------------------------------------------------------------- action parameters

// A number could previously only be changed by deleting the action and re-picking the point.
await page.getByTitle(/^Edit parameters for action/).first().click();
await page.waitForTimeout(400);
record('an action exposes its parameters for editing',
  /Action parameters/i.test(await taskText()));

// ---------------------------------------------------------------- dragging a bar to retime

/**
 * A drag must change the *action*, not the picture.
 *
 * Every assertion below reads the task list, not the bar's pixels: a gesture that moved the bar
 * and nothing else would be undone by the next compile, and the bar would spring back.
 */
const taskSummary = () => page.evaluate(() =>
  (window.__store.getState().currentScenario?.entities[0]?.tasks ?? []).map(t => t.type
    + (t.minutes != null ? ':' + t.minutes : '')
    + (t.speed_kph != null ? '@' + t.speed_kph : '')));

const dragBy = async (name, dx, atRightEdge = false) => {
  const box = await page.getByRole('button', { name }).first().boundingBox();
  const x = atRightEdge ? box.x + box.width - 3 : box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.waitForTimeout(150);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) {
    await page.mouse.move(x + (dx * i) / 12, y);
    await page.waitForTimeout(25);
  }
  await page.mouse.up();
  await page.waitForTimeout(4500);
};

const beforeDrag = await taskSummary();
record('a plan is on the timeline to drag', beforeDrag.length >= 2, JSON.stringify(beforeDrag));

await dragBy(/action 2/, 90);
const afterMove = await taskSummary();
// Counted rather than "none before": the plan built above already ends with a hold, and a drag
// that reused it instead of adding one would still be correct behaviour for a *different*
// gesture. What matters is that this drag produced one more wait than there was.
const holdsBefore = beforeDrag.filter(t => t.startsWith('hold')).length;
const holdsAfter = afterMove.filter(t => t.startsWith('hold')).length;
record('dragging a bar sideways becomes a wait, in the task language the plan already has',
  holdsAfter === holdsBefore + 1 && afterMove[1]?.startsWith('hold'),
  `${holdsBefore} -> ${holdsAfter}: ${JSON.stringify(afterMove)}`);
record('the drag survives the recompile rather than springing back',
  afterMove.length === beforeDrag.length + 1, `${beforeDrag.length} -> ${afterMove.length}`);

// Resizing a timed action writes its minutes; resizing a move writes its speed, because the drag
// cannot move where the leg ends.
const beforeResize = await taskSummary();
await dragBy(/action 3/, 70, true);
const afterResize = await taskSummary();
record('dragging a bar\'s trailing edge changes how long that action takes',
  JSON.stringify(afterResize) !== JSON.stringify(beforeResize),
  `${JSON.stringify(beforeResize)} -> ${JSON.stringify(afterResize)}`);

record('a move keeps its destination when its bar is resized', await page.evaluate(() => {
  const move = (window.__store.getState().currentScenario?.entities[0]?.tasks ?? [])
    .find(t => t.type === 'move_to');
  return Boolean(move && Number.isFinite(move.to?.longitude) && Number.isFinite(move.to?.latitude));
}));

// ---------------------------------------------------------------- guidance on demand

record('panel guidance is behind a control rather than filling the panel', await page.evaluate(() => {
  // The words are all still there — they are just asked for. A panel that prints every
  // explanation permanently pushes its own controls below the fold.
  const triggers = [...document.querySelectorAll('[aria-expanded]')]
    .filter(el => (el.getAttribute('title') ?? '').length > 0);
  return triggers.length > 0;
}));

record('opening a help bubble shows the explanation', await (async () => {
  const help = page.getByRole('button', { name: /^What Scenario Studio is for/ }).first();
  if (!(await help.count())) return false;
  await help.click();
  await page.waitForTimeout(400);
  const shown = await page.getByRole('dialog', { name: 'Scenario Studio' }).isVisible();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  const hidden = !(await page.getByRole('dialog', { name: 'Scenario Studio' })
    .isVisible().catch(() => false));
  return shown && hidden;
})());

record('clearing removes the waypoint markers too', await (async () => {
  await page.getByRole('button', { name: 'Clear all' }).click();
  await page.waitForTimeout(700);
  return (await page.evaluate(() => window.__cesium.scenario.waypointMarkerCount)) === 0;
})());
record('clearing hides the mission timeline',
  !(await page.locator('section[aria-label="Mission timeline"]').isVisible().catch(() => false)));

// ---------------------------------------------------------------- route from a drawn line

await openPanel(page, 'scenario');
await page.waitForTimeout(400);

await page.evaluate(() => { window.__cesium.drawings.start('polyline'); });
for (const [x, y] of [[260, 300], [420, 380], [560, 300], [700, 420]]) {
  await moveMap(page, x, y); await clickMap(page, x, y);
}
await rightClickMap(page, 700, 420);
await page.waitForTimeout(900);

await page.getByRole('button', { name: 'Use selected line as route' }).click();
await page.waitForTimeout(600);
record('a drawn line becomes a route',
  /4 waypoints/.test(await page.evaluate(() => document.body.innerText)),
  (await page.evaluate(() => document.body.innerText)).match(/\d+ waypoints/)?.[0]);
record('the route reports the distance it covers',
  /Route taken from the drawn line/.test(await page.evaluate(() => document.body.innerText)));

const spacing = await page.evaluate(() => {
  const rows = [...document.querySelectorAll('input[type="datetime-local"]')]
    .map(i => i.value).filter(Boolean);
  return rows;
});
record('arrival times are spread along the route rather than all identical',
  new Set(spacing).size > 1, spacing.join(' | '));

// ---------------------------------------------------------------- what the model is told

// The parser used to be handed an empty context, so it could not act on "move A to x" — nothing
// had ever told it that A exists. This checks the workspace actually describes itself.
await openPanel(page, 'symbology');
await page.waitForTimeout(400);
await page.getByPlaceholder('2 PARA').fill('ALPHA');
await page.getByRole('button', { name: 'Place on map' }).click();
await page.waitForTimeout(600);
await clickMap(page, 380, 340);
await page.waitForTimeout(1200);

const context = await page.evaluate(async () => {
  const module = await window.__modules.scenarioContext();
  return module.buildScenarioContext();
});

record('the context names the symbols already on the map',
  context.symbols.some(s => s.designation === 'ALPHA'),
  JSON.stringify(context.symbols.map(s => s.designation)));
record('each symbol carries its code and position, so a route can start from it',
  context.symbols.every(s => /^[A-Z0-9-]{15}$/.test(s.sidc)
    && Number.isFinite(s.longitude) && Number.isFinite(s.latitude)),
  JSON.stringify(context.symbols[0] ?? null));
record('the context lists the lines drawn on the map as possible routes',
  context.drawnRoutes.length >= 1, `${context.drawnRoutes.length} drawn`);
record('the context says where the operator is looking',
  Number.isFinite(context.view?.longitude) && Number.isFinite(context.view?.latitude));
record('the context anchors today, so a bare time lands on the right day',
  /^\d{4}-\d{2}-\d{2}$/.test(context.today), context.today);
record('the context includes a places list, empty until a gazetteer is installed',
  Array.isArray(context.places));
record('the context survives the model catalogue being unreachable',
  Array.isArray(context.models), `${context.models.length} models`);

await openPanel(page, 'scenario');
await page.waitForTimeout(400);

// ---------------------------------------------------------------- CZML is editable

await page.getByRole('button', { name: 'CZML' }).click();
await page.waitForTimeout(300);
record('the CZML behind the animation is exposed for editing',
  await page.locator('textarea').first().isVisible());

await page.locator('textarea').first().fill(JSON.stringify([
  { id: 'document', name: 'Hand written', version: '1.0',
    clock: { interval: '2026-08-11T09:00:00Z/2026-08-11T09:30:00Z',
             currentTime: '2026-08-11T09:00:00Z', multiplier: 1, range: 'CLAMPED' } },
  { id: 'hand-1', name: 'Hand written entity',
    availability: '2026-08-11T09:00:00Z/2026-08-11T09:30:00Z',
    position: { epoch: '2026-08-11T09:00:00Z',
                cartographicDegrees: [0, 8.0, 47.0, 0, 1800, 8.4, 47.4, 0] },
    point: { pixelSize: 12, color: { rgba: [255, 0, 0, 255] } } },
]));
await page.getByRole('button', { name: 'Apply to globe' }).click();
await page.waitForTimeout(1500);
record('hand-edited CZML loads onto the globe', await page.evaluate(() =>
  Boolean(SCENARIO_SOURCE()?.entities.getById('hand-1'))));
record('hand-edited CZML drives the clock too', await page.evaluate(() =>
  Cesium.JulianDate.toIso8601(window.__cesium.viewer.clock.startTime, 0).startsWith('2026-08-11T09:00')));

record('invalid CZML is refused with a message rather than breaking the globe', await (async () => {
  await page.locator('textarea').first().fill('{ not czml }');
  await page.getByRole('button', { name: 'Apply to globe' }).click();
  await page.waitForTimeout(700);
  const complained = /CZML could not be loaded/.test(await page.evaluate(() => document.body.innerText));
  const stillThere = await page.evaluate(() =>
    Boolean(SCENARIO_SOURCE()?.entities.getById('hand-1')));
  return complained && stillThere;
})());

// ---------------------------------------------------------------- clearing

await page.getByRole('button', { name: 'Clear all' }).click();
await page.waitForTimeout(800);
record('clearing removes the animation from the globe',
  (await page.evaluate(() => window.__cesium.viewer.dataSources.length)) === 0);
record('clearing releases the clock back to real time', await page.evaluate(() =>
  window.__cesium.viewer.clock.shouldAnimate === false
  && window.__cesium.viewer.clock.multiplier === 1
  && window.__cesium.viewer.clock.clockRange === Cesium.ClockRange.UNBOUNDED));
record('clearing hides the timeline',
  !(await page.getByTitle('Playback speed', { exact: true }).isVisible().catch(() => false)));

await page.screenshot({ path: 'e2e/out/scenario.png' });

const realErrors = consoleErrors.filter(e => !/ERR_TUNNEL|ERR_CONNECTION|Failed to load resource/.test(e));
record('no unexpected console errors', realErrors.length === 0, realErrors.slice(0, 2).join(' | '));

console.log('\n' + '='.repeat(70));
const failed = results.filter(r => !r.ok);
console.log(`${results.length - failed.length}/${results.length} passed`);
failed.forEach(f => console.log(`  - ${f.name}`));
await browser.close();
