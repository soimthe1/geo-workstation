import { colourFor, parseSidc, type Sidc } from './sidc';
import { renderSymbolDataUrl, type SymbolOptions } from './SymbolRenderer';

/**
 * Real MIL-STD-2525 artwork, composed the way NASA WorldWind's icon retriever does it.
 *
 * A symbol is a stack of images, all 128x128 and already aligned with each other:
 *
 *   fill      the coloured interior, by affiliation and battle dimension
 *   frame     the outline over it, which also carries the status (solid or dashed)
 *   icon      the function — the tank, the radar, the SAM battery
 *   modifier  echelon above the frame, mobility below it
 *
 * Because the artwork is a licensed set it is not committed to this repository; it is installed
 * once by `dev.ps1 symbology`, which expands the archive into `frontend/public/symbology/` and
 * runs `scripts/index_symbology.mjs` to write the `index.json` this class reads.
 *
 * Everything here is offline. Nothing is fetched from the internet at any point.
 */

/** File name (without extension) mapped to its path relative to the package root. */
export type ArtworkGroup = Record<string, string>;

export interface SymbolPackageIndex {
  /** Where the unpacked package lives, relative to the site root. */
  root: string;
  version?: number;
  icons: ArtworkGroup | string[];
  fills?: ArtworkGroup | string[];
  frames?: ArtworkGroup | string[];
  modifiers?: ArtworkGroup | string[];
  source?: string;
  generatedAt?: string;
}

const INDEX_URL = '/symbology/index.json';

/** The package draws its frames on a 128 pixel square. */
const CANVAS = 128;

/**
 * Where the frame sits inside that square, measured from the package's own artwork.
 *
 * Echelon marks hang above the frame and mobility marks below it, and the package ships those
 * marks with no placement information — so these two numbers come from the alpha bounds of the
 * ground-unit frame rather than from guesswork.
 */
const FRAME_TOP = 25;
const FRAME_BOTTOM = 103;
const FRAME_LEFT = 8;

/**
 * The colour of everything that is not the fill.
 *
 * The standard draws a filled symbol's frame outline, function icon and modifiers in black over
 * the affiliation-coloured interior. Only the fill carries the colour.
 */
const INK = '#000000';

const pad15 = (value: string) => (value + '-'.repeat(15)).slice(0, 15).toLowerCase();

/**
 * The class of ground symbol, which the fill and frame artwork distinguishes.
 *
 * Ground units, equipment and installations have different frame shapes, and the package encodes
 * that as the first character of the function id in the fill and frame file names.
 */
const groundClass = (sidc: Sidc) => {
  if (sidc.dimension.toLowerCase() !== 'g') return '-';
  const first = sidc.functionId[0]?.toLowerCase() ?? '-';
  return 'eiu'.includes(first) ? first : '-';
};

/**
 * Candidate file names for each layer, most specific first.
 *
 * Kept as pure functions so the naming can be checked against the real package in a unit test
 * rather than only being discovered when a symbol silently fails to draw.
 */
