// What each role may see. Every query filters by room_id.
import type {
  CoordinatorCase,
  CoordinatorReport,
  CoordinatorSync,
  IntakeSync,
  Proposal,
  ReportForm,
  SyncResponse,
} from '../../shared/types.ts';
import type { Auth } from './auth.ts';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import { AppError } from './errors.ts';
import { reviewFlags } from './flags.ts';
import type {
  AccessPointRow,
  AssignmentRow,
  CaseRow,
  CaseVersionRow,
  ReportRow,
  TeamRow,
  WarningRow,
} from './rows.ts';
import { caseDeliveries, entranceCheck, warningDeliveries, warningText } from './rules.ts';
import { residentSync, teamSync } from './sync-field.ts';

export const NOTICE = 'Demo. Do not enter real personal details. In a real emergency, call 112.';

const parse = <T>(json: string | null): T | null => (json ? (JSON.parse(json) as T) : null);

function roomRows(db: Db, roomId: string) {
  const all = <T>(sql: string): T[] => db.all<T>(sql, { room: roomId });
  return {
    accessPoints: all<AccessPointRow>(
      'SELECT * FROM access_points WHERE room_id = :room ORDER BY rowid',
    ),
    teams: all<TeamRow>('SELECT * FROM teams WHERE room_id = :room ORDER BY rowid'),
    cases: all<CaseRow>('SELECT * FROM cases WHERE room_id = :room ORDER BY rowid'),
    versions: Map.groupBy(
      all<CaseVersionRow>('SELECT * FROM case_versions WHERE room_id = :room ORDER BY version'),
      (version) => version.case_id,
    ),
    assignments: all<AssignmentRow>(
      'SELECT * FROM assignments WHERE room_id = :room ORDER BY rowid',
    ),
    warnings: all<WarningRow>('SELECT * FROM warnings WHERE room_id = :room ORDER BY rowid'),
  };
}
type RoomRows = ReturnType<typeof roomRows>;

function findRelatedWarning(
  proposal: Proposal | null,
  warnings: readonly WarningRow[],
): WarningRow | undefined {
  if (!proposal?.accessPointId) return undefined;
  const atEntrance = warnings.filter(
    (w) => w.status !== 'cleared' && w.access_point_id === proposal.accessPointId,
  );
  const sameMode = atEntrance.find((w) => w.transport_mode === proposal.transportMode);
  return sameMode ?? (proposal.accessStatus === 'clear' ? atEntrance[0] : undefined);
}

function toCoordinatorReport(report: ReportRow, rows: RoomRows): CoordinatorReport {
  const proposal = parse<Proposal>(report.proposal);
  const form = parse<ReportForm>(report.form);
  const related = findRelatedWarning(proposal, rows.warnings);
  const versions = rows.versions.get(report.case_id ?? '') ?? [];
  return {
    id: report.id,
    caseId: report.case_id,
    teamId: report.team_id,
    sourceRole: report.source_role,
    text: report.original_text,
    hasAudio: report.audio_path !== null,
    transcript: report.transcript,
    form,
    observedAt: report.observed_at,
    clientSentAt: report.client_sent_at,
    receivedAt: report.received_at,
    aiStatus: report.ai_status,
    aiMessage: report.ai_error,
    proposal,
    reviewStatus: report.review_status,
    flags: reviewFlags(report, proposal, form, versions, related),
    relatedWarningId: related?.id ?? null,
  };
}

function toCoordinatorCase(kase: CaseRow, rows: RoomRows): CoordinatorCase {
  return {
    id: kase.id,
    label: kase.label,
    need: kase.need,
    complex: kase.complex,
    accessPointId: kase.access_point_id,
    status: kase.status,
    unreachable: kase.unreachable === 1,
    needsMoreHelp: kase.needs_more_help === 1,
    currentVersion: kase.current_version,
    createdAt: kase.created_at,
    versions: (rows.versions.get(kase.id) ?? []).map((v) => ({
      version: v.version,
      place: v.place,
      condition: v.condition,
      need: v.need,
      accessPointId: v.access_point_id,
      sourceReportId: v.source_report_id,
      observedAt: v.observed_at,
      confirmedAt: v.confirmed_at,
    })),
    entranceCheck: entranceCheck(kase, rows.warnings, rows.accessPoints),
  };
}

