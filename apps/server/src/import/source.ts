import { lookup } from 'node:dns/promises';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { importBlocked, importLimit, invalid } from '../errors.ts';

/**
 * Fetching a URL a user pasted into a public demo is an SSRF surface, so this module
 * is deliberately paranoid and deliberately small: it resolves the name itself,
 * refuses every address that is not routable on the public internet, and then pins
 * the connection to the address it validated so a second DNS answer cannot move the
 * request onto a private host. Redirects are followed by hand, one hop at a time,
 * through the same checks.
 *
 * Bounds are part of the contract, not a nicety: a hard deadline for the whole fetch
 * including redirects, a cap on the bytes read off the socket, and a cap on the text
 * handed to the room.
 */

/** The whole fetch, redirects included, may take this long. */
export const FETCH_TIMEOUT_MS = 8_000;
/** Bytes read off the socket before the fetch is refused. */
export const MAX_FETCH_BYTES = 1_048_576;
/** Redirect hops followed; each one is re-validated like the first. */
export const MAX_REDIRECTS = 3;
/** Characters kept for the room: `bodyMarkdown` is bounded at 20k by the protocol. */
export const MAX_TEXT_CHARS = 20_000;

export type FetchedSource = {
  /** The URL actually read, after any redirect. */
  readonly url: string;
  readonly text: string;
  readonly fetchedAt: string;
};

/** The content types worth reading; anything else is refused by name. */
const TEXTUAL_CONTENT_TYPE =
  /^(text\/[a-z0-9.+-]+|application\/(xhtml\+xml|xml|json|ld\+json))(\s*;|$)/i;

function octets(address: string): readonly number[] | null {
  const parts = address.split('.');
  if (parts.length !== 4) return null;
  const values = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : Number.NaN));
  return values.some((value) => !Number.isInteger(value) || value < 0 || value > 255) ? null : values;
}

/**
 * A routable public address and nothing else. Every range that means "inside
 * somebody's network", "this machine" or "a protocol that is not HTTP" is refused,
 * including the documentation and benchmark ranges, because a demo has no reason to
 * reach them.
 */
function isPublicIPv4(address: string): boolean {
  const parts = octets(address);
  if (parts === null) return false;
  const [a = 0, b = 0] = parts;
  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 100 && b >= 64 && b <= 127) return false; // carrier-grade NAT
  if (a === 169 && b === 254) return false; // link-local, cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 192 && (b === 0 || b === 2)) return false; // IETF protocol assignments, TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
  if (a === 198 && b === 51) return false; // TEST-NET-2
  if (a === 203 && b === 0) return false; // TEST-NET-3
  if (a >= 224) return false; // multicast, reserved, broadcast
  return true;
}

function isPublicIPv6(address: string): boolean {
  const normalised = address.toLowerCase();
  // An IPv4-mapped or IPv4-compatible address is only as public as the IPv4 inside it.
  const mapped = /^::(ffff:)?(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(normalised);
  if (mapped !== null) return isPublicIPv4(mapped[2] ?? '');
  if (normalised === '::' || normalised === '::1') return false;
  if (/^f[cd][0-9a-f]{2}:/.test(normalised)) return false; // unique local
  if (/^fe[89ab][0-9a-f]:/.test(normalised)) return false; // link-local
  if (/^ff[0-9a-f]{2}:/.test(normalised)) return false; // multicast
  if (/^64:ff9b:/.test(normalised)) return false; // NAT64: could land anywhere
  if (/^100::/.test(normalised)) return false; // discard-only
  if (/^2001:0?db8:/.test(normalised)) return false; // documentation
  return true;
}

function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return isPublicIPv4(address);
  if (family === 6) return isPublicIPv6(address);
  return false;
}

/** Names that never need a resolver to be known-private. */
function isPrivateHostname(hostname: string): boolean {
  const name = hostname.toLowerCase().replace(/\.$/, '');
  return (
    name === 'localhost' ||
    name.endsWith('.localhost') ||
    name.endsWith('.local') ||
    name.endsWith('.internal') ||
    name.endsWith('.home.arpa')
  );
}

/**
 * The URL a client sent, checked for shape only: scheme, credentials, a port we are
 * willing to speak to. Address checks happen in `resolvePublic`.
 */
export function parseImportUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw invalid('that is not a URL: paste an http:// or https:// address');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw invalid(`only http and https URLs can be imported, not ${url.protocol.replace(':', '')}`);
  }
  if (url.username !== '' || url.password !== '') {
    throw invalid('a URL with credentials in it cannot be imported');
  }
  if (url.hostname === '') {
    throw invalid('that URL names no host');
  }
  return url;
}

