/**
 * The copy-paste a judge actually runs. Every snippet here was checked against the
 * client's own documentation, and the shapes differ because the clients differ:
 *
 * - Claude Code takes `--transport http <name> <url> --header "Authorization: …"`.
 * - Codex reads `~/.codex/config.toml` `[mcp_servers.<name>]` with `url` plus
 *   `http_headers`, because its bearer field is an *env var name*, not a value.
 * - Cursor reads `.cursor/mcp.json` `mcpServers.<name>.url` plus `headers`.
 *
 * Two rules are structural, not stylistic:
 * 1. the bearer travels in an Authorization header and never in the URL, so no
 *    snippet may put it in a query string; and
 * 2. no stdio snippet is offered, because the stdio adapter's package
 *    (`@kiln/mcp-server`) is private and unpublished — `npx` on it is a 404.
 */

export type SnippetClientId = 'claude-code' | 'codex' | 'cursor';

export interface SnippetClient {
  id: SnippetClientId;
  title: string;
  /** Where the snippet goes, in the client's own words. */
  where: string;
  /** The text the Copy button hands over. */
  snippet(url: string, bearer: string): string;
}

/** The MCP endpoint for an origin: the mount is fixed at `/mcp`. */
export function mcpEndpoint(origin: string): string {
  return `${origin.replace(/\/+$/, '')}/mcp`;
}

export const SNIPPET_CLIENTS: readonly SnippetClient[] = [
  {
    id: 'claude-code',
    title: 'Claude Code',
    where: 'Run it in a terminal, then check `claude mcp list`.',
    snippet: (url, bearer) =>
      `claude mcp add --transport http kiln ${url} \\\n  --header "Authorization: Bearer ${bearer}"`,
  },
  {
    id: 'codex',
    title: 'Codex',
    where: 'Append to ~/.codex/config.toml (or .codex/config.toml in a trusted project).',
    snippet: (url, bearer) =>
      [
        '[mcp_servers.kiln]',
        `url = "${url}"`,
        `http_headers = { Authorization = "Bearer ${bearer}" }`,
      ].join('\n'),
  },
  {
    id: 'cursor',
    title: 'Cursor',
    where: 'Save as .cursor/mcp.json in the project, or ~/.cursor/mcp.json for every project.',
    snippet: (url, bearer) =>
      [
        '{',
        '  "mcpServers": {',
        '    "kiln": {',
        `      "url": "${url}",`,
        '      "headers": {',
        `        "Authorization": "Bearer ${bearer}"`,
        '      }',
        '    }',
        '  }',
        '}',
      ].join('\n'),
  },
];

/**
 * The guard the tests hold these snippets to, exported so the modal and the test
 * ask the same question: a snippet is only shippable if the bearer stays out of
 * the URL and no unpublished package is named.
 */
export function snippetViolations(snippet: string, bearer: string): string[] {
  const problems: string[] = [];
  if (/https?:\/\/[^\s"']*\?/.test(snippet)) problems.push('the URL carries a query string');
  if (bearer.length > 0 && /[?&][^=\s"']*token[^=\s"']*=/.test(snippet)) {
    problems.push('a token parameter appears in the URL');
  }
  if (/npx\s+@kiln\//.test(snippet)) problems.push('an unpublished package is launched with npx');
  if (!snippet.includes('Authorization')) problems.push('the bearer is not sent as an Authorization header');
  return problems;
}
