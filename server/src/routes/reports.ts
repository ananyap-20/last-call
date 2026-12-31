import { type RequestHandler, Router } from 'express';
import { MulterError } from 'multer';
import type { OkResponse } from '../../../shared/types.ts';
import type { AppDeps } from '../app.ts';
import { audioDir, audioUpload, checkWav, deleteAudio, saveAudio } from '../audio.ts';
import { authOf, requireAuth, requireRole } from '../auth.ts';
import type { Config } from '../config.ts';
import type { Db } from '../db.ts';
import { badUpload, conflict, notFound } from '../errors.ts';
import { findReport, initialAiState, replayReport, saveReport } from '../reports.ts';
import { createReportSchema } from '../schemas.ts';

const uploadIfMultipart: RequestHandler = (req, res, next) => {
  if (!req.is('multipart/form-data')) return next();
  // The file stays in memory here, so anything that goes wrong is a problem with the upload.
  audioUpload(req, res, (error: unknown) => {
    if (!error) return next();
    next(error instanceof MulterError ? error : badUpload());
  });
};

function retryAi(db: Db, config: Config, roomId: string, id: string): void {
  const report = findReport(db, roomId, id);
  if (report.review_status !== 'pending') {
    throw conflict('already_reviewed', 'This report was already reviewed.');
  }
  if (report.ai_status === 'pending' || report.ai_status === 'processing') {
    throw conflict('ai_busy', 'AI is already reading this report.');
  }
  const state = initialAiState(config, {
    hasText: Boolean(report.original_text ?? report.transcript),
    hasAudio: Boolean(report.audio_path && !report.transcript),
  });
  if (state.message) throw conflict('ai_unavailable', state.message);
  db.run(
    `UPDATE reports SET ai_status = 'pending', ai_attempts = 0, ai_next_at = NULL, ai_error = NULL
     WHERE id = :id AND room_id = :room`,
    { id, room: roomId },
  );
}

export function reportRoutes({ db, config, kickAi }: AppDeps): Router {
  const router = Router();

  // The token is checked again after the upload, because the room may be reset meanwhile.
  router.post('/reports', uploadIfMultipart, requireAuth(db), (req, res) => {
    const auth = authOf(res);
    const input = createReportSchema.parse(req.body ?? {});
    const replay = replayReport(db, auth, input.eventId);
    if (replay) {
      res.status(200).json(replay);
      return;
    }
    if (req.file) checkWav(req.file.buffer);
    const audioPath = req.file ? saveAudio(config, req.file.buffer) : null;
    try {
      res.status(201).json(saveReport(db, config, auth, input, audioPath));
    } catch (error) {
      if (audioPath) deleteAudio(config, [audioPath]);
      throw error;
    }
    kickAi();
  });

  router.get('/reports/:id/audio', requireRole('coordinator'), (req, res, next) => {
    const report = findReport(db, authOf(res).roomId, String(req.params.id));
    if (!report.audio_path) throw notFound('This recording');
    res.set({ 'Cache-Control': 'private, no-store', 'Content-Type': 'audio/wav' });
    res.sendFile(report.audio_path, { root: audioDir(config), cacheControl: false }, (error) => {
      if (error && !res.headersSent) next(notFound('This recording'));
    });
  });

  router.post('/reports/:id/retry-ai', requireRole('coordinator'), (req, res) => {
    const { roomId } = authOf(res);
    db.roomTx(roomId, () => retryAi(db, config, roomId, String(req.params.id)));
    kickAi();
    const body: OkResponse = { ok: true };
    res.json(body);
  });

  return router;
}
