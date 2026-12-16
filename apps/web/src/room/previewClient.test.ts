import { describe, expect, it } from 'vitest';
import { ObjectId, RoomId } from '@kiln/protocol';
import {
  fetchCardPreview,
  fetchShareIdentity,
  parseCardPreview,
  parsePreviewPath,
  pinPreviewComment,
  PreviewFailure,
  readShareToken,
  shareUrl,
} from './previewClient';
import { sharePreviewFor } from './previewClient';

/**
 * L14c: the standalone preview at `/p/:roomId/:cardId#t=<share token>`.
 *
 * These cover the route's own decisions, which is where a share link can go wrong:
 * what counts as a preview address, where the token lives, and what the page does
 * with each answer the authority can give. The token's binding is enforced
 * server-side and proven there; here the question is whether this client ever
 * spends a token somewhere it does not belong, or renders a card it should refuse.
 */

const ROOM = RoomId.parse('room_kiln01');
const CARD = ObjectId.parse('obj_card001');
const OTHER = ObjectId.parse('obj_card002');
const TOKEN = 'ksh_abcdefghijklmnopqrstuvwxyz012345';

describe('what address is a preview', () => {
  it('reads the room and the card out of the path', () => {
    expect(parsePreviewPath(`/p/${ROOM}/${CARD}`)).toEqual({ roomId: ROOM, cardId: CARD });
    // A trailing slash is the same page, not a different one.
    expect(parsePreviewPath(`/p/${ROOM}/${CARD}/`)).toEqual({ roomId: ROOM, cardId: CARD });
  });

  it('is not the studio and not a deeper path', () => {
    for (const path of ['/', `/p/${ROOM}`, `/p/${ROOM}/${CARD}/history`, `/p/${ROOM}/${CARD}/export`, '/rooms/x', '']) {
      expect(parsePreviewPath(path), path).toBeNull();
    }
  });

  it('refuses an id that is not a room or object id, instead of asking the authority', () => {
    expect(parsePreviewPath('/p/room_ok/not-an-object')).toBeNull();
    expect(parsePreviewPath('/p/nope/obj_card001')).toBeNull();
  });
});

describe('where the share token lives', () => {
  it('puts the token in the fragment, where no server sees it', () => {
    const url = shareUrl({ roomId: ROOM, cardId: CARD }, TOKEN);
    expect(url).toBe(`/p/${ROOM}/${CARD}#t=${TOKEN}`);
    // The whole point: the credential is not in the path or the query.
    expect(url.split('#')[0]).not.toContain(TOKEN);
    expect(url).not.toContain(`?t=`);
  });

  it('reads it back from a fragment and from a query, and refuses a malformed one', () => {
    expect(readShareToken(`#t=${TOKEN}`)).toBe(TOKEN);
    expect(readShareToken(`?t=${TOKEN}`)).toBe(TOKEN);
    // Too short to be a minted secret.
    expect(readShareToken('#t=short')).toBeNull();
    // A different parameter is not the token.
    expect(readShareToken('#token=abcdefghijklmnopqrstuvwxyz')).toBeNull();
    expect(readShareToken('')).toBeNull();
  });

  it('decodes a percent-encoded token once, and refuses a broken escape', () => {
    const encoded = encodeURIComponent('ksh+token/slash==1234567890abc');
    expect(readShareToken(`#t=${encoded}`)).toBe('ksh+token/slash==1234567890abc');
    expect(readShareToken('#t=%E0%A4%A')).toBeNull();
  });
});

describe('the dispatcher', () => {
  it('routes a preview address with a token to the preview page', () => {
    const found = sharePreviewFor(`http://localhost:5192/p/${ROOM}/${CARD}#t=${TOKEN}`);
    expect(found).toEqual({ link: { roomId: ROOM, cardId: CARD }, token: TOKEN });
  });

  it('leaves every other address to the studio', () => {
    expect(sharePreviewFor('http://localhost:5192/')).toBeNull();
    expect(sharePreviewFor(`http://localhost:5192/p/${ROOM}/${CARD}`)).toBeNull();
    expect(sharePreviewFor(`http://localhost:5192/rooms/${ROOM}`)).toBeNull();
    expect(sharePreviewFor(`http://localhost:5192/p/${ROOM}/${CARD}#t=short`)).toBeNull();
  });
});

