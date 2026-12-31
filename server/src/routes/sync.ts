import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import type { AppDeps } from '../app.ts';
import { authOf } from '../auth.ts';
import { buildSync } from '../sync.ts';

export function syncRoutes({ db, config }: AppDeps): Router {
  const router = Router();
  // A restart may change settings or the reply format, so old ETags stop matching.
  const boot = randomBytes(4).toString('hex');

  router.get('/sync', (req, res) => {
    const auth = authOf(res);
    const room = db.get<{ revision: number }>('SELECT revision FROM rooms WHERE id = :room', {
      room: auth.roomId,
    });
    const viewer = auth.teamId ?? auth.caseId ?? auth.role;
    const etag = `"${boot}-${auth.roomId}-${viewer}-${room?.revision ?? 0}"`;
    res.set({ ETag: etag, 'Cache-Control': 'private, no-cache', Vary: 'Authorization, Origin' });
    // Some proxies turn the tag into a weak one: W/"..."
    if (req.get('if-none-match')?.replace(/^W\//, '') === etag) {
      res.status(304).end();
      return;
    }
    res.json(buildSync(db, config, auth));
  });

  return router;
}
