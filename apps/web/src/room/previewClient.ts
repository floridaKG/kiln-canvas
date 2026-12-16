import {
  Card as CardSchema,
  ErrorEnvelope,
  ObjectId,
  PinComment as PinCommentSchema,
  Revision as RevisionSchema,
  RoomId,
  ScopedToken as ScopedTokenSchema,
  Sponsor as SponsorSchema,
  type Card,
  type PinComment,
  type Revision,
  type Sponsor,
} from '@kiln/protocol';
import { normalizePinSelector } from '../canvas/pinSelector';
import type { FetchLike } from './http.js';

/**
 * The client half of a share link (L14c): the standalone preview at
 * `/p/:roomId/:cardId`. The link's credential is a single-purpose share token —
 * read this one card's head revision and comments, pin a comment on it — and this
 * module is the only code that spends it.
 *
 * The token lives in the URL *fragment*, never in the path or the query: a
 * fragment is not sent to any server, so the share link cannot leak its own
 * credential into an authority log, a proxy, or a referrer.
 */

/** The one card this page may show, taken from the path and nothing else. */
export interface PreviewLink {
  readonly roomId: RoomId;
  readonly cardId: ObjectId;
}

/** A share token secret: minted by the authority, opaque to this client. */
const TOKEN_PATTERN = /^[\x21-\x7e]{20,200}$/;

/** `^/p/<room id>/<card id>`, with an optional trailing slash and nothing else. */
const PREVIEW_PATH = /^\/p\/([^/]+)\/([^/]+)\/?$/;

/**
 * Reads `/p/:roomId/:cardId` out of a pathname. The ids are validated through the
 * protocol's own schemas, so a mistyped or tampered link is refused here rather
 * than becoming a request the authority has to answer. Anything else — a shorter
 * path, a longer one, a query in the path — is not a preview and returns null, which
 * routes the browser to the studio.
 */
export function parsePreviewPath(pathname: string): PreviewLink | null {
  const match = PREVIEW_PATH.exec(pathname);
  if (match === null) return null;
  const roomId = RoomId.safeParse(match[1]);
  const cardId = ObjectId.safeParse(match[2]);
  if (!roomId.success || !cardId.success) return null;
  return { roomId: roomId.data, cardId: cardId.data };
}

/**
 * The share token, from the fragment (`#t=…`) or, defensively, the query. The
 * fragment is where `shareUrl` puts it; the query is read too so a hand-edited link
 * still works, but the value is validated either way: a share token is opaque
 * printable ASCII of a sane length, and anything else is refused before it is ever
 * attached to a request.
 */
