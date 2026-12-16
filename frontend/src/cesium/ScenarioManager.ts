import * as Cesium from 'cesium';
import { composeSymbol } from '@/milstd/SymbolPackage';
import { validateSidc } from '@/milstd/sidc';
import { useWorkstationStore } from '@/store/workstationStore';
import { DEFAULT_SPEED, nearestSpeed, speedForDuration } from '@/cesium/playbackSpeed';
import { ScenarioLabels, sideColour, type WaypointMark } from '@/cesium/ScenarioLabels';

const ARTWORK_PIXELS = 128;

export class ScenarioManager {
  private source: Cesium.CzmlDataSource | null = null;
  /** Waypoint markers, in their own data source so they never mix with the scenario's packets. */
  private labels: ScenarioLabels;

  constructor(private viewer: Cesium.Viewer) {
    this.labels = new ScenarioLabels(viewer);
  }

  /**
   * Draws a numbered marker and label at every compiled waypoint.
   *
   * A visualisation of what the compiler produced, nothing more: each waypoint's `metadata.task`
   * and `metadata.source` say which action put it there, so the label is a lookup rather than an
   * invention. Called with a compiled scenario; called with null it clears.
   */
  markWaypoints(scenario: { entities?: Array<any> } | null | undefined) {
    if (!scenario?.entities?.length) { this.labels.clear(); return; }
    const marks: WaypointMark[] = [];

    for (const entity of scenario.entities) {
      const colour = sideColour(entity.side);
      const waypoints: any[] = entity.waypoints ?? [];
      const seenTask = new Set<number>();

      waypoints.forEach((waypoint, index) => {
        if (!Number.isFinite(waypoint?.longitude) || !Number.isFinite(waypoint?.latitude)) return;

        // One marker per *action*, not per compiled sample.
        //
        // An orbit compiles to twenty-five waypoints a few hundred metres apart; labelling every
        // one drew twenty-five overlapping labels on top of each other and the map became an
        // unreadable smear exactly where the interesting thing was happening. The first waypoint
        // of each task is the one that means something — it is where the action begins — and its
        // number then matches the action's number in the panel, so "WP3" and "action 3" are the
        // same thing.
        const task = waypoint.metadata?.task;
        if (typeof task === 'number') {
          if (seenTask.has(task)) return;
          seenTask.add(task);
        }

        marks.push({
          longitude: waypoint.longitude,
          latitude: waypoint.latitude,
          altitude: waypoint.altitude ?? 0,
          // Hand-authored routes carry no task metadata; there every waypoint is meaningful, so
          // they are numbered in sequence instead.
          ordinal: typeof task === 'number' ? task + 1 : index + 1,
          source: String(waypoint.metadata?.source ?? ''),
          entityName: String(entity.name ?? 'mover'),
          colour,
        });
      });
    }

    this.labels.render(marks);
  }

  /** How many waypoint markers are currently drawn. Used by the browser suite. */
  get waypointMarkerCount() { return this.labels.count; }

  async load(czml: any[]) {
    if (this.source) this.viewer.dataSources.remove(this.source, true);
    this.source = await Cesium.CzmlDataSource.load(czml);
    await this.viewer.dataSources.add(this.source);

    // Cesium's Viewer, left to itself, tracks whichever data source was added last and copies
    // that source's clock — *including its multiplier* — into `viewer.clock` on every change.
    // A scenario suggesting 60x therefore ran at 60x while the speed selector still read 1x, and
    // choosing 2x made playback thirty times slower rather than twice as fast. The application
    // takes ownership of the clock here instead: the suggestion is read once, adopted into the
    // store so the selector shows the truth, and never applied behind the operator's back again.
    this.viewer.clockTrackedDataSource = undefined as unknown as Cesium.DataSource;

    this.viewer.clock.shouldAnimate = false;
    this.viewer.clock.clockStep = Cesium.ClockStep.SYSTEM_CLOCK_MULTIPLIER;
    if (this.source.clock) {
      this.viewer.clock.startTime = this.source.clock.startTime.clone();
      this.viewer.clock.stopTime = this.source.clock.stopTime.clone();
      this.viewer.clock.currentTime = this.source.clock.currentTime.clone();
      this.viewer.clock.clockRange = Cesium.ClockRange.CLAMPED;
    }
    this.adoptSpeed(this.source.clock);
    await this.applySymbols(this.source);

    // Framing the plan is a courtesy, not part of loading it, so it is deliberately *not* awaited.
    // `zoomTo` resolves only when the camera flight finishes, and a flight that is interrupted —
    // or that is still running on a slow renderer — leaves the promise pending indefinitely.
    // Awaiting it made `load()` hang, and everything a caller sequenced after the load silently
    // never ran: the waypoint markers simply failed to appear, with no error anywhere.
    void this.viewer.zoomTo(this.source).catch(() => undefined);
    return this.source;
  }

  /**
   * Settles on a playback speed for a freshly loaded scenario and publishes it.
   *
   * The scenario's own suggestion wins when it has one, snapped to a speed the selector can
   * display. Failing that, one is derived from the scenario's length so that a six-hour plan is
   * watchable rather than appearing frozen. Either way the store and the clock are set from the
   * same number, which is the whole point: one value, visible, and changeable from the UI.
   */
  private adoptSpeed(clock: Cesium.DataSourceClock | undefined) {
    const suggested = clock?.multiplier;
    const spanSeconds = clock
      ? Cesium.JulianDate.secondsDifference(clock.stopTime, clock.startTime)
      : 0;
    const speed = Number.isFinite(suggested) && (suggested as number) > 0
      ? nearestSpeed(suggested as number)
      : spanSeconds > 0 ? speedForDuration(spanSeconds) : DEFAULT_SPEED;

    useWorkstationStore.getState().setScenarioSpeed(speed);
    this.viewer.clock.multiplier = speed;
  }

