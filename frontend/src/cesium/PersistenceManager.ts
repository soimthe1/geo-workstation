import * as Cesium from 'cesium';
import type { ModelAsset } from '@/types/domain';

function toCoord(position: Cesium.Cartesian3): [number, number, number] {
  const c = Cesium.Cartographic.fromCartesian(position);
  return [Cesium.Math.toDegrees(c.longitude), Cesium.Math.toDegrees(c.latitude), c.height];
}

export class PersistenceManager {
  constructor(private viewer: Cesium.Viewer) {}

  serializeUserEntities() {
    const now = Cesium.JulianDate.now();
    const output: any[] = [];
    for (const entity of this.viewer.entities.values) {
      // Scene furniture never enters a workspace file. The `__` prefix is the application-wide
      // mark for it, and this is the belt to the braces of each manager choosing its own `kind`:
      // an image overlay once claimed `kind: 'drawing'` and was duly saved as a plain rectangle,
      // so reloading a workspace replaced every photograph with a cyan box.
      if (String(entity.id).startsWith('__')) continue;
      const kind = entity.properties?.kind?.getValue(now);
      if (kind === 'model') {
        const placement = entity.properties?.placement?.getValue(now);
        if (!placement) continue;
        output.push({
          id: entity.id, name: entity.name || 'Placed Model', source: 'model',
          geometry: { type: 'Point', coordinates: [placement.longitude, placement.latitude, placement.altitude] },
          properties: { kind: 'model', modelId: placement.modelId, placement }, style: {},
        });
        continue;
      }
      if (kind === 'symbol') {
        const position = entity.position?.getValue(now);
        if (!position) continue;
        const [longitude, latitude] = toCoord(position);
        output.push({
          id: entity.id, name: entity.name || 'Tactical symbol', source: 'symbol',
          geometry: { type: 'Point', coordinates: [longitude, latitude, 0] },
          properties: {
            kind: 'symbol',
            sidc: String(entity.properties?.sidc?.getValue(now) ?? ''),
            designation: String(entity.properties?.designation?.getValue(now) ?? ''),
          },
          style: {},
        });
        continue;
      }
      if (kind !== 'drawing') continue;
      const mode = entity.properties?.drawMode?.getValue(now) || 'point';
      if (entity.point && entity.position) {
        const p = entity.position.getValue(now); if (!p) continue;
        output.push({ id: entity.id, name: entity.name || `Drawing ${mode}`, source: 'drawing', geometry: { type: 'Point', coordinates: toCoord(p) }, properties: { kind: 'drawing', drawMode: mode }, style: { pointSize: entity.point.pixelSize?.getValue(now) || 10 } });
      } else if (entity.polyline) {
        const positions = entity.polyline.positions?.getValue(now) || [];
        output.push({ id: entity.id, name: entity.name || `Drawing ${mode}`, source: 'drawing', geometry: { type: 'LineString', coordinates: positions.map(toCoord) }, properties: { kind: 'drawing', drawMode: mode }, style: { width: entity.polyline.width?.getValue(now) || 3 } });
      } else if (entity.polygon) {
        const hierarchy = entity.polygon.hierarchy?.getValue(now) as Cesium.PolygonHierarchy | undefined;
        if (!hierarchy?.positions.length) continue;
        const ring = hierarchy.positions.map(toCoord); ring.push(ring[0]);
        output.push({ id: entity.id, name: entity.name || `Drawing ${mode}`, source: 'drawing', geometry: { type: 'Polygon', coordinates: [ring] }, properties: { kind: 'drawing', drawMode: mode }, style: {} });
      } else if (entity.rectangle) {
        const r = entity.rectangle.coordinates?.getValue(now); if (!r) continue;
        const west=Cesium.Math.toDegrees(r.west), east=Cesium.Math.toDegrees(r.east), south=Cesium.Math.toDegrees(r.south), north=Cesium.Math.toDegrees(r.north);
        output.push({ id: entity.id, name: entity.name || 'Drawing rectangle', source: 'drawing', geometry: { type: 'Polygon', coordinates: [[[west,south,0],[east,south,0],[east,north,0],[west,north,0],[west,south,0]]] }, properties: { kind: 'drawing', drawMode: 'rectangle' }, style: {} });
      } else if (entity.ellipse && entity.position) {
        const p=entity.position.getValue(now); if(!p) continue; const c=toCoord(p);
        output.push({ id:entity.id,name:entity.name||`Drawing ${mode}`,source:'drawing',geometry:{type:'Point',coordinates:c},properties:{kind:'drawing',drawMode:mode},style:{semiMajorAxis:entity.ellipse.semiMajorAxis?.getValue(now)||0,semiMinorAxis:entity.ellipse.semiMinorAxis?.getValue(now)||0} });
      }
    }
    return output;
  }

