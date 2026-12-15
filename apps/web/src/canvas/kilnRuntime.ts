/**
 * One runtime bundle for every sandboxed prototype, built from the web app's own
 * dependencies.
 *
 * A prototype's hooks and the renderer that calls them must share one React
 * instance, or every hook call throws (`Cannot read properties of null (reading
 * 'useState')` — proven in Chromium against the room's `/runtime/react` +
 * `/runtime/react-dom/client` pair, which bundles two copies of React). So the app
 * ships this combined chunk instead and maps all three specifiers to it inside the
 * sandbox.
 *
 * Imported with `?url`, so Vite emits it as its own chunk with these dependencies
 * bundled in and the app gets a URL to hand the frame.
 */
import React from 'react';
import { createRoot, hydrateRoot } from 'react-dom/client';
import { jsx, jsxs } from 'react/jsx-runtime';

// Assignment the bundler cannot remove: the prototype renders through these, and
// the sandbox loader reads them off the module namespace. A bundled chunk's own
// `export`s are tree-shaken away when nothing in the app imports them, so the
// namespace is the contract the frame actually sees.
declare global {
  interface Window {
    __kilnRuntime?: {
      React: typeof React;
      createRoot: typeof createRoot;
      hydrateRoot: typeof hydrateRoot;
      jsx: typeof jsx;
      jsxs: typeof jsxs;
    };
  }
}

window.__kilnRuntime = { React, createRoot, hydrateRoot, jsx, jsxs };

export default React;
export { React, createRoot, hydrateRoot, jsx, jsxs };
