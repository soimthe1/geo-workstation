import * as Cesium from 'cesium';
import { ABOVE_GROUND, ON_GROUND, circlePositions, groundPosition } from '@/cesium/markers';
import { SLOPE_CLASSES, TerrainGrid, slopeClassIndex, type GridBounds, type Observer } from './TerrainGrid';

export type { Observer } from './TerrainGrid';
export { SLOPE_CLASSES } from './TerrainGrid';

export interface RouteSegmentExposure {
  longitude: number;
  latitude: number;
  distance: number;
  /** How many observers can see this point. */
  seenBy: number;
}

export interface RouteVisibilityResult {
  points: RouteSegmentExposure[];
  totalDistance: number;
  exposedDistance: number;
  exposedFraction: number;
  /** Longest continuous stretch that is out of view, in metres. */
  longestCoveredRun: number;
}

export interface ProfileSample {
  /** Distance from the start of the route, in metres. */
  distance: number;
  height: number;
  longitude: number;
  latitude: number;
}

export interface ElevationProfile {
  samples: ProfileSample[];
  totalDistance: number;
  minHeight: number;
  maxHeight: number;
  /** Cumulative climb and descent along the route. */
  ascent: number;
  descent: number;
  /** Steepest segment, as a percentage grade. */
  maxGrade: number;
}

/**
 * Resolves ground height in metres for each point.
 *
 * Injectable so the visibility and profile maths can be unit-tested against a synthetic hill
 * rather than requiring a live terrain server.
 */
export type HeightSampler = (
  points: Array<{ longitude: number; latitude: number }>,
) => Promise<number[]>;

export interface ViewshedRay {
  bearing: number;
  /** Distance in metres to the furthest visible ground along this bearing. */
  visibleDistance: number;
  /** Point at that distance, for building the visibility boundary. */
  longitude: number;
  latitude: number;
}

export interface ViewshedResult {
  rays: ViewshedRay[];
  radius: number;
  /** Share of the sampled sector that is visible, 0..1. */
  visibleFraction: number;
  observer: { longitude: number; latitude: number; groundHeight: number };
}

export interface LineOfSightResult {
  visible: boolean;
  /** Where the terrain first blocks the view, if it does. */
  obstruction: { longitude: number; latitude: number; height: number; distance: number } | null;
  /** Metres the observer would need to gain for an unobstructed view. */
  clearanceDeficit: number;
  distance: number;
  samples: ProfileSample[];
  /** Straight sight line height at each sample, for drawing against the terrain. */
  sightLine: number[];
}

/**
 * Terrain-aware calculations over a route or a sight line.
 *
 * The previous elevation "profile" sampled only the scenario's waypoints — three waypoints gave a
 * three-point chart, which cannot show a ridge between them. Everything here densifies the input
 * first, so the terrain between the points is what actually gets measured.
 */
export class TerrainAnalysis {
  /** Mean Earth radius scaled for standard atmospheric refraction (the 4/3-Earth rule). */
  private static readonly EFFECTIVE_EARTH_RADIUS = 6_371_008.8 * (4 / 3);

  constructor(private viewer: Cesium.Viewer, sampler?: HeightSampler) {
    if (sampler) this.sampleHeights = sampler;
  }

  /** Terrain height lookup. Replaced in tests with a synthetic surface. */
  private sampleHeights: HeightSampler = async points => {
    const cartographics = points.map(p => Cesium.Cartographic.fromDegrees(p.longitude, p.latitude));
    const sampled = await Cesium.sampleTerrainMostDetailed(this.viewer.terrainProvider, cartographics);
    return sampled.map(c => c.height ?? 0);
  };

  /**
   * How far the ground falls below the observer's horizontal, at a given distance.
   *
   * Used for radial calculations such as the viewshed, where every angle is measured from one
   * observer. Ignoring it makes distant ground appear higher than it really is, so a viewshed
   * would run past the true horizon.
   */
  static curvatureDrop(distance: number) {
    return (distance * distance) / (2 * TerrainAnalysis.EFFECTIVE_EARTH_RADIUS);
  }

