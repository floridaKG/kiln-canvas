import { ErrorEnvelope, RoomSnapshot } from '@kiln/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  api,
  bootstrapRoom,
  createCard,
  expectStatus,
  prototypeContent,
  startServer,
  type RoomFixture,
  type TestServer,
} from './helpers.ts';

let server: TestServer;
let fixture: RoomFixture;

beforeEach(async () => {
  server = await startServer();
  fixture = await bootstrapRoom(server);
});

afterEach(async () => {
  await server.close();
});

type PinnedComment = { readonly anchor: { readonly selector?: string | null } };

function pinBody(objectId: string, selector: string | null) {
  return {
    anchor: { x: 24, y: 48, objectId, revisionId: null, selector },
    body: 'The pay button is below the fold on mobile.',
    parentCommentId: null,
  };
}

async function pin(objectId: string, selector: string | null, token = fixture.ownerToken) {
  return api<{ anchor: PinnedComment['anchor'] }>(server, 'POST', `/rooms/${fixture.roomId}/comments`, {
    token,
    body: pinBody(objectId, selector),
  });
}

describe('pin comments anchored to a DOM element', () => {
  it('round-trips a selector through the store and a snapshot read', async () => {
    const card = await createCard(server, fixture, prototypeContent);
    const pinned = expectStatus(await pin(card.id, '#checkout .pay-button'), 201);
    expect(pinned.anchor.selector).toBe('#checkout .pay-button');

    const snapshot = expectStatus(
      await api<RoomSnapshot>(server, 'GET', `/rooms/${fixture.roomId}`, {
        token: fixture.ownerToken,
      }),
      200,
    );
    const stored = snapshot.comments.find((comment) => comment.anchor.objectId === card.id);
    expect(stored?.anchor.selector).toBe('#checkout .pay-button');
  });

  it('rejects a selector longer than 500 characters with an invalid refusal', async () => {
    const card = await createCard(server, fixture, prototypeContent);
    const response = await pin(card.id, 'a'.repeat(501));
    expect(response.status).toBe(400);
    const error = ErrorEnvelope.parse(response.body);
    expect(error.type === 'error' && error.code).toBe('invalid');
    expect(error.type === 'error' && error.message).toContain('anchor.selector');
  });

  it('refuses a selector on a card that is not a prototype', async () => {
    const brief = await createCard(server, fixture, {
      type: 'brief',
      title: 'Onboarding brief',
      bodyMarkdown: '# Onboarding\nShip a three-step signup.',
      goals: [],
      constraints: [],
      openQuestions: [],
    });
    const response = await pin(brief.id, '#hero');
    expect(response.status).toBe(400);
    const error = ErrorEnvelope.parse(response.body);
    expect(error.type === 'error' && error.code).toBe('invalid');
    expect(error.type === 'error' && error.message).toContain('prototype');
  });

  it('leaves a comment created without the selector field exactly as it was', async () => {
    const card = await createCard(server, fixture, prototypeContent);
    const body = pinBody(card.id, null);
    delete (body.anchor as { selector?: unknown }).selector;
    const pinned = expectStatus(
      await api<{ anchor: PinnedComment['anchor'] }>(
        server,
        'POST',
        `/rooms/${fixture.roomId}/comments`,
        { token: fixture.ownerToken, body },
      ),
      201,
    );
    expect('selector' in pinned.anchor).toBe(false);

    const snapshot = expectStatus(
      await api<RoomSnapshot>(server, 'GET', `/rooms/${fixture.roomId}`, {
        token: fixture.ownerToken,
      }),
      200,
    );
    const stored = snapshot.comments.find((comment) => comment.anchor.objectId === card.id);
    expect(stored?.anchor.selector).toBeUndefined();
  });
});
