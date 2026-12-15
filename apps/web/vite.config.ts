/// <reference types="vitest/config" />
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/** Where the room authority listens; the dev server proxies /api and /rooms to it. */
const ROOM_SERVER = process.env['VITE_ROOM_SERVER_ORIGIN'] ?? 'http://127.0.0.1:8787';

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
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