export const artworkKeys = {
  icon(sidc: Sidc): string[] {
    const fn = sidc.functionId.toLowerCase();
    if (fn === '------') return [];
    const s = sidc.scheme.toLowerCase();
    const a = sidc.affiliation.toLowerCase();
    const d = sidc.dimension.toLowerCase();
    return [
      pad15(s + a + d + sidc.status.toLowerCase() + fn),
      pad15(s + a + d + 'p' + fn),
      // Some schemes store one affiliation-neutral icon rather than four.
      pad15(s + '-' + d + '-' + fn),
    ];
  },

  fill(sidc: Sidc): string[] {
    const a = sidc.affiliation.toLowerCase();
    const d = sidc.dimension.toLowerCase();
    return [
      pad15('-' + a + d + '-' + groundClass(sidc)),
      pad15('-' + a + d),
      pad15('-' + a),
    ];
  },

  frame(sidc: Sidc): string[] {
    const a = sidc.affiliation.toLowerCase();
    const d = sidc.dimension.toLowerCase();
    const s = sidc.status.toLowerCase() === 'a' ? 'a' : 'p';
    return [
      pad15('-' + a + d + s + groundClass(sidc)),
      pad15('-' + a + d + s),
      pad15('-' + a + '-' + s),
    ];
  },

  /**
   * The marks drawn around the frame, as separate layers.
   *
   * Positions 11 and 12 are one field in the standard but several drawings on screen, and the
   * package does not ship every combination. It has echelon alone (`-f`), task force with an
   * echelon baked in (`ef`), feint (`f-`) and mobility (`mq`) — but nothing at all for a
   * headquarters, whose staff is a line drawn from the frame rather than a stamp.
   *
   * Naively joining the two positions therefore produced keys like `af` that match nothing, and a
   * symbol given both a headquarters and an echelon lost the echelon entirely.
   */
  modifiers(sidc: Sidc): Array<{ candidates: string[]; place: 'above' | 'below' }> {
    const layers: Array<{ candidates: string[]; place: 'above' | 'below' }> = [];
    const withVariants = (name: string) =>
      [name, `${name}_114`, `${name}_119`, `${name}_93`, `${name}_88`];

    // Mobility occupies both positions on its own and hangs under the frame.
    if (sidc.modifier.length === 2) {
      layers.push({ candidates: withVariants(sidc.modifier.toLowerCase()), place: 'below' });
      return layers;
    }

    const hq = sidc.hqTaskForce.toUpperCase();
    const echelon = sidc.modifier.toUpperCase();
    const taskForce = 'BDEG'.includes(hq);

    if (echelon !== '-' || taskForce) {
      // The task-force bracket and the echelon are one image, so they are asked for together.
      const prefix = taskForce ? 'e' : '-';
      const suffix = echelon === '-' ? '-' : echelon.toLowerCase();
      layers.push({ candidates: withVariants(`${prefix}${suffix}`), place: 'above' });
    }

    // Feint or dummy: the dashed chevron over the symbol.
    if ('CDFG'.includes(hq)) layers.push({ candidates: withVariants('f-'), place: 'above' });

    return layers;
  },

  /** Whether this code needs a headquarters staff, which the package has no artwork for. */
  needsHeadquartersStaff(sidc: Sidc) {
    return 'ABCD'.includes(sidc.hqTaskForce.toUpperCase());
  },
};

/** Normalises an old bare-name index into the name-to-path form. */
function asGroup(value: ArtworkGroup | string[] | undefined, folder: string): ArtworkGroup {
  if (!value) return {};
  if (Array.isArray(value)) {
    // Version 1 indexes stored names only, which produced URLs that 404 for a package that
    // nests its artwork. Assume the flat layout so such an index still resolves something.
    return Object.fromEntries(value.map(name => [name.toLowerCase(), `${folder}/${name}.png`]));
  }
  return value;
}

export class SymbolPackage {
  private static loading: Promise<SymbolPackage | null> | null = null;
  private static current: SymbolPackage | null = null;

  readonly icons: ArtworkGroup;
  readonly fills: ArtworkGroup;
  readonly frames: ArtworkGroup;
  readonly modifiers: ArtworkGroup;

  private constructor(readonly index: SymbolPackageIndex) {
    this.icons = asGroup(index.icons, 'icons');
    this.fills = asGroup(index.fills, 'fills');
    this.frames = asGroup(index.frames, 'frames');
    this.modifiers = asGroup(index.modifiers, 'modifiers');
  }

  static get available() { return SymbolPackage.current !== null; }
  static get loaded() { return SymbolPackage.current; }

  /**
   * Looks for an installed package. Resolves to null when there is none, which is the normal
   * state on a fresh checkout and is not an error.
   */
  static load(): Promise<SymbolPackage | null> {
    if (SymbolPackage.loading) return SymbolPackage.loading;
    SymbolPackage.loading = (async () => {
      try {
        const response = await fetch(INDEX_URL, { cache: 'no-cache' });
        if (!response.ok) return null;
        const index = await response.json() as SymbolPackageIndex;
        const loaded = new SymbolPackage(index);
        if (!Object.keys(loaded.icons).length) return null;
        SymbolPackage.current = loaded;
        return loaded;
      } catch {
        // No package installed, or the dev server answered the SPA fallback with HTML.
        return null;
      }
    })();
    return SymbolPackage.loading;
  }