/** The one address a request may connect to, or a named refusal. */
async function resolvePublic(url: URL): Promise<{ readonly address: string; readonly family: number }> {
  // WHATWG keeps the brackets on an IPv6 literal, and `isIP` does not accept them.
  const hostname =
    url.hostname.startsWith('[') && url.hostname.endsWith(']')
      ? url.hostname.slice(1, -1)
      : url.hostname;
  if (isPrivateHostname(hostname)) {
    throw importBlocked(
      `refusing to fetch ${hostname}: a private host name is not importable from this server`,
    );
  }
  if (isIP(hostname) !== 0) {
    if (!isPublicAddress(hostname)) {
      throw importBlocked(
        `refusing to fetch ${hostname}: that address is inside a private or reserved range`,
      );
    }
    return { address: hostname, family: isIP(hostname) };
  }
  let answers: readonly { address: string; family: number }[];
  try {
    answers = await lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw invalid(`could not resolve ${hostname}`);
  }
  const publicAnswers = answers.filter((answer) => isPublicAddress(answer.address));
  if (publicAnswers.length === 0) {
    throw importBlocked(
      `refusing to fetch ${hostname}: it resolves only to private or reserved addresses`,
    );
  }
  if (publicAnswers.length !== answers.length) {
    // A name with both public and private answers is a rebinding trick, not a CDN.
    throw importBlocked(
      `refusing to fetch ${hostname}: it resolves to a mix of public and private addresses`,
    );
  }
  const [first] = publicAnswers;
  if (first === undefined) throw invalid(`could not resolve ${hostname}`);
  return { address: first.address, family: first.family };
}

export type Hop = {
  readonly status: number;
  readonly location: string | null;
  readonly contentType: string;
  readonly body: Buffer;
};

/**
 * One validated hop. Injected only so a test can prove the redirect and size rules
 * without a public host: the real implementation is `requestOnce` and nothing else
 * substitutes it.
 */
export type ImportTransport = (
  url: URL,
  pinned: { readonly address: string; readonly family: number },
  deadline: number,
) => Promise<Hop>;

/**
 * The size cap, in one place: the streaming reader calls it per chunk and the caller
 * calls it on the assembled body, so neither path can drift from the other.
 */
export function assertWithinCap(totalBytes: number): void {
  if (totalBytes > MAX_FETCH_BYTES) {
    throw importLimit(
      `that URL is over the ${MAX_FETCH_BYTES} byte import limit (${totalBytes} bytes read)`,
    );
  }
}

/** One request, connected to the address already validated, never to a fresh answer. */
export function requestOnce(
  url: URL,
  pinned: { readonly address: string; readonly family: number },
  deadline: number,
): Promise<Hop> {
  return new Promise<Hop>((resolve, reject) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      reject(invalid(`fetching ${url.hostname} took longer than ${FETCH_TIMEOUT_MS}ms`));
      return;
    }
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const request = send(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port === '' ? undefined : Number(url.port),
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        headers: {
          accept: 'text/html,text/plain,text/markdown;q=0.9,application/xhtml+xml;q=0.8,*/*;q=0.1',
          'user-agent': 'KilnImport/1.0 (+https://kiln.dev)',
          'accept-encoding': 'identity',
        },
        // The pin: the socket goes to the address that passed the check above, so a
        // second DNS answer cannot redirect the connection onto a private host.
        //
        // Node calls a custom `lookup` in two shapes: `(host, options, cb)` for one
        // address, and with `options.all` for the whole list when it is racing
        // families. Both are answered from the one validated address.
        lookup: ((_hostname: string, options: unknown, callback: unknown) => {
          const wantsAll =
            typeof options === 'object' && options !== null && (options as { all?: boolean }).all === true;
          if (wantsAll) {
            (callback as (error: null, addresses: { address: string; family: number }[]) => void)(null, [
              { address: pinned.address, family: pinned.family },
            ]);
            return;
          }
          (callback as (error: null, address: string, family: number) => void)(
            null,
            pinned.address,
            pinned.family,
          );
        }) as never,
        signal: AbortSignal.timeout(remaining),
      },
      (response: IncomingMessage) => {
        const declared = Number(response.headers['content-length'] ?? '');
        if (Number.isFinite(declared) && declared > MAX_FETCH_BYTES) {
          response.destroy();
          reject(importLimit(`that URL is ${declared} bytes, over the ${MAX_FETCH_BYTES} byte limit`));
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        response.on('data', (chunk: Buffer) => {
          total += chunk.byteLength;
          try {
            assertWithinCap(total);
          } catch (error) {
            response.destroy();
            reject(error);
            return;
          }
          chunks.push(chunk);
        });
        response.on('error', () => {
          reject(invalid(`the connection to ${url.hostname} failed while reading the body`));
        });
        response.on('end', () => {
          resolve({
            status: response.statusCode ?? 0,
            location: typeof response.headers.location === 'string' ? response.headers.location : null,
            contentType: String(response.headers['content-type'] ?? ''),
            body: Buffer.concat(chunks),
          });
        });
      },
    );
    request.on('error', (error: Error) => {
      const timedOut = error.name === 'TimeoutError' || error.name === 'AbortError';
      reject(
        timedOut
          ? invalid(`fetching ${url.hostname} did not answer within ${FETCH_TIMEOUT_MS}ms`)
          : invalid(`could not fetch ${url.hostname}: ${error.name}`),
      );
    });
    request.end();
  });
}

