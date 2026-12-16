# Branding

One folder rebrands the web UI: page title, splash, header lock-up, tab icon and the Arabic name.

- `brand.example/` (public): the default brand.
- `brand.local/` (git-ignored): your own brand. When `brand.local/brand.json` exists it wins.
- `BRAND_DIR` (environment, at build time) overrides both.

`brand.json` keys: `name`, `name_ar`, `tagline`, `tagline_ar`, and optionally `palette`: any of the
dark theme's five base colours, e.g. `{"bg": "#0A1322", "panel2": "#14304A", "muted": "#93A4B8",
"text": "#EAF3F8", "accent": "#36D6B8"}` (the defaults). Every other dark token is derived from them.
Without `name_ar` the header and splash show `name` alone.
`brand.example/logo.svg` is the source of the example's PNGs (`cd frontend && node ../scripts/render_brand.mjs`).
Images: `logo.png` (header, splash, busy indicator) and `favicon.png` (browser tab).

The brand is read when the frontend is built (Vite) and when the backend starts (API title).
Nothing else in the code names the product: database, volumes, pack format and storage keys are
all `geoworkstation`.
