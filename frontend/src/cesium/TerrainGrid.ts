import * as Cesium from 'cesium';

/**
 * A square patch of sampled terrain heights, and the analyses that run on top of it.
 *
 * Slope shading, viewshed, dead ground, multi-observer coverage and terrain-aware routing all
 * need the same thing: elevation on a regular grid. Sampling once and sharing the result keeps a
 * single expensive terrain request serving every tool, instead of each one fetching its own.
 */
export interface GridBounds {
  west: number;
  south: number;
  east: number;
  north: number;
}

export interface Observer {
  id: string;
  longitude: number;
  latitude: number;
  /** Metres above the ground at that position. */
  height: number;
  label: string;
}

/** Trafficability classes, in the order they are displayed in the legend. */
export const SLOPE_CLASSES = [
  { max: 5, label: 'Easy going', hint: 'Any vehicle', colour: [ 66, 211, 146 ] },
  { max: 15, label: 'Passable', hint: 'Most vehicles, reduced speed', colour: [163, 210, 90 ] },
  { max: 25, label: 'Difficult', hint: 'Tracked or all-terrain only', colour: [245, 197, 66 ] },
  { max: 35, label: 'Severe', hint: 'Specialist vehicles, dismounts', colour: [232, 129, 52 ] },
  { max: Infinity, label: 'Impassable', hint: 'Dismounted climbing', colour: [214, 69, 65 ] },
] as const;

export function slopeClassIndex(degrees: number) {
  return SLOPE_CLASSES.findIndex(c => degrees <= c.max);
}

export class TerrainGrid {
  readonly heights: Float32Array;

  constructor(
    readonly bounds: GridBounds,
    readonly cols: number,
    readonly rows: number,
    heights: Float32Array,
    /** Ground distance covered by one cell, in metres. */
    readonly cellWidth: number,
    readonly cellHeight: number,
  ) {
    this.heights = heights;
  }

  index(col: number, row: number) { return row * this.cols + col; }

  heightAt(col: number, row: number) {
    if (col < 0 || row < 0 || col >= this.cols || row >= this.rows) return 0;
    return this.heights[this.index(col, row)];
  }

  longitudeAt(col: number) {
    return this.bounds.west + ((this.bounds.east - this.bounds.west) * col) / (this.cols - 1);
  }

  latitudeAt(row: number) {
    return this.bounds.south + ((this.bounds.north - this.bounds.south) * row) / (this.rows - 1);
  }

  /** Nearest cell to a geographic position, clamped to the grid. */
  cellAt(longitude: number, latitude: number) {
    const fx = (longitude - this.bounds.west) / (this.bounds.east - this.bounds.west);
    const fy = (latitude - this.bounds.south) / (this.bounds.north - this.bounds.south);
    return {
      col: Math.max(0, Math.min(this.cols - 1, Math.round(fx * (this.cols - 1)))),
      row: Math.max(0, Math.min(this.rows - 1, Math.round(fy * (this.rows - 1)))),
    };
  }

  /** Straight-line ground distance between two cells, in metres. */
  distanceBetween(a: { col: number; row: number }, b: { col: number; row: number }) {
    const dx = (a.col - b.col) * this.cellWidth;
    const dy = (a.row - b.row) * this.cellHeight;
    return Math.hypot(dx, dy);
  }

  // ---------------------------------------------------------------- slope

  /**
   * Steepest slope at a cell, in degrees.
   *
   * Uses the standard 3x3 finite-difference method, which is far less noisy than comparing a
   * cell against a single neighbour.
   */
  slopeDegrees(col: number, row: number) {
    const h = (c: number, r: number) => this.heightAt(
      Math.max(0, Math.min(this.cols - 1, c)),
      Math.max(0, Math.min(this.rows - 1, r)),
    );
    const dzdx = ((h(col + 1, row - 1) + 2 * h(col + 1, row) + h(col + 1, row + 1))
      - (h(col - 1, row - 1) + 2 * h(col - 1, row) + h(col - 1, row + 1))) / (8 * this.cellWidth);
    const dzdy = ((h(col - 1, row + 1) + 2 * h(col, row + 1) + h(col + 1, row + 1))
      - (h(col - 1, row - 1) + 2 * h(col, row - 1) + h(col + 1, row - 1))) / (8 * this.cellHeight);
    return Cesium.Math.toDegrees(Math.atan(Math.hypot(dzdx, dzdy)));
  }

