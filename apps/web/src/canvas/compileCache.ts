import type { Revision } from '@kiln/protocol';
import type { CompiledOutcome } from '../room/roomApi';

/**
 * A revision-keyed cache of compiled prototypes.
 *
 * A canvas repaints constantly: a drag, a selection, a sibling card's state change.
 * Each of those re-renders the node, and without this the frame would be handed a
 * fresh compile on every repaint. The key is the revision, so the cache can never
 * serve a module for content the human is no longer looking at, and a failed compile
 * is cached too: retrying the same broken source on every frame would be noise, and
 * the diagnostic is the answer for that revision.
 *
 * The revision itself is passed in rather than looked up inside the loader: the
 * loader is created once per room session, so a lookup in here would capture the
 * snapshot from boot, when the board had no revisions yet.
 */
export interface CompileCacheEntry {
  readonly outcome: CompiledOutcome;
  /** The runtime source travels with the module, so a frame mounts in one round trip. */
  readonly runtimeSource: string;
}

export type CompileLoader = (revision: Revision) => Promise<CompileCacheEntry>;

export class CompileCache {
  private readonly entries = new Map<string, Promise<CompileCacheEntry>>();

  constructor(private readonly load: CompileLoader) {}

  /** The compile for one revision, compiling once however often it is asked. */
  get(revision: Revision): Promise<CompileCacheEntry> {
    const cached = this.entries.get(revision.revisionId);
    if (cached !== undefined) return cached;
    const pending = this.load(revision);
    this.entries.set(revision.revisionId, pending);
    // A transport failure is not an answer about this revision, so it must not be
    // cached as one: the next frame asks again and can succeed.
    pending.catch(() => this.entries.delete(revision.revisionId));
    return pending;
  }

  /** How many revisions are held; the cache is bounded by a card's history in practice. */
  get size(): number {
    return this.entries.size;
  }

  /** Forgets a revision, for a restore or an explicit retry. */
  forget(revisionId: string): void {
    this.entries.delete(revisionId);
  }
}
