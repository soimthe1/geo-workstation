export interface ImportedData {
  kind: 'geojson' | 'kml' | 'czml' | 'model';
  name: string;
  data: any;
}

export interface Importer {
  extensions: string[];
  import(file: File): Promise<ImportedData>;
}

class GeoJSONImporter implements Importer {
  extensions = ['geojson', 'json'];
  async import(file: File) {
    const data = JSON.parse(await file.text());
    if (!data || !['FeatureCollection', 'Feature', 'Point', 'LineString', 'Polygon', 'MultiPoint', 'MultiLineString', 'MultiPolygon'].includes(data.type)) {
      throw new Error('File is not valid GeoJSON');
    }
    return { kind: 'geojson' as const, name: file.name, data };
  }
}

class KMLImporter implements Importer {
  extensions = ['kml', 'kmz'];
  async import(file: File) { return { kind: 'kml' as const, name: file.name, data: file }; }
}

class CZMLImporter implements Importer {
  extensions = ['czml'];
  async import(file: File) {
    const data = JSON.parse(await file.text());
    if (!Array.isArray(data) || data[0]?.id !== 'document') throw new Error('CZML must be an array beginning with a document packet');
    return { kind: 'czml' as const, name: file.name, data };
  }
}

class GPXImporter implements Importer {
  extensions = ['gpx'];
  async import(file: File) {
    const xml = new DOMParser().parseFromString(await file.text(), 'application/xml');
    if (xml.querySelector('parsererror')) throw new Error('Invalid GPX XML');
    const points = [...xml.querySelectorAll('trkpt')].map(node => [Number(node.getAttribute('lon')), Number(node.getAttribute('lat')), Number(node.querySelector('ele')?.textContent || 0)]);
    if (!points.length) throw new Error('No GPX track points found');
    return { kind: 'geojson' as const, name: file.name, data: { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { source: 'GPX' }, geometry: { type: 'LineString', coordinates: points } }] } };
  }
}

class CSVImporter implements Importer {
  extensions = ['csv'];
  async import(file: File) {
    const lines = (await file.text()).trim().split(/\r?\n/);
    const headers = lines.shift()?.split(',').map(v => v.trim().toLowerCase()) || [];
    const lonIndex = headers.findIndex(v => ['lon', 'longitude', 'x'].includes(v));
    const latIndex = headers.findIndex(v => ['lat', 'latitude', 'y'].includes(v));
    if (lonIndex < 0 || latIndex < 0) throw new Error('CSV needs longitude/lon and latitude/lat columns');
    const features = lines.map((line, index) => {
      const cells = line.split(',').map(v => v.trim());
      const properties = Object.fromEntries(headers.map((h, i) => [h, cells[i]]));
      return { type: 'Feature', id: `csv-${index}`, properties, geometry: { type: 'Point', coordinates: [Number(cells[lonIndex]), Number(cells[latIndex])] } };
    });
    return { kind: 'geojson' as const, name: file.name, data: { type: 'FeatureCollection', features } };
  }
}

const importers: Importer[] = [new GeoJSONImporter(), new KMLImporter(), new CZMLImporter(), new GPXImporter(), new CSVImporter()];

export async function importFile(file: File) {
  const extension = file.name.split('.').pop()?.toLowerCase() || '';
  const importer = importers.find(item => item.extensions.includes(extension));
  if (!importer) throw new Error(`Unsupported import type: .${extension}`);
  return importer.import(file);
}
