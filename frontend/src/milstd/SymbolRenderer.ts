import {
  ECHELONS, colourFor, frameFamily, frameShape, parseSidc,
  type FrameFamily, type FrameShape,
} from './sidc';

/**
 * Draws a MIL-STD-2525C symbol as an SVG.
 *
 * This is the built-in renderer: it draws the frame, fill, status, echelon and the
 * headquarters/task-force/feint decorations, and puts a short label inside the frame in place of
 * the function icon. The frame is the part that carries most of the meaning at a glance —
 * affiliation from the shape and colour, dimension from whether it is open at the top or bottom —
 * and that part is exact.
 *
 * The several thousand *function* icons (the tank, the radar dish, the SAM) are a licensed
 * artwork set, not something to reproduce by hand. When the MIL-STD-2525 symbol package is
 * installed into `public/symbology/`, `SymbolPackage` composes the real artwork instead and this
 * renderer is only used as the fallback. See `docs/SYMBOLOGY.md`.
 */

const W = 200;
const H = 200;

/** Frame outline for each affiliation family and battle-dimension shape. */
function framePath(family: FrameFamily, shape: FrameShape): string {
  switch (family) {
    case 'friend':
      if (shape === 'above') return 'M 50 150 L 50 95 A 50 50 0 0 1 150 95 L 150 150';
      if (shape === 'below') return 'M 50 50 L 50 105 A 50 50 0 0 0 150 105 L 150 50';
      return 'M 50 65 L 150 65 L 150 135 L 50 135 Z';

    case 'hostile':
      if (shape === 'above') return 'M 45 140 L 100 85 L 155 140';
      if (shape === 'below') return 'M 45 60 L 100 115 L 155 60';
      return 'M 100 45 L 155 100 L 100 155 L 45 100 Z';

    case 'neutral':
      if (shape === 'above') return 'M 52 150 L 52 62 L 148 62 L 148 150';
      if (shape === 'below') return 'M 52 50 L 52 138 L 148 138 L 148 50';
      return 'M 52 52 L 148 52 L 148 148 L 52 148 Z';

    case 'unknown':
    default: {
      // Four lobes on a square. Air keeps the upper lobes, subsurface the lower ones.
      const r = 26;
      if (shape === 'above') {
        return `M 50 150 L 50 96 A ${r} ${r} 0 0 1 ${74 - r + r} 70 `
          + `A ${r} ${r} 0 0 1 126 70 A ${r} ${r} 0 0 1 150 96 L 150 150`;
      }
      if (shape === 'below') {
        return 'M 50 50 L 50 104 A 26 26 0 0 0 74 130 A 26 26 0 0 0 126 130 '
          + 'A 26 26 0 0 0 150 104 L 150 50';
      }
      return 'M 74 60 A 26 26 0 0 1 126 60 A 26 26 0 0 1 126 74 '
        + 'A 26 26 0 0 1 140 74 A 26 26 0 0 1 140 126 A 26 26 0 0 1 126 126 '
        + 'A 26 26 0 0 1 126 140 A 26 26 0 0 1 74 140 A 26 26 0 0 1 74 126 '
        + 'A 26 26 0 0 1 60 126 A 26 26 0 0 1 60 74 A 26 26 0 0 1 74 74 '
        + 'A 26 26 0 0 1 74 60 Z';
    }
  }
}

/** Whether the frame path is a closed shape that can be filled. */
const isClosed = (shape: FrameShape) => shape === 'closed';

/**
 * Echelon marks, drawn above the frame.
 *
 * Dots for team through platoon, vertical bars for company through regiment, and Xs for brigade
 * and above — which is what a staff officer actually reads to size a unit.
 */
function echelonMark(code: string, top: number): string {
  const centre = 100;
  const y = top - 14;
  const dot = (x: number) => `<circle cx="${x}" cy="${y}" r="4.5" fill="currentColor"/>`;
  const bar = (x: number) => `<rect x="${x - 2.5}" y="${y - 10}" width="5" height="20" fill="currentColor"/>`;
  const cross = (x: number) =>
    `<path d="M ${x - 7} ${y - 10} L ${x + 7} ${y + 10} M ${x + 7} ${y - 10} L ${x - 7} ${y + 10}" `
    + 'stroke="currentColor" stroke-width="5" fill="none"/>';

  const spread = (n: number, draw: (x: number) => string, gap: number) =>
    Array.from({ length: n }, (_, i) => draw(centre + (i - (n - 1) / 2) * gap)).join('');

  switch (code) {
    case 'A': return `<circle cx="${centre}" cy="${y}" r="8" stroke="currentColor" stroke-width="4" fill="none"/>`
      + `<path d="M ${centre - 7} ${y + 7} L ${centre + 7} ${y - 7}" stroke="currentColor" stroke-width="4"/>`;
    case 'B': return spread(1, dot, 16);
    case 'C': return spread(2, dot, 18);
    case 'D': return spread(3, dot, 18);
    case 'E': return spread(1, bar, 14);
    case 'F': return spread(2, bar, 16);
    case 'G': return spread(3, bar, 16);
    case 'H': return spread(1, cross, 20);
    case 'I': return spread(2, cross, 22);
    case 'J': return spread(3, cross, 22);
    case 'K': return spread(4, cross, 22);
    case 'L': return spread(5, cross, 20);
    case 'M': return spread(6, cross, 19);
    case 'N': return `<path d="M ${centre - 12} ${y} h 24 M ${centre} ${y - 12} v 24 `
      + `M ${centre - 4} ${y} h 8" stroke="currentColor" stroke-width="4" fill="none"/>`;
    default: return '';
  }
}