  restore(
    features: any[],
    models: ModelAsset[],
    modelManager: { place: Function },
    symbolManager?: { place: (sidc: string, position: { longitude: number; latitude: number }, designation?: string) => Promise<unknown> },
  ) {
    for (const feature of features) {
      if (feature.properties?.kind === 'symbol') {
        const [longitude, latitude] = feature.geometry?.coordinates ?? [];
        const sidc = feature.properties.sidc;
        if (symbolManager && sidc && Number.isFinite(longitude)) {
          void symbolManager.place(sidc, { longitude, latitude }, feature.properties.designation);
        }
        continue;
      }
      if (feature.source === 'model' && feature.geometry?.type === 'Point') {
        const modelId = feature.properties?.modelId;
        const asset = models.find(m => m.id === modelId); if (!asset) continue;
        const p = feature.properties?.placement || {};
        modelManager.place(asset, { id: feature.id, modelId, longitude: feature.geometry.coordinates[0], latitude: feature.geometry.coordinates[1], altitude: feature.geometry.coordinates[2] || 0, heading: p.heading || 0, pitch: p.pitch || 0, roll: p.roll || 0, scale: p.scale || asset.default_scale, name: feature.name });
        continue;
      }
      if (feature.source !== 'drawing') continue;
      const mode = feature.properties?.drawMode;
      if (feature.geometry?.type === 'Point') {
        const [lon,lat,alt=0]=feature.geometry.coordinates;
        if (mode === 'circle' || mode === 'ellipse') this.viewer.entities.add({ id:feature.id,name:feature.name,position:Cesium.Cartesian3.fromDegrees(lon,lat,alt),ellipse:{semiMajorAxis:feature.style?.semiMajorAxis||1000,semiMinorAxis:feature.style?.semiMinorAxis||1000,material:Cesium.Color.CYAN.withAlpha(.25),outline:true,outlineColor:Cesium.Color.CYAN},properties:{kind:'drawing',drawMode:mode} });
        else this.viewer.entities.add({ id:feature.id,name:feature.name,position:Cesium.Cartesian3.fromDegrees(lon,lat,alt),point:{pixelSize:feature.style?.pointSize||10,color:Cesium.Color.CYAN,outlineColor:Cesium.Color.WHITE,outlineWidth:2},properties:{kind:'drawing',drawMode:mode||'point'} });
      } else if (feature.geometry?.type === 'LineString') {
        this.viewer.entities.add({ id:feature.id,name:feature.name,polyline:{positions:Cesium.Cartesian3.fromDegreesArrayHeights(feature.geometry.coordinates.flat()),width:feature.style?.width||3,material:Cesium.Color.CYAN,clampToGround:true},properties:{kind:'drawing',drawMode:mode||'polyline'} });
      } else if (feature.geometry?.type === 'Polygon') {
        const ring=feature.geometry.coordinates[0].slice(0,-1); const positions=Cesium.Cartesian3.fromDegreesArrayHeights(ring.flat());
        if(mode==='rectangle') { const lons=ring.map((x:any)=>x[0]),lats=ring.map((x:any)=>x[1]); this.viewer.entities.add({id:feature.id,name:feature.name,rectangle:{coordinates:Cesium.Rectangle.fromDegrees(Math.min(...lons),Math.min(...lats),Math.max(...lons),Math.max(...lats)),material:Cesium.Color.CYAN.withAlpha(.25),outline:true,outlineColor:Cesium.Color.CYAN},properties:{kind:'drawing',drawMode:'rectangle'}}); }
        else this.viewer.entities.add({id:feature.id,name:feature.name,polygon:{hierarchy:positions,material:Cesium.Color.CYAN.withAlpha(.28),outline:true,outlineColor:Cesium.Color.CYAN},properties:{kind:'drawing',drawMode:mode||'polygon'}});
      }
    }
  }
}
