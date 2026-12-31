import { createHash, randomBytes } from 'node:crypto';
import type { Request, RequestHandler, Response } from 'express';
import type { Role } from '../../shared/types.ts';
import type { Db } from './db.ts';
import { AppError } from './errors.ts';

const TOKEN_BYTES = 32;

export interface Auth {
  roomId: string;
  role: Role;
  teamId: string | null;
  caseId: string | null;
  tokenHash: string;
}

const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');

/** Makes a token and stores only its hash. The caller must return the token now or never. */
export function issueToken(
  db: Db,
  roomId: string,
  role: Role,
  link: { teamId?: string; caseId?: string } = {},
): string {
  const token = randomBytes(TOKEN_BYTES).toString('base64url');
  db.run(
    `INSERT INTO access_tokens (token_hash, room_id, role, team_id, case_id)
     VALUES (:hash, :room, :role, :team, :case)`,
    {
      hash: hashToken(token),
      room: roomId,
      role,
      team: link.teamId ?? null,
      case: link.caseId ?? null,
    },
  );
  return token;
}

/** Reads room, role, team and case from the token. Nothing here comes from the request body. */
export function authenticate(db: Db, req: Request): Auth {
  const token = /^Bearer ([\w-]{20,200})$/.exec(req.get('authorization') ?? '')?.[1];
  const auth = token
    ? db.get<Auth>(
        `SELECT room_id AS roomId, role, team_id AS teamId, case_id AS caseId,
                token_hash AS tokenHash
         FROM access_tokens WHERE token_hash = :hash`,
        { hash: hashToken(token) },
      )
    : undefined;
  if (!auth) throw new AppError(401, 'bad_token', 'This link is not valid any more.');
  return auth;
}

export const requireAuth =
  (db: Db): RequestHandler =>
  (req, res, next) => {
    res.locals.auth = authenticate(db, req);
    next();
  };

export const authOf = (res: Response): Auth => res.locals.auth as Auth;

export const requireRole =
  (...roles: Role[]): RequestHandler =>
  (_req, res, next) => {
    if (!roles.includes(authOf(res).role)) {
      throw new AppError(403, 'wrong_role', 'This link cannot do that.');
    }
    next();
  };
