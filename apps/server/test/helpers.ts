import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WsServerEvent, type Card, type Room } from '@kiln/protocol';
import { WebSocket, type RawData } from 'ws';
import { DeterministicVariantGenerator } from '../src/generation/deterministic.ts';
import { DeterministicRippleDrafter, type RippleDrafter } from '../src/generation/ripple.ts';
import type { VariantGenerator } from '../src/generation/seam.ts';
import type { VisualEvaluator } from '../src/checks/visual.ts';
import { createKilnServer } from '../src/index.ts';
import type { AddedMemberResponse, CreatedRoomResponse, IssuedTokenResponse } from '../src/schemas.ts';

export type ApiResponse<T> = {
  readonly status: number;
  readonly body: T;
};

export type TestServer = {
  readonly url: string;
  readonly wsUrl: string;
  readonly databasePath: string;
  readonly close: () => Promise<void>;
};

/** Real server, real port, real SQLite file: no transport is mocked anywhere. */
export type ServerOptions = {
  /** Reuse an existing database file, which is how a restart is simulated. */
  readonly databasePath?: string;
  /** Called by `close()`, so a temp directory can outlive one server instance. */
  readonly cleanup?: () => void;
  /** Injected so a test can supply its own generator; defaults to the offline sweep. */
  readonly variantGenerator?: VariantGenerator;
  /** Injected for the same reason; defaults to the offline reconciliation. */
  readonly rippleDrafter?: RippleDrafter;
  /** The Tier-2 browser evaluator, when a test wants the real browser behind the seam. */
  readonly visualEvaluator?: VisualEvaluator;
  /** The built canvas to serve, when a test is about the authority serving the app. */
  readonly webRoot?: string;
};

export function tempDatabasePath(): { readonly databasePath: string; readonly cleanup: () => void } {
  const directory = mkdtempSync(join(tmpdir(), 'kiln-room-'));
  return {
    databasePath: join(directory, 'room.sqlite'),
    cleanup: () => rmSync(directory, { recursive: true, force: true }),
  };
}

export async function startServer(options: ServerOptions = {}): Promise<TestServer> {
  const owned = options.databasePath === undefined ? tempDatabasePath() : null;
  const databasePath = options.databasePath ?? owned?.databasePath ?? '';
  const cleanup = options.cleanup ?? owned?.cleanup;
  // A judge's shell may carry OPENAI_API_KEY / FIREWORKS_API_KEY with
  // KILN_VARIANT_GENERATOR unset. The test server is offline by default regardless:
  // only a test that injects a provider-backed seam reaches one.
  const kiln = createKilnServer({
    databasePath,
    variantGenerator: options.variantGenerator ?? new DeterministicVariantGenerator(),
    rippleDrafter: options.rippleDrafter ?? new DeterministicRippleDrafter(),
    ...(options.visualEvaluator === undefined ? {} : { visualEvaluator: options.visualEvaluator }),
    ...(options.webRoot === undefined ? {} : { webRoot: options.webRoot }),
  });
  const bound = await kiln.listen(0);
  return {
    url: bound.url,
    wsUrl: `ws://127.0.0.1:${bound.port}`,
    databasePath,
    close: async () => {
      await kiln.close();
      cleanup?.();
    },
  };
}

