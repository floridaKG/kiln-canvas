import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Card } from '@kiln/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CompiledPrototype, CompileFailure } from '../src/schemas.ts';
import { api, bootstrapRoom, expectStatus, startServer, type RoomFixture, type TestServer } from './helpers.ts';

let server: TestServer;
let fixture: RoomFixture;

beforeEach(async () => {
  server = await startServer();
  fixture = await bootstrapRoom(server);
});

afterEach(async () => {
  await server.close();
});

/** A TSX prototype: the module lives in `source.js`, the mount point in the markup. */
function tsxPrototype(js: string) {
  return {
    type: 'prototype',
    title: 'Counter mock',
    source: {
      html: '<main id="app"></main>',
      css: 'body { margin: 0; }',
      js,
    },
    viewport: 'desktop',
    checkBar: [
      { kind: 'console-error', checkId: 'chk_0001', label: 'No console errors', maxErrors: 0 },
    ],
  };
}

async function card(content: unknown): Promise<Card> {
  return expectStatus(
    await api<Card>(server, 'POST', `/rooms/${fixture.roomId}/cards`, {
      token: fixture.ownerToken,
      body: { content, x: 120, y: 80, width: 320, height: 240, zIndex: 1 },
    }),
    201,
  );
}

function compile(objectId: string, body: unknown = {}) {
  return api<CompiledPrototype | CompileFailure>(
    server,
    'POST',
    `/rooms/${fixture.roomId}/cards/${objectId}/compile`,
    { token: fixture.ownerToken, body },
  );
}

/**
 * Proves the compiled module really runs: the `/runtime/...` URLs become the packages
 * this server ships, the module is bundled once more into a file Node can import, and
 * the default export is rendered with the real React server renderer.
 */
async function renderDefaultExport(module: string): Promise<string> {
  // The module keeps its bare specifiers and ships the import map that resolves them.
  // For the render proof the packages this server already has stand in for the
  // sandbox's import map, resolved to absolute URLs so the renderer and the component
  // share one React instance (two copies would break hooks).
  const require = createRequire(import.meta.url);
  const react = pathToFileURL(require.resolve('react')).href;
  const jsxRuntime = pathToFileURL(require.resolve('react/jsx-runtime')).href;
  const bundled = await build({
    stdin: { contents: module, loader: 'js', resolveDir: process.cwd() },
    bundle: true,
    format: 'esm',
    platform: 'node',
    external: ['react', 'react/jsx-runtime'],
    write: false,
    logLevel: 'silent',
  });
  const text = bundled.outputFiles?.[0]?.text;
  if (text === undefined) throw new Error('the compiled module could not be bundled for the render');
  const mapped = text
    .replaceAll('from "react"', `from ${JSON.stringify(react)}`)
    .replaceAll('from "react/jsx-runtime"', `from ${JSON.stringify(jsxRuntime)}`);
  const loaded = (await import(
    `data:text/javascript;base64,${Buffer.from(mapped).toString('base64')}`
  )) as { default: ComponentType };
  return renderToStaticMarkup(createElement(loaded.default));
}

