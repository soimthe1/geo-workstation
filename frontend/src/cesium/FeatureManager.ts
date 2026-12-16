import * as Cesium from 'cesium';

export class FeatureManager {
  constructor(private viewer: Cesium.Viewer) {}
  remove(id: string) { return this.viewer.entities.removeById(id); }
  get(id: string) { return this.viewer.entities.getById(id); }
  flyTo(id: string) { const entity = this.get(id); return entity ? this.viewer.flyTo(entity) : Promise.resolve(false); }
  setVisible(id: string, visible: boolean) { const e = this.get(id); if (e) e.show = visible; }
}
