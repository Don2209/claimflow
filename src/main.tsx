import '@fontsource-variable/instrument-sans/wdth.css';
import '@fontsource-variable/quicksand/wght.css';
import '@fontsource-variable/noto-sans-ethiopic/wght';
import './styles/index.css';
import { StrictMode, startTransition } from 'react';
import { createRoot, hydrateRoot } from 'react-dom/client';
import { HelmetProvider } from 'react-helmet-async';
import { App } from './App';
import { preloadMotion } from './lib/motion';

const container = document.getElementById('root')!;
const app = (
  <StrictMode>
    <HelmetProvider>
      <App />
    </HelmetProvider>
  </StrictMode>
);

// The production page is prerendered, so hydrate it. The dev server starts empty.
void preloadMotion().then(() => {
  if (container.firstElementChild) {
    // A transition lets the browser handle input between chunks of hydration work.
    startTransition(() => {
      hydrateRoot(container, app);
    });
  } else {
    createRoot(container).render(app);
  }
});
