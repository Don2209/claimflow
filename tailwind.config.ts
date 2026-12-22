import type { Config } from 'tailwindcss';
import plugin from 'tailwindcss/plugin';

/** Colours resolve to CSS variables in src/styles/index.css so light, dark and ink themes swap at runtime. */
const token = (name: string) => `rgb(var(--${name}) / <alpha-value>)`;

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        canvas: token('canvas'),
        surface: token('surface'),
        sunken: token('sunken'),
        line: token('line'),
        'line-strong': token('line-strong'),
        fg: token('fg'),
        muted: token('muted'),
        primary: token('primary'),
        accent: token('accent'),
        'primary-hover': token('primary-hover'),
        'on-primary': token('on-primary'),
        ok: token('ok'),
        'ok-soft': token('ok-soft'),
        warn: token('warn'),
        'warn-soft': token('warn-soft'),
        danger: token('danger'),
        'danger-soft': token('danger-soft'),
        paper: token('paper'),
        'paper-ink': token('paper-ink'),
      },
      fontFamily: {
        // The website's one typeface, a rounded geometric sans. The app pins its own in vite.app.config.ts.
        sans: [
          '"Quicksand Variable"',
          '"Instrument Sans Variable"',
          '"Instrument Fallback"',
          '"Noto Sans Ethiopic Variable"',
          'system-ui',
          'sans-serif',
        ],
        display: [
          '"Quicksand Variable"',
          '"Instrument Sans Variable"',
          '"Noto Sans Ethiopic Variable"',
          'system-ui',
          'sans-serif',
        ],
        /** Used by the app only. */
        hand: ['"Reenie Beanie"', '"Segoe Script"', 'cursive'],
      },
      fontSize: {
        // Modular scale. Display sizes are fluid from 360px to 1600px.
        'display-xl': [
          'clamp(2.75rem, 1.9rem + 3.4vw, 5.25rem)',
          { lineHeight: '1.06', letterSpacing: '-0.03em' },
        ],
        'display-lg': [
          'clamp(2.25rem, 1.7rem + 2.3vw, 4rem)',
          { lineHeight: '1.1', letterSpacing: '-0.025em' },
        ],
        'display-md': [
          'clamp(1.75rem, 1.45rem + 1.25vw, 2.75rem)',
          { lineHeight: '1.15', letterSpacing: '-0.02em' },
        ],
        'display-sm': [
          'clamp(1.3125rem, 1.22rem + 0.4vw, 1.625rem)',
          { lineHeight: '1.25', letterSpacing: '-0.015em' },
        ],
        lead: ['clamp(1.125rem, 1.08rem + 0.25vw, 1.3125rem)', { lineHeight: '1.5' }],
        body: ['1.0625rem', { lineHeight: '1.6' }],
        small: ['0.9375rem', { lineHeight: '1.5' }],
        caption: ['0.8125rem', { lineHeight: '1.4' }],
        micro: ['0.75rem', { lineHeight: '1.35' }],
      },
      borderRadius: {
        sm: '2px',
        md: '3px',
        lg: '4px',
        xl: '4px',
      },
      boxShadow: {
        outline: '0 0 0 1px rgb(var(--fg))',
        card: 'none',
        window: '0 0 0 1px rgb(var(--fg))',
      },
      maxWidth: {
        page: '82rem',
        prose: '38rem',
      },
      spacing: {
        section: 'clamp(4rem, 3.25rem + 3.8vw, 7rem)',
      },
    },
  },
  plugins: [
    // Wide enough for two columns and tall enough to hold a section still while it scrolls.
    plugin(({ addVariant }) =>
      addVariant('pin', '@media (min-width: 1024px) and (min-height: 640px)'),
    ),
  ],
} satisfies Config;
