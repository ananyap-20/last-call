import { mkdirSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { AiWorker } from './ai/worker.ts';
import { createApp } from './app.ts';
import { audioDir } from './audio.ts';
import { loadConfig, loadEnvFile } from './config.ts';
import { Db } from './db.ts';
import { logInfo } from './log.ts';

loadEnvFile();
const config = loadConfig();
mkdirSync(audioDir(config), { recursive: true });
const db = new Db(path.join(config.dataDir, 'last-call.db'));
const worker = new AiWorker(db, config);
worker.start();

const server = createApp({ config, db, kickAi: worker.kick }).listen(config.port, () => {
  const { port } = server.address() as AddressInfo;
  logInfo(`Last Call server on http://localhost:${port}`);
  logInfo(`AI text: ${config.llm ? 'on' : 'manual'}. Voice to text: ${config.speech ? 'on' : 'manual'}.`);
});
