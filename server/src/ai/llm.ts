// Text to fields: POST {LLM_BASE_URL}/chat/completions
import { z } from 'zod';
import type { Provider } from '../config.ts';
import { type CallOptions, callProvider, ProviderError } from './provider.ts';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

const replySchema = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string().nullish() }) })).min(1),
});

export interface Llm {
  /** Returns the raw reply text. It may not be valid JSON, so the caller must check it. */
  complete(messages: ChatMessage[], options: CallOptions): Promise<string>;
}

export function createLlm(provider: Provider, schemaName: string, schema: object): Llm {
  // Not every provider supports structured output. If it refuses, use the JSON instructions
  // that are already in the prompt, and remember that once it has worked.
  let structured = true;

  const send = (messages: ChatMessage[], withSchema: boolean, options: CallOptions) =>
    callProvider(
      provider,
      '/chat/completions',
      JSON.stringify({
        model: provider.model,
        messages,
        ...(withSchema && {
          response_format: {
            type: 'json_schema',
            json_schema: { name: schemaName, strict: true, schema },
          },
        }),
      }),
      options,
    );

  async function sendBest(messages: ChatMessage[], options: CallOptions): Promise<unknown> {
    if (!structured) return send(messages, false, options);
    try {
      return await send(messages, true, options);
    } catch (error) {
      const refused =
        error instanceof ProviderError && ['http_400', 'http_422'].includes(error.code);
      if (!refused) throw error;
      const reply = await send(messages, false, options);
      structured = false;
      return reply;
    }
  }

  return {
    async complete(messages, options) {
      const reply = replySchema.safeParse(await sendBest(messages, options));
      return (reply.success && reply.data.choices[0]?.message.content) || '';
    },
  };
}
