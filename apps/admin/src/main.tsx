import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App.js';
import { PublicShopPage } from './components/PublicShopPage.js';
import { PLATFORM_PATH } from './platform/api.js';
import { PlatformApp } from './platform/PlatformApp.js';
import './index.css';

// V2 / F5: `/s/<slug>` is a shop's public window (no login); everything else is the cabinet.
const shopSlug = /^\/s\/([a-z0-9][a-z0-9-]{2,39})\/?$/.exec(window.location.pathname)?.[1] ?? null;
// `/admin` is the platform staff panel: its own session and API, nothing shared with the cabinet.
const isPlatform = new RegExp(`^${PLATFORM_PATH}/?$`).test(window.location.pathname);
const rootEl = document.getElementById('root');

function page(): React.ReactElement {
  if (shopSlug) return <PublicShopPage slug={shopSlug} />;
  if (isPlatform) return <PlatformApp />;
  return <App />;
}

if (rootEl) {
  ReactDOM.createRoot(rootEl).render(<React.StrictMode>{page()}</React.StrictMode>);
}
