import { build } from 'esbuild';
import { RUNTIME_MODULES, runtimeUrl } from './vendor.ts';

/**
 * TSX to runnable ES module, with the vendored runtime as the only thing it may import.
 *
 * The transform is esbuild's: a real compiler, the one already in this tree, not a
 * regex pretending to be one. Every bare specifier is either a vendored runtime module
 * (rewritten to its `/runtime/...` URL) or a compile error, so a prototype can never
 * reach the network for a dependency and a judge offline still sees it run.
 */

/** One import the compiled module needs, and the URL the sandbox must map it to. */
export type ResolvedImport = {
  readonly specifier: string;
  readonly url: string;
};

/** A compiler diagnostic. Line and column are 1-based; no path, no stack. */
export type CompileDiagnostic = {
  readonly text: string;
  readonly line: number | null;
  readonly column: number | null;
  readonly lineText: string | null;
};

export type CompileOutcome =
  | {
      readonly ok: true;
      readonly module: string;
      readonly imports: readonly ResolvedImport[];
      readonly importMap: Readonly<Record<string, string>>;
    }
  | { readonly ok: false; readonly diagnostics: readonly CompileDiagnostic[] };

/**
 * Anything that looks like a host path is removed from a message before it can reach a
 * client: esbuild quotes the file it was reading, and that file lives on this server.
 */
function scrub(message: string): string {
  return message
    .replace(/\/[^\s'"]*node_modules[^\s'"]*/g, 'a dependency')
    .replace(/\/home\/[^\s'"]*/g, 'the server')
    .replace(/\/tmp\/[^\s'"]*/g, 'the server')
    .replace(/\r/g, '');
}

function diagnosticFrom(error: {
  readonly text: string;
  readonly location: { readonly line: number; readonly column: number; readonly lineText: string } | null;
}): CompileDiagnostic {
  return {
    text: scrub(error.text),
    line: error.location?.line ?? null,
    // esbuild reports a 1-based line and a 0-based column; a client wants both 1-based.
    column: error.location === null ? null : error.location.column + 1,
    lineText: error.location === null ? null : scrub(error.location.lineText),
  };
}

/**
 * Compiles one prototype's TSX. `tsx` is the module source the prototype carries; the
 * vendored runtime modules are external and every other bare import is refused.
 */
export async function compileTsx(tsx: string, resolveDir: string): Promise<CompileOutcome> {
  if (tsx.trim().length === 0) {
    return {
      ok: false,
      diagnostics: [
        {
          text: 'the prototype has no TSX source to compile',
          line: null,
          column: null,
          lineText: null,
        },
      ],
    };
  }
  try {
    const result = await build({
      stdin: { contents: tsx, loader: 'tsx', resolveDir, sourcefile: 'prototype.tsx' },
      bundle: true,
      format: 'esm',
      platform: 'browser',
      target: 'es2022',
      jsx: 'automatic',
      write: false,
      metafile: true,
      legalComments: 'none',
      external: [...RUNTIME_MODULES],
      // The allowlist is enforced by the compiler's own resolver, not by a scan of the
      // text: a relative import is the prototype's own file, a vendored module stays
      // external, and anything else - a package this server does not ship, a URL - is
      // an error naming the specifier.
      plugins: [
        {
          name: 'kiln-runtime-only',
          setup(pluginBuild) {
            pluginBuild.onResolve({ filter: /.*/ }, (args) => {
              if (args.kind === 'entry-point') return undefined;
              if (args.path.startsWith('.') || args.path.startsWith('/')) return undefined;
              if ((RUNTIME_MODULES as readonly string[]).includes(args.path)) {
                return { path: args.path, external: true };
              }
              return {
                errors: [
                  {
                    text: `"${args.path}" is not part of the vendored runtime; a prototype may import only ${RUNTIME_MODULES.join(', ')}`,
                  },
                ],
              };
            });
          },
        },
      ],
      define: { 'process.env.NODE_ENV': '"production"' },
      logLevel: 'silent',
    });
    const file = result.outputFiles?.[0];
    if (file === undefined) {
      return {
        ok: false,
        diagnostics: [{ text: 'the compiler produced no output', line: null, column: null, lineText: null }],
      };
    }
    if (file.text.trim().length === 0) {
      return {
        ok: false,
        diagnostics: [
          {
            text: 'the prototype source compiled to an empty module',
            line: null,
            column: null,
            lineText: null,
          },
        ],
      };
    }
    // The metafile names exactly the specifiers that stayed external, which is the set
    // the sandbox has to map; nothing else can survive the bundle.
    const inputs = Object.values(result.metafile?.outputs ?? {});
    const specifiers = new Set<string>();
    for (const output of inputs) {
      for (const imported of output.imports ?? []) {
        if (imported.external && (RUNTIME_MODULES as readonly string[]).includes(imported.path)) {
          specifiers.add(imported.path);
        }
      }
    }
    const imports: ResolvedImport[] = [...specifiers]
      .sort()
      .map((specifier) => ({ specifier, url: runtimeUrl(specifier) }));
    const importMap: Record<string, string> = {};
    for (const entry of imports) importMap[entry.specifier] = entry.url;
    return { ok: true, module: file.text, imports, importMap };
  } catch (error) {
    const failures = (error as { errors?: readonly { text: string; location: never | null }[] }).errors;
    if (Array.isArray(failures) && failures.length > 0) {
      return {
        ok: false,
        diagnostics: failures.map((failure) =>
          diagnosticFrom(failure as unknown as { text: string; location: never | null }),
        ),
      };
    }
    // Never the error object: its message can quote the path it was reading.
    return {
      ok: false,
      diagnostics: [
        {
          text: 'the compiler could not read this prototype',
          line: null,
          column: null,
          lineText: null,
        },
      ],
    };
  }
}