  slopeField(): Float32Array {
    const out = new Float32Array(this.cols * this.rows);
    for (let row = 0; row < this.rows; row++) {
      for (let col = 0; col < this.cols; col++) out[this.index(col, row)] = this.slopeDegrees(col, row);
    }
    return out;
  }

  // ---------------------------------------------------------------- visibility

  /**
   * Which cells one observer can see.
   *
   * Walks a straight line from the observer to each cell, tracking the highest elevation angle
   * encountered. Ground that fails to rise above that running maximum is in shadow. Distant
   * ground is lowered by the horizon drop so the result respects the curve of the Earth.
   */
  visibilityFrom(observer: Observer, targetHeight = 0, maxDistance = Infinity): Uint8Array {
    const visible = new Uint8Array(this.cols * this.rows);
    const origin = this.cellAt(observer.longitude, observer.latitude);
    const eye = this.heightAt(origin.col, origin.row) + observer.height;
    const effectiveRadius = 6_371_008.8 * (4 / 3);

    for (let row = 0; row < this.rows; row++) {
      for (let col = 0; col < this.cols; col++) {
        const target = { col, row };
        const distance = this.distanceBetween(origin, target);
        if (distance > maxDistance) continue;
        if (distance === 0) { visible[this.index(col, row)] = 1; continue; }

        const steps = Math.max(2, Math.ceil(Math.max(
          Math.abs(col - origin.col), Math.abs(row - origin.row),
        )));

        let maxAngle = -Infinity;
        let clear = true;
        for (let s = 1; s <= steps; s++) {
          const fraction = s / steps;
          const sampleCol = Math.round(origin.col + (col - origin.col) * fraction);
          const sampleRow = Math.round(origin.row + (row - origin.row) * fraction);
          const sampleDistance = distance * fraction;
          if (sampleDistance === 0) continue;

          const drop = (sampleDistance * sampleDistance) / (2 * effectiveRadius);
          const isTarget = s === steps;
          const height = this.heightAt(sampleCol, sampleRow) + (isTarget ? targetHeight : 0) - drop;
          const angle = Math.atan2(height - eye, sampleDistance);

          if (isTarget) {
            clear = angle >= maxAngle;
          } else if (angle > maxAngle) {
            maxAngle = angle;
          }
        }
        if (clear) visible[this.index(col, row)] = 1;
      }
    }
    return visible;
  }

  /**
   * How many observers can see each cell.
   *
   * Zero means dead ground — hidden from every observer — which is exactly what the dead-ground
   * and coverage-gap tools need.
   */
  coverage(observers: Observer[], targetHeight = 0, maxDistance = Infinity) {
    const counts = new Uint8Array(this.cols * this.rows);
    for (const observer of observers) {
      const visible = this.visibilityFrom(observer, targetHeight, maxDistance);
      for (let i = 0; i < counts.length; i++) if (visible[i]) counts[i] += 1;
    }
    return counts;
  }

  // ---------------------------------------------------------------- routing