  static reset() {
    SymbolPackage.current = null;
    SymbolPackage.loading = null;
  }

  private resolve(group: ArtworkGroup, candidates: string[]): string | null {
    for (const candidate of candidates) {
      const path = group[candidate];
      if (path) return `${this.index.root}/${path}`;
    }
    return null;
  }

  iconFor(code: string) { return this.resolve(this.icons, artworkKeys.icon(parseSidc(code))); }
  fillFor(code: string) { return this.resolve(this.fills, artworkKeys.fill(parseSidc(code))); }
  frameFor(code: string) { return this.resolve(this.frames, artworkKeys.frame(parseSidc(code))); }
  /** Resolved modifier layers for a code, in draw order. */
  modifierLayersFor(code: string) {
    return artworkKeys.modifiers(parseSidc(code))
      .map(layer => ({ url: this.resolve(this.modifiers, layer.candidates), place: layer.place }))
      .filter((layer): layer is { url: string; place: 'above' | 'below' } => layer.url !== null);
  }

  /** The first modifier image, kept for callers that only want to know whether there is one. */
  modifierFor(code: string) { return this.modifierLayersFor(code)[0]?.url ?? null; }

  /** Whether the package can draw this function, rather than the fallback renderer. */
  hasIconFor(code: string) { return this.iconFor(code) !== null; }

  /** Whether the package supplies the frame and fill, so they need not be drawn. */
  get drawsFrames() {
    return Object.keys(this.frames).length > 0 && Object.keys(this.fills).length > 0;
  }

  /**
   * Every function id the package can draw for a scheme and dimension.
   *
   * This is what gives the cascading dropdowns their contents, so the panel offers exactly the
   * symbols the installed artwork supports and nothing it cannot draw.
   */
  functionIds(scheme: string, dimension: string): string[] {
    const wantedScheme = scheme.toLowerCase();
    const wantedDimension = dimension.toLowerCase();
    const seen = new Set<string>();
    for (const name of Object.keys(this.icons)) {
      if (name.length < 10) continue;
      if (name[0] !== wantedScheme && name[0] !== '-') continue;
      if (name[2] !== wantedDimension && name[2] !== '-') continue;
      seen.add(name.slice(4, 10).toUpperCase());
    }
    return [...seen].sort();
  }

  get iconCount() { return Object.keys(this.icons).length; }
}

const loadImage = (src: string) => new Promise<HTMLImageElement | null>(resolve => {
  const image = new Image();
  image.onload = () => resolve(image);
  image.onerror = () => resolve(null);
  image.src = src;
});

/**
 * Recolours a white mask.
 *
 * Every image in the symbol package is pure white with an alpha channel — the shape is in the
 * transparency, not in the colour. They are stencils meant to be tinted at draw time, which is
 * how one set of artwork serves four affiliations. Drawing them as they come stacks white on
 * white on white and produces a blank box, which is exactly what happened.
 *
 * `source-in` keeps the mask's alpha and replaces its colour.
 */
function tint(
  image: HTMLImageElement, colour: string, width: number, height: number,
): HTMLCanvasElement | null {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const context = canvas.getContext('2d');
  if (!context) return null;
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  context.globalCompositeOperation = 'source-in';
  context.fillStyle = colour;
  context.fillRect(0, 0, canvas.width, canvas.height);
  return canvas;
}

/**
 * Composes a symbol into a data URL.
 *
 * With a complete package the whole symbol is the package's own artwork, which is authoritative
 * where the built-in renderer only approximates — the unknown affiliation's cloverleaf and the
 * space frames especially. If any layer is missing the built-in renderer supplies the frame and
 * the package supplies whatever it has, so a partial package still improves on no package.
 */