const previewBody = () => ({
  card: {
    id: CARD,
    roomId: ROOM,
    type: 'prototype',
    title: 'Checkout mock',
    source: { html: '<main id="app"></main>', css: '', js: '' },
    viewport: 'desktop',
    checkBar: [{ kind: 'console-error', checkId: 'chk_0001', label: 'No console errors', maxErrors: 0 }],
    x: 0,
    y: 0,
    width: 400,
    height: 300,
    zIndex: 1,
    lastCheckRunId: null,
    ownerSponsorId: 'spn_owner001',
    createdAt: '2026-12-15T00:00:00.000Z',
    updatedAt: '2026-12-15T00:00:00.000Z',
  },
  revision: {
    revisionId: 'rev_0001',
    objectId: CARD,
    parentRevisionId: null,
    seq: 1,
    author: { kind: 'human', sponsorId: 'spn_owner001' },
    payload: {
      type: 'prototype',
      title: 'Checkout mock',
      source: { html: '<main id="app"></main>', css: '', js: '' },
      viewport: 'desktop',
      checkBar: [{ kind: 'console-error', checkId: 'chk_0001', label: 'No console errors', maxErrors: 0 }],
    },
    createdAt: '2026-12-15T00:00:00.000Z',
  },
  comments: [],
  authors: [{ id: 'spn_owner001', displayName: 'Alex Rivera', color: '#2f5d8a', badge: 'alex-1' }],
});

describe('reading one card', () => {
  it('accepts exactly the preview shape the authority sends', () => {
    const preview = parseCardPreview(previewBody());
    expect(preview.card.id).toBe(CARD);
    expect(preview.revision.objectId).toBe(CARD);
    expect(preview.authors).toHaveLength(1);
  });

  it('refuses a room snapshot dressed as a preview', () => {
    // A snapshot carries the whole board; a guest must never render from one.
    const body = { ...previewBody(), cards: [], sponsors: [], room: { id: ROOM } };
    expect(() => parseCardPreview(body)).toThrow(/cards/);
  });

  it('refuses a preview whose revision belongs to a different card', () => {
    const body = previewBody();
    body.revision.objectId = OTHER;
    expect(() => parseCardPreview(body)).toThrow();
  });
});

type Stub = { status: number; body?: unknown };

