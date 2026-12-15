/// <reference types="vitest/config" />
import { fileURLToPath } from 'node:url';
import { build, defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/**
 * Where the room authority listens; the dev server proxies /api and /rooms to it.
 *
 * `KILN_PROXY_TARGET` is read by the Vite process only, so the harness can point
 * the proxy at its own server without also injecting that origin into the
 * browser bundle. Injecting it as `VITE_ROOM_SERVER_ORIGIN` would make the app
 * call the authority cross-origin, which the browser blocks because the server
 * sends no CORS headers.
 */
const ROOM_SERVER =
  process.env['KILN_PROXY_TARGET'] ?? process.env['VITE_ROOM_SERVER_ORIGIN'] ?? 'http://127.0.0.1:8787';

/**
 * Emits the sandbox runtime as its own file, at a URL the app can hand a frame.
 *
 * A prototype's iframe needs `react`, `react/jsx-runtime` and `react-dom/client` to
 * resolve to ONE React instance, or every hook call throws. So this builds
 * `src/canvas/kilnRuntime.ts` in lib mode — which, unlike a normal app entry, keeps
 * the export surface intact — and exposes the emitted URL through the
 * `virtual:kiln-runtime-url` module. `import ... from '...kilnRuntime.ts?url'` looks
 * like it would work but does not: Vite resolves an unknown extension by MIME type,
 * which yields a `data:` URL of the wrong kind.
 */
function sandboxRuntime(): Plugin {
  const virtualId = 'virtual:kiln-runtime-url';
  const resolvedId = '\0' + virtualId;
  let source = '';
  // Where the frame fetches it: an emitted asset in a build, a middleware in dev.
  const url = process.env['NODE_ENV'] === 'production' ? '/assets/kiln-runtime.js' : '/kiln-runtime.js';

  return {
    name: 'kiln-sandbox-runtime',
    resolveId(id) {
      return id === virtualId ? resolvedId : null;
    },
    load(id) {
      return id === resolvedId ? `export default ${JSON.stringify(url)};` : null;
    },
    async buildStart() {
      const built = await build({
        logLevel: 'silent',
        configFile: false,
        define: { 'process.env.NODE_ENV': '"production"' },
        build: {
          write: false,
          lib: {
            entry: fileURLToPath(new URL('./src/canvas/kilnRuntime.ts', import.meta.url)),
            formats: ['es'],
            fileName: () => 'kiln-runtime.js',
          },
        },
      });
      const outputs = Array.isArray(built)
        ? built.flatMap((result) => ('output' in result ? result.output : []))
        : 'output' in built
          ? built.output
          : [];
      const chunk = outputs.find((output) => output.type === 'chunk');
      if (chunk !== undefined) source = chunk.code;
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url !== '/kiln-runtime.js') return next();
        res.setHeader('content-type', 'text/javascript');
        res.end(source);
      });
    },
    generateBundle() {
      if (source === '') {
        this.error('the sandbox runtime did not build, so a prototype frame would have no runtime');
        return;
      }
      this.emitFile({ type: 'asset', fileName: 'assets/kiln-runtime.js', source });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), sandboxRuntime()],
  optimizeDeps: {
    exclude: ['@kiln/protocol'],
  },
  server: {
    proxy: {
      // Same-origin in dev: the server sends no CORS headers, and the browser
      // cannot set an Authorization header on a WebSocket.
      '/api': { target: ROOM_SERVER, changeOrigin: true },
      '/rooms': { target: ROOM_SERVER, changeOrigin: true, ws: true },
      // Joining is public and room-independent, so the code lives at the top level.
      // Without this the invite link's join call is a 404 in dev and works only in
      // production, which is the worst place to discover it.
      '/invites': { target: ROOM_SERVER, changeOrigin: true },
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
