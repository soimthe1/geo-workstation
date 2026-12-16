/**
 * @vitest-environment jsdom
 *
 * Detecting bundled data that is not there (data/bundled is not in git).
 *
 * The case that matters is the one a status check gets wrong: the dev server answers a missing file
 * with the application page and 200, so "the request succeeded" says nothing. Each test records the
 * answer that must count as missing or present.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { missingBundled } from '@/cesium/mapSources';
import type { MapSource } from '@/types/domain';

const row = (id: string, kind: MapSource['kind'], url: string, bundled = id): MapSource => ({
  id, name: id, kind, url, config: { bundled }, opacity: 1, visible: true, enabled: true, sort_order: 0,
});

const terrain = row('terrain-world', 'terrain', '/bundled/terrain-world/');
const imagery = row('bluemarble-world', 'xyz', '/bundled/bluemarble/{z}/{x}/{y}.jpg');

function serve(answers: Record<string, { status?: number; type: string; body: string }>) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const a = answers[url] ?? { status: 404, type: 'text/plain', body: 'nope' };
    return new Response(a.body, { status: a.status ?? 200, headers: { 'content-type': a.type } });
  }));
}

afterEach(() => vi.unstubAllGlobals());

describe('missingBundled', () => {
  it('counts the SPA fallback page (200, text/html) as missing', async () => {
    serve({
      '/bundled/terrain-world/layer.json': { type: 'text/html', body: '<!doctype html><html></html>' },
      '/bundled/bluemarble/0/0/0.jpg': { type: 'text/html', body: '<!doctype html><html></html>' },
    });
    expect([...await missingBundled([terrain, imagery])].sort()).toEqual(['bluemarble-world', 'terrain-world']);
  });

  it('accepts real files', async () => {
    serve({
      '/bundled/terrain-world/layer.json': { type: 'application/json', body: '{"available": [[]]}' },
      '/bundled/bluemarble/0/0/0.jpg': { type: 'image/jpeg', body: 'jpg' },
    });
    expect(await missingBundled([terrain, imagery])).toEqual(new Set());
  });

  it('counts a 404 as missing and leaves rows that are not bundled alone', async () => {
    serve({});
    const other = { ...row('site', 'xyz', 'http://tiles.local/{z}/{x}/{y}.png'), config: {} };
    expect(await missingBundled([terrain, other])).toEqual(new Set(['terrain-world']));
  });
});
