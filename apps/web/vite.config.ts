/// <reference types="vitest/config" />
import { defineConfig } from 'vitest/config';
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

export default defineConfig({
  plugins: [react(), tailwindcss()],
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
