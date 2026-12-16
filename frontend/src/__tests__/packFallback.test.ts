/**
 * @vitest-environment jsdom
 *
 * jsdom for the same reason as mapSources.test.ts: the api client reads `location` at import time.
 */
import { describe, expect, it } from 'vitest';
import { bestTerrain } from '@/cesium/mapSources';
import type { MapSource } from '@/types/domain';

const terrain = (id: string, sort_order: number, priority?: number) =>
  ({ id, kind: 'terrain', sort_order, config: priority === undefined ? {} : { priority } }) as unknown as MapSource;

describe('bestTerrain', () => {
  it('prefers the most detailed pack when the saved one has not been copied to this machine', () => {
    const picked = bestTerrain([terrain('etopo', -30, 10), terrain('copernicus', 0, 20), terrain('hand-configured', -40)]);
    expect(picked?.id).toBe('copernicus');
  });

  it('falls back to panel order when nothing states a priority, and to nothing when there is no terrain', () => {
    expect(bestTerrain([terrain('b', 5), terrain('a', 1)])?.id).toBe('a');
    expect(bestTerrain([{ id: 'img', kind: 'xyz', sort_order: 0, config: {} } as unknown as MapSource])).toBeUndefined();
  });
});
