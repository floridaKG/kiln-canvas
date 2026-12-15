import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Guards on the boot path itself, read as source.
 *
 * Each of these was a real defect that a behaviour test alone would miss: the boot
 * path could mint a token nobody asked for, add a teammate who does not exist, or
 * copy the owner's bearer into a link. The behaviour tests cover what the code does
 * today; these fail if the shape of the boot path drifts back.
 */
const bootPath = readFileSync(fileURLToPath(new URL('./bootstrap.ts', import.meta.url)), 'utf8');
const sessionPath = readFileSync(fileURLToPath(new URL('./session.ts', import.meta.url)), 'utf8');
const appPath = readFileSync(fileURLToPath(new URL('../App.tsx', import.meta.url)), 'utf8');

/** Source with comments removed, so an explanation of the old bug cannot trip a guard. */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

describe('the boot path never mints an agent token', () => {
  it('bootstrap.ts does not call the token route', () => {
    expect(code(bootPath)).not.toMatch(/['"`]\/rooms\/[^'"`]*\/tokens['"`]/);
    expect(code(bootPath)).not.toMatch(/\bmintAgentToken\b/);
  });

  it('App mints only from the Connect action, never from boot', () => {
    // The one mint call site must sit inside `connectAgent`, which is a click.
    const calls = [...code(appPath).matchAll(/mintAgentToken\(/g)];
    expect(calls).toHaveLength(1);
    const connectStart = code(appPath).indexOf('const connectAgent = async');
    expect(connectStart).toBeGreaterThan(-1);
    expect(calls[0]?.index ?? 0).toBeGreaterThan(connectStart);
  });

  it('the socket is opened with this browser’s own token, not an agent’s', () => {
    expect(code(appPath)).toMatch(/new ServerRoomTransport\(\{[^}]*token: room\.token/);
    expect(code(appPath)).not.toMatch(/agentToken\s*\}\s*\)/);
  });
});

describe('the default room has no invented teammate', () => {
  it('bootstrap.ts adds no member', () => {
    expect(code(bootPath)).not.toMatch(/\/members['"`]/);
    expect(code(bootPath)).not.toMatch(/Maya/);
  });

  it('the demo cast lives in the seed module, not the boot path', () => {
    expect(code(sessionPath)).not.toMatch(/Maya/);
    // The seed module is the only place a second sponsor may be created.
    const seedPath = readFileSync(fileURLToPath(new URL('./demoSeed.ts', import.meta.url)), 'utf8');
    expect(code(seedPath)).toMatch(/\/members/);
    expect(code(bootPath)).not.toMatch(/seedCollaborator/);
  });
});

describe('a copied link never carries a bearer', () => {
  it('the invite link builder deletes any token parameter', () => {
    expect(code(sessionPath)).toMatch(/searchParams\.delete\('token'\)/);
    expect(code(sessionPath)).not.toMatch(/searchParams\.set\('token'/);
  });

  it('the invite reader never reads a token', () => {
    expect(code(sessionPath)).not.toMatch(/params\.get\('token'\)/);
  });

  it('App has no room-link copy path that could paste a token', () => {
    expect(code(appPath)).not.toMatch(/roomLink|joinLink/);
  });
});
