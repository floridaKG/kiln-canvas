import { describe, expect, it } from 'vitest';
import { Revision } from '@kiln/protocol';
import { CompileCache } from './compileCache';
import type { CompiledOutcome } from '../room/roomApi';

/**
 * The cache exists so a repaint is not a recompile, and so a broken revision's
 * diagnostic is not re-fetched on every frame. Both halves are load-bearing: a canvas
 * re-renders on every drag, selection and sibling state change.
 */
const compiled = (module: string): CompiledOutcome => ({ ok: true, module, revisionId: 'rev_0001' });
const failed: CompiledOutcome = { ok: false, message: 'this prototype does not compile', lines: ['line 3: unexpected token'] };

/** A revision row as the snapshot carries it; only the id and object are read here. */
function revision(revisionId: string, seq = 1): Revision {
  return Revision.parse({
    revisionId,
    objectId: 'obj_proto09',
    parentRevisionId: null,
    seq,
    author: { kind: 'human', sponsorId: 'spn_alex01' },
    payload: {
      type: 'prototype',
      title: 'Signup',
      source: { html: '', css: '', js: 'export default function App() { return null }' },
      viewport: 'desktop',
      checkBar: [{ kind: 'console-error', checkId: 'chk_err01', label: 'No console errors', maxErrors: 0 }],
    },
    createdAt: '2026-12-15T09:00:00.000Z',
  });
}

describe('a repaint does not recompile the same revision', () => {
  it('compiles once however many times it is asked', async () => {
    let calls = 0;
    const cache = new CompileCache(async () => {
      calls += 1;
      return { outcome: compiled('export default 1'), runtimeSource: 'runtime' };
    });
    const one = revision('rev_0001');
    const [first, second, third] = await Promise.all([cache.get(one), cache.get(one), cache.get(one)]);
    expect(calls).toBe(1);
    expect(first).toBe(second);
    expect(second).toBe(third);
    expect(first.outcome.ok).toBe(true);
  });

  it('keys by revision, so new content is never served an old module', async () => {
    const seen: string[] = [];
    const cache = new CompileCache(async (entry) => {
      seen.push(entry.revisionId);
      return { outcome: { ok: true, module: `module for ${entry.revisionId}`, revisionId: entry.revisionId }, runtimeSource: 'r' };
    });
    const one = await cache.get(revision('rev_0001'));
    const two = await cache.get(revision('rev_0002', 2));
    expect(seen).toEqual(['rev_0001', 'rev_0002']);
    expect(one.outcome.ok && one.outcome.module).toBe('module for rev_0001');
    expect(two.outcome.ok && two.outcome.module).toBe('module for rev_0002');
  });

  it('compiles the revision it is given, not the one it saw first', async () => {
    // The defect this covers: a loader created at boot captured a snapshot with no
    // revisions, so every later compile failed with "this revision is not in the room".
    const cache = new CompileCache(async (entry) => ({
      outcome: { ok: true, module: entry.revisionId, revisionId: entry.revisionId },
      runtimeSource: 'r',
    }));
    const late = await cache.get(revision('rev_late01', 7));
    expect(late.outcome.ok && late.outcome.module).toBe('rev_late01');
  });

  it('caches a failed compile as that revision\'s answer', async () => {
    let calls = 0;
    const cache = new CompileCache(async () => {
      calls += 1;
      return { outcome: failed, runtimeSource: 'r' };
    });
    const bad = revision('rev_bad001');
    const first = await cache.get(bad);
    const second = await cache.get(bad);
    expect(calls).toBe(1);
    expect(first.outcome.ok).toBe(false);
    expect(second.outcome.ok === false && second.outcome.lines).toEqual(['line 3: unexpected token']);
  });

  it('does not cache a transport failure as an answer about the revision', async () => {
    let calls = 0;
    const cache = new CompileCache(async () => {
      calls += 1;
      if (calls === 1) throw new Error('the room was unreachable');
      return { outcome: compiled('ok now'), runtimeSource: 'r' };
    });
    const one = revision('rev_0001');
    await expect(cache.get(one)).rejects.toThrow('the room was unreachable');
    // The next frame asks again, and the room's answer is what gets cached.
    const retried = await cache.get(one);
    expect(calls).toBe(2);
    expect(retried.outcome.ok).toBe(true);
  });

  it('forgets a revision on demand, for a restore or an explicit retry', async () => {
    let calls = 0;
    const cache = new CompileCache(async () => {
      calls += 1;
      return { outcome: compiled(`v${calls}`), runtimeSource: 'r' };
    });
    const one = revision('rev_0001');
    await cache.get(one);
    cache.forget('rev_0001');
    await cache.get(one);
    expect(calls).toBe(2);
    expect(cache.size).toBe(1);
  });
});
