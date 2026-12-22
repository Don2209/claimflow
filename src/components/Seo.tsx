import { Helmet } from 'react-helmet-async';
import { isDraftLanguage, lang, languages } from '@/i18n/languages';
import { siteUrl } from '@/lib/site';

export interface SeoProps {
  title: string;
  description: string;
}

export function Seo({ title, description }: SeoProps) {
  const address = (code: string) => `${siteUrl}/${code === 'en' ? '' : `${code}/`}`;
  const url = address(lang);
  const alternates = languages.filter((language) => language.reviewed);
  const image = `${siteUrl}/og-image.png`;

  return (
    <Helmet htmlAttributes={{ lang: lang === 'en' ? 'en-GB' : lang }}>
      {alternates.map(({ code }) => (
        <link key={code} rel="alternate" hrefLang={code} href={address(code)} />
      ))}
      <title>{title}</title>
      <meta name="description" content={description} />
      <link rel="canonical" href={url} />
      {isDraftLanguage && <meta name="robots" content="noindex" />}
      <meta property="og:type" content="website" />
      <meta property="og:site_name" content="ClaimsFlow" />
      <meta property="og:locale" content="en_GB" />
      <meta property="og:title" content={title} />
      <meta property="og:description" content={description} />
      <meta property="og:url" content={url} />
      <meta property="og:image" content={image} />
      <meta property="og:image:width" content="1200" />
      <meta property="og:image:height" content="630" />
      <meta
        property="og:image:alt"
        content="ClaimsFlow: AI-assisted claims documentation for insurers"
      />
      <meta name="twitter:card" content="summary_large_image" />
      <meta name="twitter:title" content={title} />
      <meta name="twitter:description" content={description} />
      <meta name="twitter:image" content={image} />
    </Helmet>
  );
}