/** Top of the frame, so decorations can be placed above it. */
function frameTop(family: FrameFamily, shape: FrameShape): number {
  if (family === 'hostile') return shape === 'closed' ? 45 : shape === 'above' ? 85 : 60;
  if (family === 'unknown') return shape === 'below' ? 50 : 45;
  if (family === 'friend') return shape === 'above' ? 45 : shape === 'below' ? 50 : 65;
  return shape === 'below' ? 50 : 52;
}

/** Left edge of the frame, so the headquarters staff can be hung off it. */
function frameLeft(family: FrameFamily): number {
  if (family === 'hostile') return 45;
  if (family === 'unknown') return 48;
  return family === 'friend' ? 50 : 52;
}

export interface SymbolOptions {
  /** Pixel size of the square image. */
  size?: number;
  /** Short text drawn inside the frame when no function artwork is available. */
  glyph?: string;
  /** Free text drawn to the right of the frame, e.g. a unit designation. */
  label?: string;
  /** Draw without the frame, as the standard allows for cluttered displays. */
  unframed?: boolean;
}

/** Builds the SVG source for a symbol. */
export function renderSymbolSvg(code: string, options: SymbolOptions = {}): string {
  const sidc = parseSidc(code);
  const family = frameFamily(sidc.affiliation);
  const shape = frameShape(sidc.dimension);
  const colours = colourFor(sidc.affiliation);
  const planned = sidc.status === 'A';

  const path = framePath(family, shape);
  const top = frameTop(family, shape);
  const left = frameLeft(family);

  const dash = planned ? ' stroke-dasharray="14 9"' : '';
  const fill = isClosed(shape) ? colours.fill : 'none';

  const parts: string[] = [];

  if (!options.unframed) {
    // Open frames still get a fill behind them so the glyph stays readable over imagery.
    if (!isClosed(shape)) {
      parts.push(`<path d="${path} Z" fill="${colours.fill}" opacity="0.85" stroke="none"/>`);
    }
    parts.push(
      `<path d="${path}${isClosed(shape) ? '' : ''}" fill="${fill}" stroke="${colours.stroke}" `
      + `stroke-width="6" stroke-linejoin="round" stroke-linecap="round"${dash}/>`,
    );
  }

  // Headquarters staff: a vertical line down from the bottom-left corner of the frame.
  if ('ABCD'.includes(sidc.hqTaskForce)) {
    const dashed = 'CD'.includes(sidc.hqTaskForce) ? ' stroke-dasharray="10 7"' : '';
    parts.push(`<path d="M ${left} ${top} L ${left} 192" stroke="${colours.stroke}" `
      + `stroke-width="6" fill="none"${dashed}/>`);
  }
  // Task force: a bracket over the top of the frame.
  if ('BDEG'.includes(sidc.hqTaskForce)) {
    parts.push(`<path d="M 62 ${top - 30} L 62 ${top - 6} L 138 ${top - 6} L 138 ${top - 30}" `
      + `stroke="${colours.stroke}" stroke-width="6" fill="none"/>`);
  }
  // Feint or dummy: a dashed inverted V over the frame.
  if ('CDFG'.includes(sidc.hqTaskForce)) {
    parts.push(`<path d="M 55 ${top - 4} L 100 ${top - 42} L 145 ${top - 4}" `
      + `stroke="${colours.stroke}" stroke-width="5" fill="none" stroke-dasharray="10 7"/>`);
  }

  const echelon = echelonMark(sidc.modifier.length === 1 ? sidc.modifier : '-', top);
  if (echelon) parts.push(`<g color="${colours.stroke}">${echelon}</g>`);

  const glyph = options.glyph?.slice(0, 4);
  if (glyph) {
    parts.push(
      `<text x="100" y="107" text-anchor="middle" dominant-baseline="middle" `
      + `font-family="Arial, Helvetica, sans-serif" font-weight="bold" `
      + `font-size="${glyph.length > 2 ? 34 : 46}" fill="${colours.stroke}">${escapeXml(glyph)}</text>`,
    );
  }

  if (options.label) {
    parts.push(
      `<text x="162" y="107" dominant-baseline="middle" font-family="Arial, Helvetica, sans-serif" `
      + `font-size="26" fill="${colours.stroke}">${escapeXml(options.label)}</text>`,
    );
  }

  const size = options.size ?? 64;
  const width = options.label ? W * 1.8 : W;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size * (width / W)}" height="${size}" `
    + `viewBox="0 0 ${width} ${H}">${parts.join('')}</svg>`;
}

function escapeXml(value: string) {
  return value.replace(/[<>&"']/g, c =>
    ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c] as string));
}

/** The SVG as a data URL, ready for an `img` tag or a Cesium billboard. */
export function renderSymbolDataUrl(code: string, options: SymbolOptions = {}): string {
  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(renderSymbolSvg(code, options))}`;
}

/** Two or three letters to stand in for a function icon, derived from its label. */
export function glyphForLabel(label: string): string {
  const words = label.replace(/[^A-Za-z ]/g, ' ').split(/\s+/).filter(Boolean);
  if (!words.length) return '';
  if (words.length === 1) return words[0].slice(0, 3).toUpperCase();
  return words.slice(0, 3).map(w => w[0]).join('').toUpperCase();
}

/** Human-readable echelon name for a modifier character. */
export function echelonLabel(code: string) {
  return ECHELONS.find(e => e.code === code)?.label ?? 'None';
}
