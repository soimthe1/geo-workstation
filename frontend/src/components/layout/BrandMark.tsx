import type { CSSProperties } from 'react';
import { brand, BRAND_LOGO } from '@/brand';

/**
 * The application's identity mark: logo.png from the brand folder (branding/README.md), used as
 * supplied. Brand kits ship raster crops, so this is an image rather than an inline SVG; it is not
 * redrawn here, because a hand-traced copy of a logo is a new logo nobody approved.
 */
export function BrandMark({ size = 26 }: { size?: number }) {
  return (
    <img src={BRAND_LOGO} width={size} height={size} alt={brand.name}
      style={{ width: size, height: size, borderRadius: Math.round(size / 5) }}/>
  );
}

/**
 * The one busy indicator: the same supplied icon, breathing, inside a teal arc that orbits it
 * (`.brand-loader` in index.css). The ring is drawn around the image rather than into it - the
 * kit is raster, and animating parts of it would mean redrawing it. `onAccent`: on a button filled
 * with the accent a teal arc is invisible, so it takes the ink colour instead.
 */
export function BrandLoader({ size = 14, label = 'Loading', onAccent = false }: { size?: number; label?: string; onAccent?: boolean }) {
  const ring = Math.max(1.5, size * 0.1);
  return (
    <span className="brand-loader" role="img" aria-label={label} title={label}
      style={{ width: size, height: size, '--ring': `${ring}px`, '--gap': `${Math.max(1.5, size * 0.14)}px`, ...(onAccent && { '--accent': 'var(--accent-ink)' }) } as CSSProperties}>
      <img src={BRAND_LOGO} alt="" width={size} height={size}/>
    </span>
  );
}
