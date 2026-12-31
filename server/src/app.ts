import express, { type Express } from 'express';
import type { HealthResponse } from '../../shared/types.ts';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import { errorHandler, notFound } from './errors.ts';
import { logError } from './log.ts';

export interface AppDeps {
  config: Config;
  db: Db;
}

function databaseWorks(db: Db): boolean {
  try {
    return db.get<{ ok: number }>('SELECT COUNT(*) >= 0 AS ok FROM rooms')?.ok === 1;
  } catch (error) {
    logError('database check failed', error);
    return false;
  }
}

export function createApp({ config, db }: AppDeps): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('etag', false);
  app.set('trust proxy', config.trustProxy);

  app.get('/api/health', (_req, res) => {
    const database = databaseWorks(db);
    const body: HealthResponse = {
      ok: database,
      database,
      speech: config.speech !== null,
      llm: config.llm !== null,
    };
    res.status(database ? 200 : 503).json(body);
  });

  app.use('/api', () => {
    throw notFound('This API address');
  });
  app.use(errorHandler);
  return app;
}
