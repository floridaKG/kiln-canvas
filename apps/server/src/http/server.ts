import { STATUS_CODES, createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { createStreamableHttpHandler } from '@kiln/mcp-server';
import { RoomId, type ErrorEnvelope } from '@kiln/protocol';
import { WebSocketServer } from 'ws';
import { Authority } from '../authority.ts';
import { authenticate, authorize, bearerSecret, requireMembership, requireRoleAllows } from '../auth.ts';
import { invalid, notFound, toErrorEnvelope } from '../errors.ts';
import { LoopRunner } from '../loops.ts';
import { rippleDrafterFromEnv, variantGeneratorFromEnv } from '../generation/select.ts';
import type { RippleDrafter } from '../generation/ripple.ts';
import type { VariantGenerator } from '../generation/seam.ts';
import { roomVariantGenerator } from '../generation/room-provider.ts';
import { createRoomToolClient } from '../mcp/room-client.ts';
import { createStoreTokenVerifier } from '../mcp/verifier.ts';
import { MergeSynthesizer } from '../merge/synthesize.ts';
import { visualEvaluatorFromEnv, type VisualEvaluator } from '../checks/visual.ts';
import { RoomHub } from '../realtime/hub.ts';
import { attachRoomSocket } from '../realtime/session.ts';
import { Repository } from '../store/repository.ts';
import { createRoutes, matchRoute } from './routes.ts';
import { createStaticHandler } from './static.ts';

export type KilnServerOptions = {
  readonly databasePath: string;
  /**
   * The variant generator. Left out, it is selected from the environment
   * (`KILN_VARIANT_GENERATOR`, else a configured provider key decides); tests inject
   * one so no request ever leaves the process. The choice is resolved once, here, and
   * handed to both the loop runner and the merge synthesizer.
   */
  readonly variantGenerator?: VariantGenerator;
  /**
   * The ripple drafter: what turns a stale card into a real draft of its own content.
   * Left out, it is selected from the same environment as the variant generator, and
   * a test injects the deterministic one so no request leaves the process.
   */
  readonly rippleDrafter?: RippleDrafter;
  /**
   * The Tier-2 evaluator: when present, a trial's checks are answered by a real browser
   * and its screenshots are stored. Left out, it is selected from the environment
   * (`KILN_CHECK_EVALUATOR=visual`), so a deployment without Chromium measures the
   * deterministic way.
   */
  readonly visualEvaluator?: VisualEvaluator;
  /**
   * The built canvas (`apps/web/dist`). When set, a request that matched no API route
   * falls through to these files, so one process and one SQLite file are the whole
   * product. Left out, an unknown path is a 404 exactly as before.
   */
  readonly webRoot?: string;
};

export type BoundAddress = {
  readonly port: number;
  readonly url: string;
};

export type KilnServer = {
  readonly server: Server;
  listen(port?: number, host?: string): Promise<BoundAddress>;
  close(): Promise<void>;
};

/** A card can carry 500 KB of prototype source, so the body cap is generous. */
const MAX_BODY_BYTES = 4 * 1024 * 1024;

/** Where the MCP Streamable HTTP transport is mounted on this server's own port. */
const MCP_PATH = '/mcp';

function writeJson(response: ServerResponse, status: number, body: unknown): void {
  const payload = body === undefined ? '' : JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
  });
  response.end(payload);
}

/**
 * A route that answers with bytes rather than JSON: module text, or a screenshot. The
 * body is written verbatim - a PNG coerced through a string would be corrupted into
 * replacement characters - so the payload is measured and sent as the buffer it is.
 */
function writeBytes(
  response: ServerResponse,
  status: number,
  body: string | Uint8Array,
  contentType: string,
): void {
  const payload = typeof body === 'string' ? Buffer.from(body, 'utf8') : Buffer.from(body);
  response.writeHead(status, {
    'content-type': contentType,
    'content-length': payload.byteLength,
  });
  response.end(payload);
}

function rejectUpgrade(socket: Duplex, status: number, envelope: ErrorEnvelope): void {
  const payload = JSON.stringify(envelope);
  const reason = STATUS_CODES[status] ?? 'Error';
  socket.write(
    `HTTP/1.1 ${status} ${reason}\r\n` +
      'connection: close\r\n' +
      'content-type: application/json; charset=utf-8\r\n' +
      `content-length: ${Buffer.byteLength(payload)}\r\n\r\n` +
      payload,
  );
  socket.destroy();
}

async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    total += buffer.byteLength;
    if (total > MAX_BODY_BYTES) throw invalid(`request body exceeds ${MAX_BODY_BYTES} bytes`);
    chunks.push(buffer);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (raw.trim().length === 0) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    throw invalid('request body is not valid JSON');
  }
}

/**
 * The room authority process: one HTTP surface, one WebSocket surface, one SQLite
 * file. Both transports share the same `Authority`, so an outsider is refused the
 * same way on either, and every REST write reaches connected sockets.
 */
