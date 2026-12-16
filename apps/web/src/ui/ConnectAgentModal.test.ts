import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { scopesForRole } from '@kiln/protocol';
import { alexSponsor } from '../room/fixtures';
import { ConnectAgentModal, type ConnectAgentModalProps } from './ConnectAgentModal';

function render(overrides: Partial<ConnectAgentModalProps> = {}): string {
  const props: ConnectAgentModalProps = {
    sponsor: alexSponsor,
    humanScopes: [...scopesForRole('member')],
    mcpUrl: 'http://127.0.0.1:8787/mcp',
    token: null,
    busy: false,
    error: null,
    agents: [],
    agentsError: null,
    canListAgents: false,
    revoking: null,
    onConnect: () => {},
    onRevoke: () => {},
    onReloadAgents: () => {},
    onClose: () => {},
    ...overrides,
  };
  return renderToStaticMarkup(createElement(ConnectAgentModal, props));
}

function tag(markup: string, needle: string): string {
  const match = markup.match(new RegExp(`<[a-z]+[^>]*${needle}[^>]*>`));
  if (match === null) throw new Error(`no element carrying ${needle}`);
  return match[0];
}

describe('the connected-agents panel respects room ownership', () => {
  it('a member sees a calm owner-only note and no loading spinner or refusal banner', () => {
    const markup = render();
    expect(markup).toContain('Only the room owner can view and revoke connected agents.');
    expect(tag(markup, 'data-agents-owner-only="true"')).toBeTruthy();
    expect(markup).not.toContain('data-agents-error="true"');
    expect(markup).not.toContain('data-loading-state="true"');
    // The refresh control would only ask the owner-only route again.
    expect(markup).not.toMatch(/>refresh</);
  });

  it('an owner reads the panel instead of seeing the owner-only note', () => {
    const markup = render({ canListAgents: true, agents: null });
    expect(markup).toContain('data-loading-state="true"');
    expect(markup).not.toContain('data-agents-owner-only="true"');
    expect(markup).toMatch(/>refresh</);
  });

  it('keeps the honest refusal when an explicit list call rejects', () => {
    const markup = render({
      agents: [],
      agentsError: 'only the owner can list connected agents',
    });
    const banner = tag(markup, 'data-agents-error="true"');
    expect(banner).toContain('role="alert"');
    expect(markup).toContain('only the owner can list connected agents');
    expect(markup).not.toContain('data-agents-owner-only="true"');
  });
});
