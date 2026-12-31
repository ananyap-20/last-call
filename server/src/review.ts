// A coordinator's decision on one report. The only way a report changes a case or a warning.
import type { z } from 'zod';
import type { ReviewResponse } from '../../shared/types.ts';
import {
  addCaseVersion,
  checkBaseVersion,
  findAccessPoint,
  findCase,
  refreshCaseStatus,
} from './cases.ts';
import { type Db, now } from './db.ts';
import { badRequest, conflict } from './errors.ts';
import { AI_MESSAGES, createCase, findReport } from './reports.ts';
import type { CaseRow, ReportRow } from './rows.ts';
import type { AccessReviewInput, CaseReviewInput, reviewSchema } from './schemas.ts';
import { raiseWarning } from './warnings.ts';

type ReviewResult = Pick<
  ReviewResponse,
  'caseId' | 'caseVersion' | 'warningId' | 'warningVersion'
>;

const NOTHING_CHANGED: ReviewResult = {
  caseId: null,
  caseVersion: null,
  warningId: null,
  warningVersion: null,
};

/** The family this review is about. Never guessed: linked already, chosen by hand, or new. */
function reviewedCase(db: Db, report: ReportRow, input: CaseReviewInput): CaseRow {
  if (report.case_id && input.caseId && input.caseId !== report.case_id) {
    throw badRequest('case_mismatch', 'This report already belongs to another family.');
  }
  const caseId = report.case_id ?? input.caseId;
  if (caseId) {
    const kase = findCase(db, report.room_id, caseId);
    if (input.baseVersion === undefined) {
      throw badRequest('base_version_required', 'Send baseVersion: the version on screen.');
    }
    checkBaseVersion(kase, input.baseVersion);
    if (kase.status === 'closed' && !input.reopen) {
      throw conflict('case_closed', 'This family is closed. Confirm that you want to reopen it.');
    }
    return kase;
  }
  if (input.kind !== 'new_request') {
    throw badRequest('case_required', 'Choose which family this update is about.');
  }
  return findCase(db, report.room_id, createCase(db, report.room_id, input.label, now()));
}

const observedAtOf = (report: ReportRow, edited: string | null | undefined): string | null =>
  edited === undefined ? report.observed_at : edited;

function confirmCase(db: Db, report: ReportRow, input: CaseReviewInput): ReviewResult {
  const kase = reviewedCase(db, report, input);
  // In a review, null means "not mentioned", so it must not wipe what is already known.
  const version = addCaseVersion(
    db,
    kase,
    {
      place: input.place ?? undefined,
      condition: input.condition ?? undefined,
      need: input.need ?? undefined,
      complex: input.complex ?? undefined,
      accessPointId: input.accessPointId ?? undefined,
    },
    { sourceReportId: report.id, observedAt: observedAtOf(report, input.observedAt) },
  );
  db.run('UPDATE cases SET label = :label WHERE id = :id AND room_id = :room', {
    label: input.label ?? kase.label,
    id: kase.id,
    room: kase.room_id,
  });
  db.run('UPDATE reports SET case_id = :case WHERE id = :id AND room_id = :room', {
    case: kase.id,
    id: report.id,
    room: report.room_id,
  });
  if (kase.status === 'new' || kase.status === 'closed') {
    refreshCaseStatus(db, kase.room_id, kase.id, 'reviewed');
  }
  return { ...NOTHING_CHANGED, caseId: kase.id, caseVersion: version };
}

function confirmAccess(db: Db, report: ReportRow, input: AccessReviewInput): ReviewResult {
  const point = findAccessPoint(db, report.room_id, input.accessPointId);
  // A "clear" report never clears a warning by itself. The coordinator does that separately.
  if (input.accessStatus === 'clear') return { ...NOTHING_CHANGED, caseId: report.case_id };
  const warning = raiseWarning(db, report.room_id, {
    accessPointId: point.id,
    transportMode: input.transportMode,
    description: input.description,
    observedAt: observedAtOf(report, input.observedAt),
    sourceReportId: report.id,
  });
  return {
    ...NOTHING_CHANGED,
    caseId: report.case_id,
    warningId: warning.id,
    warningVersion: warning.version,
  };
}

export function reviewReport(
  db: Db,
  roomId: string,
  reportId: string,
  input: z.infer<typeof reviewSchema>,
): ReviewResponse {
  const report = findReport(db, roomId, reportId);
  if (report.review_status !== 'pending') {
    throw conflict('already_reviewed', 'This report was already reviewed.');
  }
  const reviewStatus = input.decision === 'confirm' ? 'confirmed' : 'rejected';
  const result = ((): ReviewResult => {
    if (input.decision === 'reject') return { ...NOTHING_CHANGED, caseId: report.case_id };
    return input.kind === 'access_report'
      ? confirmAccess(db, report, input)
      : confirmCase(db, report, input);
  })();
  db.run('UPDATE reports SET review_status = :status WHERE id = :id AND room_id = :room', {
    status: reviewStatus,
    id: reportId,
    room: roomId,
  });
  // No need to spend an AI call on something a person has already decided.
  db.run(
    `UPDATE reports SET ai_status = 'skipped', ai_error = :message
     WHERE id = :id AND room_id = :room AND ai_status = 'pending'`,
    { id: reportId, room: roomId, message: AI_MESSAGES.reviewed },
  );
  return { reportId, reviewStatus, ...result };
}
