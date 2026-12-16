import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteStaticCopy } from 'vite-plugin-static-copy';
import path from 'node:path';
import { existsSync, readFileSync } from 'node:fs';

const cesiumSource = 'node_modules/cesium/Build/Cesium';

// Brand (branding/README.md): BRAND_DIR, else branding/brand.local (git-ignored), else brand.example.
const brandingRoot = path.resolve(__dirname, '..', 'branding');
const brandDir = process.env.BRAND_DIR
  ?? path.resolve(brandingRoot, existsSync(path.resolve(brandingRoot, 'brand.local', 'brand.json')) ? 'brand.local' : 'brand.example');
const brand = JSON.parse(readFileSync(path.resolve(brandDir, 'brand.json'), 'utf8'));
const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// The dark theme's five base colours (index.css). A brand may replace any of them; the splash is
// painted from the same values so it matches the application it hands over to.
const PALETTE_DEFAULT = { bg: '#0A1322', panel2: '#14304A', muted: '#93A4B8', text: '#EAF3F8', accent: '#36D6B8' };
const palette: Record<string, string> = { ...PALETTE_DEFAULT, ...(brand.palette ?? {}) };
const hexRgb = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join(',');
// `html .theme-dark` outranks index.css's `.theme-dark`, which in development is injected later.
const paletteStyle = brand.palette
  ? `<style>html .theme-dark{${Object.entries(brand.palette).map(([k, v]) => `--brand-${k}:${v}`).join(';')}}</style>`
  : '';
// With an Arabic name the lock-up is the Arabic name over the spaced Latin one; without, the name.
const splashName = brand.name_ar
  ? `<div lang="ar" style="font-size:40px;font-weight:700;background:linear-gradient(90deg,${palette.text},${palette.accent});-webkit-background-clip:text;background-clip:text;color:transparent">${escapeHtml(brand.name_ar)}</div>`
    + `<div style="font-size:15px;letter-spacing:.42em;margin-top:-6px">${escapeHtml(brand.name.toUpperCase())}</div>`
  : `<div style="font-size:40px;font-weight:700;background:linear-gradient(90deg,${palette.text},${palette.accent});-webkit-background-clip:text;background-clip:text;color:transparent">${escapeHtml(brand.name)}</div>`;

// Where the FastAPI backend listens during local development.
// In production nginx proxies these paths instead (see deployment/nginx.conf).
const devBackend = process.env.VITE_DEV_BACKEND || 'http://localhost:8000';
// This installation's dev-only proxy targets (git-ignored), e.g. {"packs": "http://<data host>"}.
const localDevFile = path.resolve(__dirname, '..', 'config', 'local', 'dev.json');
const localDev: { packs?: string; streetmap?: string } =
  existsSync(localDevFile) ? JSON.parse(readFileSync(localDevFile, 'utf8')) : {};

export default defineConfig({
  define: {
    CESIUM_BASE_URL: JSON.stringify('/cesium'),
  },
  plugins: [
    react(),
    viteStaticCopy({
      targets: [
        { src: `${cesiumSource}/Workers`, dest: 'cesium' },
        { src: `${cesiumSource}/ThirdParty`, dest: 'cesium' },
        { src: `${cesiumSource}/Assets`, dest: 'cesium' },
        { src: `${cesiumSource}/Widgets`, dest: 'cesium' },
        // Served as /brand/logo.png and /brand/favicon.png from whichever brand folder won.
        { src: path.resolve(brandDir, '*.png').replace(/\\/g, '/'), dest: 'brand' },
        // Companion-app icons (ui.apps[].icon = /brand/apps/<file>), only when the brand has some.
        ...(existsSync(path.resolve(brandDir, 'apps'))
          ? [{ src: path.resolve(brandDir, 'apps').replace(/\\/g, '/'), dest: 'brand' }] : []),
      ],
    }),
    {
      name: 'brand-html',
      transformIndexHtml: (html: string) => html
        .replace(/%BRAND_NAME%/g, escapeHtml(brand.name))
        .replace(/%BRAND_NAME_UPPER%/g, escapeHtml(brand.name.toUpperCase()))
        .replace(/%BRAND_NAME_AR%/g, escapeHtml(brand.name_ar ?? ''))
        .replace(/%BRAND_TAGLINE%/g, escapeHtml(brand.tagline ?? ''))
        .replace(/%BRAND_SPLASH_NAME%/g, splashName)
        .replace(/%BRAND_ACCENT_RGB%/g, hexRgb(palette.accent))
        .replace(/%BRAND_(BG|PANEL2|MUTED|TEXT|ACCENT)%/g, (_, key: string) => palette[key.toLowerCase()])
        .replace('</head>', `${paletteStyle}</head>`),
    },
  ],
  resolve: {
    alias: { '@': path.resolve(__dirname, './src'), '@brand': brandDir },
  },
  server: {
    port: 5173,
    fs: { allow: [__dirname, brandingRoot] },   // @brand/brand.json lives outside frontend/
    // Everything the backend owns is proxied through the dev server, so the browser only ever
    // talks to one origin. That makes the app work unchanged from another machine
    // (http://<host>:5173) and removes CORS from the picture entirely.
    proxy: {
      '/api': { target: devBackend, changeOrigin: true },
      '/ws': { target: devBackend, changeOrigin: true, ws: true },
      '/assets/models': { target: devBackend, changeOrigin: true },
      // Published geodata layers. nginx serves these from disk in production.
      '/geodata': { target: devBackend, changeOrigin: true },
      // Data packs: this machine's data/bundled through the backend, unless config/local/dev.json
      // ({"packs": "http://<data host>"}) points at a shared copy of the planet data.
      '/bundled': { target: process.env.VITE_DEV_PACKS || localDev.packs || devBackend, changeOrigin: true },
      // Street map: tileserver-gl drawing the OpenStreetMap pack (docker compose --profile streetmap),
      // or a shared server that already answers /streetmap (localDev.streetmap).
      '/streetmap': localDev.streetmap
        ? { target: localDev.streetmap, changeOrigin: true }
        : { target: 'http://localhost:8090', changeOrigin: true, rewrite: (p: string) => p.replace(/^\/streetmap/, '') },
    },
  },
  build: {
    // Cesium alone is several megabytes. Splitting it out of the app chunk lets the
    // browser cache it across deploys instead of re-downloading everything on each build.
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          if (id.includes('node_modules/cesium')) return 'cesium';
          if (id.includes('node_modules/react-dom') || id.includes('node_modules/react/')) return 'react';
          return undefined;
        },
      },
    },
  },
});