export async function api<T = unknown>(
  server: TestServer,
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  path: string,
  options: { readonly token?: string; readonly body?: unknown } = {},
): Promise<ApiResponse<T>> {
  const headers: Record<string, string> = {};
  if (options.token !== undefined) headers['authorization'] = `Bearer ${options.token}`;
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`${server.url}${path}`, {
    method,
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  const text = await response.text();
  const body: unknown = text.length === 0 ? null : JSON.parse(text);
  return { status: response.status, body: body as T };
}

/** Fails with the server's own error body, so a wrong status is diagnosable. */
export function expectStatus<T>(response: ApiResponse<T>, status: number): T {
  if (response.status !== status) {
    throw new Error(`expected HTTP ${status}, got ${response.status}: ${JSON.stringify(response.body)}`);
  }
  return response.body;
}

export const ALL_SCOPES = [
  'room:read',
  'object:read',
  'object:write',
  'revision:propose',
  'review:request',
  'revision:approve',
  'revision:decline',
  'revision:restore',
  'merge:approve',
  'state:write',
] as const;

export type RoomFixture = {
  readonly roomId: string;
  readonly ownerToken: string;
  readonly ownerSponsorId: string;
  readonly memberToken: string;
  readonly memberSponsorId: string;
  readonly agentToken: string;
  readonly room: Room;
};

export async function bootstrapRoom(
  server: TestServer,
  name = 'Onboarding room',
): Promise<RoomFixture> {
  const created = expectStatus(
    await api<CreatedRoomResponse>(server, 'POST', '/rooms', {
      body: {
        name,
        owner: { displayName: 'Alex', color: '#3366ff', badge: 'alex-1' },
      },
    }),
    201,
  );
  const member = expectStatus(
    await api<AddedMemberResponse>(
      server,
      'POST',
      `/rooms/${created.room.id}/members`,
      {
        token: created.token,
        body: { displayName: 'Maya', color: '#ff6633', badge: 'maya-1', role: 'member' },
      },
    ),
    201,
  );
  const agent = expectStatus(
    await api<IssuedTokenResponse>(server, 'POST', `/rooms/${created.room.id}/tokens`, {
      token: created.token,
      body: { agentLabel: "Alex's Agent", scopes: ALL_SCOPES },
    }),
    201,
  );
  return {
    roomId: created.room.id,
    ownerToken: created.token,
    ownerSponsorId: created.sponsor.id,
    memberToken: member.token,
    memberSponsorId: member.sponsor.id,
    agentToken: agent.token,
    room: created.room,
  };
}

export const briefContent = {
  type: 'brief',
  title: 'Onboarding brief',
  bodyMarkdown: '# Onboarding\nShip a three-step signup.',
  goals: [{ id: 'itm_0001', label: 'Reduce signup to three steps', done: false }],
  constraints: [{ id: 'itm_0002', label: 'Works at 390px', done: true }],
  openQuestions: [{ id: 'itm_0003', label: 'Do we need SSO?', done: false }],
};

export const prototypeContent = {
  type: 'prototype',
  title: 'Onboarding mock',
  source: {
    html: '<main id="app"><h1>Welcome</h1></main>',
    css: 'body { margin: 0; }',
    js: 'document.title = "onboarding";',
  },
  viewport: 'desktop',
  checkBar: [
    { kind: 'console-error', checkId: 'chk_0001', label: 'No console errors', maxErrors: 0 },
    {
      kind: 'overflow',
      checkId: 'chk_0002',
      label: 'No horizontal scroll at 390px',
      viewportWidth: 390,
      maxHorizontalOverflowPx: 0,
    },
  ],
};

export const tasksContent = {
  type: 'tasks',
  title: 'Onboarding tasks',
  rows: [
    {
      id: 'itm_0010',
      title: 'Build the hero step',
      owner: null,
      status: 'todo',
      acceptanceCriteria: [{ id: 'itm_0011', label: 'Renders at 390px', done: false }],
    },
  ],
};

export async function createCard(
  server: TestServer,
  fixture: RoomFixture,
  content: unknown,
  placement: { x: number; y: number; zIndex: number } = { x: 120, y: 80, zIndex: 1 },
): Promise<Card> {
  return expectStatus(
    await api<Card>(server, 'POST', `/rooms/${fixture.roomId}/cards`, {
      token: fixture.ownerToken,
      body: { content, x: placement.x, y: placement.y, width: 320, height: 240, zIndex: placement.zIndex },
    }),
    201,
  );
}

type Waiter = {
  readonly isMatch: (event: WsServerEvent) => boolean;
  readonly resolve: (event: WsServerEvent) => void;
};

/** Thin `ws` client that queues parsed `WsServerEvent`s for assertions. */
export class TestSocket {
  private readonly socket: WebSocket;
  private readonly queue: WsServerEvent[] = [];
  private readonly waiters: Waiter[] = [];

  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.on('message', (data: RawData) => {
      this.queue.push(WsServerEvent.parse(JSON.parse(data.toString())));
      this.flush();
    });
  }

  static open(server: TestServer, roomId: string, token: string): Promise<TestSocket> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(`${server.wsUrl}/rooms/${roomId}/ws`, {
        headers: { authorization: `Bearer ${token}` },
      });
      const client = new TestSocket(socket);
      socket.once('open', () => resolve(client));
      socket.once('unexpected-response', (_request, response) => {
        reject(new Error(`websocket upgrade refused with ${response.statusCode}`));
      });
      socket.once('error', reject);
    });
  }

  private flush(): void {
    for (let index = this.waiters.length - 1; index >= 0; index -= 1) {
      const waiter = this.waiters[index];
      if (waiter === undefined) continue;
      const found = this.queue.findIndex(waiter.isMatch);
      if (found === -1) continue;
      const [event] = this.queue.splice(found, 1);
      this.waiters.splice(index, 1);
      if (event !== undefined) waiter.resolve(event);
    }
  }

  private awaitEvent(
    isMatch: (event: WsServerEvent) => boolean,
    timeoutMs: number,
  ): Promise<WsServerEvent> {
    const found = this.queue.findIndex(isMatch);
    if (found !== -1) {
      const [event] = this.queue.splice(found, 1);
      if (event !== undefined) return Promise.resolve(event);
    }
    return new Promise<WsServerEvent>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(
          new Error(
            `timed out waiting for a websocket event; received ${JSON.stringify(this.queue.map((event) => event.type))}`,
          ),
        );
      }, timeoutMs);
      this.waiters.push({
        isMatch,
        resolve: (event) => {
          clearTimeout(timer);
          resolve(event);
        },
      });
    });
  }

  /**
   * The next event of `type`. The predicate is the runtime guarantee behind the
   * narrowing assertion: nothing else can be resolved by this call.
   */
  async next<T extends WsServerEvent['type']>(
    type: T,
    timeoutMs = 2000,
  ): Promise<Extract<WsServerEvent, { type: T }>> {
    const event = await this.awaitEvent((candidate) => candidate.type === type, timeoutMs);
    return event as Extract<WsServerEvent, { type: T }>;
  }

  /** Next event of `type` that also satisfies `predicate`. */
  async nextMatching<T extends WsServerEvent['type']>(
    type: T,
    predicate: (event: Extract<WsServerEvent, { type: T }>) => boolean,
    timeoutMs = 2000,
  ): Promise<Extract<WsServerEvent, { type: T }>> {
    const isMatch = (candidate: WsServerEvent): boolean =>
      candidate.type === type && predicate(candidate as Extract<WsServerEvent, { type: T }>);
    const event = await this.awaitEvent(isMatch, timeoutMs);
    return event as Extract<WsServerEvent, { type: T }>;
  }

  send(intent: unknown): void {
    this.socket.send(JSON.stringify(intent));
  }

  /** Resolves with the server's close code once it closes this socket. */
  awaitClose(timeoutMs = 2000): Promise<number> {
    if (this.socket.readyState === WebSocket.CLOSED) return Promise.resolve(0);
    return new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('socket was not closed by the server')), timeoutMs);
      this.socket.once('close', (code: number) => {
        clearTimeout(timer);
        resolve(code);
      });
    });
  }

  close(): Promise<void> {
    if (this.socket.readyState === WebSocket.CLOSED) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.socket.once('close', () => resolve());
      this.socket.close();
    });
  }
}

/** Status the server answered a WebSocket upgrade with, without opening one. */
export function socketRejection(
  server: TestServer,
  roomId: string,
  token: string | null,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const url = `${server.wsUrl}/rooms/${roomId}/ws`;
    const socket =
      token === null
        ? new WebSocket(url)
        : new WebSocket(url, { headers: { authorization: `Bearer ${token}` } });
    socket.once('unexpected-response', (_request, response) => {
      const status = response.statusCode ?? 0;
      response.resume();
      socket.terminate();
      resolve(status);
    });
    socket.once('open', () => {
      socket.terminate();
      reject(new Error('websocket upgrade unexpectedly succeeded'));
    });
    socket.once('error', (error) => reject(error));
  });
}
