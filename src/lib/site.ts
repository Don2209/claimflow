/** Deployment settings, read from environment variables at build time. See .env.example. */
export const siteUrl = (import.meta.env.VITE_SITE_URL || 'https://claimsflow.example').replace(
  /\/$/,
  '',
);
export const formEndpoint: string = import.meta.env.VITE_FORM_ENDPOINT || '';
export const analyticsSrc: string = import.meta.env.VITE_ANALYTICS_SRC || '';

/** Where the app's sign-in lives. Local dev points at the app's dev server; a live build needs VITE_APP_URL. */
export const appUrl: string = (
  import.meta.env.VITE_APP_URL || (import.meta.env.DEV ? 'http://localhost:5180' : '')
).replace(/\/$/, '');
