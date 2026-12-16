import * as Cesium from 'cesium';

export class TimelineManager {
  constructor(private viewer: Cesium.Viewer) {}
  currentIso() { return Cesium.JulianDate.toIso8601(this.viewer.clock.currentTime); }
  startIso() { return Cesium.JulianDate.toIso8601(this.viewer.clock.startTime); }
  stopIso() { return Cesium.JulianDate.toIso8601(this.viewer.clock.stopTime); }
  setCurrent(iso: string) { this.viewer.clock.currentTime = Cesium.JulianDate.fromIso8601(iso); }
  onTick(callback: (iso: string) => void) {
    const listener = () => callback(this.currentIso());
    this.viewer.clock.onTick.addEventListener(listener);
    return () => this.viewer.clock.onTick.removeEventListener(listener);
  }
}
