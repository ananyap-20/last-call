import type { AiStatus, CreateReportResponse, ReportForm } from '../../shared/types.ts';
import { type Auth, issueToken } from './auth.ts';
import type { Config } from './config.ts';
import { type Db, newId, now } from './db.ts';
import { AppError, badRequest, conflict, notFound } from './errors.ts';
import type { ReportRow } from './rows.ts';
import type { CreateReportInput } from './schemas.ts';

const MAX_REPORTS_PER_ROOM = 500;
/** Up to 2 MB each, so one room can never fill the disk. */
const MAX_RECORDINGS_PER_ROOM = 60;
const LINKS_PER_FAMILY = 5;
/** A phone clock may run a little fast. Anything later than this is not a real observation. */
const CLOCK_SKEW_MS = 2 * 60 * 1000;

export const AI_MESSAGES = {
  unavailable: 'AI unavailable, fill manually.',
  speechUnavailable: 'Voice to text unavailable. Play the recording and fill manually.',
  noSpeech: 'No speech was heard. Play the recording and fill manually.',
  failed: 'AI did not work this time. Fill manually or try again.',
  busy: 'AI is very busy right now. Fill manually or try again later.',
  reviewed: 'Reviewed before AI was needed.',
  limit: 'The AI limit for this room is used up. Fill manually.',
} as const;

/** Decides whether AI can help with this report at all. */
export function initialAiState(
  config: Config,
  report: { hasText: boolean; hasAudio: boolean },
): { status: AiStatus; message: string | null } {
  if (report.hasAudio && config.speech) return { status: 'pending', message: null };
  if (report.hasText && config.llm) return { status: 'pending', message: null };
  return {
    status: 'skipped',
    message: report.hasText ? AI_MESSAGES.unavailable : AI_MESSAGES.speechUnavailable,
  };
}

export function findReport(db: Db, roomId: string, id: string): ReportRow {
  const report = db.get<ReportRow>('SELECT * FROM reports WHERE id = :id AND room_id = :room', {
    id,
    room: roomId,
  });
  if (!report) throw notFound('This report');
  return report;
}

/** A clock that is wrong must not block a report, so an impossible time becomes "unknown". */
function reliableTime(observedAt: string | undefined, receivedAt: string): string | null {
  if (!observedAt) return null;
  return Date.parse(observedAt) > Date.parse(receivedAt) + CLOCK_SKEW_MS ? null : observedAt;
}

function readForm(db: Db, roomId: string, input: CreateReportInput): ReportForm | null {
  const known =
    input.accessPointId !== undefined &&
    db.get('SELECT 1 FROM access_points WHERE id = :id AND room_id = :room', {
      id: input.accessPointId,
      room: roomId,
    }) !== undefined;
  const form: ReportForm = {
    label: input.label ?? null,
    need: input.need ?? null,
    complex: input.complex ?? null,
    accessPointId: known ? (input.accessPointId ?? null) : null,
    place: input.place ?? null,
  };
  return Object.values(form).some((value) => value !== null) ? form : null;
}

export function createCase(db: Db, roomId: string, label: string | undefined, time: string): string {
  const id = newId('case');
  const count = db.get<{ n: number }>('SELECT COUNT(*) AS n FROM cases WHERE room_id = :room', {
    room: roomId,
  });
  db.run(
    'INSERT INTO cases (id, room_id, label, created_at) VALUES (:id, :room, :label, :time)',
    { id, room: roomId, label: label ?? `Request ${(count?.n ?? 0) + 1}`, time },
  );
  return id;
}

/** The household a report belongs to. Residents cannot choose: theirs comes from the token. */
function targetCase(db: Db, auth: Auth, input: CreateReportInput, time: string): string | null {
  if (auth.role === 'intake') return createCase(db, auth.roomId, input.label, time);
  if (auth.role === 'resident') return auth.caseId;
  if (auth.role === 'team' && input.assignmentId) {
    const own = db.get<{ case_id: string }>(
      `SELECT case_id FROM assignments
       WHERE id = :id AND room_id = :room AND team_id = :team
         AND status IN ('assigned','accepted','on_site')`,
      { id: input.assignmentId, room: auth.roomId, team: auth.teamId },
    );
    if (!own) throw notFound('This assignment');
    return own.case_id;
  }
  if (auth.role === 'coordinator' && input.caseId) {
    const kase = db.get<{ id: string }>(
      'SELECT id FROM cases WHERE id = :id AND room_id = :room',
      { id: input.caseId, room: auth.roomId },
    );
    if (!kase) throw notFound('This family');
    return kase.id;
  }
  return null;
}

