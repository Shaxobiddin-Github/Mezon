import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App.js';
import { PublicShopPage } from './components/PublicShopPage.js';
import { CourierPage } from './components/courier/CourierPage.js';
import { PublicBookingPage } from './components/booking/PublicBookingPage.js';
import { PLATFORM_PATH } from './platform/api.js';
import { PlatformApp } from './platform/PlatformApp.js';
import './index.css';

// V2 / F5: `/s/<slug>` is a shop's public window (no login); everything else is the cabinet.
const shopSlug = /^\/s\/([a-z0-9][a-z0-9-]{2,39})\/?$/.exec(window.location.pathname)?.[1] ?? null;
// `/kuryer/<slug>/<order>?t=...` is the merchant's courier page for one order (link with a token).
const courier = /^\/kuryer\/([a-z0-9][a-z0-9-]{2,39})\/([0-9a-f-]{36})\/?$/.exec(
  window.location.pathname,
);
// `/bron/<slug>` books a service; `/bron/<slug>/<booking>?t=...` is one booking's own page.
const booking = /^\/bron\/([a-z0-9][a-z0-9-]{2,39})(?:\/([0-9a-f-]{36}))?\/?$/.exec(
  window.location.pathname,
);
const courierToken = new URLSearchParams(window.location.search).get('t') ?? '';
// `/admin` is the platform staff panel: its own session and API, nothing shared with the cabinet.
const isPlatform = new RegExp(`^${PLATFORM_PATH}/?$`).test(window.location.pathname);
const rootEl = document.getElementById('root');

function page(): React.ReactElement {
  if (shopSlug) return <PublicShopPage slug={shopSlug} />;
  if (courier?.[1] && courier[2]) {
    return <CourierPage slug={courier[1]} orderId={courier[2]} token={courierToken} />;
  }
  if (booking?.[1]) {
    return booking[2] ? (
      <PublicBookingPage slug={booking[1]} bookingId={booking[2]} token={courierToken} />
    ) : (
      <PublicBookingPage slug={booking[1]} />
    );
  }
  if (isPlatform) return <PlatformApp />;
  return <App />;
}

if (rootEl) {
  ReactDOM.createRoot(rootEl).render(<React.StrictMode>{page()}</React.StrictMode>);
}
