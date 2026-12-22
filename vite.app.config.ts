import { fileURLToPath, URL } from 'node:url';
import react from '@vitejs/plugin-react';
import autoprefixer from 'autoprefixer';
import tailwindcss from 'tailwindcss';
import { defineConfig } from 'vite';
import type { Config } from 'tailwindcss';
import siteTheme from './tailwind.config';

// The app shares the website's look: ivory and charcoal, the rounded Quicksand, pill buttons and
// soft rounded cards. Only the corners and shadows are tuned here for denser working screens.
const appTheme = {
  ...siteTheme,
  theme: {
    ...siteTheme.theme,
    extend: {
      ...siteTheme.theme.extend,
      borderRadius: { ...(siteTheme.theme.extend as { borderRadius?: Record<string, string> }).borderRadius, sm: '1rem', DEFAULT: '0.625rem', md: '0.75rem', lg: '1.25rem', xl: '1.5rem' },
      boxShadow: {
        ...siteTheme.theme.extend.boxShadow,
        outline: '0 0 0 1px rgb(var(--line)), 0 1px 2px rgb(20 20 20 / 0.04), 0 8px 24px -12px rgb(20 20 20 / 0.08)',
        window: '0 0 0 1px rgb(var(--line)), 0 24px 48px -20px rgb(20 20 20 / 0.25)',
      },
    },
  },
} satisfies Config;

// The product app. It shares the site's theme, and has its own CSS so the site stays light.
export default defineConfig({
  root: 'app',
  // Its own cache, so running beside the website's dev server does not break the website.
  cacheDir: '../node_modules/.vite-app',
  publicDir: false,
  plugins: [react()],
  css: {
    postcss: {
      plugins: [tailwindcss({ ...appTheme, content: ['./app/index.html', './app/src/**/*.{ts,tsx}', './src/components/Logo.tsx'] }), autoprefixer()],
    },
  },
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: { port: 5180, fs: { allow: ['..'] }, proxy: { '/api': 'http://localhost:8787' } },
  build: { outDir: '../dist-app', emptyOutDir: true, target: 'es2020' },
});
