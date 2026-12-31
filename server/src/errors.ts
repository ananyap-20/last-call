import type { ErrorRequestHandler } from 'express';
import multer from 'multer';
import { ZodError } from 'zod';
import type { ApiError } from '../../shared/types.ts';
import { logError } from './log.ts';

export class AppError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
  }
}

export const badRequest = (code: string, message: string): AppError =>
  new AppError(400, code, message);
export const notFound = (what: string): AppError =>
  new AppError(404, 'not_found', `${what} was not found.`);
export const conflict = (code: string, message: string): AppError =>
  new AppError(409, code, message);

/** Names the fields only. Never repeats what the person typed. */
function describeZodError(error: ZodError): string {
  const parts = error.issues.map((issue) => {
    const field = issue.path.join('.') || 'body';
    return `${field}: ${issue.message}`;
  });
  return `Please check: ${[...new Set(parts)].join('; ')}`;
}

const BAD_UPLOAD = 'The upload is not valid. Send one WAV file in "audio".';
/** For uploads that stop half way or are not real multipart. */
export const badUpload = (): AppError => badRequest('invalid_upload', BAD_UPLOAD);

function toAppError(error: unknown): AppError | null {
  if (error instanceof AppError) return error;
  if (error instanceof ZodError) return badRequest('invalid_input', describeZodError(error));
  if (error instanceof multer.MulterError) {
    return error.code === 'LIMIT_FILE_SIZE'
      ? new AppError(413, 'file_too_large', 'The recording is larger than 2 MB.')
      : badUpload();
  }
  const status = (error as { status?: unknown } | null)?.status;
  if (status === 413) return new AppError(413, 'too_large', 'The request is too large.');
  if (typeof status === 'number' && status >= 400 && status < 500) {
    return badRequest('invalid_request', 'The request could not be read.');
  }
  return null;
}

export const errorHandler: ErrorRequestHandler = (error: unknown, req, res, next) => {
  if (res.headersSent) return next(error);
  const known = toAppError(error);
  if (!known) logError(`${req.method} ${req.path} failed`, error);
  const shown = known ?? new AppError(500, 'server_error', 'Something went wrong. Please try again.');
  const body: ApiError = { error: { code: shown.code, message: shown.message } };
  res.status(shown.status).json(body);
};
