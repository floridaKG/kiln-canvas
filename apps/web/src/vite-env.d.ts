/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Room WebSocket URL; unset keeps the fixture transport. */
  readonly VITE_ROOM_WS_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