function coordinatorSync(
  db: Db,
  config: Config,
  roomId: string,
  room: { revision: number; ai_calls: number },
): CoordinatorSync {
  const rows = roomRows(db, roomId);
  const reports = db.all<ReportRow>(
    'SELECT * FROM reports WHERE room_id = :room ORDER BY received_at DESC, rowid DESC',
    { room: roomId },
  );
  const seen = caseDeliveries(db, roomId);
  const recipients = Map.groupBy(warningDeliveries(db, roomId), (d) => d.warning_id);
  const entranceName = new Map(rows.accessPoints.map((point) => [point.id, point.name]));
  return {
    role: 'coordinator',
    revision: room.revision,
    notice: NOTICE,
    ai: {
      speech: config.speech !== null,
      llm: config.llm !== null,
      callsUsed: room.ai_calls,
      callsLimit: config.aiCallsPerRoom,
    },
    reports: reports.map((report) => toCoordinatorReport(report, rows)),
    cases: rows.cases.map((kase) => toCoordinatorCase(kase, rows)),
    teams: rows.teams.map(({ id, name, capabilities }) => ({
      id,
      name,
      capabilities: parse<string[]>(capabilities) ?? [],
    })),
    accessPoints: rows.accessPoints.map(({ id, complex, name, aliases }) => ({
      id,
      complex,
      name,
      aliases: parse<string[]>(aliases) ?? [],
    })),
    assignments: rows.assignments.map((a) => ({
      id: a.id,
      caseId: a.case_id,
      teamId: a.team_id,
      status: a.status,
      outcome: a.outcome,
      createdAt: a.created_at,
      caseVersionSeen: seen.get(a.id)?.last_seen ?? 0,
      caseAckPending: seen.get(a.id)?.pending === 1,
    })),
    warnings: rows.warnings.map((w) => ({
      id: w.id,
      accessPointId: w.access_point_id,
      transportMode: w.transport_mode,
      description: w.description,
      text: warningText(entranceName.get(w.access_point_id) ?? '', w),
      status: w.status,
      version: w.version,
      sourceReportId: w.source_report_id,
      observedAt: w.observed_at,
      updatedAt: w.updated_at,
      recipients: (recipients.get(w.id) ?? []).map((d) => ({
        assignmentId: d.assignment_id,
        teamId: d.team_id,
        caseId: d.case_id,
        acknowledged: d.acknowledged === 1,
      })),
    })),
  };
}

function intakeSync(db: Db, roomId: string, revision: number): IntakeSync {
  const points = db.all<AccessPointRow>(
    'SELECT * FROM access_points WHERE room_id = :room ORDER BY rowid',
    { room: roomId },
  );
  const byComplex = Map.groupBy(points, (point) => point.complex);
  return {
    role: 'intake',
    revision,
    notice: NOTICE,
    complexes: [...byComplex].map(([name, entrances]) => ({
      name,
      entrances: entrances.map((point) => ({ id: point.id, name: point.name })),
    })),
  };
}

export function buildSync(db: Db, config: Config, auth: Auth): SyncResponse {
  const room = db.get<{ revision: number; ai_calls: number }>(
    'SELECT revision, ai_calls FROM rooms WHERE id = :room',
    { room: auth.roomId },
  );
  if (!room) throw new AppError(401, 'bad_token', 'This link is not valid any more.');
  const head = { revision: room.revision, notice: NOTICE };
  if (auth.role === 'team' && auth.teamId) return teamSync(db, auth.roomId, auth.teamId, head);
  if (auth.role === 'resident' && auth.caseId) {
    return residentSync(db, auth.roomId, auth.caseId, head);
  }
  switch (auth.role) {
    case 'intake':
      return intakeSync(db, auth.roomId, room.revision);
    case 'coordinator':
      return coordinatorSync(db, config, auth.roomId, room);
    default:
      throw new AppError(401, 'bad_token', 'This link is not valid any more.');
  }
}
