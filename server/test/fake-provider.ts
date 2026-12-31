// A stand-in AI provider over real HTTP. Used only by tests, never by the app.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Proposal } from '../../shared/types.ts';
import type { Provider } from '../src/config.ts';

export interface FakeRequest {
  path: string;
  authorization: string | undefined;
  body: string;
}
export type FakeReply = { status?: number; json?: unknown; raw?: string; hang?: boolean };

export interface FakeProvider {
  provider: Provider;
  requests: FakeRequest[];
  /** Decides each reply. Replace it inside a test. */
  reply: (request: FakeRequest, index: number) => FakeReply | Promise<FakeReply>;
  close(): Promise<void>;
}

export const EMPTY_PROPOSAL: Proposal = {
  kind: 'unclear',
  need: null,
  complex: null,
  place: null,
  condition: null,
  accessPointId: null,
  transportMode: null,
  accessStatus: null,
  timePhrase: null,
  uncertain: false,
  supportingPhrases: [],
};

export const chat = (content: unknown): FakeReply => ({
  json: { choices: [{ message: { content: typeof content === 'string' ? content : JSON.stringify(content) } }] },
});

export const proposal = (fields: Partial<Proposal>): FakeReply => chat({ ...EMPTY_PROPOSAL, ...fields });

export async function startFakeProvider(): Promise<FakeProvider> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', async () => {
      const request: FakeRequest = {
        path: req.url ?? '',
        authorization: req.headers.authorization,
        body: Buffer.concat(chunks).toString('utf8'),
      };
      fake.requests.push(request);
      const reply = await fake.reply(request, fake.requests.length - 1);
      if (reply.hang) return;
      res.writeHead(reply.status ?? 200, { 'Content-Type': 'application/json' });
      res.end(reply.raw ?? JSON.stringify(reply.json ?? {}));
    });
  });
  const fake: FakeProvider = {
    provider: { baseUrl: '', apiKey: 'fake-key', model: 'fake-model' },
    requests: [],
    reply: () => proposal({}),
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  fake.provider = { ...fake.provider, baseUrl: `http://127.0.0.1:${port}/v1` };
  return fake;
}

/** A silent PCM WAV of the given length. */
export function makeWav(seconds: number, sampleRate = 16_000): Buffer {
  const size = Math.round(seconds * sampleRate) * 2;
  const wav = Buffer.alloc(44 + size);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + size, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(size, 40);
  return wav;
}
