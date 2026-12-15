import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { sandboxDocument, type SandboxDocumentInput } from './sandboxDocument';

/**
 * The two render modes, exercised by running the document's own scripts.
 *
 * The protocol's `PrototypeSource` is `{ html, css, js }`: a prototype is not
 * required to be a component. This package has no DOM, so the test supplies the
 * smallest one the sandbox uses — a root element, a body that runs an appended
 * script the way a browser does, and a parent window that answers `kiln.ready`.
 * Every assertion below is a side effect of that run, not a string match on the
 * document, so a loader that stops rendering cannot pass by still mentioning it.
 */

const APP_ORIGIN = 'http://localhost:5173';

const input: SandboxDocumentInput = {
  appOrigin: APP_ORIGIN,
  cardId: 'obj_proto09',
  roomId: 'room_kiln01',
  html: '<main id="app"><h1 id="hero">Welcome to Kiln</h1><p id="count">count: 0</p></main>',
  css: 'body{margin:0}',
  js: 'document.body.dataset.ready = "1";',
};

/** The scripts of one document, in the order the browser runs them. */
function scripts(doc: string): { source: string; module: boolean }[] {
  return [...doc.matchAll(/<script( type="module")?>([\s\S]*?)<\/script>/g)].map((match) => ({
    source: match[2]!,
    module: match[1] !== undefined,
  }));
}

/** What the app answers one request with. */
type App = (message: Record<string, unknown>) => Record<string, unknown> | undefined;

interface RenderOptions {
  /** Answers `kiln.ready`; every other request gets a refusal unless `app` handles it. */
  readonly ready: Record<string, unknown>;
  /** Messages the app posts immediately after the ready reply, in order. */
  readonly readyFollowUps?: readonly Record<string, unknown>[];
  /** What the compiled module exports as default; `undefined` exports none. */
  readonly moduleDefault?: unknown;
  readonly app?: App;
}

interface RenderRun {
  /** What the root shows now: the card's markup, or nothing after a compile mount. */
  readonly rootHtml: string;
  /** What the diagnostic panel said, if one was shown. */
  readonly diagnostics: string[];
  readonly mode: string | null;
  /** What the card's own script left on the body, if it ran. */
  readonly dataset: Record<string, string>;
  /** The element a compiled mount rendered, if any. */
  readonly mounted: unknown;
}

/**
 * Runs one document against a fake frame. The app answers `kiln.ready` with
 * `options.ready` on the next task, and the frame's two module imports are served
 * from the same options.
 */
