// The product brand, chosen at build time (branding/README.md). Nothing else in the code names the
// product: header, splash, titles and the Arabic name all come from here.
import brandJson from '@brand/brand.json';

export interface Brand { name: string; name_ar?: string; tagline?: string; tagline_ar?: string }

export const brand: Brand = brandJson;

/** Served from the brand folder by vite.config.ts. */
export const BRAND_LOGO = '/brand/logo.png';
