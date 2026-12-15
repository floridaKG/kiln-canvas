import { CardContent, SharedRevisionPayload } from '@kiln/protocol';
import { z } from 'zod';
import { chatCompletion, type ChatOptions } from './chat.ts';
import { deterministicRipplePayload, type RippleDraftRequest, type RippleDrafter } from './ripple.ts';

/**
 * The reply a provider must give before a draft is used: the dependent card's own
 * content, in the same card shape. Anything else falls back to the deterministic
 * reconciliation, so a model can never widen a card's type or land an unparseable one.
 */
const RippleDraftReply = z.strictObject({ payload: CardContent });

const SYSTEM_PROMPT = [
  'You reconcile one dependent project card with a new upstream revision.',
  'Reply with JSON only, as {"payload": <the dependent card content>}.',
  'Keep the payload the same card type as the dependent card, keep every id, class',
  'name and checklist item the check bar or the tasks list relies on, and make the',
  'smallest edit that brings the dependent card in line with the upstream intent.',
  'Do not copy the upstream card: the payload is the dependent card, changed.',
].join(' ');

/**
 * Any OpenAI-compatible chat-completions endpoint, used for ripple drafts. The key is
 * handled exactly as in `chat.ts`: it travels only in the Authorization header and is
 * never logged, echoed or embedded in an error.
 *
 * The provider is a convenience, not a dependency: an unreachable endpoint, a
 * malformed reply or a reply that changes the card's type falls back to the
 * deterministic reconciliation, so a ripple click still lands a real draft.
 */
export class OpenAiCompatibleRippleDrafter implements RippleDrafter {
  private readonly options: ChatOptions;

  constructor(options: ChatOptions) {
    if (options.apiKey.trim().length === 0) {
      throw new Error('the provider ripple drafter needs an API key');
    }
    if (options.baseUrl.trim().length === 0) {
      throw new Error('the provider ripple drafter needs a base URL');
    }
    this.options = options;
  }

  async draft(request: RippleDraftRequest): Promise<SharedRevisionPayload> {
    let reply: unknown;
    try {
      reply = await chatCompletion(
        this.options,
        [
          { role: 'system', content: SYSTEM_PROMPT },
          {
            role: 'user',
            content: JSON.stringify({
              task: 'reconcile-dependent-card',
              dependent: { type: request.dependent.type, content: request.dependentHead.payload },
              upstream: {
                type: request.source.type,
                revisionId: request.sourceRevision.revisionId,
                content: request.sourceRevision.payload,
              },
            }),
          },
        ],
        0.2,
      );
    } catch {
      return deterministicRipplePayload(request);
    }
    const parsed = RippleDraftReply.safeParse(reply);
    // A malformed reply is not echoed anywhere: it is model output derived from a
    // prompt, so the fallback replaces it rather than reporting it.
    if (!parsed.success) return deterministicRipplePayload(request);
    if (parsed.data.payload.type !== request.dependent.type) {
      return deterministicRipplePayload(request);
    }
    return SharedRevisionPayload.parse(parsed.data.payload);
  }
}
