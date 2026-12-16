import { describe, expect, it } from 'vitest';
import { RUNTIME_SPECIFIERS, runtimeImportMap, sandboxDocument } from './sandboxDocument';

const input = {
  appOrigin: 'http://localhost:5173',
  cardId: 'obj_proto09',
  roomId: 'room_kiln01',
  html: '<div id="placeholder">static</div>',
  css: 'body{margin:0}',
  js: '',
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

  it('builds the map before importing the runtime, and imports the blob it built', () => {
    const doc = sandboxDocument(input);
    const mapAt = doc.indexOf('window.__kilnImportMap');
    const runtimeAt = doc.indexOf('await import(runtimeUrl)');
    expect(mapAt).toBeGreaterThan(-1);
    expect(runtimeAt).toBeGreaterThan(-1);
    // Importing before the map exists is the bug that made hooks unusable.
    expect(mapAt).toBeLessThan(runtimeAt);
  });

  it('maps every runtime specifier to the one blob the parent sent', () => {
    const doc = sandboxDocument(input);
    // The specifier list is generated from one constant, so a specifier cannot be
    // mapped somewhere else (a second URL is how a second React loads).
    for (const specifier of RUNTIME_SPECIFIERS) expect(doc).toContain(JSON.stringify(specifier));
    expect(doc).toContain('URL.createObjectURL(new Blob([reply.runtimeSource]');
    expect(doc).toContain('specifiers.forEach(function (name) { imports[name] = blobUrl; })');
    // The frame must not fetch a runtime module itself: it is opaque-origin, and
    // Chromium refuses that fetch (measured: net::ERR_FAILED, no CORS header).
    expect(doc).not.toMatch(/import\('\/runtime\//);
    expect(doc).not.toContain("await import('kiln-runtime')");
    expect(doc).not.toContain('/kiln-runtime.js');
  });

  it('has exactly one entry per specifier, all pointing at the same blob', () => {
    const map = runtimeImportMap('blob:null/one');
    expect(Object.keys(map).sort()).toEqual([...RUNTIME_SPECIFIERS].sort());
    // One React: every specifier resolves to the identical URL.
    expect(new Set(Object.values(map)).size).toBe(1);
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

describe('DOM-anchored pin support inside the frame', () => {
  it('carries the selector script and bridge requests before the loader', () => {
    const doc = sandboxDocument(input);
    expect(doc).toContain('__kilnPinSelectors');
    expect(doc).toContain('kiln.selector.at');
    expect(doc).toContain('kiln.selector.resolve');
    expect(doc).toContain('kiln.dom.changed');
    expect(doc.indexOf('__kilnPinSelectors')).toBeLessThan(doc.indexOf('kiln.selector.at'));
  });
});
