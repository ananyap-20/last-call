// One HTTP call to an AI provider. Provider replies are never logged: they repeat user text.
import type { Provider } from '../config.ts';

const TOO_MANY_REQUESTS = 429;
const REQUEST_TIMEOUT = 408;
const MAX_RETRY_AFTER_MS = 60_000;

export class ProviderError extends Error {
  /** Short code that is safe to log, for example "http_429" or "timeout". */
  readonly code: string;
  readonly retryable: boolean;
  readonly retryAfterMs: number;

  constructor(code: string, retryable: boolean, retryAfterMs = 0) {
    super(`AI provider problem: ${code}`);
    this.name = 'ProviderError';
    this.code = code;
    this.retryable = retryable;
    this.retryAfterMs = retryAfterMs;
  }
}

export interface CallOptions {
  timeoutMs: number;
  /** Stops the call when the server shuts down. */
  signal: AbortSignal;
  /** Called before every provider call. Throws when the room has no calls left. */
  spend: () => void;
}

function retryAfter(response: Response): number {
  const seconds = Number(response.headers.get('retry-after'));
  return Number.isFinite(seconds) && seconds > 0
    ? Math.min(seconds * 1000, MAX_RETRY_AFTER_MS)
    : 0;
}

export async function callProvider(
  provider: Provider,
  path: string,
  body: FormData | string,
  options: CallOptions,
  headers: Record<string, string> = {},
): Promise<unknown> {
  options.spend();
  const timeout = AbortSignal.timeout(options.timeoutMs);
  try {
    const response = await fetch(`${provider.baseUrl}${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${provider.apiKey}`,
        ...(typeof body === 'string' ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body,
      signal: AbortSignal.any([timeout, options.signal]),
    });
    if (!response.ok) {
      await response.body?.cancel();
      const { status } = response;
      const retryable = status >= 500 || status === TOO_MANY_REQUESTS || status === REQUEST_TIMEOUT;
      throw new ProviderError(`http_${status}`, retryable, retryAfter(response));
    }
    return await response.json();
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    if (options.signal.aborted) throw new ProviderError('stopped', true);
    if (timeout.aborted) throw new ProviderError('timeout', true);
    throw new ProviderError(error instanceof SyntaxError ? 'not_json' : 'network', true);
  }
}
