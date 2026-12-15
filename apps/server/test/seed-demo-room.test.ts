import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type RoomSnapshot, type TasksCard } from '@kiln/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { api, expectStatus, startServer, type TestServer } from './helpers.ts';

const seedScript = fileURLToPath(new URL('../scripts/seed-demo-room.ts', import.meta.url));

let server: TestServer | null = null;

afterEach(async () => {
  await server?.close();
  server = null;
});

/**
 * The seeder as an async child, never a sync one: the authority it talks to lives in THIS
 * process, so a `spawnSync` would freeze the server under test and the run would hang
 * until its own timeout — a deadlock that looks like a slow seed.
 */
function runSeed(env: Readonly<Record<string, string>>): Promise<{
  code: number | null;
  stdout: string;
  stderr: string;
}> {
  return new Promise((resolve, reject) => {
    const child = spawn('node', [seedScript], { env: { ...process.env, ...env } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    const killAfter = setTimeout(() => child.kill('SIGKILL'), 60_000);
    child.on('error', (error) => {
      clearTimeout(killAfter);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(killAfter);
      resolve({ code, stdout, stderr });
    });
  });
}

/**
 * The demo room is the board the buildathon rehearsal and every judge walk, so the two
 * things that walk depends on are pinned here against a REAL seed run: the seeder has to
 * emit them, or the canvas has nothing to render and the failure looks like a UI bug.
 */
describe('the demo seeder builds the board the rehearsal walks', () => {
  it(
    'marks a self-serve task row and pins a drives edge from the brief revision to the prototype',
    async () => {
      const started = await startServer();
      server = started;
      const work = mkdtempSync(join(tmpdir(), 'kiln-seed-'));
      const statePath = join(work, 'demo-room.json');

      const run = await runSeed({
        KILN_AUTHORITY_URL: started.url,
        KILN_DEMO_STATE: statePath,
        KILN_DEMO_WEB: started.url,
      });
      expect(run.code, `the seeder failed:\n${run.stderr}`).toBe(0);

      const state = JSON.parse(readFileSync(statePath, 'utf8')) as {
        readonly roomId: string;
        readonly ownerToken: string;
      };
      const snapshot = expectStatus<RoomSnapshot>(
        await api<RoomSnapshot>(started, 'GET', `/rooms/${state.roomId}`, { token: state.ownerToken }),
        200,
      );

      // 1. The typed edge, from the brief's REVISION: an object-only edge cannot go stale,
      // which is the whole reason the demo shows a real Stale badge.
      const drives = snapshot.edges.filter((edge) => edge.relation === 'drives');
      expect(drives, 'the seed must draw exactly one drives edge').toHaveLength(1);
      const edge = drives[0]!;
      const brief = snapshot.cards.find((card) => card.id === edge.from.objectId);
      const prototype = snapshot.cards.find((card) => card.id === edge.to.objectId);
      expect(brief?.type, 'the drives edge must start at the brief').toBe('brief');
      expect(prototype?.type, 'the drives edge must point at the prototype').toBe('prototype');
      expect(edge.from.kind, 'the edge must pin a revision, not just an object').toBe('revision');
      const pinnedRevisionId = edge.from.kind === 'revision' ? edge.from.revisionId : null;
      const pinnedRevision = snapshot.revisions.find((revision) => revision.revisionId === pinnedRevisionId);
      expect(pinnedRevision?.objectId, 'the pinned revision must be one of the brief\'s').toBe(brief?.id);
      expect(edge.to.kind).toBe('object');

      // 2. A self-serve row, so the board can show a row that needs no approval.
      const tasks = snapshot.cards.find((card): card is TasksCard => card.type === 'tasks');
      expect(tasks, 'the seed must place a tasks card').toBeDefined();
      const selfServe = (tasks?.rows ?? []).filter((row) => row.selfServe === true);
      expect(selfServe, 'the seed must mark exactly one row self-serve').toHaveLength(1);

      // 3. The link the submission hands out lets a judge act, and is bounded.
      expect(run.stdout).toContain('judge link (member, 200 uses');
    },
    60_000,
  );
});
