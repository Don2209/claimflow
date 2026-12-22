import { Suspense, lazy } from 'react';
import { Layout } from './components/Layout';
import { Seo } from './components/Seo';
import { homeMeta } from './content/home';
import { deferredLazy, deferredMarker } from './lib/deferredLazy';
import { MotionProvider } from './lib/motion';
import { analyticsSrc } from './lib/site';
import { Hero } from './sections/home/Hero';
import { Problem } from './sections/home/Problem';

const BelowFold = deferredLazy(() => import('./sections/home/BelowFold'));
const CookieNotice = lazy(() => import('./components/CookieNotice'));

/** The whole website is this one page. The menu jumps to sections of it. */
export function App() {
  return (
    <MotionProvider>
      <Seo {...homeMeta} />
      <Layout>
        <Hero />
        <Problem />
        <div {...deferredMarker}>
          <Suspense fallback={<div className="min-h-screen" />}>
            <BelowFold />
          </Suspense>
        </div>
      </Layout>
      {analyticsSrc && (
        <Suspense fallback={null}>
          <CookieNotice />
        </Suspense>
      )}
    </MotionProvider>
  );
}