  /**
   * Cheapest path between two points, avoiding steep ground and, optionally, exposure.
   *
   * A* over the grid. The cost of entering a cell is its ground distance multiplied by penalties
   * for slope and for being observed, so the route bends around hills and behind cover rather
   * than taking the straight line.
   */
  findRoute(
    from: { longitude: number; latitude: number },
    to: { longitude: number; latitude: number },
    options: {
      slopeField?: Float32Array;
      exposure?: Uint8Array;
      /** Slope beyond which a cell is treated as impassable. */
      maxSlope?: number;
      /** Multiplier applied per observer that can see a cell. 0 ignores exposure. */
      exposureWeight?: number;
    } = {},
  ) {
    const slope = options.slopeField ?? this.slopeField();
    const exposure = options.exposure;
    const maxSlope = options.maxSlope ?? 35;
    const exposureWeight = options.exposureWeight ?? 0;

    const start = this.cellAt(from.longitude, from.latitude);
    const goal = this.cellAt(to.longitude, to.latitude);
    const size = this.cols * this.rows;

    const cost = new Float64Array(size).fill(Infinity);
    const cameFrom = new Int32Array(size).fill(-1);
    const closed = new Uint8Array(size);
    const startIndex = this.index(start.col, start.row);
    const goalIndex = this.index(goal.col, goal.row);
    cost[startIndex] = 0;

    // A binary heap keeps the search tractable on a 160x160 grid.
    const heap: Array<{ index: number; priority: number }> = [{ index: startIndex, priority: 0 }];
    const push = (item: { index: number; priority: number }) => {
      heap.push(item);
      let i = heap.length - 1;
      while (i > 0) {
        const parent = (i - 1) >> 1;
        if (heap[parent].priority <= heap[i].priority) break;
        [heap[parent], heap[i]] = [heap[i], heap[parent]];
        i = parent;
      }
    };
    const pop = () => {
      const top = heap[0];
      const last = heap.pop()!;
      if (heap.length) {
        heap[0] = last;
        let i = 0;
        for (;;) {
          const left = 2 * i + 1, right = left + 1;
          let smallest = i;
          if (left < heap.length && heap[left].priority < heap[smallest].priority) smallest = left;
          if (right < heap.length && heap[right].priority < heap[smallest].priority) smallest = right;
          if (smallest === i) break;
          [heap[smallest], heap[i]] = [heap[i], heap[smallest]];
          i = smallest;
        }
      }
      return top;
    };

    const heuristic = (index: number) => {
      const col = index % this.cols, row = Math.floor(index / this.cols);
      return this.distanceBetween({ col, row }, goal);
    };

    let found = false;
    while (heap.length) {
      const current = pop();
      if (closed[current.index]) continue;
      closed[current.index] = 1;
      if (current.index === goalIndex) { found = true; break; }

      const col = current.index % this.cols;
      const row = Math.floor(current.index / this.cols);

      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          if (!dc && !dr) continue;
          const nc = col + dc, nr = row + dr;
          if (nc < 0 || nr < 0 || nc >= this.cols || nr >= this.rows) continue;
          const neighbour = this.index(nc, nr);
          if (closed[neighbour]) continue;

          const cellSlope = slope[neighbour];
          if (cellSlope > maxSlope) continue; // Impassable.

          const step = Math.hypot(dc * this.cellWidth, dr * this.cellHeight);
          // Slope penalty grows quickly, so a gentle detour beats a steep shortcut.
          const slopePenalty = 1 + (cellSlope / Math.max(maxSlope, 1)) * 3;
          const exposurePenalty = exposure && exposureWeight
            ? 1 + exposure[neighbour] * exposureWeight
            : 1;
          const tentative = cost[current.index] + step * slopePenalty * exposurePenalty;

          if (tentative < cost[neighbour]) {
            cost[neighbour] = tentative;
            cameFrom[neighbour] = current.index;
            push({ index: neighbour, priority: tentative + heuristic(neighbour) });
          }
        }
      }
    }

    if (!found) return null;

    const path: Array<{ longitude: number; latitude: number; height: number; slope: number; seenBy: number }> = [];
    let index = goalIndex;
    let length = 0;
    let previous: { col: number; row: number } | null = null;
    while (index !== -1) {
      const col = index % this.cols, row = Math.floor(index / this.cols);
      if (previous) length += this.distanceBetween({ col, row }, previous);
      path.push({
        longitude: this.longitudeAt(col),
        latitude: this.latitudeAt(row),
        height: this.heightAt(col, row),
        slope: slope[index],
        seenBy: exposure ? exposure[index] : 0,
      });
      previous = { col, row };
      index = cameFrom[index];
    }
    path.reverse();

    const exposedCount = path.filter(p => p.seenBy > 0).length;
    return {
      path,
      length,
      maxSlope: path.reduce((m, p) => Math.max(m, p.slope), 0),
      exposedFraction: path.length ? exposedCount / path.length : 0,
    };
  }
}
