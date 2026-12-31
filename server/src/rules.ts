// Who has to be told, worked out from the data each time. Nothing here is stored.
import type { EntranceCheck, TransportMode } from '../../shared/types.ts';
import type { Db } from './db.ts';
import type { AccessPointRow, CaseRow, WarningRow } from './rows.ts';

export const ACTIVE_STATUSES = ['assigned', 'accepted', 'on_site'] as const;

export interface WarningDelivery {
  warning_id: string;
  assignment_id: string;
  team_id: string;
  case_id: string;
  acknowledged: number;
}

/** Every active assignment that an active warning reaches, and whether it was acknowledged. */
export function warningDeliveries(db: Db, roomId: string): WarningDelivery[] {
  return db.all<WarningDelivery>(
    `SELECT w.id AS warning_id, a.id AS assignment_id, a.team_id, a.case_id,
            k.assignment_id IS NOT NULL AS acknowledged
     FROM warnings w
     JOIN cases c
       ON c.access_point_id = w.access_point_id AND c.room_id = w.room_id
     JOIN assignments a
       ON a.case_id = c.id AND a.room_id = w.room_id
      AND a.status IN ('assigned','accepted','on_site')
     LEFT JOIN acks k
       ON k.assignment_id = a.id AND k.item_type = 'warning'
      AND k.item_id = w.id AND k.version = w.version
     WHERE w.room_id = :room
       AND w.status IN ('confirmed','needs_recheck')
       AND c.status <> 'closed'
     ORDER BY a.created_at, a.id`,
    { room: roomId },
  );
}

export interface CaseDelivery {
  assignment_id: string;
  last_seen: number;
  pending: number;
}

/** For every assignment: the last household version it saw, and whether a newer one waits. */
export function caseDeliveries(db: Db, roomId: string): Map<string, CaseDelivery> {
  const rows = db.all<CaseDelivery>(
    `SELECT a.id AS assignment_id, COALESCE(MAX(k.version), 0) AS last_seen,
            (a.status IN ('accepted','on_site') AND c.status <> 'closed'
             AND COALESCE(MAX(k.version), 0) < c.current_version) AS pending
     FROM assignments a
     JOIN cases c ON c.id = a.case_id AND c.room_id = a.room_id
     LEFT JOIN acks k
       ON k.assignment_id = a.id AND k.item_type = 'case' AND k.item_id = c.id
     WHERE a.room_id = :room
     GROUP BY a.id`,
    { room: roomId },
  );
  return new Map(rows.map((row) => [row.assignment_id, row]));
}

const plain = (name: string): string =>
  name.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();

/** Finds a typed building name in this room's list, ignoring capitals and extra spaces. */
export function knownComplex(
  name: string,
  accessPoints: readonly Pick<AccessPointRow, 'complex'>[],
): string | null {
  return accessPoints.find((point) => plain(point.complex) === plain(name))?.complex ?? null;
}

/**
 * A warning may affect a case whose entrance is unknown. If the complex is also unknown, or is
 * a name we do not recognise, any active warning in the room counts, because staying quiet
 * would look like "safe".
 */
export function entranceCheck(
  kase: Pick<CaseRow, 'access_point_id' | 'complex' | 'status'>,
  warnings: readonly WarningRow[],
  accessPoints: readonly AccessPointRow[],
): EntranceCheck {
  if (kase.access_point_id !== null || kase.status === 'closed') return null;
  const affected = warnings
    .filter((warning) => warning.status !== 'cleared')
    .map((warning) => accessPoints.find((point) => point.id === warning.access_point_id)?.complex)
    .filter((complex) => complex !== undefined);
  const complex = kase.complex && knownComplex(kase.complex, accessPoints);
  const concerned = affected.some((name) => !complex || plain(name) === plain(complex));
  return concerned ? 'entrance_unknown_check_manually' : null;
}

const BLOCKED_TEXT: Record<TransportMode, string> = {
  foot: 'access on foot blocked',
  van: 'van access blocked',
  boat: 'boat access blocked',
  unknown: 'access blocked, not known for which vehicles',
};

/** One blocked mode says nothing about the others, so the text always says so. */
export function warningText(
  entrance: string,
  warning: Pick<WarningRow, 'transport_mode' | 'description'>,
): string {
  const description = warning.description.replace(/[.\s]+$/, '');
  return `${entrance}: ${BLOCKED_TEXT[warning.transport_mode]}. ${description}. Other ways in are unknown.`;
}
