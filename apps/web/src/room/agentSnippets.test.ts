import { describe, expect, it } from 'vitest';
import { SNIPPET_CLIENTS, mcpEndpoint, snippetViolations } from './agentSnippets';

const BEARER = 'kiln_agent_test_bearer_0001';
const ENDPOINT = mcpEndpoint('https://kiln.example.com');

function snippetFor(id: string): string {
  const client = SNIPPET_CLIENTS.find((candidate) => candidate.id === id);
  if (client === undefined) throw new Error(`no snippet for ${id}`);
  return client.snippet(ENDPOINT, BEARER);
}

describe('the MCP endpoint', () => {
  it('is the origin plus /mcp, with no trailing slash', () => {
    expect(mcpEndpoint('https://kiln.example.com')).toBe('https://kiln.example.com/mcp');
    expect(mcpEndpoint('https://kiln.example.com/')).toBe('https://kiln.example.com/mcp');
  });
});

describe('every shipped snippet passes the copy-paste guard', () => {
  it('has no violations for any client', () => {
    for (const client of SNIPPET_CLIENTS) {
      expect(snippetViolations(client.snippet(ENDPOINT, BEARER), BEARER)).toEqual([]);
    }
  });
});

describe('the Claude Code snippet', () => {
  const snippet = snippetFor('claude-code');

  it('is the http transport against /mcp', () => {
    expect(snippet).toContain('claude mcp add --transport http kiln');
    expect(snippet).toContain(`${ENDPOINT}`);
  });

  it('carries the bearer in an Authorization header, never in the URL', () => {
    expect(snippet).toContain('--header "Authorization: Bearer');
    expect(snippet).not.toMatch(/\?/);
    expect(snippet).not.toMatch(/[?&][^=\s"']*token[^=\s"']*=/i);
  });

  it('does not launch the unpublished stdio package', () => {
    expect(snippet).not.toMatch(/npx/);
    expect(snippet).not.toContain('@kiln/mcp ');
  });
});

describe('the Codex and Cursor snippets', () => {
  it('Codex uses config.toml with url and http_headers', () => {
    const snippet = snippetFor('codex');
    expect(snippet).toContain('[mcp_servers.kiln]');
    expect(snippet).toContain(`url = "${ENDPOINT}"`);
    expect(snippet).toContain('http_headers');
    expect(snippet).toContain('Authorization = "Bearer');
  });

  it('Cursor uses mcpServers with url and headers', () => {
    const snippet = snippetFor('cursor');
    expect(() => JSON.parse(snippet)).not.toThrow();
    const parsed = JSON.parse(snippet) as {
      mcpServers: { kiln: { url: string; headers: Record<string, string> } };
    };
    expect(parsed.mcpServers.kiln.url).toBe(ENDPOINT);
    expect(parsed.mcpServers.kiln.headers['Authorization']).toBe(`Bearer ${BEARER}`);
  });

  it('neither puts the token in a query string', () => {
    for (const id of ['codex', 'cursor']) {
      expect(snippetFor(id)).not.toMatch(/https?:\/\/[^\s"']*\?/);
    }
  });
});

describe('the guard itself catches the defects it exists for', () => {
  it('flags a token in the URL', () => {
    const bad = `claude mcp add --transport http kiln ${ENDPOINT}?token=${BEARER}`;
    expect(snippetViolations(bad, BEARER).join(' ')).toMatch(/query string/);
  });

  it('flags the unpublished package', () => {
    const bad = `npx @kiln/mcp --url ${ENDPOINT}`;
    expect(snippetViolations(bad, BEARER).join(' ')).toMatch(/unpublished package/);
  });

  it('flags a bearer that is not sent as a header', () => {
    const bad = `claude mcp add --transport http kiln ${ENDPOINT} --env TOKEN=${BEARER}`;
    expect(snippetViolations(bad, BEARER).join(' ')).toMatch(/Authorization header/);
  });
});
