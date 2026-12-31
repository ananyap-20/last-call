// Runs the same app as a Vercel Function. The disk there is temporary and not shared, so rooms
// are kept in Redis (shared-rooms.ts). The normal server (src/index.ts) does not need Redis.
import { mkdirSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { AiWorker } from '../src/ai/worker.ts';
import { createApp } from '../src/app.ts';
import { audioDir } from '../src/audio.ts';
import { startSweeping } from '../src/cleanup.ts';
import { loadConfig } from '../src/config.ts';
import { Db } from '../src/db.ts';
import { logError } from '../src/log.ts';
import { Redis } from './redis.ts';
import { SharedRooms } from './shared-rooms.ts';

/** Replaced on every request by the project's own short-lived identity token. */
const PROJECT_IDENTITY = 'vercel-oidc';

const config = loadConfig({
  DATA_DIR: '/tmp/last-call',
  TRUST_PROXY: '1',
  SPEECH_BASE_URL: 'https://ai-gateway.vercel.sh/v1',
  SPEECH_API_KEY: PROJECT_IDENTITY,
  SPEECH_MODEL: 'elevenlabs/scribe-v3',
  LLM_BASE_URL: 'https://ai-gateway.vercel.sh/v1',
  LLM_API_KEY: PROJECT_IDENTITY,
  LLM_MODEL: 'anthropic/claude-haiku-5.5',
  ...process.env,
});
const usesIdentity = [config.speech, config.llm].filter((p) => p?.apiKey === PROJECT_IDENTITY);
mkdirSync(audioDir(config), { recursive: true });
const db = new Db(path.join(config.dataDir, 'last-call.db'));
startSweeping(db, config);
const worker = new AiWorker(db, config);
worker.start();
const app = createApp({ config, db, kickAi: worker.kick });

/** Vercel pauses an instance between requests. This asks it to stay until the work is done. */
interface VercelContext {
  get?: () => { waitUntil?: (work: Promise<unknown>) => void } | undefined;
}
function keepAlive(work: Promise<unknown>): void {
  const holder = globalThis as unknown as Record<symbol, VercelContext | undefined>;
  holder[Symbol.for('@vercel/request-context')]?.get?.()?.waitUntil?.(work);
}

const url = process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL;
const key = process.env.KV_REST_API_TOKEN ?? process.env.UPSTASH_REDIS_REST_TOKEN;
const rooms = url && key ? new SharedRooms(db, config, new Redis(url, key), keepAlive) : null;
if (!rooms) logError('No Redis is connected: rooms will not survive on Vercel', null);

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const token = req.headers['x-vercel-oidc-token'];
  if (typeof token === 'string') for (const p of usesIdentity) if (p) p.apiKey = token;
  if (!rooms || req.url === '/api/health') {
    app(req, res);
    return;
  }
  try {
    await rooms.handle(req, res, app);
  } catch (error) {
    logError('shared rooms problem', error);
    if (res.headersSent) return;
    const body = { error: { code: 'try_again', message: 'The server is busy. Please try again.' } };
    res.writeHead(502, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
  }
}