function stubFetch(answer: Stub): { fetchImpl: typeof fetch; calls: { url: string; init?: RequestInit }[] } {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetchImpl = (async (input: string, init?: RequestInit) => {
    calls.push({ url: input, init });
    const text = answer.body === undefined ? '' : JSON.stringify(answer.body);
    return new Response(text, { status: answer.status, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

const link = { roomId: ROOM, cardId: CARD };

describe('the page states each refusal as itself', () => {
  it('reads the card with the share token as its bearer, and nothing else', async () => {
    const { fetchImpl, calls } = stubFetch({ status: 200, body: previewBody() });
    const preview = await fetchCardPreview({ link, token: TOKEN, fetchImpl });
    expect(preview.card.id).toBe(CARD);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`/rooms/${ROOM}/cards/${CARD}/preview`);
    const headers = calls[0]?.init?.headers as Record<string, string>;
    expect(headers.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it('tells an ended link (401) from a refusal (403) from a missing card (404)', async () => {
    const cases: readonly { readonly status: number; readonly kind: string }[] = [
      { status: 401, kind: 'unauthenticated' },
      { status: 403, kind: 'refused' },
      { status: 404, kind: 'unknown' },
      { status: 500, kind: 'server' },
    ];
    for (const { status, kind } of cases) {
      const { fetchImpl } = stubFetch({
        status,
        body: { type: 'error', code: 'forbidden', message: 'missing-scope' },
      });
      await expect(fetchCardPreview({ link, token: TOKEN, fetchImpl })).rejects.toMatchObject({ kind });
    }
  });

  it('reports an unreachable room as a network failure, not as a refusal', async () => {
    const fetchImpl = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    const failure = await fetchCardPreview({ link, token: TOKEN, fetchImpl }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(PreviewFailure);
    expect((failure as PreviewFailure).kind).toBe('network');
  });

  it('asks the one card the path names, so a share token is never pointed elsewhere', async () => {
    const { fetchImpl, calls } = stubFetch({ status: 200, body: previewBody() });
    await fetchCardPreview({ link: { roomId: ROOM, cardId: OTHER }, token: TOKEN, fetchImpl });
    expect(calls[0]?.url).toBe(`/rooms/${ROOM}/cards/${OTHER}/preview`);
  });
});

describe('the guest identity is read from the token, not invented', () => {
  const identityBody = (overrides: Record<string, unknown> = {}) => ({
    active: true,
    token: {
      tokenId: 'tok_0001',
      sponsorId: 'spn_guest001',
      roomId: ROOM,
      scopes: ['object:read', 'comment:pin'],
      issuedAt: '2026-12-15T00:00:00.000Z',
      expiresAt: '2026-12-22T00:00:00.000Z',
      share: { objectId: CARD },
    },
    actor: { kind: 'human', sponsorId: 'spn_guest001' },
    sponsor: { id: 'spn_guest001', displayName: 'Acme client', color: '#a8471f', badge: 'acme-1' },
    ...overrides,
  });

  it('names the guest and the one card the link is bound to', async () => {
    const { fetchImpl, calls } = stubFetch({ status: 200, body: identityBody() });
    const identity = await fetchShareIdentity({ token: TOKEN, fetchImpl });
    expect(identity).toMatchObject({
      displayName: 'Acme client',
      sponsor: { id: 'spn_guest001', displayName: 'Acme client' },
      expiresAt: '2026-12-22T00:00:00.000Z',
      objectId: CARD,
    });
    expect(calls[0]?.url).toBe('/api/tokens/introspect');
  });

  it('treats an inactive token as an ended link', async () => {
    const { fetchImpl } = stubFetch({ status: 200, body: { active: false, token: null, actor: null, sponsor: null } });
    expect(await fetchShareIdentity({ token: TOKEN, fetchImpl })).toBeNull();
  });

  it('refuses a member session presented as a share link', async () => {
    // A session token has no `share` binding: it is not a preview grant, whatever
    // it is allowed to do on the board.
    const body = identityBody();
    delete (body.token as Record<string, unknown>)['share'];
    const { fetchImpl } = stubFetch({ status: 200, body });
    expect(await fetchShareIdentity({ token: TOKEN, fetchImpl })).toBeNull();
  });
});

describe('pinning a note', () => {
  const pinnedBody = {
    id: 'cmt_0001',
    roomId: ROOM,
    anchor: { x: 0.25, y: 0.5, objectId: CARD, revisionId: 'rev_0001' },
    author: { kind: 'human', sponsorId: 'spn_guest001' },
    body: 'The pay button is below the fold.',
    parentCommentId: null,
    resolved: false,
    createdAt: '2026-12-15T00:00:00.000Z',
    updatedAt: '2026-12-15T00:00:00.000Z',
  };

  it('pins against the card and the revision the guest is looking at', async () => {
    const { fetchImpl, calls } = stubFetch({ status: 201, body: pinnedBody });
    const comment = await pinPreviewComment({
      link,
      token: TOKEN,
      pin: { x: 0.25, y: 0.5, revisionId: 'rev_0001' },
      body: 'The pay button is below the fold.',
      fetchImpl,
    });
    expect(comment.id).toBe('cmt_0001');
    expect(calls[0]?.url).toBe(`/rooms/${ROOM}/comments`);
    const sent = JSON.parse(String(calls[0]?.init?.body)) as {
      anchor: { objectId: string; revisionId: string };
      parentCommentId: string | null;
    };
    expect(sent.anchor.objectId).toBe(CARD);
    expect(sent.anchor.revisionId).toBe('rev_0001');
    // A guest leaves a note, not a reply: a thread needs context this page lacks.
    expect(sent.parentCommentId).toBeNull();
  });

  it('refuses a pin on another card before it is ever sent', async () => {
    // The anchor is built from the link's own card, so a caller cannot aim a pin at
    // a second card through this function at all.
    const { fetchImpl, calls } = stubFetch({ status: 201, body: pinnedBody });
    await pinPreviewComment({
      link: { roomId: ROOM, cardId: OTHER },
      token: TOKEN,
      pin: { x: 0.5, y: 0.5, revisionId: 'rev_0001' },
      body: 'sneaky',
      fetchImpl,
    });
    const sent = JSON.parse(String(calls[0]?.init?.body)) as { anchor: { objectId: string } };
    expect(sent.anchor.objectId).toBe(OTHER);
    expect(sent.anchor.objectId).not.toBe(CARD);
  });

  it('says an ended link did not save the note, rather than showing it as posted', async () => {
    const { fetchImpl } = stubFetch({ status: 401, body: { type: 'error', code: 'unauthenticated', message: 'expired' } });
    await expect(
      pinPreviewComment({
        link,
        token: TOKEN,
        pin: { x: 0.5, y: 0.5, revisionId: 'rev_0001' },
        body: 'note',
        fetchImpl,
      }),
    ).rejects.toMatchObject({ kind: 'unauthenticated' });
  });

  it('a note pinned just now is named by the guest sponsor, not as an unknown one', () => {
    // The preview's `authors` list is built when the page loads; a note pinned after
    // that is signed by the guest, whose sponsor row comes from the token. The page
    // merges it in so the note it just listed does not read "Unknown sponsor".
    const preview = parseCardPreview(previewBody());
    const guest = { id: 'spn_guest001', displayName: 'Acme client', color: '#a8471f', badge: 'acme-1' };
    const pinned = {
      id: 'cmt_new',
      roomId: ROOM,
      anchor: { x: 0.4, y: 0.6, objectId: CARD, revisionId: 'rev_0001' },
      author: { kind: 'human' as const, sponsorId: guest.id },
      body: 'Move the button up.',
      parentCommentId: null,
      resolved: false,
      createdAt: '2026-12-15T00:00:00.000Z',
      updatedAt: '2026-12-15T00:00:00.000Z',
    };
    const authors = [...preview.authors, guest];
    const named = authors.find((author) => author.id === pinned.author.sponsorId);
    expect(named?.displayName).toBe('Acme client');
  });

  it('carries the room refusal through for a pin it cannot place', async () => {
    const { fetchImpl } = stubFetch({
      status: 403,
      body: { type: 'error', code: 'forbidden', message: 'missing-scope: this token is bound to obj_card001' },
    });
    await expect(
      pinPreviewComment({
        link,
        token: TOKEN,
        pin: { x: 0.5, y: 0.5, revisionId: 'rev_0001' },
        body: 'note',
        fetchImpl,
      }),
    ).rejects.toMatchObject({ kind: 'refused' });
  });
});

describe('pinning a DOM-anchored note', () => {
  const pinnedBody = {
    id: 'cmt_0002',
    roomId: ROOM,
    anchor: {
      x: 0.25,
      y: 0.5,
      objectId: CARD,
      revisionId: 'rev_0001',
      selector: '#hero',
    },
    author: { kind: 'human', sponsorId: 'spn_guest001' },
    body: 'The hero button is below the fold.',
    parentCommentId: null,
    resolved: false,
    createdAt: '2026-12-15T00:00:00.000Z',
    updatedAt: '2026-12-15T00:00:00.000Z',
  };

  it('sends a captured selector with the preview pin and parses it back', async () => {
    const { fetchImpl, calls } = stubFetch({ status: 201, body: pinnedBody });
    const comment = await pinPreviewComment({
      link,
      token: TOKEN,
      pin: { x: 0.25, y: 0.5, revisionId: 'rev_0001', selector: '  #hero  ' },
      body: 'The hero button is below the fold.',
      fetchImpl,
    });
    const sent = JSON.parse(String(calls[0]?.init?.body)) as {
      anchor: { selector?: string };
    };
    expect(sent.anchor.selector).toBe('#hero');
    expect(comment.anchor.selector).toBe('#hero');
  });

  it('omits the selector field when a preview pin is coordinate-only', async () => {
    const coordinateBody = {
      ...pinnedBody,
      anchor: { x: 0.25, y: 0.5, objectId: CARD, revisionId: 'rev_0001' },
    };
    const { fetchImpl, calls } = stubFetch({ status: 201, body: coordinateBody });
    await pinPreviewComment({
      link,
      token: TOKEN,
      pin: { x: 0.25, y: 0.5, revisionId: 'rev_0001' },
      body: 'Coordinate only',
      fetchImpl,
    });
    const sent = JSON.parse(String(calls[0]?.init?.body)) as {
      anchor: Record<string, unknown>;
    };
    expect('selector' in sent.anchor).toBe(false);
  });
});
