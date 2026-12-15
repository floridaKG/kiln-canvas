import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startServer, type TestServer } from './helpers.ts';

/**
 * The authority serving the built canvas: one process, one SQLite file, the whole
 * product. Every assertion here is made against a real server on a real port reading
 * a real directory - the temp tree below is a miniature `apps/web/dist`.
 */

const INDEX_HTML = '<!doctype html><html><body><div id="root"></div></body></html>';
const APP_JS = 'console.log("kiln canvas");';
const NOTES_TXT = 'release notes with a space in the file name';
const SECRET_TXT = 'TOP-SECRET-OUTSIDE-ROOT';
/** A file named exactly like a real API route, which the route must still win. */
const ROUTE_COLLISION = 'this file must never be served';

let base: string;
let root: string;
let servers: TestServer[];

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'kiln-web-'));
  root = join(base, 'dist');
  mkdirSync(join(root, 'assets'), { recursive: true });
  writeFileSync(join(root, 'index.html'), INDEX_HTML);
  writeFileSync(join(root, 'assets', 'app.js'), APP_JS);
  writeFileSync(join(root, 'release notes.txt'), NOTES_TXT);
  writeFileSync(join(root, 'runtime'), ROUTE_COLLISION);
  // Outside the served root: a traversal must never reach it.
  writeFileSync(join(base, 'secret.txt'), SECRET_TXT);
  servers = [];
});

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
  rmSync(base, { recursive: true, force: true });
});

/** A real server on a real port, serving `webRoot` when one is named. */
async function boot(webRoot?: string): Promise<TestServer> {
  const server = await startServer(webRoot === undefined ? {} : { webRoot });
  servers.push(server);
  return server;
}

type RawResponse = {
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
};

/**
 * A request whose path is sent verbatim. `fetch` normalises `..` and `%2e%2e` out of a
 * URL before it leaves the process, so a traversal can only be attempted at this level.
 */
function rawRequest(server: TestServer, path: string, method = 'GET'): Promise<RawResponse> {
  const { hostname, port } = new URL(server.url);
  return new Promise((resolve, reject) => {
    const request = httpRequest({ hostname, port, path, method }, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () => {
        resolve({
          status: response.statusCode ?? 0,
          headers: response.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });
    request.on('error', reject);
    request.end();
  });
}

describe('the authority serves the built canvas', () => {
  it('serves the built index at / as text/html with no-store (L15-1)', async () => {
    const server = await boot(root);
    const response = await fetch(`${server.url}/`);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.text()).toBe(INDEX_HTML);
  });

  it('serves a hashed asset with its own content type and an immutable cache header', async () => {
    const server = await boot(root);
    const response = await fetch(`${server.url}/assets/app.js`);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(response.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(await response.text()).toBe(APP_JS);
  });

  it('serves a file whose name has a space in it, once percent-decoded', async () => {
    const server = await boot(root);
    const response = await fetch(`${server.url}/release%20notes.txt`);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(response.headers.get('cache-control')).toBe('public, max-age=3600');
    expect(await response.text()).toBe(NOTES_TXT);
  });

  it('falls back to index.html for an unknown path without an extension', async () => {
    const server = await boot(root);
    // The client route a share link opens on reload: /p/:roomId/:cardId.
    const clientRoute = await fetch(`${server.url}/p/rm_ab12cd34ef56/crd_ab12cd34ef56`);

    expect(clientRoute.status).toBe(200);
    expect(clientRoute.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(clientRoute.headers.get('cache-control')).toBe('no-store');
    expect(await clientRoute.text()).toBe(INDEX_HTML);

    // A directory is never listed: it falls back like any other extensionless path.
    const directory = await fetch(`${server.url}/assets`);
    expect(directory.status).toBe(200);
    expect(await directory.text()).toBe(INDEX_HTML);
  });

  it('answers 404 for an unknown path that has a file extension', async () => {
    const server = await boot(root);
    const response = await fetch(`${server.url}/assets/missing.js`);

    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain(INDEX_HTML);
  });

  it('refuses a traversal attempt, raw and percent-encoded, and never leaks the file', async () => {
    const server = await boot(root);

    for (const path of ['/../secret.txt', '/%2e%2e/secret.txt', '/assets/../../secret.txt']) {
      const response = await rawRequest(server, path);
      expect(response.status, `path ${path}`).toBe(404);
      expect(response.body, `path ${path}`).not.toContain(SECRET_TXT);
      expect(response.body, `path ${path}`).not.toContain('TOP-SECRET');
    }

    // The same file, reached the way the tree actually resolves it, is not served either.
    const direct = await rawRequest(server, '/secret.txt');
    expect(direct.status).toBe(404);
    expect(direct.body).not.toContain(SECRET_TXT);
  });

  it('does not answer a POST to a static path, so the router keeps its 404', async () => {
    const server = await boot(root);
    const response = await fetch(`${server.url}/assets/app.js`, { method: 'POST' });

    expect(response.status).toBe(404);
    const body = (await response.json()) as { type?: string; code?: string };
    expect(body.type).toBe('error');
    expect(body.code).toBe('not-found');
  });

  it('answers HEAD with the same headers and no body', async () => {
    const server = await boot(root);
    const response = await fetch(`${server.url}/assets/app.js`, { method: 'HEAD' });

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(response.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(response.headers.get('content-length')).toBe(String(Buffer.byteLength(APP_JS)));
    expect(await response.text()).toBe('');
  });

  it('still answers 404 for an unknown path when webRoot is unset (backward compat)', async () => {
    const server = await boot();
    const response = await fetch(`${server.url}/p/rm_ab12cd34ef56/crd_ab12cd34ef56`);

    expect(response.status).toBe(404);
    const body = (await response.json()) as { code?: string };
    expect(body.code).toBe('not-found');
  });

  it('has no fallback at all when the root carries no index.html', async () => {
    const bare = join(base, 'bare');
    mkdirSync(join(bare, 'assets'), { recursive: true });
    writeFileSync(join(bare, 'assets', 'app.js'), APP_JS);
    const server = await boot(bare);

    expect((await fetch(`${server.url}/assets/app.js`)).status).toBe(200);
    const clientRoute = await fetch(`${server.url}/p/rm_ab12cd34ef56`);
    expect(clientRoute.status).toBe(404);
    expect(await clientRoute.text()).not.toContain(INDEX_HTML);
  });

  it('lets a real API route win over a file of the same name', async () => {
    const server = await boot(root);
    const response = await fetch(`${server.url}/runtime`);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8');
    const body = (await response.text()) ?? '';
    expect(body).not.toContain(ROUTE_COLLISION);
    expect(JSON.parse(body)).toBeTruthy();
  });
});