  /**
   * How far the Earth bulges above the straight chord joining two points.
   *
   * Used for point-to-point line of sight. It is zero at both ends and greatest in the middle,
   * which is the whole reason a long shot over apparently flat ground can still be blocked.
   * Applying the one-sided horizon drop here instead — as this originally did — pushes the sight
   * line below the target near the far end and reports a block that does not exist.
   */
  static earthBulge(distance: number, totalDistance: number) {
    return (distance * Math.max(0, totalDistance - distance)) / (2 * TerrainAnalysis.EFFECTIVE_EARTH_RADIUS);
  }

  /**
   * Visibility in every direction from an observer.
   *
   * Walks outward along each bearing tracking the highest elevation angle seen so far; ground
   * that rises above that running maximum is visible, anything below it sits in shadow. This is
   * the standard radial sweep and it is why a single ridge shadows everything behind it.
   */
  async viewshed(
    centre: { longitude: number; latitude: number },
    radius: number,
    options: { observerHeight?: number; targetHeight?: number; rays?: number; steps?: number } = {},
  ): Promise<ViewshedResult> {
    const observerHeight = options.observerHeight ?? 2;
    const targetHeight = options.targetHeight ?? 0;
    const rayCount = options.rays ?? 72;
    const steps = options.steps ?? 40;

    // Build every sample point up front so the terrain is fetched in one request.
    const points: Array<{ longitude: number; latitude: number }> = [{ ...centre }];
    const bearings: number[] = [];
    for (let r = 0; r < rayCount; r++) {
      const bearing = (360 / rayCount) * r;
      bearings.push(bearing);
      for (let s = 1; s <= steps; s++) {
        points.push(TerrainAnalysis.offset(centre, bearing, (radius * s) / steps));
      }
    }

    const heights = await this.sampleHeights(points);
    const groundHeight = heights[0];
    const eyeHeight = groundHeight + observerHeight;

    const rays: ViewshedRay[] = [];
    let visibleSamples = 0;
    let totalSamples = 0;

    for (let r = 0; r < rayCount; r++) {
      let maxAngle = -Infinity;
      let visibleDistance = 0;
      let endPoint = points[1 + r * steps];

      for (let s = 1; s <= steps; s++) {
        const index = 1 + r * steps + (s - 1);
        const distance = (radius * s) / steps;
        const apparent = heights[index] + targetHeight - TerrainAnalysis.curvatureDrop(distance);
        const angle = Math.atan2(apparent - eyeHeight, distance);

        totalSamples += 1;
        if (angle >= maxAngle) {
          maxAngle = angle;
          visibleDistance = distance;
          endPoint = points[index];
          visibleSamples += 1;
        }
      }
      rays.push({
        bearing: bearings[r],
        visibleDistance,
        longitude: endPoint.longitude,
        latitude: endPoint.latitude,
      });
    }

    return {
      rays,
      radius,
      visibleFraction: totalSamples ? visibleSamples / totalSamples : 0,
      observer: { ...centre, groundHeight },
    };
  }

  /** Point at a bearing and distance from an origin, along the ellipsoid surface. */
  static offset(from: { longitude: number; latitude: number }, bearing: number, distance: number) {
    const radius = 6_371_008.8;
    const angular = distance / radius;
    const theta = Cesium.Math.toRadians(bearing);
    const lat1 = Cesium.Math.toRadians(from.latitude);
    const lon1 = Cesium.Math.toRadians(from.longitude);

    const lat2 = Math.asin(
      Math.sin(lat1) * Math.cos(angular) + Math.cos(lat1) * Math.sin(angular) * Math.cos(theta),
    );
    const lon2 = lon1 + Math.atan2(
      Math.sin(theta) * Math.sin(angular) * Math.cos(lat1),
      Math.cos(angular) - Math.sin(lat1) * Math.sin(lat2),
    );
    return {
      longitude: Cesium.Math.toDegrees(lon2),
      latitude: Cesium.Math.toDegrees(lat2),
    };
  }

  get hasRealTerrain() {
    return !(this.viewer.terrainProvider instanceof Cesium.EllipsoidTerrainProvider);
  }

  private sightEntities: Cesium.Entity[] = [];

