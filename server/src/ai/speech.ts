// Voice to text: POST {SPEECH_BASE_URL}/audio/transcriptions
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import type { Provider } from '../config.ts';
import { type CallOptions, callProvider, ProviderError } from './provider.ts';

const replySchema = z.object({ text: z.string().trim() });

export interface Speech {
  transcribe(wav: Uint8Array<ArrayBuffer>, options: CallOptions): Promise<string>;
}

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
      const form = new FormData();
      form.append('model', provider.model);
      form.append('file', new Blob([wav], { type: 'audio/wav' }), 'recording.wav');
      const reply = replySchema.safeParse(
        await callProvider(provider, '/audio/transcriptions', form, options),
      );
      if (!reply.success) throw new ProviderError('bad_transcript', false);
      if (!reply.data.text) throw new ProviderError('no_speech', false);
      return reply.data.text;
    },
  };
}
