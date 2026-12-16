/**
 * Thumbnails for layers that have no tile to preview - terrain, 3D buildings, vector data.
 *
 * Drawn here rather than borrowed from the icon set: at 44 px a single line icon on a flat square
 * says "a button", while the wireframe's thumbnails read as a tiny picture of the data. Each is a
 * miniature of what the layer actually draws - contour lines, extruded blocks, a polygon over a
 * grid - in the theme's own colours (currentColor is the accent), so they follow light and dark.
 */

const frame = { width: 44, height: 44, viewBox: '0 0 44 44', 'aria-hidden': true } as const;

export function TerrainArt() {
  return <svg {...frame}>
    <path d="M0 34 L11 20 L18 27 L27 12 L44 32 V44 H0 Z" fill="currentColor" opacity=".28"/>
    <path d="M0 34 L11 20 L18 27 L27 12 L44 32" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round"/>
    <path d="M5 38 C12 33 17 36 23 31 S35 29 41 36" fill="none" stroke="currentColor" strokeWidth=".9" opacity=".7"/>
    <path d="M9 42 C15 39 21 41 27 37 S36 36 42 41" fill="none" stroke="currentColor" strokeWidth=".9" opacity=".5"/>
    <path d="M24.5 15.5 L27 12 L29.5 15" fill="none" stroke="#fff" strokeWidth="1.2" opacity=".8"/>
  </svg>;
}

export function BuildingsArt() {
  return <svg {...frame}>
    <path d="M4 36 L22 44 L40 36 L22 28 Z" fill="currentColor" opacity=".18"/>
    {/* three extruded blocks, lit from the left */}
    <path d="M8 33 V21 L14 18 V30 Z" fill="currentColor" opacity=".55"/>
    <path d="M14 30 V18 L19 20.5 V32.5 Z" fill="currentColor" opacity=".9"/>
    <path d="M17 35 V12 L24 9 V32 Z" fill="currentColor" opacity=".55"/>
    <path d="M24 32 V9 L30 12 V35 Z" fill="currentColor" opacity=".9"/>
    <path d="M27 37 V26 L32 24 V35 Z" fill="currentColor" opacity=".55"/>
    <path d="M32 35 V24 L37 26.5 V37.5 Z" fill="currentColor" opacity=".9"/>
  </svg>;
}

export function VectorArt() {
  return <svg {...frame}>
    <path d="M0 11 H44 M0 22 H44 M0 33 H44 M11 0 V44 M22 0 V44 M33 0 V44" stroke="currentColor" strokeWidth=".5" opacity=".3"/>
    <path d="M8 30 L15 11 L31 9 L37 26 L22 36 Z" fill="currentColor" opacity=".22" stroke="currentColor" strokeWidth="1.4" strokeDasharray="3 2" strokeLinejoin="round"/>
    {[[8, 30], [15, 11], [31, 9], [37, 26], [22, 36]].map(([x, y]) =>
      <circle key={`${x}-${y}`} cx={x} cy={y} r="2.2" fill="currentColor"/>)}
  </svg>;
}

export function ImageryArt() {
  return <svg {...frame}>
    <rect width="44" height="44" fill="currentColor" opacity=".15"/>
    <path d="M0 28 C10 22 16 30 24 25 S38 18 44 22 V44 H0 Z" fill="currentColor" opacity=".35"/>
    <path d="M0 36 C9 32 18 38 27 34 S40 30 44 33 V44 H0 Z" fill="currentColor" opacity=".55"/>
    <circle cx="32" cy="11" r="4" fill="currentColor" opacity=".8"/>
  </svg>;
}
