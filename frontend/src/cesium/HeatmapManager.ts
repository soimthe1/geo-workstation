import * as Cesium from 'cesium';

export interface HeatPoint { longitude: number; latitude: number; weight?: number; }

export class HeatmapManager {
  private layers = new Map<string, Cesium.ImageryLayer>();
  constructor(private viewer: Cesium.Viewer) {}

  async render(id: string, points: HeatPoint[], radius = 32, opacity = 0.65) {
    this.remove(id);
    if (!points.length) return;
    const minLon = Math.min(...points.map(p => p.longitude));
    const maxLon = Math.max(...points.map(p => p.longitude));
    const minLat = Math.min(...points.map(p => p.latitude));
    const maxLat = Math.max(...points.map(p => p.latitude));
    const lonPad = Math.max((maxLon - minLon) * .08, .01);
    const latPad = Math.max((maxLat - minLat) * .08, .01);
    const west = minLon - lonPad, east = maxLon + lonPad, south = minLat - latPad, north = maxLat + latPad;

    const canvas = document.createElement('canvas');
    canvas.width = 1024; canvas.height = 768;
    const ctx = canvas.getContext('2d')!;
    ctx.globalCompositeOperation = 'lighter';
    for (const point of points) {
      const x = ((point.longitude - west) / (east - west)) * canvas.width;
      const y = (1 - (point.latitude - south) / (north - south)) * canvas.height;
      const weight = Math.max(0.05, Math.min(1, point.weight ?? 1));
      const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
      gradient.addColorStop(0, `rgba(255,255,255,${weight})`);
      gradient.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = gradient;
      ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
    }
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
    for (let i = 0; i < pixels.data.length; i += 4) {
      const a = pixels.data[i + 3];
      const t = a / 255;
      pixels.data[i] = Math.round(255 * Math.min(1, t * 1.4));
      pixels.data[i + 1] = Math.round(220 * Math.max(0, 1 - Math.abs(t - .55) * 1.8));
      pixels.data[i + 2] = Math.round(255 * (1 - t));
      pixels.data[i + 3] = Math.round(a * opacity);
    }
    ctx.putImageData(pixels, 0, 0);
    const provider = await Cesium.SingleTileImageryProvider.fromUrl(canvas.toDataURL('image/png'), {
      rectangle: Cesium.Rectangle.fromDegrees(west, south, east, north),
    });
    const layer = this.viewer.imageryLayers.addImageryProvider(provider);
    this.layers.set(id, layer);
    return layer;
  }

  remove(id: string) {
    const layer = this.layers.get(id);
    if (layer) this.viewer.imageryLayers.remove(layer, true);
    this.layers.delete(id);
  }
}
