// Shared obstacles at entrances. All functions expect to run inside db.roomTx.
import type { TransportMode, WarningResponse } from '../../shared/types.ts';
import { type Db, newId, now } from './db.ts';
import { conflict, notFound } from './errors.ts';
import type { WarningRow } from './rows.ts';

export interface NewWarning {
  accessPointId: string;
  transportMode: TransportMode;
  description: string;
  observedAt: string | null;
  sourceReportId: string | null;
}

/**
 * Creates a warning. If one is already active for this entrance and mode, it gets a new
 * version instead, so every team is alerted again and there is never a duplicate.
 */
export function raiseWarning(db: Db, roomId: string, input: NewWarning): WarningResponse {
  const active = db.get<WarningRow>(
    `SELECT * FROM warnings
     WHERE room_id = :room AND access_point_id = :ap AND transport_mode = :mode
       AND status <> 'cleared'`,
    { room: roomId, ap: input.accessPointId, mode: input.transportMode },
  );
  const id = active?.id ?? newId('warn');
  const version = (active?.version ?? 0) + 1;
  const values = {
    id,
    room: roomId,
    description: input.description,
    version,
    source: input.sourceReportId,
    observed: input.observedAt,
    time: now(),
  };
  if (active) {
    db.run(
      `UPDATE warnings SET description = :description, status = 'confirmed', version = :version,
              source_report_id = :source, observed_at = :observed, updated_at = :time
       WHERE id = :id AND room_id = :room`,
      values,
    );
  } else {
    db.run(
      `INSERT INTO warnings (id, room_id, access_point_id, transport_mode, description, version,
                             source_report_id, observed_at, updated_at)
       VALUES (:id, :room, :ap, :mode, :description, :version, :source, :observed, :time)`,
      { ...values, ap: input.accessPointId, mode: input.transportMode },
    );
  }
  return { id, status: 'confirmed', version };
}

export function updateWarning(
  db: Db,
  roomId: string,
  id: string,
  input: { status: 'needs_recheck' | 'cleared'; baseVersion: number },
): WarningResponse {
  const warning = db.get<WarningRow>(
    'SELECT * FROM warnings WHERE id = :id AND room_id = :room',
    { id, room: roomId },
  );
  if (!warning) throw notFound('This warning');
  if (warning.status === 'cleared' && input.status !== 'cleared') {
    throw conflict('invalid_status', 'This warning was cleared. Add a new one instead.');
  }
  if (warning.version !== input.baseVersion) {
    throw conflict('version_conflict', 'This was reported again. Check the latest warning first.');
  }
  db.run(
    `UPDATE warnings SET status = :status, updated_at = :time
     WHERE id = :id AND room_id = :room`,
    { status: input.status, time: now(), id, room: roomId },
  );
  return { id, status: input.status, version: warning.version };
}
