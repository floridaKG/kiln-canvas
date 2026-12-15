import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as React from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import * as client from 'react-dom/client';
import { describe, expect, it } from 'vitest';

/**
 * The sandbox runtime must export every name a prototype may import.
 *
 * A compiled prototype imports `react`, `react-dom/client` and `react/jsx-runtime`,
 * all mapped to one blob. If that blob lacks a name, the frame's import fails and the
 * prototype falls back to the diagnostic — proven in Chromium: `import { Fragment }
 * from 'react'` threw "does not provide an export named 'Fragment'" while the loader
 * still reported a healthy runtime.
 *
 * There is no bundler in this test, so it compares the entry's export list against the
 * installed React's own surface. A React upgrade that adds a hook fails here rather
 * than in a browser.
 */
const entryPath = fileURLToPath(new URL('./kilnRuntime.ts', import.meta.url));

function exportList(source: string): string[] {
  // The names between `export {` and `} from 'react'`.
  const match = /export \{([\s\S]*?)\} from 'react';/.exec(source);
  if (match === null) return [];
  return match[1]!
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
}

/**
 * React's importable names. Internals and the CJS interop keys are not API, and the
 * `unstable_` aliases (`unstable_act`) are not in React's own type surface, so the
 * entry cannot re-export them and a prototype cannot import them by a typed name.
 */
function reactSurface(): string[] {
  return Object.keys(React)
    .filter((name) => !name.startsWith('__'))
    .filter((name) => !name.startsWith('unstable_'))
    .filter((name) => name !== 'default' && name !== 'module.exports')
    .sort();
}

describe('the runtime blob exports the React surface a prototype imports', () => {
  const source = readFileSync(entryPath, 'utf8');

  it('names every export React provides', () => {
    const exported = exportList(source);
    const missing = reactSurface().filter((name) => !exported.includes(name));
    expect(missing, `the runtime entry must export ${missing.join(', ')}`).toEqual([]);
  });

  it('exports the hooks a prototype actually uses, by name', () => {
    const exported = exportList(source);
    for (const hook of [
      'useState',
      'useEffect',
      'useMemo',
      'useCallback',
      'useRef',
      'useReducer',
      'useContext',
      'useLayoutEffect',
      'Fragment',
    ]) {
      expect(exported, `a prototype's import of ${hook} must resolve`).toContain(hook);
    }
  });

  it('exports the renderer and the jsx runtime, which the frame also imports', () => {
    expect(Object.keys(client)).toContain('createRoot');
    expect(Object.keys(jsxRuntime)).toContain('jsx');
    const source = readFileSync(entryPath, 'utf8');
    expect(source).toContain("export { createRoot, hydrateRoot } from 'react-dom/client';");
    expect(source).toContain("export { jsx, jsxs } from 'react/jsx-runtime';");
    // And the loader's own handle, so a frame that imports nothing still mounts.
    expect(source).toContain('window.__kilnRuntime = { React, createRoot, hydrateRoot, Fragment, jsx, jsxs };');
  });
});
