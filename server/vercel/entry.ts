// Runs the same app as one Vercel Function. The disk there is temporary: rooms are lost when
// Vercel replaces the instance. For lasting data use the normal server (docs/DEPLOY.md).
import { mkdirSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { AiWorker } from '../src/ai/worker.ts';
import { createApp } from '../src/app.ts';
import { audioDir } from '../src/audio.ts';
import { startSweeping } from '../src/cleanup.ts';
import { loadConfig } from '../src/config.ts';
import { Db } from '../src/db.ts';

const AI_WAIT_MS = 50_000;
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

/** Vercel pauses an instance between requests, so ask it to stay until the AI has answered. */
async function aiIsDone(): Promise<void> {
  const end = Date.now() + AI_WAIT_MS;
  do await sleep(300);
  while (
    Date.now() < end &&
    db.get("SELECT 1 FROM reports WHERE ai_status IN ('pending', 'processing') LIMIT 1")
  );
}

interface VercelContext {
  get?: () => { waitUntil?: (work: Promise<unknown>) => void } | undefined;
}
function keepAlive(work: Promise<unknown>): void {
  const holder = globalThis as unknown as Record<symbol, VercelContext | undefined>;
  holder[Symbol.for('@vercel/request-context')]?.get?.()?.waitUntil?.(work);
}

export default function handler(req: IncomingMessage, res: ServerResponse): void {
  const token = req.headers['x-vercel-oidc-token'];
  if (typeof token === 'string') for (const p of usesIdentity) if (p) p.apiKey = token;
  if (req.method === 'POST' && req.url?.startsWith('/api/reports')) {
    res.once('finish', () => keepAlive(aiIsDone()));
  }
  app(req, res);
}