export function readShareToken(url: string): string | null {
  const withoutLead = url.replace(/^[?#]/, '');
  for (const pair of withoutLead.split('&')) {
    const equals = pair.indexOf('=');
    if (equals <= 0) continue;
    if (pair.slice(0, equals) !== 't') continue;
    let value: string;
    try {
      value = decodeURIComponent(pair.slice(equals + 1));
    } catch {
      return null;
    }
    return TOKEN_PATTERN.test(value) ? value : null;
  }
  return null;
}

/**
 * Whether a location is a share preview, and if so the link and token it names.
 * Kept beside the path and token parsers so every rule about what a preview link
 * is lives in one module, and `main.tsx` stays a one-line dispatcher.
 */
export function sharePreviewFor(href: string): { link: PreviewLink; token: string } | null {
  const url = new URL(href, 'http://preview.kiln.local');
  const link = parsePreviewPath(url.pathname);
  if (link === null) return null;
  const token = readShareToken(url.hash) ?? readShareToken(url.search);
  if (token === null) return null;
  return { link, token };
}

/**
 * The link an owner hands out: the preview path with the token in the fragment.
 * There is no form of this function that puts the token anywhere a server would
 * see it, because the token is the whole grant.
 */
export function shareUrl(link: PreviewLink, token: string): string {
  return `/p/${link.roomId}/${link.cardId}#t=${encodeURIComponent(token)}`;
}

/** Everything the preview page renders, and nothing else in the room. */
export interface CardPreview {
  readonly card: Card;
  readonly revision: Revision;
  readonly comments: readonly PinComment[];
  readonly authors: readonly Sponsor[];
}

/**
 * Validates the preview answer through the protocol's own schemas. The top-level
 * keys are an exact set, so a room snapshot or any other payload the authority did
 * not mean to hand a guest is refused here instead of rendering as a half-preview.
 */
export function parseCardPreview(body: unknown): CardPreview {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new Error('the preview answer was not a preview');
  }
  const record = body as Record<string, unknown>;
  const known = ['card', 'revision', 'comments', 'authors'];
  for (const key of Object.keys(record)) {
    if (!known.includes(key)) throw new Error(`the preview answer carried "${key}", which no preview has`);
  }
  const card = CardSchema.parse(record['card']);
  const revision = RevisionSchema.parse(record['revision']);
  // The page shows one card at its head revision; a revision of a different card
  // would put someone else's work under this card's title, so the pair is checked
  // here rather than trusted from the wire.
  if (revision.objectId !== card.id) {
    throw new Error(`the preview paired card ${card.id} with a revision of ${revision.objectId}`);
  }
  const comments = PinCommentSchema.array().parse(record['comments']);
  const authors = SponsorSchema.array().parse(record['authors']);
  return { card, revision, comments, authors };
}

/** Why a preview could not be read or a pin could not land, in the page's own words. */
export type PreviewFailureKind = 'unauthenticated' | 'refused' | 'unknown' | 'server' | 'network';

export class PreviewFailure extends Error {
  constructor(
    readonly kind: PreviewFailureKind,
    message: string,
  ) {
    super(message);
    this.name = 'PreviewFailure';
  }
}

/** The share token's bearer is the only thing this client ever authenticates with. */
function bearerHeaders(token: string): Record<string, string> {
  return { 'content-type': 'application/json', authorization: `Bearer ${token}` };
}

async function readBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text.length === 0) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function envelopeMessage(body: unknown, fallback: string): string {
  const parsed = ErrorEnvelope.safeParse(body);
  return parsed.success ? parsed.data.message : fallback;
}

/**
 * Reads the one card the link names: its head revision, its comments, its authors.
 * A 401 means the link has ended (revoked or expired); a 403 means the token is
 * bound to a different card or room; a 404 means the card is gone. Each is carried
 * as its own kind so the page can say which, instead of showing one generic sorry.
 */
export async function fetchCardPreview(options: {
  readonly link: PreviewLink;
  readonly token: string;
  readonly origin?: string;
  readonly fetchImpl?: FetchLike;
}): Promise<CardPreview> {
  const fetchImpl = options.fetchImpl ?? ((input, init) => window.fetch(input, init));
  const origin = options.origin ?? '';
  const { link, token } = options;
  let response: Response;
  try {
    response = await fetchImpl(
      `${origin}/rooms/${link.roomId}/cards/${link.cardId}/preview`,
      { method: 'GET', headers: bearerHeaders(token) },
    );
  } catch {
    throw new PreviewFailure('network', 'the room server could not be reached');
  }
  const body = await readBody(response);
  if (response.status === 200) {
    try {
      return parseCardPreview(body);
    } catch (error) {
      throw new PreviewFailure('server', error instanceof Error ? error.message : 'the preview answer was malformed');
    }
  }
  if (response.status === 401) {
    throw new PreviewFailure('unauthenticated', 'this preview link has ended');
  }
  if (response.status === 403) {
    throw new PreviewFailure('refused', envelopeMessage(body, 'this link does not open this card'));
  }
  if (response.status === 404) {
    throw new PreviewFailure('unknown', 'the card this link names is not there');
  }
  throw new PreviewFailure('server', envelopeMessage(body, `the room server answered ${response.status}`));
}

/** One pin, placed as a fraction of the stage the guest is looking at. */
export interface PreviewPin {
  readonly x: number;
  readonly y: number;
  /** The revision the guest is actually seeing; the pin is evidence against it. */
  readonly revisionId: string;
  /** Optional DOM selector of the clicked element, when the frame could capture one. */
  readonly selector?: string | null;
}

