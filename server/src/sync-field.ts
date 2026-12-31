// Sync for teams and residents. These two must never see other families or internal notes.
import type {
  BriefChange,
  ResidentSync,
  TeamAssignment,
  TeamSync,
  TeamWarning,
} from '../../shared/types.ts';
import { findCase } from './cases.ts';
import type { Db } from './db.ts';
import { notFound } from './errors.ts';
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

interface SyncHead {
  revision: number;
  notice: string;
}

type EntranceNames = ReadonlyMap<string, string>;

/** Compares what this team last saw with now, so several updates become one change. */
function briefChanges(
  seen: CaseVersionRow,
  current: CaseVersionRow,
  entrances: EntranceNames,
): BriefChange[] {
  const entrance = (v: CaseVersionRow) => entrances.get(v.access_point_id ?? '') ?? null;
  const all: BriefChange[] = [
    { field: 'place', from: seen.place, to: current.place },
    { field: 'condition', from: seen.condition, to: current.condition },
    { field: 'need', from: seen.need, to: current.need },
    { field: 'entrance', from: entrance(seen), to: entrance(current) },
  ];
  return all.filter((change) => change.from !== change.to);
}

export function teamSync(db: Db, roomId: string, teamId: string, head: SyncHead): TeamSync {
  const scope = { room: roomId, team: teamId };
  const team = db.get<TeamRow>('SELECT * FROM teams WHERE id = :team AND room_id = :room', scope);
  if (!team) throw notFound('This team');
  const points = db.all<AccessPointRow>(
    'SELECT * FROM access_points WHERE room_id = :room ORDER BY rowid',
    { room: roomId },
  );
  const warnings = db.all<WarningRow>(
    "SELECT * FROM warnings WHERE room_id = :room AND status <> 'cleared' ORDER BY rowid",
    { room: roomId },
  );
  const own = db.all<AssignmentRow>(
    `SELECT * FROM assignments
     WHERE room_id = :room AND team_id = :team AND status IN ('assigned','accepted','on_site')
     ORDER BY rowid`,
    scope,
  );
  const entrances: EntranceNames = new Map(points.map((point) => [point.id, point.name]));
  const seenVersions = caseDeliveries(db, roomId);
  const deliveries = Map.groupBy(warningDeliveries(db, roomId), (d) => d.assignment_id);

  const toWarnings = (assignmentId: string): TeamWarning[] =>
    (deliveries.get(assignmentId) ?? []).flatMap((delivery) => {
      const w = warnings.find((warning) => warning.id === delivery.warning_id);
      if (!w || w.status === 'cleared') return [];
      return {
        id: w.id,
        version: w.version,
        status: w.status,
        transportMode: w.transport_mode,
        text: warningText(entrances.get(w.access_point_id) ?? '', w),
        observedAt: w.observed_at,
        needsAck: delivery.acknowledged === 0,
      };
    });

  const toBrief = (kase: CaseRow, assignmentId: string): TeamAssignment['case'] => {
    const versions = db.all<CaseVersionRow>(
      'SELECT * FROM case_versions WHERE case_id = :id AND room_id = :room ORDER BY version',
      { id: kase.id, room: roomId },
    );
    const delivery = seenVersions.get(assignmentId);
    const lastSeenVersion = delivery?.last_seen ?? 0;
    const needsAck = delivery?.pending === 1;
    const current = versions.at(-1);
    const seen = versions.find((v) => v.version === lastSeenVersion);
    const changes = needsAck && seen && current ? briefChanges(seen, current, entrances) : [];
    return {
      id: kase.id,
      label: kase.label,
      need: kase.need,
      complex: kase.complex,
      entrance: entrances.get(kase.access_point_id ?? '') ?? null,
      version: kase.current_version,
      place: current?.place ?? null,
      condition: current?.condition ?? null,
      observedAt: current?.observed_at ?? null,
      confirmedAt: current?.confirmed_at ?? null,
      unreachable: kase.unreachable === 1,
      needsMoreHelp: kase.needs_more_help === 1,
      needsAck,
      lastSeenVersion,
      previousPlace: changes.find((change) => change.field === 'place')?.from ?? null,
      changes,
      entranceCheck: entranceCheck(kase, warnings, points),
    };
  };

  return {
    role: 'team',
    ...head,
    team: {
      id: team.id,
      name: team.name,
      capabilities: JSON.parse(team.capabilities) as string[],
    },
    accessPoints: points.map(({ id, complex, name }) => ({ id, complex, name })),
    assignments: own.map((row) => ({
      id: row.id,
      status: row.status as TeamAssignment['status'],
      case: toBrief(findCase(db, roomId, row.case_id), row.id),
      warnings: toWarnings(row.id),
    })),
  };
}

export function residentSync(
  db: Db,
  roomId: string,
  caseId: string,
  head: SyncHead,
): ResidentSync {
  const kase = findCase(db, roomId, caseId);
  const scope = { room: roomId, case: caseId };
  const current = db.get<CaseVersionRow>(
    `SELECT * FROM case_versions WHERE case_id = :case AND room_id = :room
     ORDER BY version DESC LIMIT 1`,
    scope,
  );
  const teams = db.all<{ name: string }>(
    `SELECT DISTINCT t.name FROM assignments a
     JOIN teams t ON t.id = a.team_id AND t.room_id = a.room_id
     WHERE a.case_id = :case AND a.room_id = :room 
       AND (a.status IN ('accepted','on_site','done') OR (
         -- Closing a case cancels its assignments. A team that had accepted still counts.
         a.status = 'cancelled' AND EXISTS (
           SELECT 1 FROM acks k WHERE k.assignment_id = a.id AND k.item_type = 'case')))
     ORDER BY t.name`,
    scope,
  );
  // Only what the family sent. Messages from teams and the coordinator are internal.
  const messages = db.all<ReportRow>(
    `SELECT * FROM reports
     WHERE case_id = :case AND room_id = :room AND source_role IN ('intake','resident')
     ORDER BY received_at, rowid`,
    scope,
  );
  return {
    role: 'resident',
    ...head,
    case: {
      label: kase.label,
      status: kase.status,
      received: true,
      reviewed: kase.current_version > 0,
      teamAccepted: teams.length > 0,
      teams: teams.map((team) => team.name),
      receivedAt: kase.created_at,
      confirmed: current
        ? {
            place: current.place,
            condition: current.condition,
            confirmedAt: current.confirmed_at,
          }
        : null,
    },
    messages: messages.map((message) => ({
      id: message.id,
      text: message.original_text,
      hasAudio: message.audio_path !== null,
      receivedAt: message.received_at,
      status: message.review_status === 'pending' ? 'received' : 'reviewed',
    })),
  };
}
