// Voice to text: POST {SPEECH_BASE_URL}/audio/transcriptions
// Vercel AI Gateway has its own format: POST https://ai-gateway.vercel.sh/v4/ai/transcription-model
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import type { Provider } from '../config.ts';
import { type CallOptions, callProvider, ProviderError } from './provider.ts';

const replySchema = z.object({ text: z.string().trim() });

export interface Speech {
  transcribe(wav: Uint8Array<ArrayBuffer>, options: CallOptions): Promise<string>;
}

const isVercelGateway = ({ baseUrl }: Provider): boolean =>
  new URL(baseUrl).hostname === 'ai-gateway.vercel.sh';

type Send = (
  provider: Provider,
  wav: Uint8Array<ArrayBuffer>,
  options: CallOptions,
) => Promise<unknown>;

const sendForm: Send = (provider, wav, options) => {
  const form = new FormData();
  form.append('model', provider.model);
  form.append('file', new Blob([wav], { type: 'audio/wav' }), 'recording.wav');
  return callProvider(provider, '/audio/transcriptions', form, options);
};

const sendToGateway: Send = (provider, wav, options) =>
  callProvider(
    { ...provider, baseUrl: new URL(provider.baseUrl).origin },
    '/v4/ai/transcription-model',
    JSON.stringify({ audio: Buffer.from(wav).toString('base64'), mediaType: 'audio/wav' }),
    options,
    {
      'ai-gateway-protocol-version': '0.0.1',
      'ai-transcription-model-specification-version': '4',
      'ai-model-id': provider.model,
    },
  );

export function createSpeech(provider: Provider, minIntervalMs: number): Speech {
  let nextStart = 0;

  /** Keeps at least minIntervalMs between the start of two calls. */
  async function waitForTurn(signal: AbortSignal): Promise<void> {
    const start = Math.max(Date.now(), nextStart);
    nextStart = start + minIntervalMs;
    try {
      await sleep(start - Date.now(), undefined, { signal });
    } catch {
      throw new ProviderError('stopped', true);
    }
  }

  return {
    async transcribe(wav, options) {
      await waitForTurn(options.signal);
      const reply = replySchema.safeParse(
        await (isVercelGateway(provider) ? sendToGateway : sendForm)(provider, wav, options),
      );
      if (!reply.success) throw new ProviderError('bad_transcript', false);
      if (!reply.data.text) throw new ProviderError('no_speech', false);
      return reply.data.text;
    },
  };
}