  /**
   * Draws the sight line on the globe: green where the view is clear, red past the blocking
   * ridge, with a marker on the obstruction itself.
   */
  drawSightLine(
    from: { longitude: number; latitude: number },
    to: { longitude: number; latitude: number },
    result: LineOfSightResult,
  ) {
    this.clearSightLine();
    const first = result.samples[0];
    const last = result.samples[result.samples.length - 1];
    const start = Cesium.Cartesian3.fromDegrees(first.longitude, first.latitude, first.height + 2);
    const end = Cesium.Cartesian3.fromDegrees(last.longitude, last.latitude, last.height + 2);

    if (result.visible || !result.obstruction) {
      this.sightEntities.push(this.viewer.entities.add({
        id: '__los_clear__',
        polyline: { positions: [start, end], width: 3, material: Cesium.Color.fromCssColorString('#42d392') },
      }));
    } else {
      const blockAt = Cesium.Cartesian3.fromDegrees(
        result.obstruction.longitude, result.obstruction.latitude, result.obstruction.height,
      );
      this.sightEntities.push(this.viewer.entities.add({
        id: '__los_visible__',
        polyline: { positions: [start, blockAt], width: 3, material: Cesium.Color.fromCssColorString('#42d392') },
      }));
      this.sightEntities.push(this.viewer.entities.add({
        id: '__los_blocked__',
        polyline: {
          positions: [blockAt, end], width: 3,
          material: new Cesium.PolylineDashMaterialProperty({ color: Cesium.Color.fromCssColorString('#ff6b6b') }),
        },
      }));
      this.sightEntities.push(this.viewer.entities.add({
        id: '__los_obstruction__',
        position: blockAt,
        point: { pixelSize: 12, color: Cesium.Color.fromCssColorString('#ff6b6b'),
                 outlineColor: Cesium.Color.WHITE, outlineWidth: 2, ...ON_GROUND },
        label: {
          text: `Blocked here\n${result.obstruction.height.toFixed(0)} m`,
          font: 'bold 12px sans-serif', fillColor: Cesium.Color.WHITE,
          outlineColor: Cesium.Color.BLACK, outlineWidth: 3,
          style: Cesium.LabelStyle.FILL_AND_OUTLINE,
          pixelOffset: new Cesium.Cartesian2(0, -22), showBackground: true,
          backgroundColor: Cesium.Color.fromCssColorString('#7a1f1c').withAlpha(0.85),
          ...ON_GROUND,
        },
      }));
    }

    // Mark the two ends so it is obvious which is which.
    for (const [label, position] of [['Observer', start], ['Target', end]] as const) {
      this.sightEntities.push(this.viewer.entities.add({
        id: `__los_${label.toLowerCase()}__`,
        position,
        point: { pixelSize: 9, color: Cesium.Color.WHITE, outlineColor: Cesium.Color.BLACK,
                 outlineWidth: 2, ...ON_GROUND },
        label: {
          text: label, font: '11px sans-serif', fillColor: Cesium.Color.WHITE,
          outlineColor: Cesium.Color.BLACK, outlineWidth: 3,
          style: Cesium.LabelStyle.FILL_AND_OUTLINE,
          pixelOffset: new Cesium.Cartesian2(0, -18),
          ...ON_GROUND,
        },
      }));
    }
  }

  private viewshedEntities: Cesium.Entity[] = [];

