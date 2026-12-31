import { type Response, Router } from 'express';
import type { OkResponse } from '../../../shared/types.ts';
import type { AppDeps } from '../app.ts';
import { acknowledge, updateAssignment } from '../assignments.ts';
import { authOf, requireRole } from '../auth.ts';
import { AppError } from '../errors.ts';
import { createAckSchema, updateAssignmentSchema } from '../schemas.ts';

/** Room and team always come from the token. */
function ownTeam(res: Response): { roomId: string; teamId: string } {
  const { roomId, teamId } = authOf(res);
  if (!teamId) throw new AppError(403, 'wrong_role', 'This link cannot do that.');
  return { roomId, teamId };
}

export function teamRoutes({ db }: AppDeps): Router {
  const router = Router();
  const only = requireRole('team');

  router.patch('/assignments/:id', only, (req, res) => {
    const { roomId, teamId } = ownTeam(res);
    const input = updateAssignmentSchema.parse(req.body);
    const id = String(req.params.id);
    res.json(db.roomTx(roomId, () => updateAssignment(db, roomId, teamId, id, input)));
  });

  router.post('/acks', only, (req, res) => {
    const { roomId, teamId } = ownTeam(res);
    const input = createAckSchema.parse(req.body);
    db.roomTx(roomId, () => acknowledge(db, roomId, teamId, input));
    const body: OkResponse = { ok: true };
    res.json(body);
  });

  return router;
}