async function render(documentInput: SandboxDocumentInput, options: RenderOptions): Promise<RenderRun> {
  const diagnostics: string[] = [];
  const body = {
    dataset: {} as Record<string, string>,
    appendChild(node: { tag: string; textContent: string }) {
      if (node.tag !== 'script') return node;
      // A browser runs an appended script and reports a throw to window.onerror
      // instead of propagating it into the caller; the fake does the same.
      try {
        vm.runInContext(node.textContent, context);
      } catch (error) {
        errorListener?.({ message: error instanceof Error ? error.message : String(error) });
      }
      return node;
    },
  };

  let rootHtml = documentInput.html;
  let mounted: unknown;
  const root = {
    get innerHTML() {
      return rootHtml;
    },
    set innerHTML(value: string) {
      rootHtml = value;
    },
    replaceChildren(node?: { id?: string; textContent?: string }) {
      rootHtml = '';
      if (node?.id === 'kiln-diagnostic') diagnostics.push(node.textContent ?? '');
    },
  };

  const document_ = {
    body,
    head: { appendChild: () => undefined },
    getElementById: (id: string) => (id === 'kiln-root' ? root : null),
    createElement: (tag: string) =>
      tag === 'script'
        ? { tag, textContent: '' }
        : { tag, id: '', textContent: '', style: { cssText: '' }, setAttribute: () => undefined },
  };

  let messageListener: ((event: { origin: string; data: unknown }) => void) | null = null;
  let errorListener: ((event: { message: string }) => void) | null = null;

  const window_ = {
    addEventListener: (type: string, listener: never) => {
      if (type === 'message') messageListener = listener;
      if (type === 'error') errorListener = listener;
    },
    dispatchEvent: (event: { type?: string; origin?: string; data?: unknown }) => {
      if (event.type === 'message') messageListener?.({ origin: event.origin ?? '', data: event.data });
      return true;
    },
    parent: {
      postMessage: (message: Record<string, unknown>) => {
        const requestId = message['requestId'];
        setTimeout(() => {
          const answer =
            message['type'] === 'kiln.ready' ? options.ready : (options.app?.(message) ?? undefined);
          if (answer === undefined) return;
          messageListener?.({ origin: APP_ORIGIN, data: { ...answer, requestId } });
          if (message['type'] !== 'kiln.ready') return;
          // The app's initial slice rides right behind the ready answer, before the
          // frame's loader has finished its async compile attempt.
          for (const followUp of options.readyFollowUps ?? []) {
            messageListener?.({ origin: APP_ORIGIN, data: followUp });
          }
        }, 0);
      },
    },
    location: { origin: APP_ORIGIN },
    // What the runtime blob publishes: one React, and the root renderer.
    __kilnRuntime: {
      React: {
        createElement: (type: unknown) => ({ type }),
        useRef: () => ({}),
        useState: () => [0, () => undefined],
        useEffect: () => undefined,
        useCallback: (fn: unknown) => fn,
      },
      createRoot: () => ({ render: (node: unknown) => (mounted = node) }),
    },
  };

  // Two distinct blob URLs, so the runtime and the prototype's module are told apart.
  let blobs = 0;
  const context = vm.createContext({
    window: window_,
    document: document_,
    URL: { createObjectURL: () => `blob:kiln/${++blobs}`, revokeObjectURL: () => undefined },
    Blob: class {
      constructor(readonly parts: readonly string[]) {}
    },
    MessageEvent: class {
      readonly type: string;
      readonly origin: string;
      readonly data: unknown;
      constructor(type: string, init: { origin?: string; data?: unknown }) {
        this.type = type;
        this.origin = init.origin ?? '';
        this.data = init.data;
      }
    },
    setTimeout,
    console,
  });

  for (const block of scripts(sandboxDocument(documentInput))) {
    if (!block.module) {
      vm.runInContext(block.source, context);
      continue;
    }
    // The frame imports two blob URLs, which is a browser fetch this process cannot
    // perform: the test's module loader stands in for exactly that seam and nothing
    // else, and it is where the test decides what the module exports.
    const loader = block.source.replace(/\bimport\(/g, '__kilnTestImport(');
    (context as unknown as { __kilnTestImport(url: string): Promise<unknown> }).__kilnTestImport = async (
      url: string,
    ) => (url === 'blob:kiln/1' ? {} : { default: options.moduleDefault });
    await (vm.runInContext(loader, context) as Promise<void>);
  }

  return {
    rootHtml,
    diagnostics,
    mode: (window_ as unknown as { __kilnMode?: string | null }).__kilnMode ?? null,
    dataset: body.dataset,
    mounted,
  };
}

/**
 * Lets the frame's own request round-trips finish. The app answers on a timer, and a
 * legacy script chains a read into a write, so one macrotask is not enough.
 */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 4; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

const COMPILED_REPLY = {
  type: 'kiln.compiled',
  module: 'export default function App() { return null }',
  runtimeSource: 'runtime-bytes',
};

function App() {
  return null;
}

describe('a legacy HTML/CSS/JS prototype renders its document, not a diagnostic', () => {
  it('restores the markup and runs the card\'s js when the compile is refused', async () => {
    // The regression: every card written before the compiled loader existed showed
    // #kiln-diagnostic because the loader demanded a component.
    const run = await render(input, {
      ready: { type: 'kiln.diagnostic', lines: ['this prototype does not compile: unexpected token'] },
    });
    expect(run.diagnostics).toEqual([]);
    expect(run.mode).toBe('legacy');
    expect(run.rootHtml).toContain('id="hero"');
    // The card's own script ran: this is the side effect it leaves.
    expect(run.dataset['ready']).toBe('1');
  });

  it('runs the js when the module compiled but exported no component', async () => {
    // A card whose `js` is a plain script compiles to a module with no default
    // export. That is not a failure: it is the legacy document.
    const run = await render(input, { ready: COMPILED_REPLY, moduleDefault: undefined });
    expect(run.diagnostics).toEqual([]);
    expect(run.mode).toBe('legacy');
    expect(run.dataset['ready']).toBe('1');
  });
});

describe('a TSX prototype renders its component', () => {
  it('mounts the module\'s default export and shows no diagnostic', async () => {
    const run = await render(input, { ready: COMPILED_REPLY, moduleDefault: App });
    expect(run.diagnostics).toEqual([]);
    expect(run.mode).toBe('compiled');
    // The root was cleared for React, and the component is what was rendered.
    expect(run.rootHtml).toBe('');
    expect(run.mounted).toEqual({ type: App });
    // A compiled prototype never runs the legacy script.
    expect(run.dataset['ready']).toBeUndefined();
  });
});

describe('a prototype that fails both ways says which', () => {
  it('shows the diagnostic with the js error, beside the compile reason', async () => {
    const run = await render(
      { ...input, js: 'throw new Error("boom in the mockup");' },
      { ready: { type: 'kiln.diagnostic', lines: ['this prototype does not compile: unexpected token'] } },
    );
    expect(run.mode).toBeNull();
    expect(run.diagnostics).toHaveLength(1);
    const panel = run.diagnostics[0]!;
    expect(panel).toContain('boom in the mockup');
    expect(panel).toContain('as a compiled component');
    expect(panel).toContain('as an HTML/CSS/JS document');
    expect(panel).toContain('unexpected token');
  });
});

describe('the state API reaches a legacy document', () => {
  it('reads the room\'s snapshot value and writes it back through the same requests', async () => {
    // The brief's step 3: a control in a legacy prototype must write room state.
    // The app answers the read from its snapshot, and records the write it is asked
    // to perform with its own credentials.
    const written: { key: unknown; value: unknown }[] = [];
    const run = await render(
      {
        ...input,
        js: [
          'window.kiln.state.get("bumps").then(function (value) {',
          '  document.body.dataset.seen = String(value);',
          '  return window.kiln.state.set("bumps", Number(value) + 1);',
          '}).then(function () { document.body.dataset.wrote = "1"; });',
        ].join('\n'),
      },
      {
        ready: { type: 'kiln.diagnostic', lines: ['no compile route'] },
        app: (message) => {
          if (message['type'] === 'kiln.state.get') {
            return { type: 'kiln.state.value', key: message['key'], value: 4, found: true };
          }
          if (message['type'] === 'kiln.state.set') {
            written.push({ key: message['key'], value: message['value'] });
            return { type: 'kiln.state.value', key: message['key'], value: message['value'], found: true };
          }
          return undefined;
        },
      },
    );
    expect(run.mode).toBe('legacy');
    expect(run.diagnostics).toEqual([]);
    await settle();
    expect(run.dataset['seen']).toBe('4');
    expect(written).toEqual([{ key: 'bumps', value: 5 }]);
    expect(run.dataset['wrote']).toBe('1');
  });
});

describe('a legacy document receives the slice that landed before its listener existed', () => {
  it('replays the existing value into the script\'s own message listener', async () => {
    // Defect H2: the app pushes the card's slice right after answering kiln.ready,
    // but a legacy document installs its listener only after the loader's async
    // compile attempt settles, so the push can land first. The replay hands the
    // same message back once the script has run.
    const run = await render(
      {
        ...input,
        js: [
          'window.addEventListener("message", (event) => {',
          '  const message = event.data;',
          '  if (message && message.type === "kiln.state.changed" && message.key === "bumps") {',
          '    document.body.dataset.count = String(message.value);',
          '  }',
          '});',
        ].join('\n'),
      },
      {
        ready: COMPILED_REPLY,
        moduleDefault: undefined,
        readyFollowUps: [{ type: 'kiln.state.changed', key: 'bumps', value: 1, removed: false }],
      },
    );
    expect(run.mode).toBe('legacy');
    await settle();
    // The slice landed while the loader was still waiting on the module import, so
    // the script's listener did not exist yet; the replay reached it after the script.
    expect(run.dataset['count']).toBe('1');
  });

  it('replays nothing when the room holds no keys for this card', async () => {
    const run = await render(
      {
        ...input,
        js: [
          'window.addEventListener("message", (event) => {',
          '  if (event.data && event.data.type === "kiln.state.changed") {',
          '    document.body.dataset.count = String(event.data.value);',
          '  }',
          '});',
        ].join('\n'),
      },
      { ready: COMPILED_REPLY, moduleDefault: undefined },
    );
    await settle();
    expect(run.dataset['count']).toBeUndefined();
  });
});