export async function composeSymbol(code: string, options: SymbolOptions = {}): Promise<string> {
  // Waiting for the package rather than reading whatever happens to be loaded already. The panel
  // draws its thumbnails on first paint, before the index has arrived, so reading the cached value
  // handed it the built-in renderer and it kept that image — while the map, drawn later, used the
  // real artwork. That timing difference is how the panel and the globe came to disagree.
  const pkg = SymbolPackage.loaded ?? await SymbolPackage.load();
  if (!pkg) return renderSymbolDataUrl(code, options);

  const iconUrl = pkg.iconFor(code);
  const fillUrl = pkg.fillFor(code);
  const frameUrl = pkg.frameFor(code);
  const modifierLayers = pkg.modifierLayersFor(code);
  if (!iconUrl && !frameUrl) return renderSymbolDataUrl(code, options);

  const usePackageFrame = Boolean(fillUrl && frameUrl) && !options.unframed;

  const [fill, frame, icon, modifiers, drawn] = await Promise.all([
    usePackageFrame && fillUrl ? loadImage(fillUrl) : Promise.resolve(null),
    usePackageFrame && frameUrl ? loadImage(frameUrl) : Promise.resolve(null),
    iconUrl ? loadImage(iconUrl) : Promise.resolve(null),
    Promise.all(modifierLayers.map(async layer => ({ ...layer, image: await loadImage(layer.url) }))),
    usePackageFrame
      ? Promise.resolve(null)
      : loadImage(renderSymbolDataUrl(code, { ...options, glyph: undefined, size: CANVAS })),
  ]);

  const canvas = document.createElement('canvas');
  canvas.width = CANVAS;
  canvas.height = CANVAS;
  const context = canvas.getContext('2d');
  if (!context) return renderSymbolDataUrl(code, options);

  const colours = colourFor(parseSidc(code).affiliation);
  const paint = (image: HTMLImageElement, colour: string, w = CANVAS, h = CANVAS, x = 0, y = 0) => {
    const tinted = tint(image, colour, w, h);
    if (tinted) context.drawImage(tinted, x, y);
  };

  // The interior carries the affiliation colour; the outline and the icon are drawn over it in
  // black, which is how the standard renders a filled symbol.
  if (fill) paint(fill, colours.fill);
  if (frame) paint(frame, INK);
  if (drawn) context.drawImage(drawn, 0, 0, CANVAS, CANVAS);
  if (icon) paint(icon, INK);

  for (const layer of modifiers) {
    if (!layer.image) continue;
    const width = layer.image.naturalWidth || layer.image.width;
    const height = layer.image.naturalHeight || layer.image.height;
    paint(layer.image, INK, width, height,
      (CANVAS - width) / 2,
      layer.place === 'below' ? FRAME_BOTTOM : Math.max(0, FRAME_TOP - height));
  }

  // The headquarters staff has no artwork in the package: it is a line dropped from the bottom
  // left of the frame, so it is drawn here rather than left off the symbol altogether.
  if (artworkKeys.needsHeadquartersStaff(parseSidc(code))) {
    context.strokeStyle = INK;
    context.lineWidth = 5;
    context.beginPath();
    context.moveTo(FRAME_LEFT, FRAME_BOTTOM);
    context.lineTo(FRAME_LEFT, CANVAS - 2);
    context.stroke();
  }

  if (!icon) {
    // No artwork for this function. Keep the frame and letter the middle so the symbol still says
    // something rather than being an empty box. The default is derived from the code itself so
    // that every caller passing only a code gets an identical image — which is what keeps the
    // panel and the globe showing the same thing.
    const glyph = options.glyph ?? parseSidc(code).functionId.replace(/-+$/, '').slice(0, 3);
    if (glyph) {
      context.fillStyle = INK;
      context.font = 'bold 30px Arial, Helvetica, sans-serif';
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      context.fillText(glyph.toUpperCase(), CANVAS / 2, CANVAS / 2);
    }
  }

  return canvas.toDataURL('image/png');
}