  /**
   * Draws the visible area as a filled boundary through the furthest visible point on each
   * bearing, with the requested radius outlined for comparison.
   */
  drawViewshed(result: ViewshedResult) {
    this.clearViewshed();
    const boundary = result.rays.map(ray =>
      Cesium.Cartesian3.fromDegrees(ray.longitude, ray.latitude));

    this.viewshedEntities.push(this.viewer.entities.add({
      id: '__viewshed_area__',
      polygon: {
        hierarchy: new Cesium.PolygonHierarchy(boundary),
        material: Cesium.Color.fromCssColorString('#42d392').withAlpha(0.35),
        outline: true,
        outlineColor: Cesium.Color.fromCssColorString('#42d392'),
        classificationType: Cesium.ClassificationType.TERRAIN,
      },
    }));

    // The requested radius, so the shadowed sectors are obvious by comparison.
    this.viewshedEntities.push(this.viewer.entities.add({
      id: '__viewshed_range__',
      polyline: {
        positions: circlePositions(result.observer, result.radius),
        width: 2, clampToGround: true,
        material: Cesium.Color.WHITE.withAlpha(0.6),
      },
    }));

    this.viewshedEntities.push(this.viewer.entities.add({
      id: '__viewshed_observer__',
      position: groundPosition(result.observer.longitude, result.observer.latitude),
      point: { pixelSize: 11, color: Cesium.Color.fromCssColorString('#ffd54a'),
               outlineColor: Cesium.Color.BLACK, outlineWidth: 2, ...ON_GROUND },
      label: {
        text: `Observer\n${(result.visibleFraction * 100).toFixed(0)}% visible`,
        font: 'bold 12px sans-serif', fillColor: Cesium.Color.WHITE,
        outlineColor: Cesium.Color.BLACK, outlineWidth: 3,
        style: Cesium.LabelStyle.FILL_AND_OUTLINE,
        pixelOffset: new Cesium.Cartesian2(0, -24), showBackground: true,
        backgroundColor: Cesium.Color.fromCssColorString('#0b1118').withAlpha(0.8),
        ...ON_GROUND,
      },
    }));
  }

  clearViewshed() {
    for (const entity of this.viewshedEntities) this.viewer.entities.remove(entity);
    this.viewshedEntities = [];
  }

  /** Concentric distance rings around a point, for range and planning work. */
  drawRangeRings(centre: { longitude: number; latitude: number }, radii: number[]) {
    this.clearRangeRings();
    radii.forEach((radius, index) => {
      this.ringEntities.push(this.viewer.entities.add({
        id: `__range_ring_${index}__`,
        polyline: {
          positions: circlePositions(centre, radius),
          width: 2, clampToGround: true,
          material: Cesium.Color.fromCssColorString('#4cb9ff').withAlpha(0.9),
        },
      }));
      // The label belongs on the ring edge, not stacked at the centre.
      const edge = TerrainAnalysis.offset(centre, 45, radius);
      this.ringEntities.push(this.viewer.entities.add({
        id: `__range_ring_label_${index}__`,
        position: groundPosition(edge.longitude, edge.latitude),
        label: {
          text: radius >= 1000 ? `${(radius / 1000).toFixed(radius % 1000 ? 1 : 0)} km` : `${radius} m`,
          font: '11px sans-serif', fillColor: Cesium.Color.WHITE,
          outlineColor: Cesium.Color.BLACK, outlineWidth: 3,
          style: Cesium.LabelStyle.FILL_AND_OUTLINE,
          showBackground: true,
          backgroundColor: Cesium.Color.fromCssColorString('#146da3').withAlpha(0.8),
          ...ON_GROUND,
        },
      }));
    });
  }

  private ringEntities: Cesium.Entity[] = [];
  private overlayLayers = new Map<string, Cesium.ImageryLayer>();
  private routeEntities: Cesium.Entity[] = [];
  private observerEntities: Cesium.Entity[] = [];
  /** Cached so several tools can share one expensive terrain fetch. */
  private cachedGrid: { key: string; grid: TerrainGrid } | null = null;

  /**
   * Samples a square of terrain into a regular grid.
   *
   * Every raster tool works from this, so the same patch is fetched once and reused while the
   * area of interest stays the same.
   */
  async sampleGrid(
    centre: { longitude: number; latitude: number },
    radiusMetres: number,
    resolution = 96,
  ): Promise<TerrainGrid> {
    const north = TerrainAnalysis.offset(centre, 0, radiusMetres);
    const east = TerrainAnalysis.offset(centre, 90, radiusMetres);
    const latSpan = Math.abs(north.latitude - centre.latitude);
    const lonSpan = Math.abs(east.longitude - centre.longitude);
    const bounds: GridBounds = {
      west: centre.longitude - lonSpan, east: centre.longitude + lonSpan,
      south: centre.latitude - latSpan, north: centre.latitude + latSpan,
    };

    const key = `${bounds.west.toFixed(5)},${bounds.south.toFixed(5)},${bounds.east.toFixed(5)},${bounds.north.toFixed(5)},${resolution}`;
    if (this.cachedGrid?.key === key) return this.cachedGrid.grid;

    const points: Array<{ longitude: number; latitude: number }> = [];
    for (let row = 0; row < resolution; row++) {
      for (let col = 0; col < resolution; col++) {
        points.push({
          longitude: bounds.west + ((bounds.east - bounds.west) * col) / (resolution - 1),
          latitude: bounds.south + ((bounds.north - bounds.south) * row) / (resolution - 1),
        });
      }
    }
    const heights = await this.sampleHeights(points);
    const grid = new TerrainGrid(
      bounds, resolution, resolution, Float32Array.from(heights),
      (radiusMetres * 2) / (resolution - 1),
      (radiusMetres * 2) / (resolution - 1),
    );
    this.cachedGrid = { key, grid };
    return grid;
  }

