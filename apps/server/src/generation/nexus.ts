import { z } from 'zod';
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

export const DEFAULT_FIREWORKS_BASE_URL = 'https://api.fireworks.ai/inference/v1';
export const DEFAULT_FIREWORKS_MODEL = 'auto';
const DEFAULT_TIMEOUT_MS = 20_000;

export type NexusGeneratorOptions = {
  readonly apiKey: string;
  readonly baseUrl?: string;
  readonly model?: string;
  readonly timeoutMs?: number;
  /** Injected in tests so no request ever leaves the process. */
  readonly fetchImpl?: typeof fetch;
};

/**
 * The chat-completions envelope, read leniently: a provider is free to add fields,
 * but there must be at least one choice carrying string content.
 */
const ChatReply = z.object({
  choices: z
    .array(z.object({ message: z.object({ content: z.string().max(400_000) }) }))
    .min(1),
});

const SYSTEM_PROMPT = [
  'You propose concrete variants of a single-file HTML/CSS/JS prototype so a check',
  'bar can measure them. Reply with JSON only.',
  'A variant request is answered with {"variants":[{"direction":{"label","rationale"},',
  '"source":{"html","css","js"}}]}; a fusion request with one such candidate object.',
  'Keep every source self-contained, keep the ids and class names the check bar',
  'relies on, and never add console.error calls.',
].join(' ');

/**
 * Fireworks Nexus, model `auto`. The API key is read once at construction and only
 * ever travels in the Authorization header of the outbound request: it is never
 * logged, echoed, embedded in an error message or returned in a response body, and
 * neither are the request headers or the prompt.
 */
export class NexusVariantGenerator implements VariantGenerator {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: NexusGeneratorOptions) {
    if (options.apiKey.trim().length === 0) {
      throw new Error('the Nexus variant generator needs a FIREWORKS_API_KEY');
    }
    this.apiKey = options.apiKey;
    this.baseUrl = (options.baseUrl ?? DEFAULT_FIREWORKS_BASE_URL).replace(/\/+$/, '');
    this.model = options.model ?? DEFAULT_FIREWORKS_MODEL;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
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
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.apiKey}` },
        body: JSON.stringify({
          model: this.model,
          messages,
          temperature: 0.4,
          response_format: { type: 'json_object' },
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      // The error name only: a transport message can quote a URL, and nothing from
      // the request (headers, key, prompt) belongs in a client-visible reason.
      throw new VariantGenerationError(
        'upstream',
        `fireworks request failed: ${error instanceof Error ? error.name : 'unknown error'}`,
      );
    }
    if (!response.ok) {
      throw new VariantGenerationError('upstream', `fireworks responded HTTP ${response.status}`);
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new VariantGenerationError('upstream', 'fireworks response was not JSON');
    }
    return messageContent(payload);
  }
}

function messageContent(payload: unknown): unknown {
  const parsed = ChatReply.safeParse(payload);
  if (!parsed.success) {
    throw new VariantGenerationError(
      'malformed-reply',
      `fireworks reply carried no message content: ${replyIssues(parsed.error)}`,
    );
  }
  const content = parsed.data.choices[0]?.message.content ?? '';
  try {
    return JSON.parse(content);
  } catch {
    throw new VariantGenerationError('malformed-reply', 'model content was not JSON');
  }
}
