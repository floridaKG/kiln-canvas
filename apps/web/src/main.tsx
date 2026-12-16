import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@xyflow/react/dist/style.css';
import './styles.css';
import App from './App';
import { SharePreviewApp } from './ui/SharePreviewApp';
import { sharePreviewFor } from './room/previewClient';

const container = document.getElementById('root');
if (container === null) {
  throw new Error('missing #root element');
}

/**
 * Two pages share this bundle, and the address decides which one boots.
 *
 * `/p/:roomId/:cardId#t=<share token>` is the standalone preview: a page for
 * someone with no Kiln account, which reads one card through a single-purpose
 * share token and never opens a room socket. Everything else is the studio. The
 * choice is made before any component mounts, so a preview browser never runs the
 * studio's boot — no room creation, no session, no token minting on the guest's
 * behalf.
 */
const preview = sharePreviewFor(window.location.href);
const origin: string = import.meta.env.VITE_ROOM_SERVER_ORIGIN ?? '';

createRoot(container).render(
  <StrictMode>
    {preview === null ? (
      <App />
    ) : (
      <SharePreviewApp link={preview.link} token={preview.token} origin={origin} />
    )}
  </StrictMode>,
);
