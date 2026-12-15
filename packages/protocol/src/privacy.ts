import { z } from 'zod';
import { CardContent } from './cards.js';

/**
 * The only card content allowed to leave the client.
 *
 * It is strict (an unexpected key is a parse error, never silently dropped) and
 * branded (the type is only produced by this schema or `toSharedPayload`), so a
 * private draft cannot be passed off as shared content by structural typing.
 */
export const SharedRevisionPayload = CardContent.brand<'SharedRevisionPayload'>();
export type SharedRevisionPayload = z.infer<typeof SharedRevisionPayload>;

/**
 * Local-only draft state. Anything a human or agent wants to keep off the shared
 * canvas lives here: no wire envelope, revision, proposal or decision references
 * this type, and it must be promoted through `toSharedPayload` to cross the line.
 */
export const PrivateDraftPayload = z.strictObject({
  content: CardContent,
  privateNotes: z.string().max(4000),
  localContext: z.record(z.string(), z.string().max(4000)),
});
export type PrivateDraftPayload = z.infer<typeof PrivateDraftPayload>;

/**
 * Promote a draft by explicit allowlist rather than by deleting known-private
 * keys, so a field added to `PrivateDraftPayload` later stays private by default.
 */
export function toSharedPayload(draft: PrivateDraftPayload): SharedRevisionPayload {
  return SharedRevisionPayload.parse(draft.content);
}