  /** Discards the cached patch so the next request re-samples. */
  invalidateGrid() { this.cachedGrid = null; }

  /** Paints a per-cell value as a translucent image draped over the terrain. */
  private paintOverlay(
    id: string,
    grid: TerrainGrid,
    colourAt: (index: number) => [number, number, number, number] | null,
  ) {
    this.removeOverlay(id);
    const canvas = document.createElement('canvas');
    canvas.width = grid.cols;
    canvas.height = grid.rows;
    const context = canvas.getContext('2d')!;
    const image = context.createImageData(grid.cols, grid.rows);

    for (let row = 0; row < grid.rows; row++) {
      for (let col = 0; col < grid.cols; col++) {
        const value = colourAt(grid.index(col, row));
        // Canvas rows run top-down, the grid runs south-to-north, so the row is flipped.
        const pixel = ((grid.rows - 1 - row) * grid.cols + col) * 4;
        if (!value) { image.data[pixel + 3] = 0; continue; }
        image.data[pixel] = value[0];
        image.data[pixel + 1] = value[1];
        image.data[pixel + 2] = value[2];
        image.data[pixel + 3] = value[3];
      }
    }
    context.putImageData(image, 0, 0);

    return Cesium.SingleTileImageryProvider.fromUrl(canvas.toDataURL('image/png'), {
      rectangle: Cesium.Rectangle.fromDegrees(
        grid.bounds.west, grid.bounds.south, grid.bounds.east, grid.bounds.north),
    }).then(provider => {
      const layer = this.viewer.imageryLayers.addImageryProvider(provider);
      layer.alpha = 0.6;
      this.overlayLayers.set(id, layer);
      return layer;
    });
  }

  removeOverlay(id: string) {
    const layer = this.overlayLayers.get(id);
    if (layer) this.viewer.imageryLayers.remove(layer, true);
    this.overlayLayers.delete(id);
  }

  clearOverlays() {
    for (const id of [...this.overlayLayers.keys()]) this.removeOverlay(id);
  }

  /** Shades the ground by steepness, banded into trafficability classes. */
  async showSlope(grid: TerrainGrid) {
    const slope = grid.slopeField();
    await this.paintOverlay('slope', grid, index => {
      const klass = SLOPE_CLASSES[slopeClassIndex(slope[index])];
      return [klass.colour[0], klass.colour[1], klass.colour[2], 200];
    });
    // Summarise how much of the area falls in each class.
    const totals = new Array(SLOPE_CLASSES.length).fill(0);
    for (let i = 0; i < slope.length; i++) totals[slopeClassIndex(slope[i])] += 1;
    return SLOPE_CLASSES.map((klass, i) => ({
      label: klass.label, hint: klass.hint, colour: klass.colour,
      fraction: totals[i] / slope.length,
    }));
  }

  /** Shades ground that no observer can see. */
  async showDeadGround(grid: TerrainGrid, observers: Observer[], targetHeight: number) {
    const counts = grid.coverage(observers, targetHeight);
    let hidden = 0;
    await this.paintOverlay('coverage', grid, index => {
      if (counts[index] === 0) { hidden += 1; return [214, 69, 65, 190]; }
      return null;
    });
    return { hiddenFraction: hidden / counts.length, counts };
  }

