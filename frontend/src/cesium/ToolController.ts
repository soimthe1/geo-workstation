import * as Cesium from 'cesium';
import type { ToolMode } from '@/types/domain';
import { createFrameCoalescer, useMapReadoutStore } from '@/store/mapReadoutStore';

/**
 * Lazily-evaluated pick results for a single canvas event.
 *
 * Picking is the expensive part of map interaction — `scene.pickPosition` reads back the depth
 * buffer, which stalls the GPU pipeline. Every accessor here memoises, so an event that no tool
 * inspects costs nothing, and an event inspected by several consumers is picked exactly once.
 */
export interface PickInfo {
  /** Screen-space coordinates of the event. */
  readonly screen: Cesium.Cartesian2;
  /** Terrain intersection under the cursor. Cheap: a CPU ray/tile test, no GPU readback. */
  groundPosition(): Cesium.Cartesian3 | undefined;
  /** Most accurate world position, including 3D tiles and models. Falls back to the ground pick. */
  scenePosition(): Cesium.Cartesian3 | undefined;
  /** The entity under the cursor, if the topmost primitive belongs to one. */
  entity(): Cesium.Entity | undefined;
  /** The raw `scene.pick` result. */
  picked(): unknown;
}

/** Services the controller exposes to the tools it owns. */
export interface ToolContext {
  readonly viewer: Cesium.Viewer;
  /** Suspend Cesium's own camera controls for the duration of a tool-driven drag. */
  setCameraEnabled(enabled: boolean): void;
  /** Ask the controller to switch mode, e.g. a tool returning to navigate when it completes. */
  requestMode(mode: ToolMode, hint?: string | null): void;
}

/**
 * One interaction behaviour for the map canvas.
 *
 * Only the tool matching the active mode receives input. This is what prevents a drawing click
 * from also mutating the selection, and stops ad-hoc handlers accumulating on the canvas.
 */
export interface Tool {
  /** Modes this tool serves. A tool may claim more than one (selection serves navigate + select). */
  readonly modes: readonly ToolMode[];
  attach?(context: ToolContext): void;
  activate?(mode: ToolMode): void;
  deactivate?(): void;
  onLeftClick?(pick: PickInfo): void;
  onShiftLeftClick?(pick: PickInfo): void;
  onLeftDown?(pick: PickInfo): void;
  onAltLeftDown?(pick: PickInfo): void;
  onLeftUp?(pick: PickInfo): void;
  onMouseMove?(pick: PickInfo): void;
  onRightClick?(pick: PickInfo): void;
  onDoubleClick?(pick: PickInfo): void;
  /** Return true if the tool consumed Escape; otherwise the controller returns to navigate mode. */
  onEscape?(): boolean | void;
}

const EMPTY_MOUSE = { longitude: null, latitude: null, altitude: null };

/**
 * What a one-shot capture saw: where the click landed, and what — if anything — it landed on.
 *
 * The entity matters for tools that can attach to a moving thing rather than to a patch of
 * ground. A range-and-bearing line anchored to a scenario mover re-reads on every frame of
 * playback; one anchored to the coordinate the mover happened to be at when it was clicked is a
 * line to an empty piece of hillside.
 */
export interface CapturedPick {
  position: Cesium.Cartesian3;
  entity?: Cesium.Entity;
}

/**
 * How far the pointer may travel between press and release and still count as a click.
 *
 * Clicks are synthesised from LEFT_DOWN/LEFT_UP rather than taken from Cesium's LEFT_CLICK.
 * Cesium suppresses LEFT_CLICK for a press that falls inside its double-click time window, and
 * only raises LEFT_DOUBLE_CLICK if the pair is also within its pixel tolerance. A quick pair of
 * clicks a little apart therefore produced no event at all, so vertices vanished while drawing
 * without any feedback. Owning the gesture removes that dead zone, and a movement threshold
 * still distinguishes a click from a camera drag.
 */
