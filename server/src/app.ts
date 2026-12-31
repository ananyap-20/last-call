import path from 'node:path';
import express, { type Express } from 'express';
import type { HealthResponse } from '../../shared/types.ts';
import { requireAuth } from './auth.ts';
import { type Config, ROOT_DIR } from './config.ts';
import type { Db } from './db.ts';
import { errorHandler, notFound } from './errors.ts';
import { logError } from './log.ts';
import { coordinatorRoutes } from './routes/coordinator.ts';
import { reportRoutes } from './routes/reports.ts';
import { roomRoutes } from './routes/rooms.ts';
import { syncRoutes } from './routes/sync.ts';
import { teamRoutes } from './routes/team.ts';
import { allowOrigins, limitWrites, safeHeaders } from './security.ts';
import { website } from './website.ts';

const JSON_LIMIT = '32kb';
const DEV_PAGE = path.join(ROOT_DIR, 'server', 'public', 'dev.html');
const DEV_PAGE_POLICY =
  "default-src 'none'; connect-src 'self'; media-src blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline'";

export interface AppDeps {
  config: Config;
  db: Db;
  /** Tells the AI worker that a report is waiting. */
  kickAi: () => void;
}

function databaseWorks(db: Db): boolean {
  try {
    return db.get<{ ok: number }>('SELECT COUNT(*) >= 0 AS ok FROM rooms')?.ok === 1;
  } catch (error) {
    logError('database check failed', error);
    return false;
  }
}

export function createApp(deps: AppDeps): Express {
  const { config, db } = deps;
  const app = express();
  app.disable('x-powered-by');
  app.set('etag', false);
  app.set('trust proxy', config.trustProxy);

  app.use(safeHeaders);
  app.use('/api', allowOrigins(config));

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

  app.use('/api', express.json({ limit: JSON_LIMIT }));
  app.use('/api', roomRoutes(deps));
  app.use(
    '/api',
    requireAuth(db),
    limitWrites(config),
    syncRoutes(deps),
    reportRoutes(deps),
    coordinatorRoutes(deps),
    teamRoutes(deps),
  );

  app.use('/api', () => {
    throw notFound('This API address');
  });
  app.get('/dev', (_req, res) => {
    res.set('Content-Security-Policy', DEV_PAGE_POLICY).sendFile(DEV_PAGE);
  });

  app.use(website(config));

  app.use(errorHandler);
  return app;
}