  /** Shades ground by how many observers can see it. */
  async showCoverage(grid: TerrainGrid, observers: Observer[], targetHeight: number) {
    const counts = grid.coverage(observers, targetHeight);
    const palette: Array<[number, number, number]> = [
      [214, 69, 65],   // seen by nobody
      [245, 197, 66],  // one observer
      [163, 210, 90],  // two
      [66, 211, 146],  // three or more
    ];
    const tally = [0, 0, 0, 0];
    await this.paintOverlay('coverage', grid, index => {
      const seen = Math.min(counts[index], 3);
      tally[seen] += 1;
      const colour = palette[seen];
      return [colour[0], colour[1], colour[2], seen === 0 ? 190 : 150];
    });
    return {
      counts,
      bands: tally.map((n, i) => ({
        seenBy: i, label: i === 0 ? 'Not covered' : i === 3 ? 'Seen by 3 or more' : `Seen by ${i}`,
        colour: palette[i], fraction: n / counts.length,
      })),
    };
  }

  /** Marks observer positions on the globe. */
  showObservers(observers: Observer[]) {
    this.clearObservers();
    for (const observer of observers) {
      this.observerEntities.push(this.viewer.entities.add({
        id: `__observer_${observer.id}__`,
        position: Cesium.Cartesian3.fromDegrees(observer.longitude, observer.latitude, observer.height),
        point: { pixelSize: 12, color: Cesium.Color.fromCssColorString('#ffd54a'),
                 outlineColor: Cesium.Color.BLACK, outlineWidth: 2, ...ABOVE_GROUND },
        label: {
          text: `${observer.label}\n+${observer.height} m`,
          font: 'bold 11px sans-serif', fillColor: Cesium.Color.WHITE,
          outlineColor: Cesium.Color.BLACK, outlineWidth: 3,
          style: Cesium.LabelStyle.FILL_AND_OUTLINE,
          pixelOffset: new Cesium.Cartesian2(0, -22), showBackground: true,
          backgroundColor: Cesium.Color.fromCssColorString('#0b1118').withAlpha(0.8),
          ...ABOVE_GROUND,
        },
      }));
    }
  }

  clearObservers() {
    for (const entity of this.observerEntities) this.viewer.entities.remove(entity);
    this.observerEntities = [];
  }

  /**
   * Works out which parts of a route are in view of any observer.
   *
   * Each sampled point along the route is tested against every observer; the first one that can
   * see it marks that point exposed.
   */
  async routeVisibility(
    route: Array<{ longitude: number; latitude: number }>,
    observers: Observer[],
    targetHeight = 2,
    spacing = 100,
  ): Promise<RouteVisibilityResult> {
    const dense = TerrainAnalysis.densify(route, spacing, 250);
    const heights = await this.sampleHeights(dense);

    const points: RouteSegmentExposure[] = [];
    let distance = 0;
    for (let i = 0; i < dense.length; i++) {
      if (i > 0) {
        distance += new Cesium.EllipsoidGeodesic(
          Cesium.Cartographic.fromDegrees(dense[i - 1].longitude, dense[i - 1].latitude),
          Cesium.Cartographic.fromDegrees(dense[i].longitude, dense[i].latitude),
        ).surfaceDistance;
      }
      points.push({ ...dense[i], distance, seenBy: 0 });
    }

    for (const observer of observers) {
      for (let i = 0; i < points.length; i++) {
        const result = await this.lineOfSight(
          { longitude: observer.longitude, latitude: observer.latitude },
          { longitude: points[i].longitude, latitude: points[i].latitude },
          observer.height, targetHeight, 120,
        );
        if (result.visible) points[i].seenBy += 1;
      }
    }

    let exposedDistance = 0;
    let longestCoveredRun = 0;
    let currentRun = 0;
    for (let i = 1; i < points.length; i++) {
      const leg = points[i].distance - points[i - 1].distance;
      if (points[i].seenBy > 0) {
        exposedDistance += leg;
        longestCoveredRun = Math.max(longestCoveredRun, currentRun);
        currentRun = 0;
      } else {
        currentRun += leg;
      }
    }
    longestCoveredRun = Math.max(longestCoveredRun, currentRun);

    const totalDistance = points.at(-1)?.distance ?? 0;
    void heights;
    return {
      points, totalDistance, exposedDistance,
      exposedFraction: totalDistance ? exposedDistance / totalDistance : 0,
      longestCoveredRun,
    };
  }

