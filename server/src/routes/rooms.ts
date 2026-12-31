import { type Request, type Response, Router } from 'express';
import type { CreateRoomResponse, OkResponse } from '../../../shared/types.ts';
import type { AppDeps } from '../app.ts';
import { checkDiskSpace } from '../audio.ts';
import { authOf, issueToken, requireAuth, requireRole } from '../auth.ts';
import { resetRoom, ROOM_LIFETIME_MS } from '../cleanup.ts';
import { newId, now } from '../db.ts';
import { limitRooms, limitWrites } from '../security.ts';
import { insertTeams, seedRoomData } from '../seed.ts';

export function roomRoutes({ db, config }: AppDeps): Router {
  const router = Router();

  router.post('/rooms', limitRooms(config), (_req, res) => {
    checkDiskSpace(config);
    const createdAt = now();
    const roomId = newId('room');
    const body = db.tx((): CreateRoomResponse => {
      db.run('INSERT INTO rooms (id, created_at) VALUES (:id, :createdAt)', {
        id: roomId,
        createdAt,
      });
      const teams = insertTeams(db, roomId);
      seedRoomData(db, roomId);
      return {
        roomId,
        expiresAt: new Date(Date.parse(createdAt) + ROOM_LIFETIME_MS).toISOString(),
        tokens: {
          intake: issueToken(db, roomId, 'intake'),
          coordinator: issueToken(db, roomId, 'coordinator'),
          teams: teams.map(({ teamId, name }) => ({
            teamId,
            name,
            token: issueToken(db, roomId, 'team', { teamId }),
          })),
        },
      };
    });
    res.status(201).json(body);
  });

  const resetGuards = [requireAuth(db), limitWrites(config), requireRole('coordinator')];
  router.post('/rooms/reset', resetGuards, (_req: Request, res: Response) => {
    resetRoom(db, config, authOf(res).roomId);
    const body: OkResponse = { ok: true };
    res.json(body);
  });

  return router;
}
