import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

/**
 * The package this server is, resolved from this module rather than from the process's
 * working directory: a runtime bundle must resolve the same way whoever started the
 * server and from wherever.
 */
export function packageRoot(): string {
  return fileURLToPath(new URL('../..', import.meta.url));
}

/**
 * The browser runtime a TSX prototype imports, vendored by the room server itself.
 *
 * A prototype runs in a sandboxed iframe with no network, so `import React from
 * "react"` cannot resolve to a CDN and must not: a judge offline still has to see the
 * mockup work. Each module is bundled once, on first request, from the packages this
 * server already depends on, and served under a stable path. Nothing here reads the
 * network, and no path or version is ever part of a response body.
 */
export const RUNTIME_MODULES = [
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
  'react-dom/server',
  'recharts',
  'lucide-react',
] as const;
export type RuntimeModule = (typeof RUNTIME_MODULES)[number];

/** Where a module is served, and the URL a compiled prototype should import. */
export function runtimeUrl(module: string): string {
  return `/runtime/${module}`;
}

export function isRuntimeModule(name: string): name is RuntimeModule {
  return (RUNTIME_MODULES as readonly string[]).includes(name);
}

/**
 * The bundler output for one module, cached for the life of the process. A bundle is
 * deterministic for a given dependency tree, so one build per module is enough, and a
 * request that arrives while a build is in flight waits on the same promise.
 */
const bundles = new Map<string, Promise<string>>();

async function bundle(module: RuntimeModule): Promise<string> {
  const result = await build({
    stdin: {
      // Re-export the package through a virtual entry, so a CommonJS package becomes a
      // real ES module with named exports instead of an interop shim at the call site.
      // A CommonJS package has no ESM default and an ES package may have no default
      // either, so the wrapper supplies one from the namespace and keeps the named
      // exports intact: `import React from "react"` and `import { useState } from
      // "react"` both work against the same bundle.
      contents: [
        `import * as ns from ${JSON.stringify(module)};`,
        `export * from ${JSON.stringify(module)};`,
        'export default (ns.default ?? ns);',
      ].join('\n'),
      loader: 'js',
      resolveDir: packageRoot(),
    },
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    write: false,
    legalComments: 'none',
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'silent',
  });
  const file = result.outputFiles?.[0];
  if (file === undefined) throw new Error(`bundling the ${module} runtime produced no output`);
  return file.text;
}

/** The ES module text for one vendored runtime module. */
export function runtimeSource(module: RuntimeModule): Promise<string> {
  const cached = bundles.get(module);
  if (cached !== undefined) return cached;
  const pending = bundle(module);
  bundles.set(module, pending);
  // A failed build must not poison the cache: the next request tries again.
  pending.catch(() => bundles.delete(module));
  return pending;
}

/** The manifest a sandbox can fetch to know every module and where it lives. */
export function runtimeManifest(): { readonly modules: Readonly<Record<string, string>> } {
  const modules: Record<string, string> = {};
  for (const module of RUNTIME_MODULES) modules[module] = runtimeUrl(module);
  return { modules };
}
