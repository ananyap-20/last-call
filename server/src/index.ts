import { mkdirSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { AiWorker } from './ai/worker.ts';
import { createApp } from './app.ts';
import { audioDir } from './audio.ts';
import { startSweeping } from './cleanup.ts';
import { loadConfig, loadEnvFile } from './config.ts';
import { Db } from './db.ts';
import { logError, logInfo } from './log.ts';

const SHUTDOWN_LIMIT_MS = 8000;

loadEnvFile();
const config = loadConfig();
mkdirSync(audioDir(config), { recursive: true });
const db = new Db(path.join(config.dataDir, 'last-call.db'));
const stopSweeping = startSweeping(db, config);
const worker = new AiWorker(db, config);
worker.start();

const server = createApp({ config, db, kickAi: worker.kick }).listen(config.port, (error) => {
  if (error) {
    logError(`Could not start on port ${config.port}`, error);
    process.exit(1);
  }
  const { port } = server.address() as AddressInfo;
  logInfo(`Last Call server on http://localhost:${port}`);
  logInfo(`AI text: ${config.llm ? 'on' : 'manual'}. Voice to text: ${config.speech ? 'on' : 'manual'}.`);
});

let stopping = false;
/** Finishes open requests, puts unfinished AI work back in the queue, then closes. */
async function shutDown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  logInfo(`${signal}: stopping`);
  setTimeout(() => {
    logError('Stopping took too long, leaving now');
    process.exit(1);
  }, SHUTDOWN_LIMIT_MS).unref();
  stopSweeping();
  await Promise.all([worker.stop(), new Promise((resolve) => server.close(resolve))]);
  db.close();
  logInfo('Stopped cleanly');
  process.exit(0);
}
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    shutDown(signal).catch((error: unknown) => {
      logError('Stopping failed', error);
      process.exit(1);
    });
  });
}
