// Allowed origins, safe headers and request limits.
import type { Request, RequestHandler } from 'express';
import { type Options, rateLimit } from 'express-rate-limit';
import { authOf } from './auth.ts';
import type { Config } from './config.ts';
import { AppError } from './errors.ts';

const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

export const safeHeaders: RequestHandler = (_req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
  next();
};

function isSameOrigin(origin: string, req: Request): boolean {
  return URL.canParse(origin) && new URL(origin).host === req.get('host');
}

/** Only the listed origins and our own pages may use the API from a browser. */
export function allowOrigins(config: Config): RequestHandler {
  return (req, res, next) => {
    res.vary('Origin');
    const origin = req.get('origin');
    if (!origin || isSameOrigin(origin, req)) return next();
    if (!config.allowedOrigins.includes(origin)) {
      throw new AppError(403, 'origin_not_allowed', 'This website may not use the API.');
    }
    res.set({
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Expose-Headers': 'ETag, Retry-After',
    });
    if (req.method !== 'OPTIONS') return next();
    res.set({
      'Access-Control-Allow-Methods': 'GET, POST, PATCH',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type, If-None-Match',
      'Access-Control-Max-Age': '600',
    });
    res.status(204).end();
  };
}

const LIMIT_OPTIONS: Partial<Options> = {
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: (_req, _res, next) => {
    next(new AppError(429, 'too_many_requests', 'Too many requests. Please wait and try again.'));
  },
};

export const limitRooms = (config: Config): RequestHandler =>
  rateLimit({ ...LIMIT_OPTIONS, windowMs: HOUR_MS, limit: config.roomsPerHourPerIp });

/** Counts writes per person, not per token: a retry can give the same family a new token.
 * Reading (the one-second sync) is not limited. */
export const limitWrites = (config: Config): RequestHandler =>
  rateLimit({
    ...LIMIT_OPTIONS,
    windowMs: MINUTE_MS,
    limit: config.writesPerMinutePerToken,
    skip: (req) => req.method === 'GET',
    keyGenerator: (_req, res) => {
      const { roomId, role, teamId, caseId } = authOf(res);
      return [roomId, role, teamId ?? caseId].join(':');
    },
  });
