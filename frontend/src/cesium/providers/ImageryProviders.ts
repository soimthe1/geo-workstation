import * as Cesium from 'cesium';

export interface ImageryProviderSpec {
  id: string;
  name: string;
  type: 'osm' | 'xyz' | 'tms' | 'wms' | 'wmts' | 'arcgis';
  url: string;
  layers?: string;
  style?: string;
  tileMatrixSetID?: string;
  format?: string;
  parameters?: Record<string, string>;
  minimumLevel?: number;
  maximumLevel?: number;
  /** XYZ only. 'geographic' for EPSG:4326 tile pyramids (2×1 tiles at level 0), like the bundled Blue Marble. */
  tilingScheme?: 'geographic' | 'webmercator';
  /** XYZ only. [west, south, east, north] in degrees: tiles exist only inside it. */
  rectangle?: number[];
  /** Layer option: do not draw this imagery on terrain tiles coarser than this level. */
  minimumTerrainLevel?: number;
  /** Credit line text; the layer name when absent. */
  credit?: string;
}

export interface ImageryProviderAdapter {
  readonly type: ImageryProviderSpec['type'];
  create(spec: ImageryProviderSpec): Promise<Cesium.ImageryProvider>;
}

class OSMAdapter implements ImageryProviderAdapter {
  readonly type = 'osm' as const;
  async create(spec: ImageryProviderSpec) {
    return new Cesium.OpenStreetMapImageryProvider({ url: spec.url });
  }
}

class XYZAdapter implements ImageryProviderAdapter {
  readonly type = 'xyz' as const;
  async create(spec: ImageryProviderSpec) {
    return new Cesium.UrlTemplateImageryProvider({
      url: spec.url,
      minimumLevel: spec.minimumLevel ?? 0,
      maximumLevel: spec.maximumLevel,
      tilingScheme: spec.tilingScheme === 'geographic' ? new Cesium.GeographicTilingScheme() : undefined,
      rectangle: spec.rectangle?.length === 4 ? Cesium.Rectangle.fromDegrees(...(spec.rectangle as [number, number, number, number])) : undefined,
      credit: spec.credit ?? spec.name,
    });
  }
}

class TMSAdapter implements ImageryProviderAdapter {
  readonly type = 'tms' as const;
  async create(spec: ImageryProviderSpec) {
    return Cesium.TileMapServiceImageryProvider.fromUrl(spec.url, {
      minimumLevel: spec.minimumLevel ?? 0,
      maximumLevel: spec.maximumLevel,
      credit: spec.name,
    });
  }
}

class WMSAdapter implements ImageryProviderAdapter {
  readonly type = 'wms' as const;
  async create(spec: ImageryProviderSpec) {
    if (!spec.layers) throw new Error('WMS layers are required');
    return new Cesium.WebMapServiceImageryProvider({
      url: spec.url,
      layers: spec.layers,
      parameters: { transparent: 'true', format: 'image/png', ...(spec.parameters || {}) },
      credit: spec.name,
    });
  }
}

class WMTSAdapter implements ImageryProviderAdapter {
  readonly type = 'wmts' as const;
  async create(spec: ImageryProviderSpec) {
    if (!spec.layers || !spec.tileMatrixSetID) throw new Error('WMTS layer and tile matrix set are required');
    return new Cesium.WebMapTileServiceImageryProvider({
      url: spec.url,
      layer: spec.layers,
      style: spec.style || 'default',
      format: spec.format || 'image/png',
      tileMatrixSetID: spec.tileMatrixSetID,
      credit: spec.name,
    });
  }
}

class ArcGISAdapter implements ImageryProviderAdapter {
  readonly type = 'arcgis' as const;
  async create(spec: ImageryProviderSpec) {
    return Cesium.ArcGisMapServerImageryProvider.fromUrl(spec.url);
  }
}

const adapters = [new OSMAdapter(), new XYZAdapter(), new TMSAdapter(), new WMSAdapter(), new WMTSAdapter(), new ArcGISAdapter()];

export async function createImageryProvider(spec: ImageryProviderSpec): Promise<Cesium.ImageryProvider> {
  const adapter = adapters.find(a => a.type === spec.type);
  if (!adapter) throw new Error(`Unsupported imagery provider: ${spec.type}`);
  return adapter.create(spec);
}
