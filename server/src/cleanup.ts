// Emptying and deleting rooms. The order matters because of foreign keys.
import { readdirSync, statSync } from 'node:fs';
import { audioDir, audioFile, deleteAudio } from './audio.ts';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import { logError, logInfo } from './log.ts';
import { seedRoomData } from './seed.ts';

const ROOM_HOURS = 48;
export const ROOM_LIFETIME_MS = ROOM_HOURS * 60 * 60 * 1000;
const SWEEP_EVERY_MS = 10 * 60 * 1000;
/** An upload that is being saved right now is not an orphan. */
const ORPHAN_AGE_MS = 60 * 60 * 1000;

/** Removes everything except the room, its teams and its main tokens. Returns audio names. */
function emptyRoom(db: Db, roomId: string): string[] {
  const room = { room: roomId };
  const recordings = db.all<{ audio_path: string }>(
    'SELECT audio_path FROM reports WHERE room_id = :room AND audio_path IS NOT NULL',
    room,
  );
  for (const sql of [
    'DELETE FROM acks WHERE assignment_id IN (SELECT id FROM assignments WHERE room_id = :room)',
    'DELETE FROM assignments WHERE room_id = :room',
    'DELETE FROM warnings WHERE room_id = :room',
    'DELETE FROM case_versions WHERE room_id = :room',
    "DELETE FROM access_tokens WHERE room_id = :room AND role = 'resident'",
    'DELETE FROM reports WHERE room_id = :room',
    'DELETE FROM cases WHERE room_id = :room',
    'DELETE FROM access_points WHERE room_id = :room',
  ]) {
    db.run(sql, room);
  }
  return recordings.map((row) => row.audio_path);
}

/** Back to the sample data. The AI calls already used stay counted. */
export function resetRoom(db: Db, config: Config, roomId: string): void {
  const recordings = db.roomTx(roomId, () => {
    const names = emptyRoom(db, roomId);
    seedRoomData(db, roomId);
    return names;
  });
  deleteAudio(config, recordings);
}

function deleteRoom(db: Db, config: Config, roomId: string): void {
  const recordings = db.tx(() => {
    const names = emptyRoom(db, roomId);
    db.run('DELETE FROM access_tokens WHERE room_id = :room', { room: roomId });
    db.run('DELETE FROM teams WHERE room_id = :room', { room: roomId });
    db.run('DELETE FROM rooms WHERE id = :room', { room: roomId });
    return names;
  });
  deleteAudio(config, recordings);
}

/** Recordings that no report points to, for example after a crash in the middle of an upload. */
function deleteOrphans(db: Db, config: Config, time: number): void {
  const known = new Set(
    db
      .all<{ audio_path: string }>('SELECT audio_path FROM reports WHERE audio_path IS NOT NULL')
      .map((row) => row.audio_path),
  );
  const orphans = readdirSync(audioDir(config)).filter(
    (name) =>
      name.endsWith('.wav') &&
      !known.has(name) &&
      statSync(audioFile(config, name)).mtimeMs < time - ORPHAN_AGE_MS,
  );
  deleteAudio(config, orphans);
}

/** Deletes rooms older than 48 hours, with their recordings. */
export function sweep(db: Db, config: Config, time = Date.now()): void {
  const expired = db.all<{ id: string }>('SELECT id FROM rooms WHERE created_at < :before', {
    before: new Date(time - ROOM_LIFETIME_MS).toISOString(),
  });
  for (const { id } of expired) deleteRoom(db, config, id);
  deleteOrphans(db, config, time);
  if (expired.length > 0) logInfo(`Deleted ${expired.length} expired rooms`);
}

/** Sweeps now and then every 10 minutes. Returns a function that stops it. */
export function startSweeping(db: Db, config: Config): () => void {
  const run = () => {
    try {
      sweep(db, config);
    } catch (error) {
      logError('cleanup failed, will try again', error);
    }
  };
  run();
  const timer = setInterval(run, SWEEP_EVERY_MS);
  return () => clearInterval(timer);
}
