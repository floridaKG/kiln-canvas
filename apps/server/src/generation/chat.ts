import { z } from 'zod';
import { VariantGenerationError, replyIssues } from './seam.ts';

const DEFAULT_TIMEOUT_MS = 20_000;

/**
 * Everything the client needs to reach a provider. There are no defaults here: the
 * base URL, the key and the model are resolved in `provider.ts` (the one place a
 * default lives) or supplied by whoever constructs the server, so this module holds
 * no hostname and cannot lock a room into one vendor.
 */
export type ChatOptions = {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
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

/**
 * The one OpenAI-compatible transport every generator shares (variants, fusion and
 * ripple drafts), so there is a single place where the key is handled.
 *
 * The API key travels only in the Authorization header of the outbound request: it is
 * never logged, echoed, embedded in an error message or returned in a response body,
 * and neither are the request headers, the prompt or the base URL. `VariantGenerationError`
 * is the generation layer's error for every generator; the name is historical.
 */
export async function chatCompletion(
  options: ChatOptions,
  messages: readonly { role: string; content: string }[],
  temperature: number,
): Promise<unknown> {
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${options.apiKey}` },
      body: JSON.stringify({
        model: options.model,
        messages,
        temperature,
        response_format: { type: 'json_object' },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    // The error name only: a transport message can quote a URL, and nothing from the
    // request (headers, key, prompt, endpoint) belongs in a client-visible reason.
    throw new VariantGenerationError(
      'upstream',
      `provider request failed: ${error instanceof Error ? error.name : 'unknown error'}`,
    );
  }
  if (!response.ok) {
    throw new VariantGenerationError('upstream', `provider responded HTTP ${response.status}`);
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new VariantGenerationError('upstream', 'provider response was not JSON');
  }
  return messageContent(payload);
}

function messageContent(payload: unknown): unknown {
  const parsed = ChatReply.safeParse(payload);
  if (!parsed.success) {
    throw new VariantGenerationError(
      'malformed-reply',
      `provider reply carried no message content: ${replyIssues(parsed.error)}`,
    );
  }
  const content = parsed.data.choices[0]?.message.content ?? '';
  try {
    return JSON.parse(content);
  } catch {
    throw new VariantGenerationError('malformed-reply', 'model content was not JSON');
  }
}
