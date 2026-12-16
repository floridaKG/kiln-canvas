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
  /** Static markup and styles from the prototype's source, shown before React mounts. */
  readonly html: string;
  readonly css: string;
  /**
   * The prototype's own script, run only in legacy mode. A prototype written before
   * the compiled loader existed is HTML/CSS/JS: its `js` is the mockup's behavior, so
   * the document carries it and the loader runs it when no component compiles.
   */
  readonly js: string;
}

/**
 * Every bare specifier a compiled prototype may import, all mapped to the one blob.
 *
 * The frame cannot fetch a runtime module. It is `srcdoc` with `sandbox="allow-scripts"`,
 * so it runs in an opaque origin, and Chromium refuses a cross-origin script fetch from
 * it: measured against the live stack, `/runtime/react` and `/kiln-runtime.js` both came
 * back `net::ERR_FAILED` with "No 'Access-Control-Allow-Origin' header". The app's parent
 * document fetches its own chunk same-origin instead and posts the source in, so the
 * frame needs no CORS header on any host, in dev or in production.
 *
 * One blob is also what keeps a prototype's hooks and its renderer on one React: the
 * authority's `/runtime/react` and `/runtime/react-dom/client` bundles each inline a
 * copy (the two-React defect), while this chunk is built from the app's single instance.
 */
export const RUNTIME_SPECIFIERS = ['react', 'react-dom/client', 'react/jsx-runtime'] as const;

/** The import map every frame installs: each specifier resolves to the one blob URL. */
export function runtimeImportMap(blobUrl: string): Record<string, string> {
  const map: Record<string, string> = {};
  for (const specifier of RUNTIME_SPECIFIERS) map[specifier] = blobUrl;
  return map;
}

