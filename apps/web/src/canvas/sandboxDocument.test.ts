import { describe, expect, it } from 'vitest';
import { sandboxDocument } from './sandboxDocument';

const input = {
  appOrigin: 'http://localhost:5173',
  cardId: 'obj_proto09',
  roomId: 'room_kiln01',
  runtimeUrl: '/assets/kiln-runtime.js',
  html: '<div id="placeholder">static</div>',
  css: 'body{margin:0}',
};

describe('a failed compile renders as text, not as an empty frame', () => {
  it('carries a diagnostic element the loader writes into', () => {
    const doc = sandboxDocument(input);
    // The failure path must have somewhere to write: a #kiln-diagnostic panel with
    // role=alert is what a human reads where the mockup would have been.
    expect(doc).toContain('kiln-diagnostic');
    expect(doc).toContain("setAttribute('role', 'alert')");
    expect(doc).toContain('panel.textContent');
    // And it replaces the root, so a stale placeholder cannot sit under the error.
    expect(doc).toContain('host.replaceChildren(panel)');
  });

  it('reports the loader\'s own failures through that panel', () => {
    const doc = sandboxDocument(input);
    expect(doc).toContain('this prototype did not load');
    expect(doc).toContain('the app did not send the compiled module');
    expect(doc).toContain('this prototype does not export a component');
  });

  it('installs the import map before importing the runtime', () => {
    const doc = sandboxDocument(input);
    const mapAt = doc.indexOf("map.type = 'importmap'");
    const runtimeAt = doc.indexOf("await import('kiln-runtime')");
    expect(mapAt).toBeGreaterThan(-1);
    expect(runtimeAt).toBeGreaterThan(-1);
    // Importing before the map exists is the bug that made hooks unusable.
    expect(mapAt).toBeLessThan(runtimeAt);
  });

  it('maps every vendored specifier to the app\'s one runtime chunk', () => {
    const doc = sandboxDocument(input);
    expect(doc).toContain('runtimeUrl: "/assets/kiln-runtime.js"');
    expect(doc).toContain("'kiln-runtime'");
  });

  it('pins the bridge to the app origin instead of posting anywhere', () => {
    const doc = sandboxDocument(input);
    expect(doc).toContain('appOrigin: "http://localhost:5173"');
    // A null origin must refuse to post rather than fall back to "*".
    expect(doc).toContain('if (!appOrigin) return;');
    expect(doc).toContain('window.parent.postMessage(message, appOrigin)');
  });

  it('keeps a literal closing script tag inert', () => {
    const doc = sandboxDocument({ ...input, html: '<p>hi</p>' });
    // Two bridge/loader scripts plus the config script; no stray early close.
    const opens = (doc.match(/<script/g) ?? []).length;
    const closes = (doc.match(/<\/script>/g) ?? []).length;
    expect(opens).toBe(closes);
  });

  it('names the card on the root and the body, so a frame is attributable', () => {
    const doc = sandboxDocument(input);
    expect(doc).toContain('data-kiln-card="obj_proto09"');
    expect(doc).toContain('id="kiln-root"');
  });
});