  /**
   * Replaces the placeholder billboard on any entity that carries a symbol code.
   *
   * The backend cannot draw 2525 symbols — the renderer and the artwork package both live in the
   * browser — so CZML carries the code in the packet's properties and the picture is composed
   * here. That keeps one implementation of symbology for placed symbols and animated ones alike,
   * and means an installed artwork package benefits scenarios too.
   */
  private async applySymbols(source: Cesium.CzmlDataSource) {
    const now = Cesium.JulianDate.now();
    for (const entity of source.entities.values) {
      const sidc = entity.properties?.sidc?.getValue(now);
      if (typeof sidc !== 'string' || validateSidc(sidc).length) continue;

      const image = await composeSymbol(sidc);
      // The same display size as a hand-placed symbol, so a moving unit and a static one on the
      // same map are drawn to one scale.
      const scale = useWorkstationStore.getState().symbology.symbolSize / ARTWORK_PIXELS;

      // The packet decides whether this thing is on the ground or above it — a ground mover is
      // clamped to terrain, an aircraft keeps its absolute height. A symbol swapped in here must
      // not quietly change that, or a tank ends up buried in the first hill on its route.
      const heightReference = entity.billboard?.heightReference
        ?? entity.model?.heightReference
        ?? new Cesium.ConstantProperty(Cesium.HeightReference.CLAMP_TO_GROUND);

      if (entity.billboard) {
        entity.billboard.image = new Cesium.ConstantProperty(image);
        entity.billboard.scale = new Cesium.ConstantProperty(scale);
        entity.billboard.heightReference = heightReference;
        // Terrain otherwise hides a clamped symbol whenever a ridge stands between it and the
        // camera, which reads as the unit having disappeared mid-move.
        entity.billboard.disableDepthTestDistance =
          new Cesium.ConstantProperty(Number.POSITIVE_INFINITY);
      } else {
        entity.billboard = new Cesium.BillboardGraphics({
          image, scale,
          verticalOrigin: Cesium.VerticalOrigin.CENTER,
          heightReference,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        });
      }
    }
  }

  /** Re-renders scenario symbols, after an artwork package is installed mid-session. */
  async refreshSymbols() {
    if (this.source) await this.applySymbols(this.source);
  }

  /**
   * Starts playback, rewinding first if the clock has already run to the end.
   *
   * A scenario clock is clamped, so it stops dead at its end time and `shouldAnimate` alone does
   * nothing from there — pressing play appeared to have broken the transport. Raising the speed
   * made it look like the *speed control* was at fault, because a few seconds at 5x is enough to
   * reach the end of a short scenario.
   */
  play() {
    const clock = this.viewer.clock;
    if (Cesium.JulianDate.greaterThanOrEquals(clock.currentTime, clock.stopTime)) this.restart();
    // Re-asserted on every play: adding any other time-aware data source can hand the clock back
    // to Cesium's automatic tracking, and the operator would find the speed silently changed.
    clock.multiplier = useWorkstationStore.getState().scenarioSpeed;
    clock.shouldAnimate = true;
  }

  pause() { this.viewer.clock.shouldAnimate = false; }
  restart() { this.viewer.clock.currentTime = this.viewer.clock.startTime.clone(); }

  setSpeed(multiplier: number) {
    // A non-finite multiplier freezes the clock permanently with no way back through the UI.
    if (!Number.isFinite(multiplier) || multiplier === 0) return;
    this.viewer.clock.multiplier = multiplier;
    useWorkstationStore.getState().setScenarioSpeed(multiplier);
  }

  /** What the clock is actually doing, for anything that needs to check rather than assume. */
  get speed() { return this.viewer.clock.multiplier; }

  /** Steps the clock, staying inside the scenario window. */
  step(seconds: number) {
    const clock = this.viewer.clock;
    const next = Cesium.JulianDate.addSeconds(clock.currentTime, seconds, new Cesium.JulianDate());
    if (Cesium.JulianDate.lessThan(next, clock.startTime)) clock.currentTime = clock.startTime.clone();
    else if (Cesium.JulianDate.greaterThan(next, clock.stopTime)) clock.currentTime = clock.stopTime.clone();
    else clock.currentTime = next;
  }

  /** Removes the scenario from the globe and releases the clock back to real time. */
  clear() {
    if (this.source) this.viewer.dataSources.remove(this.source, true);
    this.source = null;
    this.labels.clear();
    this.viewer.trackedEntity = undefined;
    const clock = this.viewer.clock;
    clock.shouldAnimate = false;
    clock.multiplier = DEFAULT_SPEED;
    useWorkstationStore.getState().setScenarioSpeed(DEFAULT_SPEED);
    clock.clockRange = Cesium.ClockRange.UNBOUNDED;
    clock.startTime = Cesium.JulianDate.now();
    clock.stopTime = Cesium.JulianDate.addDays(clock.startTime, 1, new Cesium.JulianDate());
    clock.currentTime = clock.startTime.clone();
  }

  follow(entityId: string | null) {
    if (!this.source || !entityId) { this.viewer.trackedEntity = undefined; return; }
    this.viewer.trackedEntity = this.source.entities.getById(entityId);
  }

  getSource() { return this.source; }
}