  /** Draws a route coloured by exposure: red where it can be seen, green where it cannot. */
  drawRouteExposure(result: RouteVisibilityResult) {
    this.clearRoute();
    let run: RouteSegmentExposure[] = [];
    let runExposed = result.points[0]?.seenBy > 0;

    const flush = () => {
      if (run.length < 2) { run = []; return; }
      this.routeEntities.push(this.viewer.entities.add({
        polyline: {
          positions: run.map(p => Cesium.Cartesian3.fromDegrees(p.longitude, p.latitude)),
          width: 6, clampToGround: true,
          material: Cesium.Color.fromCssColorString(runExposed ? '#d64541' : '#42d392'),
        },
      }));
      run = [];
    };

    for (const point of result.points) {
      const exposed = point.seenBy > 0;
      if (exposed !== runExposed && run.length) {
        const last = run[run.length - 1];
        flush();
        run = [last];
        runExposed = exposed;
      }
      run.push(point);
    }
    flush();
  }

  /** Draws a computed route, with its start and end marked. */
  drawRoute(path: Array<{ longitude: number; latitude: number }>, colour = '#4cb9ff') {
    this.clearRoute();
    this.routeEntities.push(this.viewer.entities.add({
      id: '__planned_route__',
      polyline: {
        positions: path.map(p => Cesium.Cartesian3.fromDegrees(p.longitude, p.latitude)),
        width: 5, clampToGround: true,
        material: Cesium.Color.fromCssColorString(colour),
      },
    }));
    for (const [label, point] of [['Start', path[0]], ['End', path.at(-1)!]] as const) {
      this.routeEntities.push(this.viewer.entities.add({
        position: groundPosition(point.longitude, point.latitude),
        point: { pixelSize: 10, color: Cesium.Color.WHITE, outlineColor: Cesium.Color.BLACK,
                 outlineWidth: 2, ...ON_GROUND },
        label: {
          text: label, font: '11px sans-serif', fillColor: Cesium.Color.WHITE,
          outlineColor: Cesium.Color.BLACK, outlineWidth: 3,
          style: Cesium.LabelStyle.FILL_AND_OUTLINE,
          pixelOffset: new Cesium.Cartesian2(0, -18),
          ...ON_GROUND,
        },
      }));
    }
  }

  clearRoute() {
    for (const entity of this.routeEntities) this.viewer.entities.remove(entity);
    this.routeEntities = [];
  }

  /** Removes every overlay, marker and line this class has drawn. */
  clearAll() {
    this.clearOverlays();
    this.clearRoute();
    this.clearObservers();
    this.clearSightLine();
    this.clearViewshed();
    this.clearRangeRings();
  }

  clearRangeRings() {
    for (const entity of this.ringEntities) this.viewer.entities.remove(entity);
    this.ringEntities = [];
  }

  clearSightLine() {
    for (const entity of this.sightEntities) this.viewer.entities.remove(entity);
    this.sightEntities = [];
  }

  /** Walks the route inserting intermediate points so no gap exceeds `spacing` metres. */
  static densify(points: Array<{ longitude: number; latitude: number }>, spacing: number, limit = 400) {
    if (points.length < 2) return points.map(p => ({ ...p }));

    const carto = points.map(p => Cesium.Cartographic.fromDegrees(p.longitude, p.latitude));
    let total = 0;
    const legs: number[] = [];
    for (let i = 1; i < carto.length; i++) {
      const length = new Cesium.EllipsoidGeodesic(carto[i - 1], carto[i]).surfaceDistance;
      legs.push(length);
      total += length;
    }

    // Keep the sample count bounded; terrain requests are the expensive part.
    const step = Math.max(spacing, total / limit);
    const out: Array<{ longitude: number; latitude: number }> = [];

    for (let i = 1; i < carto.length; i++) {
      const geodesic = new Cesium.EllipsoidGeodesic(carto[i - 1], carto[i]);
      const legLength = legs[i - 1];
      const count = Math.max(1, Math.floor(legLength / step));
      for (let k = 0; k < count; k++) {
        const point = geodesic.interpolateUsingFraction(k / count);
        out.push({
          longitude: Cesium.Math.toDegrees(point.longitude),
          latitude: Cesium.Math.toDegrees(point.latitude),
        });
      }
    }
    out.push({ ...points[points.length - 1] });
    return out;
  }