describe('a TSX prototype that actually compiles', () => {
  it('compiles to a module whose default export renders, with its imports resolved to the runtime', async () => {
    const component = await card(
      tsxPrototype(
        [
          'import { useState } from "react";',
          'export default function Counter() {',
          '  const [count, setCount] = useState(0);',
          '  return <button id="counter" onClick={() => setCount(count + 1)}>Clicked {count}</button>;',
          '}',
        ].join('\n'),
      ),
    );

    const compiled = expectStatus(await compile(component.id), 200) as CompiledPrototype;
    expect(compiled.status).toBe('compiled');
    expect(compiled.objectId).toBe(component.id);
    // The JSX is gone and the module is ESM: a compiler ran, not a regex.
    expect(compiled.module).not.toContain('<button');
    expect(compiled.module).toMatch(/as default/);
    // React is vendored, not fetched: the import is rewritten to the server's path.
    expect(compiled.imports.map((entry) => entry.specifier)).toContain('react');
    expect(compiled.importMap['react']).toBe('/runtime/react');
    expect(compiled.importMap['react/jsx-runtime']).toBe('/runtime/react/jsx-runtime');
    // The module keeps the bare specifier; the import map is what a sandbox installs.
    expect(compiled.module).toContain('from "react/jsx-runtime"');

    // And it renders: the real React server renderer produces the component's markup.
    const markup = await renderDefaultExport(compiled.module);
    expect(markup).toContain('id="counter"');
    expect(markup).toContain('Clicked 0');
  });

  it('returns a line and column diagnostic for broken TSX, with no path in it', async () => {
    const broken = await card(
      tsxPrototype(['export default function Broken() {', '  const broken = ;', '  return <main id="app">{broken}</main>;', '}'].join('\n')),
    );

    const response = await compile(broken.id);
    expect(response.status).toBe(400);
    const failure = response.body as CompileFailure;
    expect(failure.status).toBe('failed');
    expect(failure.objectId).toBe(broken.id);
    expect(failure.message).toContain('does not compile');
    expect(failure.diagnostics.length).toBeGreaterThan(0);
    const first = failure.diagnostics[0];
    expect(first?.line).toBe(2);
    expect(first?.column).toBeGreaterThanOrEqual(1);
    expect(first?.text.length).toBeGreaterThan(0);

    // Nothing from this server's filesystem, and no stack, anywhere in the answer.
    const body = JSON.stringify(response.body);
    expect(body).not.toMatch(/\/home\//);
    expect(body).not.toMatch(/node_modules/);
    expect(body).not.toMatch(/\/tmp\//);
    expect(body).not.toContain('    at ');
    expect(body).not.toContain('prototype.tsx:');
  });

  it('returns a structured CompileFailure with diagnostics for an empty prototype revision', async () => {
    const empty = await card(tsxPrototype(''));

    const response = await compile(empty.id);
    expect(response.status).toBe(400);
    const failure = response.body as CompileFailure;
    expect(failure.status).toBe('failed');
    expect(failure.objectId).toBe(empty.id);
    expect(failure.revisionId).toMatch(/^rev_/);
    expect(failure.message).toContain('does not compile');
    expect(failure.message).toContain('no TSX source');
    expect(failure.diagnostics.length).toBeGreaterThan(0);
    expect(failure.diagnostics[0]?.text).toContain('no TSX source');
    expect(failure.diagnostics[0]?.line).toBeNull();
    // A named compile failure, not a raw schema error from the success shape.
    expect(JSON.stringify(response.body)).not.toContain('Too small');
  });

  it('returns a structured CompileFailure when the source compiles to an empty module', async () => {
    const commentOnly = await card(tsxPrototype('// nothing to run yet'));

    const response = await compile(commentOnly.id);
    expect(response.status).toBe(400);
    const failure = response.body as CompileFailure;
    expect(failure.status).toBe('failed');
    expect(failure.message).toContain('does not compile');
    expect(failure.message).toContain('empty module');
    expect(failure.diagnostics[0]?.text).toContain('empty module');
    expect(JSON.stringify(response.body)).not.toContain('Too small');
  });

  it('refuses an import that is not in the vendored runtime', async () => {
    const networked = await card(
      // The import is used, so the compiler has to resolve it: an unused import is
      // elided by TypeScript's own rules and would never reach the resolver.
      tsxPrototype([
        'import helper from "https://cdn.example.com/x.js";',
        'export default () => <div>{String(helper)}</div>;',
      ].join('\n')),
    );
    const response = await compile(networked.id);
    expect(response.status).toBe(400);
    const failure = response.body as CompileFailure;
    expect(failure.diagnostics[0]?.text).toContain('cdn.example.com');
    expect(JSON.stringify(response.body)).not.toMatch(/\/home\//);
  });

  it('serves the vendored runtime with the right content type and no network', async () => {
    const manifest = expectStatus(
      await api<{ modules: Record<string, string> }>(server, 'GET', '/runtime'),
      200,
    );
    for (const name of ['react', 'react-dom', 'recharts', 'lucide-react']) {
      expect(manifest.modules[name]).toBe(`/runtime/${name}`);
    }

    for (const name of ['react', 'react/jsx-runtime', 'react-dom/client', 'recharts', 'lucide-react']) {
      const response = await fetch(`${server.url}/runtime/${name}`);
      expect(response.status, name).toBe(200);
      expect(response.headers.get('content-type'), name).toContain('text/javascript');
      const text = await response.text();
      // Real module text, not an error page: it is ESM and it exports something.
      expect(text, name).toContain('export');
      expect(text.length, name).toBeGreaterThan(1000);
      expect(text, name).not.toContain('cdn.');
    }

    const unknown = await fetch(`${server.url}/runtime/not-a-module`);
    expect(unknown.status).toBe(404);
  });
});
