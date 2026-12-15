/**
 * The one runtime bundle every sandboxed prototype imports, built from the web app's
 * own React.
 *
 * A prototype's hooks and the renderer that calls them must share one React instance,
 * or every hook call throws. So all three specifiers a prototype may import
 * (`react`, `react-dom/client`, `react/jsx-runtime`) map to this single blob.
 *
 * The blob must also *export* what a prototype imports, by name. That is the whole
 * reason this entry exists rather than reusing the app's chunk: a chunk built from the
 * app's module graph only keeps the bindings the app itself uses, so the frame's
 * `import { Fragment } from 'react'` failed with "does not provide an export named
 * 'Fragment'". `export * from 'react'` is not enough either — React is CommonJS, so
 * the bundler cannot enumerate its names and drops the star export. The list below is
 * therefore explicit, and `kilnRuntime.test.ts` fails if it falls behind the installed
 * React.
 *
 * `window.__kilnRuntime` carries the same objects for the loader, which needs
 * `createRoot` to mount and a React namespace to build elements.
 */
import * as React from 'react';
import { createRoot, hydrateRoot } from 'react-dom/client';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';

declare global {
  interface Window {
    __kilnRuntime?: {
      React: typeof React;
      createRoot: typeof createRoot;
      hydrateRoot: typeof hydrateRoot;
      Fragment: typeof Fragment;
      jsx: typeof jsx;
      jsxs: typeof jsxs;
    };
  }
}

window.__kilnRuntime = { React, createRoot, hydrateRoot, Fragment, jsx, jsxs };

export {
  Children,
  Component,
  Fragment,
  Profiler,
  PureComponent,
  StrictMode,
  Suspense,
  act,
  cloneElement,
  createContext,
  createElement,
  createFactory,
  createRef,
  forwardRef,
  isValidElement,
  lazy,
  memo,
  startTransition,
  useCallback,
  useContext,
  useDebugValue,
  useDeferredValue,
  useEffect,
  useId,
  useImperativeHandle,
  useInsertionEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
  version,
} from 'react';
export { createRoot, hydrateRoot } from 'react-dom/client';
export { jsx, jsxs } from 'react/jsx-runtime';
export { React };
export default React;
