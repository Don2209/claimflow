/** The languages the site is published in. To add one, see "Languages" in the README. */
export const languages = [
  { code: 'en', name: 'English', reviewed: true },
  { code: 'sn', name: 'chiShona', reviewed: false },
  { code: 'nd', name: 'isiNdebele', reviewed: false },
  { code: 'sw', name: 'Kiswahili', reviewed: false },
  { code: 'zu', name: 'isiZulu', reviewed: false },
  { code: 'ha', name: 'Hausa', reviewed: false },
  { code: 'yo', name: 'Yorùbá', reviewed: false },
  { code: 'am', name: 'አማርኛ', reviewed: false },
];

/** The language of this build. Each language is built separately, under its own folder. */
export const lang: string = import.meta.env.VITE_LANG || 'en';

/** Where the site sits on its host: empty at a domain's root, '/claimflow' on GitHub Pages. */
export const siteBase: string = (import.meta.env.VITE_SITE_BASE || '').replace(/\/$/, '');

/** Unreviewed translations stay out of search results until a native speaker has checked them. */
export const isDraftLanguage = !languages.find((language) => language.code === lang)?.reviewed;

/** The address of the page in another language. */
export const addressIn = (code: string) => `${siteBase}/${code === 'en' ? '' : `${code}/`}`;