const CLICK_MOVE_TOLERANCE_PX = 5;

/**
 * Owns the single `ScreenSpaceEventHandler` bound to the map canvas and routes every event to
 * exactly one active tool.
 *
 * Before this existed, five handlers — selection, drawing, editing, model placement and scenario
 * waypoint capture — were all bound to the same canvas simultaneously. Cesium does not arbitrate
 * between handlers, so they all fired on every click, and the ad-hoc ones leaked.
 */
export class ToolController implements ToolContext {
  private readonly handler: Cesium.ScreenSpaceEventHandler;
  private readonly tools = new Map<ToolMode, Tool>();
  private active: Tool | null = null;
  private mode: ToolMode = 'navigate';
  private readonly moveScratch = new Cesium.Cartesian2();
  /** Where the current left-press started, used to tell a click from a drag. */
  private pressScreen: Cesium.Cartesian2 | null = null;
  private readonly scheduleMove: ReturnType<typeof createFrameCoalescer<Cesium.Cartesian2>>;
  private onModeChange?: (mode: ToolMode, hint: string | null) => void;

  /** One-shot point capture, used by "click the globe to place X" flows. */
  private pointRequest: { hint: string; resolve: (pick: CapturedPick | null) => void; previous: ToolMode } | null = null;

  constructor(readonly viewer: Cesium.Viewer) {
    this.handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);

    this.scheduleMove = createFrameCoalescer<Cesium.Cartesian2>(screen => {
      const pick = this.createPick(screen);
      this.publishReadout(pick);
      this.active?.onMouseMove?.(pick);
    });