export function createKilnServer(options: KilnServerOptions): KilnServer {
  const repository = new Repository(options.databasePath);
  const hub = new RoomHub(repository);
  const generator = options.variantGenerator ?? variantGeneratorFromEnv();
  // One resolver, resolved per room at call time: a room's own provider row wins, and
  // a room without one keeps the injected default. Nothing global is mutated, so two
  // rooms can generate against two different endpoints in one process.
  const generatorFor = (roomId: RoomId): VariantGenerator =>
    roomVariantGenerator(repository, roomId, generator);
  const drafter = options.rippleDrafter ?? rippleDrafterFromEnv();
  const authority = new Authority(repository, hub, drafter, generatorFor);
  const visual = options.visualEvaluator ?? visualEvaluatorFromEnv();
  const loops = new LoopRunner(repository, hub, authority, generatorFor, undefined, visual);
  const merges = new MergeSynthesizer(repository, hub, authority, generatorFor);
  const tools = createRoomToolClient({ authority, repository });
  const routes = createRoutes({ authority, loops, merges, tools, repository });
  // Routes first: a real API route always wins over a file of the same name, because
  // the static handler is only asked once `matchRoute` has found nothing. A POST to a
  // path that happens to be a file therefore still reaches the router's 404 rather
  // than being served.
  const staticFiles =
    options.webRoot === undefined ? null : createStaticHandler({ root: options.webRoot });
  // Decision D3: the MCP transport runs inside this process, so tool calls reach
  // the same `Authority` the REST routes do and no second authorization path exists.
  const mcp = createStreamableHttpHandler({
    roomClient: tools,
    verifier: createStoreTokenVerifier(repository),
    path: MCP_PATH,
  });
  const sockets = new WebSocketServer({ noServer: true });

  async function handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    try {
      const url = new URL(request.url ?? '/', 'http://localhost');
      if (url.pathname === MCP_PATH || url.pathname === `${MCP_PATH}/`) {
        // The handler owns its own path, statuses and body cap; it never throws.
        await mcp(request, response);
        return;
      }
      const segments = url.pathname.split('/').filter((segment) => segment.length > 0);
      const method = request.method ?? 'GET';
      const match = matchRoute(routes, method, segments);
      if (match === null) {
        // Only now is the built canvas consulted, and only for GET and HEAD: a path it
        // does not answer is still the router's own 404.
        if (staticFiles !== null && (await staticFiles(request, response))) return;
        throw notFound(`no route for ${method} ${url.pathname}`);
      }
      const body = await readJsonBody(request);
      const bearer = bearerSecret(request.headers.authorization);
      // Query parameters are strings by construction; a route that reads them parses
      // them with the protocol schemas, so a malformed value is a 400 like any other.
      const query = Object.fromEntries(url.searchParams);
      const result =
        match.route.auth === 'required'
          ? await match.route.handler({
              params: match.params,
              query,
              body,
              bearer,
              session: authenticate(repository, bearer),
            })
          : await match.route.handler({ params: match.params, query, body, bearer });
      if (result.contentType !== undefined) {
        writeBytes(
          response,
          result.status,
          result.body as string | Uint8Array,
          result.contentType,
        );
        return;
      }
      writeJson(response, result.status, result.body);
    } catch (error) {
      const mapped = toErrorEnvelope(error);
      if (mapped.status >= 500) console.error('[kiln] request failed', error);
      if (response.headersSent) {
        response.end();
        return;
      }
      writeJson(response, mapped.status, mapped.envelope);
    }
  }

  const server = createServer((request, response) => {
    void handleRequest(request, response);
  });

  server.on('upgrade', (request, socket, head) => {
    try {
      const url = new URL(request.url ?? '/', 'http://localhost');
      const segments = url.pathname.split('/').filter((segment) => segment.length > 0);
      if (segments.length !== 3 || segments[0] !== 'rooms' || segments[2] !== 'ws') {
        throw notFound(`no websocket endpoint at ${url.pathname}`);
      }
      const roomId = RoomId.parse(segments[1]);
      // Browsers cannot set an Authorization header on a WebSocket, so the query
      // parameter is accepted as the same bearer secret.
      const secret = bearerSecret(request.headers.authorization) ?? url.searchParams.get('token');
      const session = authenticate(repository, secret);
      const room = repository.room(roomId);
      if (room === null) throw notFound(`room ${roomId} does not exist`);
      const membership = requireMembership(repository, roomId, session.actor.sponsorId);
      authorize(session, 'room.read', { roomId, ownerSponsorId: room.ownerSponsorId });
      requireRoleAllows(session, 'room.read', membership.role);
      sockets.handleUpgrade(request, socket, head, (ws) => {
        attachRoomSocket({ socket: ws, session, roomId, authority, hub });
      });
    } catch (error) {
      const mapped = toErrorEnvelope(error);
      if (mapped.status >= 500) console.error('[kiln] upgrade failed', error);
      rejectUpgrade(socket, mapped.status, mapped.envelope);
    }
  });

  function listen(port = 0, host = '127.0.0.1'): Promise<BoundAddress> {
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.off('error', reject);
        const address = server.address();
        if (address === null || typeof address === 'string') {
          reject(new Error('server did not bind a TCP port'));
          return;
        }
        resolve({ port: address.port, url: `http://${host}:${address.port}` });
      });
    });
  }

  async function close(): Promise<void> {
    // Fence the hub first: terminating a client fires its close handler, which
    // would otherwise try to publish a presence event into a closing store.
    hub.close();
    for (const client of sockets.clients) client.terminate();
    await new Promise<void>((resolve, reject) => {
      sockets.close((error) => (error === undefined ? resolve() : reject(error)));
    });
    if (server.listening) {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error === undefined ? resolve() : reject(error)));
      });
    }
    repository.close();
  }

  return { server, listen, close };
}
