import * as Cesium from 'cesium';
import { createTerrainProvider, type TerrainSpec } from './providers/TerrainProviders';

export class TerrainManager {
  /**
   * 'DSM' when the active terrain is a surface model (an imported Copernicus DEM): its heights
   * include roofs and canopy, so line of sight and dead ground describe the surface, not bare
   * earth. The Analysis panel says so. null when bare earth or unknown.
   */
  surfaceModel: string | null = null;
  constructor(private viewer: Cesium.Viewer) {}
  async setTerrain(spec: TerrainSpec) {
    this.viewer.terrainProvider = await createTerrainProvider(spec);
    this.surfaceModel = null;
  }
  async sample(longitude: number, latitude: number, level = 12) {
    const points = [Cesium.Cartographic.fromDegrees(longitude, latitude)];
    const sampled = await Cesium.sampleTerrain(this.viewer.terrainProvider, level, points);
    return sampled[0].height ?? 0;
  }
  async sampleMostDetailed(points: Array<{ longitude: number; latitude: number }>) {
    const cartos = points.map(p => Cesium.Cartographic.fromDegrees(p.longitude, p.latitude));
    const sampled = await Cesium.sampleTerrainMostDetailed(this.viewer.terrainProvider, cartos);
    return sampled.map((p, index) => ({ ...points[index], height: p.height ?? 0 }));
  }
}