/** Escapes a value for embedding inside a `<script>` as a JS string literal. */
function jsString(value: string): string {
  // JSON.stringify covers quotes and backslashes; the `<` split keeps a literal
  // `</script>` from closing the tag the value sits inside.
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

/**
 * Selector capture and geometry inside a prototype frame. Kept as a standalone
 * script so the host can unit-test the exact code the sandbox runs, and so the
 * bridge can resolve pins even when a legacy document has no compiled module.
 */
export const PIN_SELECTOR_SCRIPT_SOURCE = `(function () {
  'use strict';
  var MAX_SELECTOR = 500;
  function escapeCss(value) {
    var text = String(value);
    if (typeof CSS !== 'undefined' && CSS && typeof CSS.escape === 'function') return CSS.escape(text);
    var out = '';
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      out += /[a-zA-Z0-9_-]/.test(ch) ? ch : '\\\\' + ch;
    }
    return out;
  }
  function escapeAttr(value) {
    var text = String(value);
    var out = '';
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      if (ch === '\\\\' || ch === '"') out += '\\\\' + ch;
      else out += ch;
    }
    return out;
  }
  function tagOf(element) {
    return String(element && element.tagName ? element.tagName : '').toLowerCase();
  }
  function attrOf(element, name) {
    if (!element || typeof element.getAttribute !== 'function') return null;
    try { return element.getAttribute(name); } catch (error) { return null; }
  }
  function captureSelector(element) {
    if (!element || element.nodeType !== 1) return null;
    if (element === document.body || element === document.documentElement) return null;
    var root = document.getElementById ? document.getElementById('kiln-root') : null;
    var parts = [];
    var node = element;
    var depth = 0;
    while (node && node.nodeType === 1 && depth < 24) {
      if (node === document.body || node === document.documentElement) break;
      var id = attrOf(node, 'id');
      if (id) {
        parts.unshift('#' + escapeCss(id));
        break;
      }
      var testid = attrOf(node, 'data-testid');
      if (testid) {
        parts.unshift('[data-testid="' + escapeAttr(testid) + '"]');
        break;
      }
      var tag = tagOf(node);
      if (!tag) return null;
      var parent = node.parentElement || null;
      var index = 1;
      var count = 0;
      if (parent && parent.children) {
        var siblings = parent.children;
        for (var i = 0; i < siblings.length; i++) {
          var sibling = siblings[i];
          if (tagOf(sibling) === tag) {
            count += 1;
            if (sibling === node) index = count;
          }
        }
      }
      parts.unshift(count > 1 ? tag + ':nth-of-type(' + index + ')' : tag);
      if (root && node === root) break;
      node = parent;
      depth += 1;
    }
    if (parts.length === 0) return null;
    var selector = parts.join(' > ');
    if (selector.length > MAX_SELECTOR) {
      var last = parts[parts.length - 1];
      return last && last.length <= MAX_SELECTOR ? last : null;
    }
    return selector;
  }
  function pointForElement(element) {
    if (!element || typeof element.getBoundingClientRect !== 'function') return null;
    var rect;
    try { rect = element.getBoundingClientRect(); } catch (error) { return null; }
    if (!rect) return null;
    var width = window.innerWidth || (document.documentElement && document.documentElement.clientWidth) || 0;
    var height = window.innerHeight || (document.documentElement && document.documentElement.clientHeight) || 0;
    if (!(width > 0) || !(height > 0)) return null;
    if (rect.width === 0 && rect.height === 0) return null;
    var x = (rect.left + rect.width / 2) / width;
    var y = (rect.top + rect.height / 2) / height;
    if (!isFinite(x) || !isFinite(y)) return null;
    return { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
  }
  function pointForSelector(selector) {
    if (typeof selector !== 'string' || selector.length === 0 || selector.length > MAX_SELECTOR) return null;
    if (typeof document.querySelector !== 'function') return null;
    var element = null;
    try { element = document.querySelector(selector); } catch (error) { return null; }
    return element ? pointForElement(element) : null;
  }
  function elementAt(x, y) {
    if (typeof document.elementFromPoint !== 'function') return null;
    var width = window.innerWidth || (document.documentElement && document.documentElement.clientWidth) || 0;
    var height = window.innerHeight || (document.documentElement && document.documentElement.clientHeight) || 0;
    if (!(width > 0) || !(height > 0)) return null;
    var nx = typeof x === 'number' && isFinite(x) ? Math.min(1, Math.max(0, x)) : 0.5;
    var ny = typeof y === 'number' && isFinite(y) ? Math.min(1, Math.max(0, y)) : 0.5;
    try { return document.elementFromPoint(nx * width, ny * height); } catch (error) { return null; }
  }
  window.__kilnPinSelectors = {
    captureSelector: captureSelector,
    pointForElement: pointForElement,
    pointForSelector: pointForSelector,
    elementAt: elementAt
  };
})();`;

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
    // Every reply carries the requestId it answers, including the compile answer a
    // frame waits on to mount: a reply type this list forgets is a request that
    // times out, which is how a prototype stayed blank with nothing in the console.
    if (data.type === 'kiln.state.value' || data.type === 'kiln.state.refused' || data.type === 'kiln.compiled' || data.type === 'kiln.diagnostic') {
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
    } else if (data.type === 'kiln.selector.at') {
      if (typeof data.requestId !== 'string' || data.requestId.length === 0) return;
      var pinSelectors = window.__kilnPinSelectors || {};
      var target = typeof pinSelectors.elementAt === 'function' ? pinSelectors.elementAt(data.x, data.y) : null;
      var capturedSelector = target && typeof pinSelectors.captureSelector === 'function' ? pinSelectors.captureSelector(target) : null;
      var capturedPoint = target && typeof pinSelectors.pointForElement === 'function' ? pinSelectors.pointForElement(target) : null;
      post({
        type: 'kiln.selector.captured',
        requestId: data.requestId,
        selector: capturedSelector,
        x: capturedPoint ? capturedPoint.x : null,
        y: capturedPoint ? capturedPoint.y : null
      });
    } else if (data.type === 'kiln.selector.resolve') {
      if (typeof data.requestId !== 'string' || data.requestId.length === 0) return;
      var resolver = window.__kilnPinSelectors || {};
      var rects = {};
      var selectors = Array.isArray(data.selectors) ? data.selectors.slice(0, 100) : [];
      for (var si = 0; si < selectors.length; si++) {
        var sel = selectors[si];
        if (typeof sel !== 'string' || sel.length === 0 || sel.length > 500) continue;
        rects[sel] = typeof resolver.pointForSelector === 'function' ? resolver.pointForSelector(sel) : null;
      }
      post({ type: 'kiln.selector.rects', requestId: data.requestId, rects: rects });
    }
  });
  var domChangedPending = false;
  function scheduleDomChanged() {
    if (domChangedPending) return;
    domChangedPending = true;
    var flush = function () {
      domChangedPending = false;
      post({ type: 'kiln.dom.changed' });
    };
    if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(flush);
    else setTimeout(flush, 16);
  }
  function observeDom() {
    if (typeof MutationObserver !== 'function' || !document.body) return;
    try {
      var observer = new MutationObserver(scheduleDomChanged);
      observer.observe(document.body, { childList: true, subtree: true, attributes: true });
    } catch (error) {
      // A frame without MutationObserver still gets the explicit render notifications.
    }
    if (typeof window.addEventListener === 'function') window.addEventListener('resize', scheduleDomChanged);
  }
  if (document.body) observeDom();
  else if (typeof window.addEventListener === 'function') window.addEventListener('DOMContentLoaded', observeDom);
  // The app pushes the card's existing slice right after answering kiln.ready, but a
  // legacy document runs its script later (after a compiled attempt that exported no
  // component, the script installs its listener only after the blob imports settle),
  // so the first push can land before that listener exists. Re-delivering the stored
  // values after the script has run hands it the same message it missed.
  function replayKnownValues() {
    Object.keys(knownValues).forEach(function (key) {
      var value = knownValues[key];
      if (value === undefined) return;
      var message = { type: 'kiln.state.changed', key: key, value: value, removed: false };
      if (typeof window.dispatchEvent === 'function' && typeof MessageEvent === 'function') {
        try {
          window.dispatchEvent(new MessageEvent('message', { data: message, origin: appOrigin }));
          return;
        } catch (error) {
          // A frame without a constructible MessageEvent falls back to its hooks.
        }
      }
      changedListeners.slice().forEach(function (l) { l(key, value, false); });
    });
  }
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
  // Both render modes share this object. A legacy HTML/CSS/JS prototype has no
  // hooks, so the same two requests are also exposed as promises: state.get resolves
  // from the snapshot the app holds, and state.set is the same request the compiled
  // hook makes, refusals included.
  var kiln = {
    state: {
      get: function (key) {
        return request({ type: 'kiln.state.get', key: key }).then(function (reply) {
          return reply.found ? reply.value : undefined;
        });
      },
      set: function (key, value) {
        return request({ type: 'kiln.state.set', key: key, value: value === undefined ? null : value });
      }
    }
  };
  window.kiln = kiln;
  function defineKiln(react) {
    React = react;
    kiln.React = react;
    kiln.useRoomState = function (key, initial) {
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
          // A value can land between render and this subscription, so the stored
          // value is reconciled once the listener exists rather than left stale.
          if (Object.prototype.hasOwnProperty.call(knownValues, key)) {
            var latest = knownValues[key] === undefined ? initial : knownValues[key];
            if (latest !== stateRef.current) {
              stateRef.current = latest;
              force(function (n) { return n + 1; });
            }
          }
          return function () {
            changedListeners = changedListeners.filter(function (l) { return l !== listener; });
          };
        }, [key]);
        var setValue = React.useCallback(function (next) {
          var value = typeof next === 'function' ? next(stateRef.current) : next;
          stateRef.current = value;
          knownValues[key] = value;
          force(function (n) { return n + 1; });
          // A write is a request, not a fire-and-forget post: it needs a requestId so
          // the app can answer it, and a refusal must roll the optimistic value back.
          request({ type: 'kiln.state.set', key: key, value: value }).catch(function (error) {
            stateRef.current = knownValues[key] === undefined ? initial : knownValues[key];
            force(function (n) { return n + 1; });
            if (typeof config.onRefused === 'function') config.onRefused(String(error && error.message ? error.message : error));
          });
        }, [key]);
        return [stateRef.current, setValue];
    };
    kiln.useMockupState = function () {
        var force = React.useState(0)[1];
        React.useEffect(function () {
          var listener = function () { force(function (n) { return n + 1; }); };
          modeListeners.push(listener);
          return function () {
            modeListeners = modeListeners.filter(function (l) { return l !== listener; });
          };
        }, []);
        return currentMode;
    };
  }
  window.addEventListener('error', function (event) {
    var message = String(event && event.message ? event.message : event);
    // A legacy document is running its own script right now: record the failure for
    // the runner, which reports it with the compile reason beside it.
    if (window.__kilnLegacyRunning === true) {
      if (!window.__kilnLegacyError) window.__kilnLegacyError = message;
      return;
    }
    // Only a document with nothing to show reports its throw. A prototype that already
    // rendered is left alone: one bad listener must not replace a working mockup.
    if (window.__kilnRendered !== true) {
      fail(['the prototype threw at runtime', '', message]);
    }
  });
  window.kilnSandbox = { defineKiln: defineKiln, fail: fail, request: request, post: post, replayKnownValues: replayKnownValues, scheduleDomChanged: scheduleDomChanged };
})();`;

/**
 * The legacy renderer, in its own plain script so it exists before the async loader
 * needs it.
 *
 * A prototype is not required to be a component: the protocol's source is `html`,
 * `css` and `js`, and every card written before the compiled loader existed is
 * exactly that. This restores that document and runs its script, which is the path
 * the sandbox had before L14a. It is a separate script rather than part of the loader
 * so its behavior can be exercised directly, and it is synchronous so a throw in the
 * prototype's own script lands before `kilnRunLegacy` returns.
 */
const LEGACY_RUNNER_SOURCE = `(function () {
  'use strict';
  window.kilnRunLegacy = function (compiledReason, html) {
    var sandbox = window.kilnSandbox;
    var root = document.getElementById('kiln-root');
    if (!sandbox || !root) return false;
    window.__kilnMode = null;
    window.__kilnRendered = false;
    root.innerHTML = html;
    window.__kilnLegacyError = null;
    window.__kilnLegacyRunning = true;
    try {
      var script = document.createElement('script');
      script.textContent = window.__kilnLegacyJs || '';
      document.body.appendChild(script);
    } catch (error) {
      // A browser reports a script's exception to window.onerror instead of throwing
      // here; a host that does throw is handled the same way.
      if (!window.__kilnLegacyError) {
        window.__kilnLegacyError = String(error && error.message ? error.message : error);
      }
    }
    window.__kilnLegacyRunning = false;
    // The card's script has run, so any listener it installed is in place now.
    sandbox.replayKnownValues();
    if (window.__kilnLegacyError) {
      // Both ways failed, and the panel says which: a human cannot tell whether to
      // fix the module or the script behind one generic line.
      sandbox.fail([
        'this prototype did not render',
        '',
        'as a compiled component: ' + compiledReason,
        'as an HTML/CSS/JS document: ' + window.__kilnLegacyError
      ]);
      return false;
    }
    window.__kilnMode = 'legacy';
    window.__kilnRendered = true;
    if (typeof sandbox.scheduleDomChanged === 'function') sandbox.scheduleDomChanged();
    return true;
  };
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
  // The markup the document carried. A legacy render restores it, so a compiled
  // attempt that cleared the root before failing cannot leave the fallback blank.
  var legacyHtml = root.innerHTML;

  function reasonOf(error) {
    return String(error && error.message ? error.message : error);
  }

  async function mountCompiled(reply) {
    // One blob for the whole runtime. The frame is opaque-origin and cannot fetch
    // it, so the app posts the source in; every specifier maps to this one URL, so
    // a prototype's hooks and its renderer are guaranteed the same React.
    var runtimeUrl = URL.createObjectURL(new Blob([reply.runtimeSource], { type: 'text/javascript' }));
    var map = document.createElement('script');
    map.type = 'importmap';
    map.textContent = JSON.stringify({ imports: window.__kilnImportMap(runtimeUrl) });
    document.head.appendChild(map);
    // The runtime, from that blob. It publishes itself on window.__kilnRuntime
    // because a bundled chunk's exports are tree-shaken away when nothing in the
    // app imports them; the prototype's module imports the same URL, so its hooks
    // share this React instance.
    await import(runtimeUrl);
    var shared = window.__kilnRuntime;
    if (!shared || typeof shared.createRoot !== 'function') {
      throw new Error('the vendored runtime did not expose createRoot; got: ' + Object.keys(shared || {}).join(', '));
    }
    var React = shared.React;
    var createRoot = shared.createRoot;
    sandbox.defineKiln(React);
    // The compiled module itself. Its default export is the component; anything
    // else means this prototype is not compiled mode, and the document is.
    var moduleUrl = URL.createObjectURL(new Blob([reply.module], { type: 'text/javascript' }));
    var mod = await import(moduleUrl);
    URL.revokeObjectURL(moduleUrl);
    var Component = mod.default;
    if (typeof Component !== 'function') {
      throw new Error('this prototype does not export a component; exported: ' + Object.keys(mod).join(', '));
    }
    root.replaceChildren();
    window.__kilnMode = 'compiled';
    window.__kilnRendered = true;
    createRoot(root).render(React.createElement(Component));
    if (typeof sandbox.scheduleDomChanged === 'function') sandbox.scheduleDomChanged();
  }

  try {
    // 1. Ask the app what it can give this frame: a compiled module, or a refusal.
    var reply = await sandbox.request({ type: 'kiln.ready' });
    if (reply.type === 'kiln.compiled') {
      try {
        await mountCompiled(reply);
        return;
      } catch (error) {
        window.kilnRunLegacy(reasonOf(error), legacyHtml);
        return;
      }
    }
    // A refusal is not a dead end: the document the card carries is still a
    // prototype, so it renders the way every HTML/CSS/JS card always has.
    var refused = reply.type === 'kiln.diagnostic'
      ? [].concat(reply.lines || ['the app could not compile this prototype']).join(' ')
      : 'the app did not send the compiled module (' + String(reply.type || 'no reply') + ')';
    window.kilnRunLegacy(refused, legacyHtml);
  } catch (error) {
    // The channel itself failed. The legacy path needs nothing from the app to
    // render, so a prototype is not held hostage to a compile round-trip.
    window.kilnRunLegacy('this prototype did not load: ' + reasonOf(error), legacyHtml);
  }
})();`;

/**
 * The map builder, inlined as plain script.
 *
 * It is generated from `RUNTIME_SPECIFIERS` so the document and the tests agree on
 * the exact specifier list: every one maps to the single blob URL, and there is no
 * second entry a duplicate React could be resolved through.
 */
function importMapBuilderSource(): string {
  return `function (blobUrl) { var specifiers = ${JSON.stringify(RUNTIME_SPECIFIERS)}; var imports = {}; specifiers.forEach(function (name) { imports[name] = blobUrl; }); return imports; }`;
}

/** The full `srcdoc` document for one prototype frame. */
export function sandboxDocument(input: SandboxDocumentInput): string {
  const config = [
    '{',
    `appOrigin: ${jsString(input.appOrigin)},`,
    `cardId: ${jsString(input.cardId)},`,
    `roomId: ${jsString(input.roomId)}`,
    '}',
  ].join(' ');
  const pinSelectors = PIN_SELECTOR_SCRIPT_SOURCE.replace(/<\/script/g, '<\\/script');
  const bridge = BRIDGE_SOURCE.replace(/<\/script/g, '<\\/script');
  const runner = LEGACY_RUNNER_SOURCE.replace(/<\/script/g, '<\\/script');
  const loader = LOADER_SOURCE.replace(/<\/script/g, '<\\/script');
  // The prototype's own script travels as a JS string, not as a live tag: it is run by
  // the legacy renderer, after the root holds the card's markup, so its selectors find
  // the document it was written against.
  const legacyJs = jsString(input.js);
  const card = input.cardId.replace(/"/g, '&quot;');
  return [
    '<!doctype html><html><head><meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1" />',
    `<style>${input.css}</style>`,
    `<script>window.__kilnSandbox = ${config};</script>`,
    `<script>window.__kilnLegacyJs = ${legacyJs};</script>`,
    // The map builder is a separate plain script: the module loader runs after the
    // import map exists, and a module cannot create the map it will be resolved by.
    `<script>window.__kilnImportMap = ${importMapBuilderSource()};</script>`,
    `<script>${pinSelectors}</script>`,
    `<script>${bridge}</script>`,
    `<script>${runner}</script>`,
    `<script type="module">${loader}</script>`,
    `</head><body data-kiln-card="${card}">`,
    `<div id="kiln-root" data-kiln-card="${card}">${input.html}</div>`,
    '</body></html>',
  ].join('');
}
