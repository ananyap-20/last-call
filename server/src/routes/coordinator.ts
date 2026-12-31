import { Router } from 'express';
import type { AccessPoint } from '../../../shared/types.ts';
import type { AppDeps } from '../app.ts';
import { assignTeam } from '../assignments.ts';
import { authOf, requireRole } from '../auth.ts';
import { findAccessPoint, updateCase } from '../cases.ts';
import type { Db } from '../db.ts';
import { AppError, conflict } from '../errors.ts';
import { reviewReport } from '../review.ts';
import {
  createAccessPointSchema,
  createAssignmentSchema,
  createWarningSchema,
  reviewSchema,
  updateCaseSchema,
  updateWarningSchema,
} from '../schemas.ts';
import { insertAccessPoint } from '../seed.ts';
import { raiseWarning, updateWarning } from '../warnings.ts';

const MAX_ACCESS_POINTS = 50;

function addAccessPoint(db: Db, roomId: string, point: Omit<AccessPoint, 'id'>): AccessPoint {
  const existing = db.all<{ complex: string; name: string }>(
    'SELECT complex, name FROM access_points WHERE room_id = :room',
    { room: roomId },
  );
  if (existing.length >= MAX_ACCESS_POINTS) {
    throw new AppError(429, 'too_many_entrances', 'This demo room has too many entrances.');
  }
  const key = (p: { complex: string; name: string }) => `${p.complex}\n${p.name}`.toLowerCase();
  if (existing.some((p) => key(p) === key(point))) {
    throw conflict('entrance_exists', 'This entrance already exists.');
  }
  return { id: insertAccessPoint(db, roomId, point), ...point };
}

export function coordinatorRoutes({ db }: AppDeps): Router {
  const router = Router();
  const only = requireRole('coordinator');

  router.post('/reports/:id/review', only, (req, res) => {
    const { roomId } = authOf(res);
    const input = reviewSchema.parse(req.body);
    res.json(db.roomTx(roomId, () => reviewReport(db, roomId, String(req.params.id), input)));
  });

  router.post('/access-points', only, (req, res) => {
    const { roomId } = authOf(res);
    const input = createAccessPointSchema.parse(req.body);
    res.status(201).json(db.roomTx(roomId, () => addAccessPoint(db, roomId, input)));
  });

  router.post('/assignments', only, (req, res) => {
    const { roomId } = authOf(res);
    const input = createAssignmentSchema.parse(req.body);
    res.status(201).json(db.roomTx(roomId, () => assignTeam(db, roomId, input)));
  });

  router.patch('/cases/:id', only, (req, res) => {
    const { roomId } = authOf(res);
    const input = updateCaseSchema.parse(req.body);
    res.json(db.roomTx(roomId, () => updateCase(db, roomId, String(req.params.id), input)));
  });

  router.post('/warnings', only, (req, res) => {
    const { roomId } = authOf(res);
    const input = createWarningSchema.parse(req.body);
    const warning = db.roomTx(roomId, () => {
      findAccessPoint(db, roomId, input.accessPointId);
      return raiseWarning(db, roomId, {
        ...input,
        observedAt: input.observedAt ?? null,
        sourceReportId: null,
      });
    });
    res.status(201).json(warning);
  });

  router.patch('/warnings/:id', only, (req, res) => {
    const { roomId } = authOf(res);
    const input = updateWarningSchema.parse(req.body);
    res.json(db.roomTx(roomId, () => updateWarning(db, roomId, String(req.params.id), input)));
  });

  return router;
}
