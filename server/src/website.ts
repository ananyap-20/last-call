// Serves Person B's built website when it exists.
import { existsSync } from 'node:fs';
import path from 'node:path';
import express, { Router } from 'express';
import type { Config } from './config.ts';
import { notFound } from './errors.ts';

const YEAR = '1y';
const NO_CACHE = 'no-cache';

export function website(config: Config): Router {
  const router = Router();
  const index = path.join(config.clientDist, 'index.html');
  if (existsSync(index)) {
    // Vite puts a hash in these names, so browsers may keep them.
    const assets = path.join(config.clientDist, 'assets');
    router.use('/assets', express.static(assets, { immutable: true, maxAge: YEAR }));
    router.use(
      express.static(config.clientDist, { setHeaders: (res) => res.setHeader('Cache-Control', NO_CACHE) }),
    );
    router.get('/{*page}', (req, res, next) => {
      // A missing file must be a 404, not a web page.
      if (path.extname(req.path)) return next();
      res.sendFile(index, { headers: { 'Cache-Control': NO_CACHE }, cacheControl: false });
    });
  }
  router.use(() => {
    throw notFound('This page');
  });
  return router;
}