function sameSender(report: ReportRow, auth: Auth): boolean {
  return (
    report.source_role === auth.role &&
    report.team_id === auth.teamId &&
    (auth.role !== 'resident' || report.case_id === auth.caseId)
  );
}

function reply(db: Db, auth: Auth, report: ReportRow): CreateReportResponse {
  const body: CreateReportResponse = {
    reportId: report.id,
    caseId: report.case_id,
    receivedAt: report.received_at,
  };
  if (auth.role !== 'intake' || !report.case_id) return body;
  const residentToken = issueToken(db, auth.roomId, 'resident', { caseId: report.case_id });
  dropOldLinks(db, auth.roomId, report.case_id);
  return { ...body, residentToken };
}

/** Every retry makes a new link. Only the newest few keep working, so they cannot pile up. */
function dropOldLinks(db: Db, roomId: string, caseId: string): void {
  db.run(
    `DELETE FROM access_tokens
     WHERE room_id = :room AND case_id = :case AND role = 'resident' AND rowid NOT IN (
       SELECT rowid FROM access_tokens
       WHERE room_id = :room AND case_id = :case AND role = 'resident'
       ORDER BY rowid DESC LIMIT :keep)`,
    { room: roomId, case: caseId, keep: LINKS_PER_FAMILY },
  );
}

/** Finds an earlier copy of the same message, so a retry never makes a second report. */
export function replayReport(db: Db, auth: Auth, eventId: string): CreateReportResponse | null {
  const earlier = db.get<ReportRow>(
    'SELECT * FROM reports WHERE room_id = :room AND event_id = :event',
    { room: auth.roomId, event: eventId },
  );
  if (!earlier) return null;
  if (!sameSender(earlier, auth)) {
    throw conflict('event_id_used', 'This eventId was already used by someone else.');
  }
  return db.roomTx(auth.roomId, () => reply(db, auth, earlier));
}

/** Saves the message first. AI and review come later and can never lose it. */
export function saveReport(
  db: Db,
  config: Config,
  auth: Auth,
  input: CreateReportInput,
  audioPath: string | null = null,
): CreateReportResponse {
  if (!input.text && !audioPath) throw badRequest('empty_report', 'Send a text or a recording.');
  const receivedAt = now();
  const ai = initialAiState(config, { hasText: Boolean(input.text), hasAudio: Boolean(audioPath) });
  return db.roomTx(auth.roomId, () => {
    const used = db.get<{ reports: number; recordings: number }>(
      `SELECT COUNT(*) AS reports, COUNT(audio_path) AS recordings
       FROM reports WHERE room_id = :room`,
      { room: auth.roomId },
    );
    const full =
      (used?.reports ?? 0) >= MAX_REPORTS_PER_ROOM ||
      (audioPath !== null && (used?.recordings ?? 0) >= MAX_RECORDINGS_PER_ROOM);
    if (full) {
      throw new AppError(429, 'room_full', 'This demo room is full. Reset it or make a new one.');
    }
    const id = newId('rep');
    const form = readForm(db, auth.roomId, input);
    db.run(
      `INSERT INTO reports (id, room_id, event_id, case_id, team_id, source_role, original_text,
                            audio_path, form, observed_at, client_sent_at, received_at,
                            ai_status, ai_error)
       VALUES (:id, :room, :event, :case, :team, :role, :text, :audio, :form, :observed, :sent,
               :received, :aiStatus, :aiMessage)`,
      {
        id,
        room: auth.roomId,
        event: input.eventId,
        case: targetCase(db, auth, input, receivedAt),
        team: auth.teamId,
        role: auth.role,
        text: input.text ?? null,
        audio: audioPath,
        form: form ? JSON.stringify(form) : null,
        observed: reliableTime(input.observedAt, receivedAt),
        sent: input.clientSentAt ?? null,
        received: receivedAt,
        aiStatus: ai.status,
        aiMessage: ai.message,
      },
    );
    return reply(db, auth, findReport(db, auth.roomId, id));
  });
}
