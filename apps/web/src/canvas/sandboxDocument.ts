/**
 * The document a prototype's sandboxed iframe loads, and the scripts that run in it.
 *
 * The frame has `allow-scripts` but not `allow-same-origin`: an opaque origin that
 * cannot read the app's storage, tokens, or DOM. Everything it knows arrives as a
 * `postMessage` from the app, and everything it does goes back as one. This module is
 * pure string assembly — no DOM, no fetch — so unit tests can assert on the exact
 * document a frame receives without a browser.
 *
 * The document is loaded as `srcdoc`, which has no URL of its own, so the origin and
 * card identity travel as an inline config object rather than a query string.
 */

export interface SandboxDocumentInput {
  /** The app origin, e.g. `http://localhost:5173`; the frame pins postMessage to it. */
  readonly appOrigin: string;
  /** The card this frame belongs to; the bridge only ever addresses its own slice. */
  readonly cardId: string;
  readonly roomId: string;
  /**
   * URL of the app's single runtime chunk (`kilnRuntime.ts`). Every vendored
   * specifier maps here, so a prototype's hooks and its renderer share one React.
   */
  readonly runtimeUrl: string;
  /** Static markup and styles from the prototype's source, shown before React mounts. */
  readonly html: string;
  readonly css: string;
}

/** Escapes a value for embedding inside a `<script>` as a JS string literal. */
function jsString(value: string): string {
  // JSON.stringify covers quotes and backslashes; the `<` split keeps a literal
  // `</script>` from closing the tag the value sits inside.
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

/**
 * The bridge: opens the channel, answers reads and writes, and defines the `kiln`
 * hook module a prototype imports. It holds no token — a write is a request the app
 * performs with its own credentials.
 */
const BRIDGE_SOURCE = `(function () {
  'use strict';
  var config = window.__kilnSandbox || {};
  var appOrigin = config.appOrigin || null;
  function post(message) {
    // A null origin would mean "anywhere"; refuse to post at all rather than leak.
    if (!appOrigin) return;
    window.parent.postMessage(message, appOrigin);
  }
  var pending = new Map();
  var seq = 0;
  function request(message) {
    return new Promise(function (resolve, reject) {
      var id = 'r' + ++seq;
      message.requestId = id;
      pending.set(id, { resolve: resolve, reject: reject });
      post(message);
      setTimeout(function () {
        if (pending.has(id)) {
          pending.delete(id);
          reject(new Error('the app did not answer in time'));
        }
      }, 5000);
    });
  }
  var changedListeners = [];
  var modeListeners = [];
  var currentMode = { state: 'default', viewport: 'desktop' };
  var knownValues = {};
  window.addEventListener('message', function (event) {
    if (appOrigin && event.origin !== appOrigin) return;
    var data = event.data;
    if (typeof data !== 'object' || data === null) return;
    if (data.type === 'kiln.state.value' || data.type === 'kiln.state.refused') {
      var waiter = pending.get(data.requestId);
      if (waiter === undefined) return;
      pending.delete(data.requestId);
      if (data.type === 'kiln.state.refused') waiter.reject(new Error(data.reason));
      else waiter.resolve(data);
    } else if (data.type === 'kiln.state.changed') {
      knownValues[data.key] = data.removed ? undefined : data.value;
      changedListeners.slice().forEach(function (l) { l(data.key, data.value, data.removed); });
    } else if (data.type === 'kiln.mode') {
      currentMode = { state: data.state, viewport: data.viewport };
      modeListeners.slice().forEach(function (l) { l(data.state, data.viewport); });
    }
  });
  function fail(lines) {
    var host = document.getElementById('kiln-root') || document.body;
    var panel = document.createElement('pre');
    panel.id = 'kiln-diagnostic';
    panel.setAttribute('role', 'alert');
    panel.style.cssText = 'margin:0;padding:12px 14px;font:12px/1.5 ui-monospace,Menlo,monospace;color:#7f1d1d;background:#fef2f2;border:1px solid #fecaca;border-radius:8px;white-space:pre-wrap;overflow:auto;max-height:100%;box-sizing:border-box;';
    panel.textContent = lines.join('\\n');
    host.replaceChildren(panel);
  }
  var React = null;
  function defineKiln(react) {
    React = react;
    window.kiln = {
      React: react,
      useRoomState: function (key, initial) {
        var stateRef = React.useRef(knownValues[key] === undefined ? initial : knownValues[key]);
        var force = React.useState(0)[1];
        React.useEffect(function () {
          var listener = function (changedKey, value, removed) {
            if (changedKey !== key) return;
            stateRef.current = removed ? initial : value;
            knownValues[key] = stateRef.current;
            force(function (n) { return n + 1; });
          };
          changedListeners.push(listener);
          return function () {
            changedListeners = changedListeners.filter(function (l) { return l !== listener; });
          };
        }, [key]);
        var setValue = React.useCallback(function (next) {
          var value = typeof next === 'function' ? next(stateRef.current) : next;
          stateRef.current = value;
          knownValues[key] = value;
          force(function (n) { return n + 1; });
          post({ type: 'kiln.state.set', key: key, value: value });
        }, [key]);
        return [stateRef.current, setValue];
      },
      useMockupState: function () {
        var force = React.useState(0)[1];
        React.useEffect(function () {
          var listener = function () { force(function (n) { return n + 1; }); };
          modeListeners.push(listener);
          return function () {
            modeListeners = modeListeners.filter(function (l) { return l !== listener; });
          };
        }, []);
        return currentMode;
      }
    };
  }
  window.addEventListener('error', function (event) {
    fail(['the prototype threw at runtime', '', String(event.message)]);
  });
  window.kilnSandbox = { defineKiln: defineKiln, fail: fail, request: request, post: post };
})();`;

/**
 * The loader. Order matters and is the whole point of this file: the import map must
 * be installed before any bare specifier is imported, or the runtime import fails and
 * the prototype can never share the app's React instance.
 */
const LOADER_SOURCE = `(async function () {
  'use strict';
  var sandbox = window.kilnSandbox;
  var root = document.getElementById('kiln-root');
  if (!sandbox || !root) { return; }
  var fail = sandbox.fail;
  try {
    // 1. Ask the app for the compiled module and the import map the room computed.
    var reply = await sandbox.request({ type: 'kiln.ready' });
    if (reply.type !== 'kiln.state.value') {
      fail(['the app did not send the compiled module', '', String(reply.reason || '')]);
      return;
    }
    // 2. Install the map first: every import below resolves through it.
    var map = document.createElement('script');
    map.type = 'importmap';
    map.textContent = JSON.stringify({
      imports: Object.assign({ 'kiln-runtime': (window.__kilnSandbox || {}).runtimeUrl || '/kiln-runtime.js' }, reply.importMap || {}),
    });
    document.head.appendChild(map);
    // 3. The vendored runtime, from the app's own single chunk. It publishes itself
    //    on window.__kilnRuntime because a bundled chunk's exports are tree-shaken
    //    away when nothing in the app imports them; the prototype's module imports
    //    the same URLs, so its hooks share this React instance.
    await import('kiln-runtime');
    var shared = window.__kilnRuntime;
    if (!shared || typeof shared.createRoot !== 'function') {
      fail(['the vendored runtime did not expose createRoot', '', 'got: ' + Object.keys(shared || {}).join(', ')]);
      return;
    }
    var React = shared.React;
    var createRoot = shared.createRoot;
    sandbox.defineKiln(React);
    // 4. The compiled module itself, then render whatever it exported as default.
    var url = URL.createObjectURL(new Blob([reply.module], { type: 'text/javascript' }));
    var mod = await import(url);
    URL.revokeObjectURL(url);
    var Component = mod.default;
    if (typeof Component !== 'function') {
      fail(['this prototype does not export a component', '', 'exported: ' + Object.keys(mod).join(', ')]);
      return;
    }
    root.replaceChildren();
    createRoot(root).render(React.createElement(Component));
  } catch (error) {
    var lines = ['this prototype did not load', '', String(error && error.message ? error.message : error)];
    if (error && error.errors) {
      error.errors.forEach(function (e) { lines.push(String(e.text || e)); });
    }
    fail(lines);
  }
})();`;

/** The full `srcdoc` document for one prototype frame. */
export function sandboxDocument(input: SandboxDocumentInput): string {
  const config = [
    '{',
    `appOrigin: ${jsString(input.appOrigin)},`,
    `cardId: ${jsString(input.cardId)},`,
    `roomId: ${jsString(input.roomId)},`,
    `runtimeUrl: ${jsString(input.runtimeUrl)}`,
    '}',
  ].join(' ');
  const bridge = BRIDGE_SOURCE.replace(/<\/script/g, '<\\/script');
  const loader = LOADER_SOURCE.replace(/<\/script/g, '<\\/script');
  const card = input.cardId.replace(/"/g, '&quot;');
  return [
    '<!doctype html><html><head><meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1" />',
    `<style>${input.css}</style>`,
    `<script>window.__kilnSandbox = ${config};</script>`,
    `<script>${bridge}</script>`,
    `<script type="module">${loader}</script>`,
    `</head><body data-kiln-card="${card}">`,
    `<div id="kiln-root" data-kiln-card="${card}">${input.html}</div>`,
    '</body></html>',
  ].join('');
}
