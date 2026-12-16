/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      /*
       * The type scale is redefined rather than adjusted per component.
       *
       * The redesign's accessibility rule is a 13px floor for body text; the panels were built on
       * Tailwind's default `xs` (12px) with `text-[10px]` for dense metadata, which is below what
       * is readable on a operations display at arm's length. Moving the scale here fixes every
       * panel at once and keeps them consistent — `2xs` exists so that genuinely secondary
       * metadata has somewhere to go that is still legible.
       */
      fontSize: {
        '2xs': ['11px', { lineHeight: '15px' }],
        xs: ['13px', { lineHeight: '18px' }],
        sm: ['14px', { lineHeight: '20px' }],
      },
    },
  },
  plugins: [],
};