/**
 * Pins a comment on the one card the link names, as the guest named themselves.
 * The anchor carries the head revision the page is showing, so a note is pinned to
 * exactly the work the guest saw — the same rule the studio's pinned reviews follow.
 * Guests never reply: `parentCommentId` is null because a reply needs the parent
 * comment's context, which a one-card page cannot honestly show.
 */
export async function pinPreviewComment(options: {
  readonly link: PreviewLink;
  readonly token: string;
  readonly pin: PreviewPin;
  readonly body: string;
  readonly origin?: string;
  readonly fetchImpl?: FetchLike;
}): Promise<PinComment> {
  const fetchImpl = options.fetchImpl ?? ((input, init) => window.fetch(input, init));
  const origin = options.origin ?? '';
  const { link, token, pin, body } = options;
  const selector = normalizePinSelector(pin.selector);
  let response: Response;
  try {
    response = await fetchImpl(`${origin}/rooms/${link.roomId}/comments`, {
      method: 'POST',
      headers: bearerHeaders(token),
      body: JSON.stringify({
        anchor: {
          x: pin.x,
          y: pin.y,
          objectId: link.cardId,
          revisionId: pin.revisionId,
          ...(selector === null ? {} : { selector }),
        },
        body,
        parentCommentId: null,
      }),
    });
  } catch {
    throw new PreviewFailure('network', 'the room server could not be reached');
  }
  const answer = await readBody(response);
  if (response.status === 201) return PinCommentSchema.parse(answer);
  if (response.status === 401) {
    throw new PreviewFailure('unauthenticated', 'this preview link has ended, so the note was not saved');
  }
  if (response.status === 403) {
    throw new PreviewFailure('refused', envelopeMessage(answer, 'this link cannot pin a note on that card'));
  }
  throw new PreviewFailure('server', envelopeMessage(answer, `the room server answered ${response.status}`));
}

/**
 * Who this link signs its notes as, and until when. The authority minted the guest
 * as a sponsor with the display name the owner chose, so the page cannot invent a
 * different signature per comment: it reads the name the token actually carries and
 * shows it, which is the difference between "signed by Acme client" and a lie.
 *
 * Introspection is also the cheapest end-of-link check: a revoked or expired token
 * answers `active: false` here, so the page can say the link has ended before it
 * asks for a card that would only 401.
 */
export interface ShareIdentity {
  readonly displayName: string;
  /** The guest's own sponsor row, so a note they just pinned is named, not unknown. */
  readonly sponsor: Sponsor;
  readonly expiresAt: string;
  /** The one card the token is bound to; the page refuses a path naming another. */
  readonly objectId: ObjectId;
}

/**
 * The token's own binding, read from the public introspection route. `null` means
 * the authority does not consider the bearer active — revoked, expired or unknown —
 * which is a refusal the page states plainly rather than an error it retries.
 */
export async function fetchShareIdentity(options: {
  readonly token: string;
  readonly origin?: string;
  readonly fetchImpl?: FetchLike;
}): Promise<ShareIdentity | null> {
  const fetchImpl = options.fetchImpl ?? ((input, init) => window.fetch(input, init));
  const origin = options.origin ?? '';
  let response: Response;
  try {
    response = await fetchImpl(`${origin}/api/tokens/introspect`, {
      method: 'POST',
      headers: bearerHeaders(options.token),
    });
  } catch {
    throw new PreviewFailure('network', 'the room server could not be reached');
  }
  const body = await readBody(response);
  if (response.status !== 200) {
    throw new PreviewFailure('server', envelopeMessage(body, `the room server answered ${response.status}`));
  }
  if (typeof body !== 'object' || body === null) {
    throw new PreviewFailure('server', 'the identity answer was not readable');
  }
  const record = body as Record<string, unknown>;
  if (record['active'] !== true) return null;
  const token = ScopedTokenSchema.safeParse(record['token']);
  const sponsor = SponsorSchema.safeParse(record['sponsor']);
  const share = token.success ? token.data.share : undefined;
  if (!token.success || !sponsor.success || share === undefined) {
    // Active but not a share grant: a member's own bearer, which this page has no
    // business spending as a preview link.
    return null;
  }
  return {
    displayName: sponsor.data.displayName,
    sponsor: sponsor.data,
    expiresAt: token.data.expiresAt,
    objectId: share.objectId,
  };
}
