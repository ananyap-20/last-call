// Case versions and case status. All functions expect to run inside db.roomTx.
import type { CaseResponse, CaseStatus, Need } from '../../shared/types.ts';
import { type Db, now } from './db.ts';
import { AppError, badRequest, conflict, notFound } from './errors.ts';
import type { AccessPointRow, CaseRow, CaseVersionRow } from './rows.ts';
import { knownComplex } from './rules.ts';
import type { UpdateCaseInput } from './schemas.ts';

/** Far more than a real family needs. It keeps one-second polling fast. */
const MAX_VERSIONS = 200;

export function findCase(db: Db, roomId: string, id: string): CaseRow {
  const kase = db.get<CaseRow>('SELECT * FROM cases WHERE id = :id AND room_id = :room', {
    id,
    room: roomId,
  });
  if (!kase) throw notFound('This family');
  return kase;
}

export function findAccessPoint(db: Db, roomId: string, id: string): AccessPointRow {
  const point = db.get<AccessPointRow>(
    'SELECT * FROM access_points WHERE id = :id AND room_id = :room',
    { id, room: roomId },
  );
  if (!point) throw notFound('This entrance');
  return point;
}

export function checkBaseVersion(kase: CaseRow, baseVersion: number): void {
  if (kase.current_version !== baseVersion) {
    throw conflict(
      'version_conflict',
      'This family was updated by someone else. Check the latest details.',
    );
  }
}

/** For every field: undefined keeps the current value, null removes it. */
export interface CaseChanges {
  place?: string;
  condition?: string;
  need?: Need | null;
  complex?: string | null;
  accessPointId?: string | null;
}

function findKnownComplex(db: Db, roomId: string, name: string): string | null {
  const points = db.all<Pick<AccessPointRow, 'complex'>>(
    'SELECT complex FROM access_points WHERE room_id = :room ORDER BY rowid',
    { room: roomId },
  );
  return knownComplex(name, points);
}

/**
 * An entrance decides the complex. Moving to another known complex drops the old entrance.
 * An unknown name ("Shanti") may just be the same building written another way, so it never
 * drops a confirmed entrance: that would silently stop its warnings.
 */
function resolveLocation(
  db: Db,
  kase: CaseRow,
  changes: CaseChanges,
): { complex: string | null; accessPointId: string | null } {
  if (changes.accessPointId) {
    const point = findAccessPoint(db, kase.room_id, changes.accessPointId);
    return { complex: point.complex, accessPointId: point.id };
  }
  const entrance = changes.accessPointId === undefined ? kase.access_point_id : null;
  if (changes.complex === undefined) return { complex: kase.complex, accessPointId: entrance };
  if (changes.complex === null) return { complex: null, accessPointId: null };
  const known = findKnownComplex(db, kase.room_id, changes.complex);
  if (entrance && (known === null || known === kase.complex)) {
    return { complex: kase.complex, accessPointId: entrance };
  }
  return { complex: known ?? changes.complex, accessPointId: null };
}

interface VersionSource {
  sourceReportId: string | null;
  /** Missing means: nothing new was observed, so the earlier time stays. */
  observedAt?: string | null;
}

/** Adds the next version. Earlier versions are never changed. Returns the new number. */
export function addCaseVersion(
  db: Db,
  kase: CaseRow,
  changes: CaseChanges,
  source: VersionSource,
): number {
  if (kase.current_version >= MAX_VERSIONS) {
    throw new AppError(429, 'too_many_versions', 'This family has too many updates for a demo.');
  }
  const current = db.get<CaseVersionRow>(
    'SELECT * FROM case_versions WHERE case_id = :id AND room_id = :room AND version = :version',
    { id: kase.id, room: kase.room_id, version: kase.current_version },
  );
  const location = resolveLocation(db, kase, changes);
  const need = changes.need === undefined ? kase.need : changes.need;
  const version = kase.current_version + 1;
  db.run(
    `INSERT INTO case_versions (case_id, version, room_id, place, condition, need,
                                access_point_id, source_report_id, observed_at, confirmed_at)
     VALUES (:id, :version, :room, :place, :condition, :need, :ap, :source, :observed, :time)`,
    {
      id: kase.id,
      version,
      room: kase.room_id,
      place: changes.place ?? current?.place ?? null,
      condition: changes.condition ?? current?.condition ?? null,
      need,
      ap: location.accessPointId,
      source: source.sourceReportId,
      observed: source.observedAt === undefined ? (current?.observed_at ?? null) : source.observedAt,
      time: now(),
    },
  );
  db.run(
    `UPDATE cases SET need = :need, complex = :complex, access_point_id = :ap,
                      current_version = :version
     WHERE id = :id AND room_id = :room`,
    {
      need,
      complex: location.complex,
      ap: location.accessPointId,
      version,
      id: kase.id,
      room: kase.room_id,
    },
  );
  return version;
}

