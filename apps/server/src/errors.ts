import {
  type ErrorCode,
  type ErrorEnvelope,
  type ObjectId,
  type RevisionId,
  type Scope,
  StaleBaseConflict,
} from '@kiln/protocol';
import { ZodError } from 'zod';

const MESSAGE_LIMIT = 500;

/**
 * Every refusal the server raises is one of these, carrying the exact
 * `ErrorEnvelope` the client will read. A stale base revision is the one case with
 * its own body, so the conflict is attached rather than re-derived at the edge.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly retryable: boolean;
  readonly conflict: StaleBaseConflict | null;
  readonly requiredScope: Scope | null;

  constructor(
    status: number,
    code: ErrorCode,
    message: string,
    conflict: StaleBaseConflict | null = null,
    requiredScope: Scope | null = null,
    retryable = false,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.retryable = retryable;
    this.conflict = conflict;
    this.requiredScope = requiredScope;
  }

  toEnvelope(): ErrorEnvelope {
    if (this.conflict !== null) return this.conflict;
    return {
      type: 'error',
      status: this.status,
      code: this.code,
      message: this.message.slice(0, MESSAGE_LIMIT),
      retryable: this.retryable,
    };
  }
}

export function unauthorized(message: string): ApiError {
  return new ApiError(401, 'unauthorized', message);
}

export function forbidden(message: string, requiredScope: Scope | null = null): ApiError {
  return new ApiError(403, 'forbidden', message, null, requiredScope);
}

/**
 * 502 for a dependency that could not answer (the variant generator's provider). It
 * is the one retryable refusal: the same request may succeed later.
 */
export function upstream(message: string): ApiError {
  return new ApiError(502, 'internal', message, null, null, true);
}

export function notFound(message: string): ApiError {
  return new ApiError(404, 'not-found', message);
}

export function invalid(message: string): ApiError {
  return new ApiError(400, 'invalid', message);
}

/**
 * 400 for a live-state patch that would exceed a bound. It has its own code because a
 * client should be able to tell "your patch was malformed" from "the room is full" and
 * show the second one as a state problem rather than a bug in its own payload.
 */
export function stateLimit(message: string): ApiError {
  return new ApiError(400, 'state-limit', message);
}

/**
 * 400 for a URL the server refuses to fetch because of where it points: loopback,
 * link-local, an RFC1918 range, or a redirect into one. It is its own code because
 * the client should say "this address is not importable", not "your payload is
 * malformed".
 */
export function importBlocked(message: string): ApiError {
  return new ApiError(400, 'import-blocked', message);
}

/** 400 for an import over its size cap, naming the cap and what was measured. */
export function importLimit(message: string): ApiError {
  return new ApiError(400, 'import-limit', message);
}

/**
 * 409 for "this exact source is already in the room". An import is idempotent per
 * source, and the second attempt is told which pair it already produced.
 */
export function alreadyImported(message: string): ApiError {
  return new ApiError(409, 'already-imported', message);
}

/**
 * 400 for a `since` manifest that is not a manifest at all. It has its own code because
 * the answer must never be a full pull: an agent that asked for a delta and got
 * everything would overwrite work it already has.
 */
export function manifestInvalid(message: string): ApiError {
  return new ApiError(400, 'manifest-invalid', message);
}

/** 400 for a manifest naming a revision this room never had: it is not ours to honour. */
export function manifestUnknownRevision(message: string): ApiError {
  return new ApiError(400, 'manifest-unknown-revision', message);
}

/** 403 for a manifest from another room: honouring it would describe a room we cannot see. */
export function manifestForeignRoom(message: string): ApiError {
  return new ApiError(403, 'manifest-foreign-room', message);
}

/** 400 for a section key the named revision does not have. */
export function sectionUnknown(message: string): ApiError {
  return new ApiError(400, 'section-unknown', message);
}

/** 400 for sections asked of a revision that is not the branch's kept revision. */
export function sectionNotKept(message: string): ApiError {
  return new ApiError(400, 'section-not-kept', message);
}

/** 400 for the same section taken from both branches: one section, one origin. */
export function sectionDuplicate(message: string): ApiError {
  return new ApiError(400, 'section-duplicate', message);
}

/** 400 for a compose that names one branch: that is a copy, not a merge. */
export function composeIncomplete(message: string): ApiError {
  return new ApiError(400, 'compose-incomplete', message);
}

/**
 * 409 for "the room is not in the state this act requires" when no conflict body is
 * owed: a ripple over a card that is not stale, for instance. `invalid` is for a
 * request that cannot be right about anything; this is for one that is wrong only
 * because the room moved.
 */
export function conflict(message: string): ApiError {
  return new ApiError(409, 'conflict', message);
}

/**
 * 409 for a superseded base revision. `currentRevisionId` is the object's head at
 * the moment of the attempt, so the UI can show both sides of the conflict.
 */
export function staleBaseConflict(input: {
  readonly objectId: ObjectId;
  readonly baseRevisionId: RevisionId;
  readonly currentRevisionId: RevisionId;
}): ApiError {
  const message = `base revision ${input.baseRevisionId} is superseded by ${input.currentRevisionId}`;
  const conflict = StaleBaseConflict.parse({
    type: 'conflict',
    status: 409,
    code: 'stale-base-revision',
    objectId: input.objectId,
    baseRevisionId: input.baseRevisionId,
    currentRevisionId: input.currentRevisionId,
    message,
  });
  return new ApiError(409, 'stale-base-revision', message, conflict);
}

/**
 * The envelope's `message` is a bounded string, so the zod issues travel inside it
 * as one compact line. The path of the first offending field leads, which is what
 * a client developer needs to see.
 */
function issuesMessage(error: ZodError): string {
  const parts = error.issues.map((issue) => {
    const path = issue.path.length > 0 ? issue.path.join('.') : '(body)';
    return `${path}: ${issue.message}`;
  });
  return `invalid request: ${parts.join('; ')}`.slice(0, MESSAGE_LIMIT);
}

export function invalidFromZodError(error: ZodError): ApiError {
  return invalid(issuesMessage(error));
}

export type MappedError = {
  readonly status: number;
  readonly envelope: ErrorEnvelope;
};

/** Single mapping for both transports, so HTTP and WS report identical bodies. */
export function toErrorEnvelope(error: unknown): MappedError {
  if (error instanceof ApiError) {
    return { status: error.status, envelope: error.toEnvelope() };
  }
  if (error instanceof ZodError) {
    const mapped = invalidFromZodError(error);
    return { status: mapped.status, envelope: mapped.toEnvelope() };
  }
  const detail = error instanceof Error ? error.message : String(error);
  return {
    status: 500,
    envelope: {
      type: 'error',
      status: 500,
      code: 'internal',
      message: `internal server error: ${detail}`.slice(0, MESSAGE_LIMIT),
      retryable: false,
    },
  };
}
