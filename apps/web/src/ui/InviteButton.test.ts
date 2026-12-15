import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RoomId, ScopedToken, SponsorId, TokenId, scopesForRole } from '@kiln/protocol';
import { alexHuman, alexSponsor, FIXTURE_NOW } from '../room/fixtures';
import type { SessionInfo } from '../room/reducer';
import { InviteButton } from './InviteButton';

/**
 * The invite control is the owner's. A read-only observer is not shown a disabled
 * button with an explanation: the control is not in the DOM at all, so the header
 * offers no act the server would refuse and assistive tech never announces it.
 */

function sessionWith(scopes: readonly ScopedToken['scopes'][number][]): SessionInfo {
  return {
    actor: alexHuman,
    sponsor: alexSponsor,
    token: ScopedToken.parse({
      tokenId: TokenId.parse('tok_human1'),
      sponsorId: SponsorId.parse('spn_alex01'),
      roomId: RoomId.parse('room_kiln01'),
      scopes: [...scopes],
      issuedAt: FIXTURE_NOW,
      expiresAt: '2026-12-15T20:00:00.000Z',
    }),
  };
}

function render(session: SessionInfo | null, roomReady = true): string {
  return renderToStaticMarkup(
    createElement(InviteButton, { session, roomReady, onOpen: () => {} }),
  );
}

describe('the header invite control belongs to the room owner', () => {
  it('renders for an owner session', () => {
    const markup = render(sessionWith(scopesForRole('owner')));
    expect(markup).toContain('Invite teammate');
    expect(markup).not.toMatch(/<button[^>]*\sdisabled=/);
  });

  it('is absent from the markup for a read-only observer', () => {
    const markup = render(sessionWith(scopesForRole('observer')));
    expect(markup).not.toMatch(/invite teammate/i);
    expect(markup).not.toContain('<button');
    expect(markup).not.toContain('Only the room owner can invite');
  });

  it('is absent before any session exists', () => {
    const markup = render(null);
    expect(markup).not.toMatch(/invite teammate/i);
  });
});
