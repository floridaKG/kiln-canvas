import { readFile, realpath, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';

/**
 * The built canvas, served by the authority itself.
 *
 * The web app calls its own origin when `VITE_ROOM_SERVER_ORIGIN` is unset, so
 * serving `apps/web/dist` from this process makes the whole product one Node process
 * and one SQLite file. The handler answers `true` only when it actually wrote a
 * response; everything else - a non-GET method, a refused path, a missing file - is
 * `false`, which leaves the router's own 404 (or a route match) in charge. That keeps
 * one shape for "no such thing" on this server and makes the routing invariant
 * trivial: an API route is matched first, so it always wins over a file of the same
 * name.
 */

export type StaticHandler = (request: IncomingMessage, response: ServerResponse) => Promise<boolean>;

export type StaticHandlerOptions = {
  /** The directory to serve, usually the built canvas (`apps/web/dist`). */
  readonly root: string;
};

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const OCTET_STREAM = 'application/octet-stream';
/** A Vite build names its assets by content hash, so they can be cached forever. */
const IMMUTABLE = 'public, max-age=31536000, immutable';
/** The entry document names those hashes, so a stale copy would point at dead files. */
const NO_STORE = 'no-store';
const SHORT_LIVED = 'public, max-age=3600';

type StaticFile = {
  readonly path: string;
  readonly size: number;
};

/**
 * The path of the request, still encoded, without its query. Taken from the raw
 * request line rather than `new URL`: the WHATWG parser resolves `..` segments, so a
 * traversal would be normalised away before this handler could refuse it.
 */
function requestTarget(rawUrl: string): string | null {
  if (!rawUrl.startsWith('/')) return null;
  const query = rawUrl.indexOf('?');
  return query === -1 ? rawUrl : rawUrl.slice(0, query);
}

/** True when `candidate` is `root` itself or sits under it, never merely shares a prefix. */
function isInside(root: string, candidate: string): boolean {
  if (candidate === root) return true;
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
  return candidate.startsWith(prefix);
}

/** A regular file at `path`, or null: a directory is never served and never listed. */
async function regularFile(path: string): Promise<StaticFile | null> {
  try {
    const info = await stat(path);
    if (!info.isFile()) return null;
    return { path, size: info.size };
  } catch {
    return null;
  }
}

/**
 * The one `createStaticHandler` factory: resolve the root once, then answer each
 * request from it.
 */
export function createStaticHandler(options: StaticHandlerOptions): StaticHandler {
  const root = resolve(options.root);
  const indexFile = join(root, 'index.html');
  // The root's own real path, resolved once: a file reached through a symlink must be
  // compared against where the tree really is, not against the path it was asked for.
  let realRoot: Promise<string> | null = null;
  const rootRealPath = (): Promise<string> => {
    realRoot ??= realpath(root).catch(() => root);
    return realRoot;
  };

  /** A file whose real path is still inside the root, or null. */
  async function contained(file: StaticFile): Promise<StaticFile | null> {
    try {
      const [realFile, realBase] = await Promise.all([realpath(file.path), rootRealPath()]);
      return isInside(realBase, realFile) ? file : null;
    } catch {
      return null;
    }
  }

  /**
   * The SPA fallback: a path with no file extension is a client route, so it gets
   * index.html and the app decides what to render. A path with an extension asked for
   * a file, so a miss is a miss. Without an index.html there is no fallback at all.
   */
  async function fallback(decoded: string): Promise<StaticFile | null> {
    if (extname(decoded) !== '') return null;
    return regularFile(indexFile);
  }

  return async (request, response) => {
    const method = request.method ?? 'GET';
    // Anything else belongs to the router: a POST to /assets/app.js must not be
    // answered here, and 405 behaviour must not change.
    if (method !== 'GET' && method !== 'HEAD') return false;

    const target = requestTarget(request.url ?? '/');
    if (target === null) return false;
    let decoded: string;
    try {
      decoded = decodeURIComponent(target);
    } catch {
      // Malformed percent-encoding is not a path anyone meant to ask for.
      return false;
    }
    if (decoded.includes('\0')) return false;
    // Refused before resolution, and again by the containment checks below: a `..`
    // segment is never part of a legitimate request for the canvas.
    if (decoded.split('/').includes('..')) return false;

    const candidate = join(root, decoded);
    if (!isInside(root, candidate)) return false;

    const direct = await regularFile(candidate);
    const file = direct === null ? await fallback(decoded) : direct;
    if (file === null) return false;
    const served = await contained(file);
    if (served === null) return false;

    const headers = {
      'content-type': CONTENT_TYPES[extname(served.path).toLowerCase()] ?? OCTET_STREAM,
      'content-length': served.size,
      // The entry document is never cached; hashed assets are cached forever.
      'cache-control':
        served.path === indexFile
          ? NO_STORE
          : decoded.startsWith('/assets/')
            ? IMMUTABLE
            : SHORT_LIVED,
    };

    if (method === 'HEAD') {
      // Same headers, no body: the size is the one stat already reported.
      response.writeHead(200, headers);
      response.end();
      return true;
    }

    let body: Buffer;
    try {
      body = await readFile(served.path);
    } catch {
      return false;
    }
    response.writeHead(200, headers);
    response.end(body);
    return true;
  };
}
