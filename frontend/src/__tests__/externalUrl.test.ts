/**
 * @vitest-environment jsdom
 *
 * `runtime.ts` reads `location` at module load to work out the same-origin fallbacks, so importing
 * it needs a document. That is the right place for the function to live — every other environment
 * variable is resolved there — so the test brings a DOM rather than the module giving one up.
 */
import { describe, expect, it, vi } from 'vitest';
import { fillAppUrl, resolveApps, resolveExternalUrl } from '@/config/runtime';

/**
 * The rule these enforce: an unset or malformed companion URL produces no link at all.
 *
 * A toolbar button that opens `about:blank` because someone typed a host without a scheme reads as
 * a broken feature rather than an uninstalled one, and the operator has no way to tell which.
 */
describe('a link to a companion application', () => {
  it('accepts an ordinary address', () => {
    expect(resolveExternalUrl('http://apps.example.org:8080')).toBe('http://apps.example.org:8080');
    expect(resolveExternalUrl('https://wargame.example.org/coa')).toBe('https://wargame.example.org/coa');
  });

  it('treats unset, empty and whitespace as not configured', () => {
    for (const value of [undefined, '', '   ']) expect(resolveExternalUrl(value)).toBe('');
  });

  it('refuses a host with no scheme rather than producing a relative link', () => {
    // `new URL('apps.example.org:8080')` does not throw — it parses as scheme "apps.example.org" — so a naive
    // try/catch would let this through and open a tab pointing at nothing.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(resolveExternalUrl('apps.example.org:8080')).toBe('');
    expect(resolveExternalUrl('wargame.local')).toBe('');
    warn.mockRestore();
  });

  it('refuses a scheme that would execute rather than navigate', () => {
    // A config file is not a trusted source of script. `javascript:` reaching window.open would be
    // injection through .env.
    expect(resolveExternalUrl('javascript:alert(1)')).toBe('');
    expect(resolveExternalUrl('data:text/html,<script>alert(1)</script>')).toBe('');
    expect(resolveExternalUrl('file:///etc/passwd')).toBe('');
  });
});

/**
 * ui.apps is what lets a new companion app, or a new launch contract, arrive as a config edit.
 * If these break, the only way to add an app is a workstation release - the thing it exists to avoid.
 */
describe('the companion application list', () => {
  it('keeps well-formed entries in order', () => {
    const apps = resolveApps([{ name: 'Wargame', url: 'http://t:9010' }, { name: 'Sand table', url: 'http://m:8630/?lat={lat}&lon={lon}' }]);
    expect(apps.map(a => a.name)).toEqual(['Wargame', 'Sand table']);
  });

  it('drops an entry whose address is not http(s), placeholders included', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(resolveApps([{ name: 'X', url: 'javascript:{lat}' }, { name: '', url: 'http://a' }, 'junk'])).toEqual([]);
    warn.mockRestore();
  });

  it('fills the view into the link, and leaves it empty rather than inventing one when there is no view', () => {
    const url = 'http://m/?lat={lat}&lon={lon}&h={height}&id={other}';
    expect(fillAppUrl(url, { lat: 46.948, lon: 7.4474, height: 1500.4, heading: 10 }))
      .toBe('http://m/?lat=46.948000&lon=7.447400&h=1500&id={other}');
    expect(fillAppUrl(url, null)).toBe('http://m/?lat=&lon=&h=&id={other}');
  });

  it('hands an area app the region on screen, and leaves it empty when the view has none', () => {
    // A sand-table app builds its terrain from the region; a link without it opened on a default area.
    const url = 'http://m/?lat={lat}&size={size_km}&bbox={west},{south},{east},{north}';
    expect(fillAppUrl(url, { lat: 46.95, lon: 7.45, height: 9000, heading: 0, west: 7.35, south: 46.9, east: 7.55, north: 47.0, sizeKm: 20.26 }))
      .toBe('http://m/?lat=46.950000&size=20.3&bbox=7.350000,46.900000,7.550000,47.000000');
    expect(fillAppUrl(url, { lat: 46.95, lon: 7.45, height: 9e6, heading: 0 })).toBe('http://m/?lat=46.950000&size=&bbox=,,,');
  });

  it('keeps an app icon only when this application serves it', () => {
    // An icon from another host would be a request the air-gapped menu cannot rely on.
    const [local, remote] = resolveApps([{ name: 'A', url: 'http://a', icon: '/apps/a.png' }, { name: 'B', url: 'http://b', icon: '//evil/b.png' }]);
    expect(local.icon).toBe('/apps/a.png');
    expect(remote.icon).toBeUndefined();
  });
});
