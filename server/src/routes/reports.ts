import { Router } from 'express';
import type { AppDeps } from '../app.ts';
import { authOf } from '../auth.ts';
import { replayReport, saveReport } from '../reports.ts';
import { createReportSchema } from '../schemas.ts';

export function reportRoutes({ db, config }: AppDeps): Router {
  const router = Router();

  router.post('/reports', (req, res) => {
    const auth = authOf(res);
    const input = createReportSchema.parse(req.body ?? {});
    const replay = replayReport(db, auth, input.eventId);
    if (replay) {
      res.status(200).json(replay);
      return;
    }
    res.status(201).json(saveReport(db, config, auth, input));
  });

  return router;
}
