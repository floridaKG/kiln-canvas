/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Base origin of the room authority; unset means same-origin through the dev proxy. */
  readonly VITE_ROOM_SERVER_ORIGIN?: string;
  /** `local` keeps the canvas usable with no server; unset or `server` uses the authority. */
  readonly VITE_ROOM_MODE?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

/**
 * The URL of the sandbox runtime chunk, emitted by the `kiln-sandbox-runtime` plugin
 * in `vite.config.ts`. A prototype frame imports it so its hooks and its renderer
 * share one React instance.
 */
declare module 'virtual:kiln-runtime-url' {
  const url: string;
  export default url;
}