const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  mdash: '-',
  ndash: '-',
  hellip: '...',
  rsquo: "'",
  lsquo: "'",
  ldquo: '"',
  rdquo: '"',
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, name: string) => {
    const lower = name.toLowerCase();
    if (lower.startsWith('#')) {
      const code = lower.startsWith('#x') ? Number.parseInt(lower.slice(2), 16) : Number(lower.slice(1));
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[lower] ?? whole;
  });
}

/**
 * HTML to the text a reader would see, near enough to hand to a model: scripts,
 * styles and templates are not content, block boundaries are newlines, entities are
 * decoded, and runs of whitespace collapse.
 */
export function htmlToText(html: string): string {
  const withoutCode = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|template|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  const withBreaks = withoutCode.replace(
    /<\/?(p|div|br|li|tr|h[1-6]|section|article|header|footer|blockquote|pre|ul|ol|table)\b[^>]*>/gi,
    '\n',
  );
  return decodeEntities(withBreaks.replace(/<[^>]*>/g, ' '))
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function capText(text: string): string {
  if (text.length <= MAX_TEXT_CHARS) return text;
  return `${text.slice(0, MAX_TEXT_CHARS - 1).trimEnd()}…`;
}

/**
 * Fetch a pasted URL as text, or refuse with a named reason. Never throws a bare
 * error: every failure is an `ApiError` the route already knows how to render, so a
 * refused import writes nothing.
 */
export async function fetchImportSource(
  raw: string,
  transport: ImportTransport = requestOnce,
): Promise<FetchedSource> {
  const deadline = Date.now() + FETCH_TIMEOUT_MS;
  let url = parseImportUrl(raw);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const pinned = await resolvePublic(url);
    const response = await transport(url, pinned, deadline);
    if (response.status >= 300 && response.status < 400) {
      if (response.location === null) {
        throw invalid(`${url.hostname} answered ${response.status} without a location`);
      }
      if (hop === MAX_REDIRECTS) {
        throw invalid(`that URL redirected more than ${MAX_REDIRECTS} times`);
      }
      let next: URL;
      try {
        next = new URL(response.location, url);
      } catch {
        throw invalid(`${url.hostname} redirected to a location that is not a URL`);
      }
      // The next hop is a new URL from an untrusted party, so it goes back through
      // the same scheme, credential and address checks as the first.
      url = parseImportUrl(next.toString());
      continue;
    }
    if (response.status < 200 || response.status >= 300) {
      throw invalid(`${url.hostname} answered ${response.status}`);
    }
    if (response.contentType !== '' && !TEXTUAL_CONTENT_TYPE.test(response.contentType)) {
      throw invalid(
        `${url.hostname} answered ${response.contentType.split(';')[0] ?? 'an unknown type'}, which is not text that can be imported`,
      );
    }
    // The streaming reader already refused an oversize body; this is the same bound
    // applied to what was actually assembled, so an injected transport cannot slip
    // past the cap either.
    assertWithinCap(response.body.byteLength);
    const raw = response.body.toString('utf8');
    const text = capText(/html|xml/i.test(response.contentType) ? htmlToText(raw) : raw.trim());
    if (text.length === 0) {
      throw invalid(`${url.hostname} answered with no readable text`);
    }
    return { url: url.toString(), text, fetchedAt: new Date().toISOString() };
  }
  throw invalid(`that URL redirected more than ${MAX_REDIRECTS} times`);
}
