import { chatCompletion, type ChatOptions } from './chat.ts';
import {
  ProposedVariantReply,
  VariantBatchReply,
  VariantGenerationError,
  replyIssues,
  type ComposeRequest,
  type ProposedVariant,
  type VariantGenerator,
  type VariantRequest,
} from './seam.ts';

/** The shared transport options; see `chat.ts` for where the key travels. */
export type ProviderGeneratorOptions = ChatOptions;

const SYSTEM_PROMPT = [
  'You propose concrete variants of a single-file HTML/CSS/JS prototype so a check',
  'bar can measure them. Reply with JSON only.',
  'A variant request is answered with {"variants":[{"direction":{"label","rationale"},',
  '"source":{"html","css","js"}}]}; a fusion request with one such candidate object.',
  'Keep every source self-contained, keep the ids and class names the check bar',
  'relies on, and never add console.error calls.',
].join(' ');

/**
 * Any OpenAI-compatible chat-completions endpoint. The API key is read once at
 * construction and only ever travels in the Authorization header of the outbound
 * request: it is never logged, echoed, embedded in an error message or returned in a
 * response body, and neither are the request headers, the prompt or the base URL.
 */
export class OpenAiCompatibleVariantGenerator implements VariantGenerator {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly timeoutMs: number | undefined;
  private readonly fetchImpl: typeof fetch;

  constructor(options: ProviderGeneratorOptions) {
    if (options.apiKey.trim().length === 0) {
      throw new Error('the provider variant generator needs an API key');
    }
    if (options.baseUrl.trim().length === 0) {
      throw new Error('the provider variant generator needs a base URL');
    }
    this.apiKey = options.apiKey;
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.model = options.model;
    this.timeoutMs = options.timeoutMs;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async generate(request: VariantRequest): Promise<readonly ProposedVariant[]> {
    const reply = await this.complete([
      { role: 'system', content: SYSTEM_PROMPT },
      {
        role: 'user',
        content: JSON.stringify({
          task: 'propose-variants',
          count: request.count,
          direction: request.direction ?? null,
          card: { title: request.card.title, viewport: request.card.viewport },
          checks: request.suite.checks,
          source: request.baseRevision.source,
        }),
      },
    ]);
    const parsed = VariantBatchReply.safeParse(reply);
    if (!parsed.success) {
      throw new VariantGenerationError(
        'malformed-reply',
        `model reply was not a variant batch: ${replyIssues(parsed.error)}`,
      );
    }
    return parsed.data.variants.slice(0, request.count);
  }

  async compose(request: ComposeRequest): Promise<ProposedVariant> {
    const reply = await this.complete([
      { role: 'system', content: SYSTEM_PROMPT },
      {
        role: 'user',
        content: JSON.stringify({
          task: 'fuse-parts',
          card: { title: request.card.title, viewport: request.card.viewport },
          checks: request.suite.checks,
          parts: request.parts,
          source: request.sourceRevision.source,
          target: request.targetRevision.source,
        }),
      },
    ]);
    const parsed = ProposedVariantReply.safeParse(reply);
    if (!parsed.success) {
      throw new VariantGenerationError(
        'malformed-reply',
        `model reply was not a fused candidate: ${replyIssues(parsed.error)}`,
      );
    }
    return parsed.data;
  }

  private async complete(messages: readonly { role: string; content: string }[]): Promise<unknown> {
    return chatCompletion(
      {
        baseUrl: this.baseUrl,
        apiKey: this.apiKey,
        model: this.model,
        ...(this.timeoutMs === undefined ? {} : { timeoutMs: this.timeoutMs }),
        fetchImpl: this.fetchImpl,
      },
      messages,
      0.4,
    );
  }
}
