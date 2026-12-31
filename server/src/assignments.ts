// Assigning teams, what teams do with an assignment, and acknowledgements.
// All functions expect to run inside db.roomTx.
import type { AssignmentResponse, AssignmentStatus } from '../../shared/types.ts';
import { findCase, refreshCaseStatus } from './cases.ts';
import { type Db, newId, now } from './db.ts';
import { badRequest, conflict, notFound } from './errors.ts';
import type { AssignmentRow, WarningRow } from './rows.ts';
import { ACTIVE_STATUSES } from './rules.ts';
import type { CreateAckInput, UpdateAssignmentInput } from './schemas.ts';

const NEXT_STATUSES: Partial<Record<AssignmentStatus, readonly AssignmentStatus[]>> = {
  assigned: ['accepted', 'declined'],
  accepted: ['on_site', 'declined'],
  on_site: ['done'],
};

const isActive = (status: AssignmentStatus): boolean =>
  ACTIVE_STATUSES.some((active) => active === status);

const toResponse = (row: AssignmentRow): AssignmentResponse => ({
  id: row.id,
  caseId: row.case_id,
  teamId: row.team_id,
  status: row.status,
  outcome: row.outcome,
});

function saveAck(
  db: Db,
  ack: { assignment: string; type: 'case' | 'warning'; item: string; version: number },
): void {
  db.run(
    `INSERT INTO acks (assignment_id, item_type, item_id, version, acked_at)
     VALUES (:assignment, :type, :item, :version, :time)
     ON CONFLICT DO NOTHING`,
    { ...ack, time: now() },
  );
}

export function assignTeam(
  db: Db,
  roomId: string,
  input: { caseId: string; teamId: string },
): AssignmentResponse {
  const kase = findCase(db, roomId, input.caseId);
  const team = db.get('SELECT 1 FROM teams WHERE id = :id AND room_id = :room', {
    id: input.teamId,
    room: roomId,
  });
  if (!team) throw notFound('This team');
  if (kase.status === 'new') {
    throw conflict('not_reviewed', 'Review this request before you assign a team.');
  }
  if (kase.status === 'closed') throw conflict('case_closed', 'This family is already closed.');
  const existing = db.get(
    `SELECT 1 FROM assignments
     WHERE case_id = :case AND team_id = :team AND room_id = :room
       AND status IN ('assigned','accepted','on_site')`,
    { case: kase.id, team: input.teamId, room: roomId },
  );
  if (existing) throw conflict('already_assigned', 'This team is already on this case.');
  const id = newId('asg');
  db.run(
    `INSERT INTO assignments (id, room_id, case_id, team_id, created_at)
     VALUES (:id, :room, :case, :team, :time)`,
    { id, room: roomId, case: kase.id, team: input.teamId, time: now() },
  );
  refreshCaseStatus(db, roomId, kase.id, 'reviewed');
  return { id, caseId: kase.id, teamId: input.teamId, status: 'assigned', outcome: null };
}

/** Another team's assignment looks the same as one that does not exist. */
function findOwnAssignment(db: Db, roomId: string, teamId: string, id: string): AssignmentRow {
  const row = db.get<AssignmentRow>(
    'SELECT * FROM assignments WHERE id = :id AND room_id = :room AND team_id = :team',
    { id, room: roomId, team: teamId },
  );
  if (!row) throw notFound('This assignment');
  return row;
}

function accept(db: Db, roomId: string, row: AssignmentRow, seenVersion?: number): void {
  const kase = findCase(db, roomId, row.case_id);
  if (seenVersion !== undefined && seenVersion !== kase.current_version) {
    throw conflict('version_conflict', 'The details just changed. Read them, then accept.');
  }
  // Accepting means the team has read the brief. Warnings need their own acknowledgement.
  saveAck(db, {
    assignment: row.id,
    type: 'case',
    item: kase.id,
    version: kase.current_version,
  });
}

export function updateAssignment(
  db: Db,
  roomId: string,
  teamId: string,
  id: string,
  input: UpdateAssignmentInput,
): AssignmentResponse {
  const row = findOwnAssignment(db, roomId, teamId, id);
  // A repeated tap or a network retry is fine and changes nothing.
  if (row.status === input.status) return toResponse(row);
  if (!NEXT_STATUSES[row.status]?.includes(input.status)) {
    throw conflict('invalid_status', `This cannot go from "${row.status}" to "${input.status}".`);
  }
  if (input.status === 'done' && !input.outcome) {
    throw badRequest('outcome_required', 'Write what happened before you finish.');
  }
  if (input.status === 'accepted') accept(db, roomId, row, input.caseVersion);
  const outcome = input.status === 'done' ? (input.outcome ?? null) : row.outcome;
  db.run(
    'UPDATE assignments SET status = :status, outcome = :outcome WHERE id = :id AND room_id = :room',
    { status: input.status, outcome, id, room: roomId },
  );
  refreshCaseStatus(
    db,
    roomId,
    row.case_id,
    input.status === 'done' ? 'outcome_reported' : 'reviewed',
  );
  return toResponse({ ...row, status: input.status, outcome });
}

/** The current version of the thing being acknowledged, if this assignment may see it. */
function currentVersion(db: Db, roomId: string, row: AssignmentRow, input: CreateAckInput): number {
  const kase = findCase(db, roomId, row.case_id);
  if (input.itemType === 'case') {
    if (input.itemId !== kase.id) throw notFound('This family');
    return kase.current_version;
  }
  const warning = db.get<WarningRow>(
    `SELECT * FROM warnings
     WHERE id = :id AND room_id = :room AND access_point_id = :ap AND status <> 'cleared'`,
    { id: input.itemId, room: roomId, ap: kase.access_point_id },
  );
  if (!warning) throw notFound('This warning');
  return warning.version;
}

/** Records exactly the version the team saw. A newer version stays an open alert. */
export function acknowledge(db: Db, roomId: string, teamId: string, input: CreateAckInput): void {
  const row = findOwnAssignment(db, roomId, teamId, input.assignmentId);
  if (!isActive(row.status)) {
    throw conflict('not_active', 'This assignment is not active any more.');
  }
  if (input.version > currentVersion(db, roomId, row, input)) {
    throw badRequest('unknown_version', 'This version does not exist.');
  }
  saveAck(db, {
    assignment: row.id,
    type: input.itemType,
    item: input.itemId,
    version: input.version,
  });
}
