import { lang } from '@/i18n/languages';
import { t } from '@/i18n/localize';
import type { Cta } from './types';

/** Set a value here and the matching placeholder on the site disappears. */
export const contact = {
  email: 'rufaro@visyntech.co.zw',
  /** PLACEHOLDER: add the phone number, e.g. '+263 ...'. */
  phone: '',
  /** PLACEHOLDER: add the postal address. */
  postalAddress: '',
  /** PLACEHOLDER: add the LinkedIn company page URL. */
  linkedinUrl: '',
};

export const placeholderText = t('placeholderText', {
  phone: 'Phone number: to be added',
  postalAddress: 'Postal address: to be added',
  linkedin: 'LinkedIn link: to be added',
});

export const ctas = t('ctas', {
  demo: { label: 'Book a 20-minute demo', href: '#book' },
  pilot: { label: 'Join the pilot programme', href: '#pilot' },
} satisfies Record<string, Cta>);

export const statusNote = t('statusNote', 'In development. First pilot places are open.');

/** Short pieces of interface text used by components. */
export const ui = t('ui', {
  skip: 'Skip to content',
  login: 'Log in',
  optional: '(optional)',
  language: 'Language',
  themeToggle: 'Switch between light and dark mode',
  emailTitle: 'Your email app should now be open',
  emailBody: 'Your details are in the message. Press send to finish, or write to us at',
});

/** Jumps to sections of the page. The first three are translated. */
const sections = t('mainNav', [
  { label: 'How it works', href: '#how' },
  { label: 'Security', href: '#security' },
  { label: 'Pilot programme', href: '#pilot' },
]);

/** The demo, the industries and the questions are only on the English page. */
// The pilot is reached from its own section and the booking form, not from the menu.
const withoutPilot = sections.filter((item) => item.href !== '#pilot');

export const mainNav =
  lang === 'en'
    ? [
        withoutPilot[0],
        { label: 'Try it', href: '#try-it' },
        { label: 'Industries', href: '#industries' },
        ...withoutPilot.slice(1),
        { label: 'Questions', href: '#questions' },
      ]
    : withoutPilot;

export const footer = t('footer', {
  blurb: 'AI-assisted claims documentation for insurers. It prepares the file. Your people decide.',
  disclosure:
    'ClaimsFlow is in development and has not yet started pilots. Sample data appears throughout this site, and every name, number and document in it is fictional. Photographs are illustrative and do not show ClaimsFlow customers or their claims.',
  company: 'ClaimsFlow is a product of VisynTech (Visyn Technologies).',
  madeIn: 'Made in Harare',
  legal: ['Privacy', 'Terms', 'Photo credits'],
});

export const cookieNotice = {
  body: 'This site would like to use analytics cookies to understand which pages are useful. They stay off unless you accept.',
  accept: 'Accept analytics',
  decline: 'Decline',
};
