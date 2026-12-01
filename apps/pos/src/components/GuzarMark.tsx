import React from 'react';

/**
 * C29: the Guzar mark: a G drawn as a pointed (peshtoq) arch with a gold crossbar. Drawn on top of
 * the indigo tile of its parent, so it scales with it; the full logo is `public/favicon.svg`.
 */
export const GuzarMark: React.FC = () => (
  <svg viewBox="0 0 512 512" width="100%" height="100%" aria-hidden="true" focusable="false">
    <path
      d="M346 214C334 152 292 118 256 98C220 118 166 160 166 236V318C166 372 206 414 256 414C306 414 346 374 346 318V292"
      fill="none"
      stroke="#FFFFFF"
      strokeWidth={54}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path d="M346 292H270" fill="none" stroke="#FBBF24" strokeWidth={54} strokeLinecap="round" />
  </svg>
);