  /** Samples terrain height along a route and derives climb, descent and steepest grade. */
  async profile(points: Array<{ longitude: number; latitude: number }>, spacing = 50): Promise<ElevationProfile> {
    const dense = TerrainAnalysis.densify(points, spacing);
    const heights = await this.sampleHeights(dense);

    const samples: ProfileSample[] = [];
    let distance = 0;
    let ascent = 0;
    let descent = 0;
    let maxGrade = 0;

    for (let i = 0; i < dense.length; i++) {
      if (i > 0) {
        const leg = new Cesium.EllipsoidGeodesic(
          Cesium.Cartographic.fromDegrees(dense[i - 1].longitude, dense[i - 1].latitude),
          Cesium.Cartographic.fromDegrees(dense[i].longitude, dense[i].latitude),
        ).surfaceDistance;
        distance += leg;
        const rise = heights[i] - heights[i - 1];
        if (rise > 0) ascent += rise; else descent -= rise;
        if (leg > 1) maxGrade = Math.max(maxGrade, Math.abs(rise / leg) * 100);
      }
      samples.push({
        distance,
        height: heights[i],
        longitude: dense[i].longitude,
        latitude: dense[i].latitude,
      });
    }

    return {
      samples,
      totalDistance: distance,
      minHeight: heights.length ? Math.min(...heights) : 0,
      maxHeight: heights.length ? Math.max(...heights) : 0,
      ascent,
      descent,
      maxGrade,
    };
  }

  /**
   * Determines whether an observer can see a target across the terrain.
   *
   * Compares the ground at each step against the straight sight line, correcting for the drop of
   * the horizon over distance so a long shot is not reported clear when the target is in fact
   * below the curve.
   */
  async lineOfSight(
    from: { longitude: number; latitude: number },
    to: { longitude: number; latitude: number },
    observerHeight = 2,
    targetHeight = 2,
    spacing = 30,
  ): Promise<LineOfSightResult> {
    const dense = TerrainAnalysis.densify([from, to], spacing, 300);
    const heights = await this.sampleHeights(dense);

    const total = new Cesium.EllipsoidGeodesic(
      Cesium.Cartographic.fromDegrees(from.longitude, from.latitude),
      Cesium.Cartographic.fromDegrees(to.longitude, to.latitude),
    ).surfaceDistance;

    const eyeHeight = heights[0] + observerHeight;
    const aimHeight = heights[heights.length - 1] + targetHeight;

    const samples: ProfileSample[] = [];
    const sightLine: number[] = [];
    let distance = 0;
    let obstruction: LineOfSightResult['obstruction'] = null;
    let clearanceDeficit = 0;

    for (let i = 0; i < dense.length; i++) {
      if (i > 0) {
        distance += new Cesium.EllipsoidGeodesic(
          Cesium.Cartographic.fromDegrees(dense[i - 1].longitude, dense[i - 1].latitude),
          Cesium.Cartographic.fromDegrees(dense[i].longitude, dense[i].latitude),
        ).surfaceDistance;
      }
      const fraction = total > 0 ? distance / total : 0;
      // A straight line between eye and aim point, compared against ground that has been raised
      // by the Earth's bulge. The bulge is zero at both ends, so the line still meets the target.
      const lineHeight = eyeHeight + (aimHeight - eyeHeight) * fraction;
      const groundHeight = heights[i] + TerrainAnalysis.earthBulge(distance, total);

      sightLine.push(lineHeight);
      samples.push({
        distance,
        height: groundHeight,
        longitude: dense[i].longitude,
        latitude: dense[i].latitude,
      });

      const deficit = groundHeight - lineHeight;
      if (i > 0 && i < dense.length - 1 && deficit > 0) {
        if (!obstruction) {
          obstruction = {
            longitude: dense[i].longitude,
            latitude: dense[i].latitude,
            height: groundHeight,
            distance,
          };
        }
        clearanceDeficit = Math.max(clearanceDeficit, deficit);
      }
    }

    return { visible: obstruction === null, obstruction, clearanceDeficit, distance, samples, sightLine };
  }

}
