import * as Cesium from 'cesium';
import type { CameraState } from '@/types/domain';

export class CameraManager {
  constructor(private viewer: Cesium.Viewer) {}

  flyTo(longitude: number, latitude: number, altitude = 10000, heading = 0, pitch = -45) {
    return this.viewer.camera.flyTo({
      destination: Cesium.Cartesian3.fromDegrees(longitude, latitude, altitude),
      orientation: {
        heading: Cesium.Math.toRadians(heading),
        pitch: Cesium.Math.toRadians(pitch),
        roll: 0,
      },
      duration: 1.2,
    });
  }

  home() { return this.flyTo(8.2, 46.8, 850000, 0, -70); }
  zoomIn() { this.viewer.camera.zoomIn(Math.max(this.viewer.camera.positionCartographic.height * 0.25, 100)); }
  zoomOut() { this.viewer.camera.zoomOut(Math.max(this.viewer.camera.positionCartographic.height * 0.35, 100)); }

  getState(): CameraState {
    const carto = this.viewer.camera.positionCartographic;
    return {
      longitude: Cesium.Math.toDegrees(carto.longitude),
      latitude: Cesium.Math.toDegrees(carto.latitude),
      altitude: carto.height,
      heading: Cesium.Math.toDegrees(this.viewer.camera.heading),
      pitch: Cesium.Math.toDegrees(this.viewer.camera.pitch),
      roll: Cesium.Math.toDegrees(this.viewer.camera.roll),
      scene_mode: this.viewer.scene.mode === Cesium.SceneMode.SCENE2D ? '2D' : '3D',
    };
  }

  restore(state: CameraState) {
    if (state.scene_mode === '2D') this.viewer.scene.morphTo2D(0);
    else this.viewer.scene.morphTo3D(0);
    this.viewer.camera.setView({
      destination: Cesium.Cartesian3.fromDegrees(state.longitude, state.latitude, state.altitude),
      orientation: {
        heading: Cesium.Math.toRadians(state.heading),
        pitch: Cesium.Math.toRadians(state.pitch),
        roll: Cesium.Math.toRadians(state.roll),
      },
    });
  }

  setSceneMode(mode: '2D' | '3D') {
    mode === '2D' ? this.viewer.scene.morphTo2D(0.7) : this.viewer.scene.morphTo3D(0.7);
  }

  // ------------------------------------------------------------------ orientation

  /**
   * The ground point in the middle of the screen — what the operator thinks they are looking at.
   *
   * Rotating or tilting has to happen *about* this point. Spinning the camera where it stands
   * instead sweeps the view sideways across the map: at a steep tilt, pressing "north" would move
   * the ground under the cursor by kilometres, which reads as the map jumping rather than the
   * camera turning.
   *
   * Returns undefined when the centre of the screen is sky rather than globe.
   */
  orbitCentre(): Cesium.Cartesian3 | undefined {
    const { scene } = this.viewer;
    const canvas = scene.canvas;
    const middle = new Cesium.Cartesian2(canvas.clientWidth / 2, canvas.clientHeight / 2);
    const ray = this.viewer.camera.getPickRay(middle);
    const onGlobe = ray ? scene.globe.pick(ray, scene) : undefined;
    // Falling back to the ellipsoid matters with terrain off or the horizon in view, where
    // `globe.pick` can miss while there is still obviously ground in the middle of the screen.
    return onGlobe ?? this.viewer.camera.pickEllipsoid(middle, scene.globe.ellipsoid);
  }

  /** Heading and pitch as the compass shows them, in degrees. Pitch is negative looking down. */
  orientation(): { heading: number; pitch: number } {
    return {
      heading: Cesium.Math.toDegrees(this.viewer.camera.heading),
      pitch: Cesium.Math.toDegrees(this.viewer.camera.pitch),
    };
  }

  /**
   * Points the camera at a heading and pitch while keeping the centre of the screen where it is.
   *
   * `lookAt` installs a reference frame at the target and is released immediately afterwards —
   * leaving it in place locks every later camera operation to that frame, and the globe then
   * refuses to pan at all, which looks like the map has frozen.
   */
  setOrientation(headingDegrees: number, pitchDegrees: number) {
    const target = this.orbitCentre();
    // Straight down is the useful limit; past -90° the camera flips and the view turns upside
    // down, and nothing above the horizon is worth showing on a planning map.
    const wantedPitch = Math.min(-1, Math.max(-90, pitchDegrees));
    const pitch = Cesium.Math.toRadians(wantedPitch);

    if (!target) {
      this.viewer.camera.setView({
        orientation: { heading: Cesium.Math.toRadians(headingDegrees), pitch, roll: 0 },
      });
      return;
    }

    const range = Cesium.Cartesian3.distance(this.viewer.camera.positionWC, target);

    /*
     * Corrected, because `lookAt` and `camera.heading` do not measure from the same north.
     *
     * `HeadingPitchRange` is expressed in the east-north-up frame at the *target*, while
     * `camera.heading` is read in the frame at the *camera*. Tilt the view and those two points
     * are hundreds of kilometres apart, where the meridians have visibly converged — so asking
     * for 70° and reading back 67° is not a rounding error, it is two different norths. On a
     * compass that is the whole product: the operator turns the dial to 70 and the map settles
     * three degrees off, every time, in the same direction.
     *
     * Two or three passes bring it inside a twentieth of a degree. None of this draws a frame —
     * it is camera arithmetic — so the cost is not visible.
     */
    let applied = headingDegrees;
    for (let pass = 0; pass < 4; pass++) {
      this.viewer.camera.lookAt(
        target, new Cesium.HeadingPitchRange(Cesium.Math.toRadians(applied), pitch, range),
      );
      this.viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
      const error = ((headingDegrees - this.orientation().heading + 540) % 360) - 180;
      if (Math.abs(error) < 0.05) break;
      applied += error;
    }
  }

  /** Turns the map back to north-up over about a third of a second. */
  resetNorth(): void {
    this.animateOrientation(0, this.orientation().pitch);
  }

  /** Tilts by a step, about the centre of the screen. */
  tiltBy(degrees: number) {
    const { heading, pitch } = this.orientation();
    this.animateOrientation(heading, pitch + degrees);
  }

  /**
   * Eases between two orientations on a wall-clock timer, deliberately not on the render loop.
   *
   * `requestAnimationFrame` is tied to Cesium drawing a frame, so on a machine labouring over the
   * globe the same animation takes several seconds and stutters. Stepping on a timer means the
   * turn always takes the time it says it does, however fast the scene is drawing.
   */
  private animateOrientation(heading: number, pitch: number, duration = 350) {
    const from = this.orientation();
    // Turn the short way round: easing from 350° to 0° the long way spins the map most of a full
    // circle to move ten degrees.
    let delta = ((heading - from.heading + 540) % 360) - 180;
    const started = performance.now();

    const step = () => {
      const t = Math.min(1, (performance.now() - started) / duration);
      const eased = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      this.setOrientation(from.heading + delta * eased, from.pitch + (pitch - from.pitch) * eased);
      if (t < 1) window.setTimeout(step, 16);
    };
    step();
  }
}
