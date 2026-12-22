/** Addresses the app's screens link out to. Read at build time; see .env.product.example. */

/** The public website, for the sign-in page's way back and its privacy and terms links. */
export const siteUrl: string = (
  import.meta.env.VITE_SITE_URL || (import.meta.env.DEV ? 'http://localhost:5173' : '')
).replace(/\/$/, '');

/** Where people who cannot sign in can ask for help. The same address the website shows. */
export const supportEmail: string = import.meta.env.VITE_SUPPORT_EMAIL || 'rufaro@visyntech.co.zw';