    this.installHandlers();
    window.addEventListener('keydown', this.handleKeyDown);
  }

  // ---------------------------------------------------------------- registration

  register(tool: Tool) {
    tool.attach?.(this);
    for (const mode of tool.modes) this.tools.set(mode, tool);
    if (tool.modes.includes(this.mode)) this.active = tool;
  }

  /** Lets the manager mirror mode changes into the React store without the controller importing it. */
  observeMode(listener: (mode: ToolMode, hint: string | null) => void) {
    this.onModeChange = listener;
    listener(this.mode, null);
  }

  get currentMode(): ToolMode {
    return this.mode;
  }

  // ---------------------------------------------------------------- ToolContext

  setCameraEnabled(enabled: boolean) {
    const controller = this.viewer.scene.screenSpaceCameraController;
    controller.enableRotate = enabled;
    controller.enableTranslate = enabled;
    controller.enableTilt = enabled;
    controller.enableLook = enabled;
  }

  requestMode(mode: ToolMode, hint: string | null = null) {
    this.setMode(mode, hint);
  }

  setMode(mode: ToolMode, hint: string | null = null) {
    if (mode === this.mode) {
      this.onModeChange?.(mode, hint);
      return;
    }

    // Abandon any pending one-shot capture when the mode changes underneath it.
    if (this.pointRequest && mode !== 'pickPoint') {
      this.pointRequest.resolve(null);
      this.pointRequest = null;
    }

    this.active?.deactivate?.();
    this.setCameraEnabled(true);

    this.mode = mode;
    this.active = this.tools.get(mode) ?? null;
    this.active?.activate?.(mode);
    this.onModeChange?.(mode, hint);
  }

  /**
   * Captures a single globe click and returns its world position.
   *
   * Replaces the previous pattern of constructing a throwaway `ScreenSpaceEventHandler` per
   * placement, which leaked a handler every time the user started a placement and changed
   * their mind. Resolves with `null` if the user cancels with Escape or switches tools.
   */
  pickPointOnce(hint: string): Promise<Cesium.Cartesian3 | null> {
    return this.captureOnce(hint).then(pick => pick?.position ?? null);
  }

  /**
   * As `pickPointOnce`, but also reports what was clicked on.
   *
   * Kept as a separate entry point so the existing callers — model placement, observer placement,
   * analysis targets — keep the signature they have. They want a patch of ground and nothing
   * else, and widening their return type would make every one of them handle a case they have no
   * use for.
   */
  captureOnce(hint: string): Promise<CapturedPick | null> {
    this.pointRequest?.resolve(null);
    const previous = this.mode === 'pickPoint' ? 'navigate' : this.mode;
    return new Promise<CapturedPick | null>(resolve => {
      this.pointRequest = { hint, resolve, previous };
      this.setMode('pickPoint', hint);
    });
  }

  cancelPointPick() {
    if (!this.pointRequest) return;
    const { resolve, previous } = this.pointRequest;
    this.pointRequest = null;
    resolve(null);
    this.setMode(previous);
  }

  // ---------------------------------------------------------------- event plumbing

  private installHandlers() {
    const { ScreenSpaceEventType: Type, KeyboardEventModifier: Modifier } = Cesium;

    // Cesium dispatches modified events to their own slot, so an unmodified LEFT_CLICK
    // registration never sees Shift-clicks. Both must be registered explicitly.
    this.handler.setInputAction((event: { position: Cesium.Cartesian2 }) => {
      this.active?.onShiftLeftClick?.(this.createPick(event.position));
    }, Type.LEFT_CLICK, Modifier.SHIFT);

    this.handler.setInputAction((event: { position: Cesium.Cartesian2 }) => {
      this.pressScreen = Cesium.Cartesian2.clone(event.position, new Cesium.Cartesian2());
      this.active?.onLeftDown?.(this.createPick(event.position));
    }, Type.LEFT_DOWN);

    this.handler.setInputAction((event: { position: Cesium.Cartesian2 }) => {
      this.active?.onAltLeftDown?.(this.createPick(event.position));
    }, Type.LEFT_DOWN, Modifier.ALT);

    this.handler.setInputAction((event: { position: Cesium.Cartesian2 }) => {
      const pick = this.createPick(event.position);
      this.active?.onLeftUp?.(pick);

      // A release close to where the press landed is a click. Anything further is a drag,
      // which belongs to the camera or to whichever tool took the press.
      const press = this.pressScreen;
      this.pressScreen = null;
      if (!press || Cesium.Cartesian2.distance(press, event.position) > CLICK_MOVE_TOLERANCE_PX) return;

      if (this.resolvePointRequest(pick)) return;
      this.active?.onLeftClick?.(pick);
    }, Type.LEFT_UP);

    this.handler.setInputAction((event: { position: Cesium.Cartesian2 }) => {
      this.active?.onRightClick?.(this.createPick(event.position));
    }, Type.RIGHT_CLICK);

    this.handler.setInputAction((event: { position: Cesium.Cartesian2 }) => {
      this.active?.onDoubleClick?.(this.createPick(event.position));
    }, Type.LEFT_DOUBLE_CLICK);

    // Pointer moves are coalesced to one dispatch per animation frame. Browsers emit these
    // faster than the scene renders, and every one of them used to trigger both a pick and a
    // React state update.
    this.handler.setInputAction((movement: { endPosition: Cesium.Cartesian2 }) => {
      this.scheduleMove(Cesium.Cartesian2.clone(movement.endPosition, this.moveScratch));
    }, Type.MOUSE_MOVE);
  }

  /** Wired by CesiumManager so the controller stays free of application concerns. */
  bindShortcuts(handlers: { delete?: () => void; undo?: () => void; redo?: () => void }) {
    this.shortcuts = handlers;
  }

  private shortcuts: { delete?: () => void; undo?: () => void; redo?: () => void } = {};

  private handleKeyDown = (event: KeyboardEvent) => {
    // Never hijack keys while the user is typing in a panel or dialog.
    const target = event.target as HTMLElement | null;
    if (target && (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable)) return;

    if (event.key === 'Escape') {
      if (this.pointRequest) {
        this.cancelPointPick();
        return;
      }
      if (this.active?.onEscape?.()) return;
      this.setMode('navigate');
      return;
    }

    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      this.shortcuts.delete?.();
      return;
    }

    const modifier = event.ctrlKey || event.metaKey;
    if (!modifier) return;

    const key = event.key.toLowerCase();
    if (key === 'z' && !event.shiftKey) {
      event.preventDefault();
      this.shortcuts.undo?.();
    } else if ((key === 'z' && event.shiftKey) || key === 'y') {
      event.preventDefault();
      this.shortcuts.redo?.();
    }
  };

  private resolvePointRequest(pick: PickInfo): boolean {
    if (!this.pointRequest) return false;
    const position = pick.scenePosition();
    if (!position) return true; // Clicked off-globe; stay armed rather than silently failing.
    const { resolve, previous } = this.pointRequest;
    this.pointRequest = null;
    resolve({ position, entity: pick.entity() });
    this.setMode(previous);
    return true;
  }

  /** Builds a memoising PickInfo for one event. Nothing is picked until an accessor is called. */
  private createPick(screen: Cesium.Cartesian2): PickInfo {
    const scene = this.viewer.scene;
    const position = Cesium.Cartesian2.clone(screen, new Cesium.Cartesian2());

    let groundDone = false;
    let ground: Cesium.Cartesian3 | undefined;
    let sceneDone = false;
    let scenePos: Cesium.Cartesian3 | undefined;
    let pickDone = false;
    let pickResult: unknown;

    /**
     * Terrain intersection, with a guaranteed fallback.
     *
     * `globe.pick` only intersects tiles that are actually loaded and rendered. If imagery or
     * terrain requests are blocked, slow, or simply still in flight, it returns undefined — and
     * every click that depends on it silently does nothing. That made drawing and editing appear
     * completely dead on restricted networks.
     *
     * `camera.pickEllipsoid` is pure geometry against the WGS84 ellipsoid: no tiles, no network,
     * no depth buffer. It is less accurate over mountainous terrain but it always answers, so the
     * tool always gets a usable position.
     */
    const groundPosition = () => {
      if (groundDone) return ground;
      groundDone = true;
      const ray = this.viewer.camera.getPickRay(position);
      ground = ray ? scene.globe.pick(ray, scene) : undefined;
      if (!Cesium.defined(ground)) {
        ground = this.viewer.camera.pickEllipsoid(position, scene.globe.ellipsoid);
      }
      return ground;
    };

    const picked = () => {
      if (pickDone) return pickResult;
      pickDone = true;
      pickResult = scene.pick(position);
      return pickResult;
    };

    return {
      screen: position,
      groundPosition,
      picked,
      scenePosition: () => {
        if (sceneDone) return scenePos;
        sceneDone = true;
        if (scene.pickPositionSupported) {
          const candidate = scene.pickPosition(position);
          if (Cesium.defined(candidate)) {
            scenePos = candidate;
            return scenePos;
          }
        }
        scenePos = groundPosition();
        return scenePos;
      },
      entity: () => {
        const result = picked() as { id?: unknown } | undefined;
        return result?.id instanceof Cesium.Entity ? result.id : undefined;
      },
    };
  }

  private publishReadout(pick: PickInfo) {
    const store = useMapReadoutStore.getState();
    const position = pick.groundPosition();
    if (!position) {
      if (store.mouse.longitude !== null) store.setMouse(EMPTY_MOUSE);
      return;
    }
    const carto = Cesium.Cartographic.fromCartesian(position);
    store.setMouse({
      longitude: Cesium.Math.toDegrees(carto.longitude),
      latitude: Cesium.Math.toDegrees(carto.latitude),
      altitude: carto.height,
    });
  }

  destroy() {
    window.removeEventListener('keydown', this.handleKeyDown);
    this.scheduleMove.cancel();
    this.pointRequest?.resolve(null);
    this.pointRequest = null;
    this.active?.deactivate?.();
    this.handler.destroy();
  }
}