/** The furthest active team decides the status. With no active team, `idle` is used. */
export function refreshCaseStatus(
  db: Db,
  roomId: string,
  caseId: string,
  idle: 'reviewed' | 'outcome_reported',
): CaseStatus {
  const active = db.all<{ status: string }>(
    `SELECT status FROM assignments
     WHERE case_id = :id AND room_id = :room AND status IN ('assigned','accepted','on_site')`,
    { id: caseId, room: roomId },
  );
  const furthest = (['on_site', 'accepted', 'assigned'] as const).find((status) =>
    active.some((row) => row.status === status),
  );
  const status = furthest ?? idle;
  db.run('UPDATE cases SET status = :status WHERE id = :id AND room_id = :room', {
    status,
    id: caseId,
    room: roomId,
  });
  return status;
}

function closeCase(db: Db, kase: CaseRow): void {
  const where = { id: kase.id, room: kase.room_id };
  db.run("UPDATE cases SET status = 'closed' WHERE id = :id AND room_id = :room", where);
  db.run(
    `UPDATE assignments SET status = 'cancelled'
     WHERE case_id = :id AND room_id = :room AND status IN ('assigned','accepted','on_site')`,
    where,
  );
}

function changesBrief(kase: CaseRow, input: UpdateCaseInput): boolean {
  return (
    (input.need !== undefined && input.need !== kase.need) ||
    (input.complex !== undefined && input.complex !== kase.complex) ||
    (input.accessPointId !== undefined && input.accessPointId !== kase.access_point_id)
  );
}

/** A person typed this by hand, so tell them instead of quietly keeping the old building. */
function checkComplexFitsEntrance(db: Db, kase: CaseRow, input: UpdateCaseInput): void {
  if (!input.complex || input.accessPointId !== undefined || !kase.access_point_id) return;
  if (findKnownComplex(db, kase.room_id, input.complex) !== null) return;
  throw badRequest(
    'entrance_mismatch',
    'This building is not in the list. Choose an entrance, or remove the entrance as well.',
  );
}

/** Coordinator edits. A changed need or place on a reviewed case becomes a new version. */
export function updateCase(
  db: Db,
  roomId: string,
  id: string,
  input: UpdateCaseInput,
): CaseResponse {
  const kase = findCase(db, roomId, id);
  if (kase.status === 'closed') throw conflict('case_closed', 'This family is already closed.');
  if (input.baseVersion !== undefined) checkBaseVersion(kase, input.baseVersion);

  checkComplexFitsEntrance(db, kase, input);

  if (changesBrief(kase, input)) {
    if (kase.current_version > 0) {
      const { need, complex, accessPointId } = input;
      addCaseVersion(db, kase, { need, complex, accessPointId }, { sourceReportId: null });
    } else {
      const location = resolveLocation(db, kase, input);
      db.run(
        `UPDATE cases SET need = :need, complex = :complex, access_point_id = :ap
         WHERE id = :id AND room_id = :room`,
        {
          need: input.need === undefined ? kase.need : input.need,
          complex: location.complex,
          ap: location.accessPointId,
          id,
          room: roomId,
        },
      );
    }
  }
  db.run(
    `UPDATE cases SET unreachable = :unreachable, needs_more_help = :more
     WHERE id = :id AND room_id = :room`,
    {
      unreachable: Number(input.unreachable ?? kase.unreachable),
      more: Number(input.needsMoreHelp ?? kase.needs_more_help),
      id,
      room: roomId,
    },
  );
  if (input.status === 'closed') closeCase(db, kase);
  const { status, current_version: currentVersion } = findCase(db, roomId, id);
  return { id, status, currentVersion };
}
