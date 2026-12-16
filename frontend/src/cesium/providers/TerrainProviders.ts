import * as Cesium from 'cesium';

export type TerrainSpec =
  | { type: 'ellipsoid' }
  | { type: 'cesium-ion'; token?: string }
  | { type: 'url'; url: string };

export async function createTerrainProvider(spec: TerrainSpec): Promise<Cesium.TerrainProvider> {
  if (spec.type === 'ellipsoid') return new Cesium.EllipsoidTerrainProvider();
  if (spec.type === 'cesium-ion') {
    if (spec.token) Cesium.Ion.defaultAccessToken = spec.token;
    return Cesium.createWorldTerrainAsync();
  }
  return Cesium.CesiumTerrainProvider.fromUrl(spec.url, { requestVertexNormals: true, requestWaterMask: true });
}
