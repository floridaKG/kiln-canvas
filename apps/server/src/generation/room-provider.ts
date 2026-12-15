import type { RoomId } from '@kiln/protocol';
import { VariantGenerationError, type VariantGenerator } from './seam.ts';
import { OpenAiCompatibleVariantGenerator } from './openai-compatible.ts';
import type { Repository } from '../store/repository.ts';

/**
 * The provider a room owns, as opposed to the one the process was started with.
 *
 * `variantGeneratorFromEnv` resolves a single endpoint for the whole deployment, which
 * means one deployment talks to one vendor. A room row overrides that for its own
 * generation calls and nothing else: no global, no environment mutation, and a room
 * without a row keeps the process default (the environment, else the deterministic
 * sweep).
 *
 * The key is stored because the server must send it; it is write-only over the API
 * (never returned, never logged, never in an error) and it never leaves this module
 * except as the Authorization header of the room's own outbound request.
 */
export type RoomProvider = {
  readonly roomId: RoomId;
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string;
  readonly updatedAt: string;
  readonly updatedBy: string;
};

/**
 * The generator for one room: its own provider when it has one, the injected default
 * otherwise. Built per call, so a `PUT` takes effect on the next race and a room that
 * misconfigures its endpoint cannot affect any other room.
 */
export function roomVariantGenerator(
  repository: Repository,
  roomId: RoomId,
  fallback: VariantGenerator,
): VariantGenerator {
  const provider = repository.roomProvider(roomId);
  if (provider === null) return fallback;
  try {
    return new OpenAiCompatibleVariantGenerator({
      baseUrl: provider.baseUrl,
      apiKey: provider.apiKey,
      model: provider.model,
    });
  } catch {
    // A stored row that cannot build a client is this room's problem, and it is
    // reported without echoing the row: the key is in there.
    throw new VariantGenerationError(
      'upstream',
      `room ${roomId} has a provider configuration that cannot be used; set it again`,
    );
  }
}

/** The shape a resolver has: one function, so a caller cannot reach a global. */
export type VariantGeneratorFor = (roomId: RoomId) => VariantGenerator;
