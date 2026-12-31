import { existsSync, mkdirSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { createApp } from './app.ts';
import { loadConfig, ROOT_DIR } from './config.ts';
import { Db } from './db.ts';
import { logInfo } from './log.ts';

const envFile = path.join(ROOT_DIR, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const config = loadConfig();
mkdirSync(path.join(config.dataDir, 'audio'), { recursive: true });
const db = new Db(path.join(config.dataDir, 'last-call.db'));

const server = createApp({ config, db }).listen(config.port, () => {
  const { port } = server.address() as AddressInfo;
  logInfo(`Last Call server on http://localhost:${port}`);
});
