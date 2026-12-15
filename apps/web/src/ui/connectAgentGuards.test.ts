import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Guards on the Connect My Agent wiring, read as source.
 *
 * The behaviour tests cover the presets, snippets and revoke route; these fail if
 * the wiring drifts back to the three defects the brief names: a token minted on
 * load, a hard-coded label, and a copy-paste that 404s or leaks the bearer in a
 * URL.
 */
const appPath = readFileSync(fileURLToPath(new URL('../App.tsx', import.meta.url)), 'utf8');
const modalPath = readFileSync(fileURLToPath(new URL('./ConnectAgentModal.tsx', import.meta.url)), 'utf8');
const snippetPath = readFileSync(fileURLToPath(new URL('../room/agentSnippets.ts', import.meta.url)), 'utf8');

/** Source with comments removed, so an explanation of the old bug cannot trip a guard. */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

describe('opening the dialog mints nothing', () => {
  it('the Connect my agent button opens the dialog without calling the mint', () => {
    const app = code(appPath);
    expect(app).toMatch(/onClick=\{openAgentDialog\}/);
    const start = app.indexOf('onClick={openAgentDialog}');
    const button = app.slice(start, app.indexOf('</button>', start));
    expect(button).not.toMatch(/connectAgent\(/);
  });

  it('openAgentDialog reads the panel and never mints', () => {
    const app = code(appPath);
    const start = app.indexOf('const openAgentDialog');
    expect(start).toBeGreaterThan(-1);
    const body = app.slice(start, app.indexOf('\n  };', start));
    expect(body).toMatch(/loadAgents/);
    expect(body).not.toMatch(/mintAgentToken|connectAgent/);
  });

  it('the mint is reachable only from the dialog confirm callback', () => {
    const app = code(appPath);
    const calls = [...app.matchAll(/mintAgentToken\(/g)];
    expect(calls).toHaveLength(1);
    const start = app.indexOf('const connectAgent = async');
    expect(start).toBeGreaterThan(-1);
    expect(calls[0]?.index ?? 0).toBeGreaterThan(start);
    // And that callback is what the dialog's confirm is wired to.
    expect(app).toMatch(/onConnect=\{\(input\) => void connectAgent\(input\)\}/);
  });
});

describe('the label comes from the signed-in sponsor', () => {
  it('the modal defaults the label from the sponsor it was handed', () => {
    expect(code(modalPath)).toMatch(/agentLabelFor\(sponsor\.displayName\)/);
  });

  it('no component hard-codes a name', () => {
    expect(code(modalPath)).not.toMatch(/Alex|Maya/);
    expect(code(appPath)).not.toMatch(/agentLabel: ['"]Alex/);
  });
});

describe('the snippets name no unpublished package and leak no URL token', () => {
  it('the modal has no npx command of its own', () => {
    expect(code(modalPath)).not.toMatch(/npx/);
    expect(code(modalPath)).not.toMatch(/@kiln\/mcp\b/);
  });

  it('the endpoint is built without a query string', () => {
    expect(code(snippetPath)).toMatch(/\/mcp`/);
    expect(code(snippetPath)).not.toMatch(/\?token=|searchParams\.set\('token'/);
  });

  it('every snippet is rendered from the verified table, not inline', () => {
    expect(code(modalPath)).toMatch(/SNIPPET_CLIENTS/);
    expect(code(modalPath)).not.toMatch(/claude mcp add --transport http/);
  });
});
