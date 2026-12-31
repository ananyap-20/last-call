import { Router } from 'express';
import type { CreateRoomResponse } from '../../../shared/types.ts';
import type { AppDeps } from '../app.ts';
import { issueToken } from '../auth.ts';
import { newId, now } from '../db.ts';
import { insertTeams, seedRoomData } from '../seed.ts';

const ROOM_HOURS = 48;
export const ROOM_LIFETIME_MS = ROOM_HOURS * 60 * 60 * 1000;

export function roomRoutes({ db }: AppDeps): Router {
  const router = Router();

  router.post('/rooms', (_req, res) => {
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

  return router;
}
