/**
 * @vitest-environment jsdom
 *
 * jsdom, because `mapSources` reaches the api client, which reads `location` to work out where the
 * backend is. Nothing here makes a request; it just needs a window to exist at import time.
 */
import { describe, expect, it } from 'vitest';
import { BASE_OVERLAY, sourceIdOf, toLayer } from '@/cesium/mapSources';
import type { LayerState, MapSource } from '@/types/domain';

/**
 * What a saved map source becomes once it is a row in the Layers panel.
 *
 * All of this exists to keep one distinction alive: a layer backed by a saved source must be
 * recognisable as such from the layer alone. The panel's visibility box, opacity slider and
 * up/down buttons all decide whether to write to the server on the strength of `sourceIdOf`, so if
 * that link is ever dropped the symptom is silent — every setting appears to work, and every one
 * of them is forgotten at the next start-up.
 */

const source: MapSource = {
  id: 'src-1',
  name: 'Site imagery',
  kind: 'xyz',
  url: 'http://tiles.local/{z}/{x}/{y}.png',
  config: { maximumLevel: 18 },
  opacity: 0.6,
  visible: true,
  enabled: true,
  sort_order: 2,
};

describe('toLayer', () => {
  it('files saved sources in their own overlay, so they are visibly not workspace layers', () => {
    expect(toLayer(source).overlay_id).toBe(BASE_OVERLAY);
  });

  it('carries the source id, which is the only thing that makes panel edits persist', () => {
    expect(sourceIdOf(toLayer(source))).toBe('src-1');
  });

  it('puts the url into config, because every provider reads its address from there', () => {
    // The url is a column on the source but a config key on the layer. Losing it in translation
    // produces a provider built against an empty string, which requests the page's own origin.
    expect(toLayer(source).config.url).toBe('http://tiles.local/{z}/{x}/{y}.png');
    expect(toLayer(source).config.maximumLevel).toBe(18);
  });

  it('keeps visibility and opacity as saved rather than defaulting them', () => {
    const layer = toLayer({ ...source, visible: false, opacity: 0.25 });
    expect(layer.visible).toBe(false);
    expect(layer.opacity).toBe(0.25);
  });

  it('gives the layer an id namespaced by the source, so two ids can never collide', () => {
    expect(toLayer(source).id).toBe('source:src-1');
  });
});

describe('sourceIdOf', () => {
  it('returns null for a session layer, so nothing is written back for it', () => {
    const drawn: LayerState = {
      id: 'layer-9', name: 'Imported route', layer_type: 'geojson',
      visible: true, opacity: 1, sort_order: 0, config: {},
    };
    expect(sourceIdOf(drawn)).toBeNull();
  });

  it('returns null for a duplicate that had the link stripped', () => {
    // `duplicate` in the Layers panel clears the link on purpose: two rows sharing one backing
    // record would mean moving one slider silently moved the other.
    const copy = { ...toLayer(source), metadata: { sourceId: undefined, saved: undefined } };
    expect(sourceIdOf(copy as LayerState)).toBeNull();
  });
});
