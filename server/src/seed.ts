import type { Need } from '../../shared/types.ts';
import { type Db, newId, now } from './db.ts';

// Fictional sample data. It goes through the same tables and rules as everything else.
const COMPLEX = 'Shanti Residency';

const EAST_ALIASES = [
  'east side gate',
  'purab gate',
  'purab wala gate',
  'poorva gate',
  'पूर्व गेट',
  'पूरब वाला गेट',
  'ईस्ट गेट',
  'पूर्वेकडील गेट',
  'पूर्व दरवाजा',
];
const WEST_ALIASES = [
  'west side gate',
  'paschim gate',
  'pashchim wala gate',
  'पश्चिम गेट',
  'पश्चिम वाला गेट',
  'वेस्ट गेट',
  'पश्चिमेकडील गेट',
  'पश्चिम दरवाजा',
];

export const SEED_ENTRANCES = [
  { complex: COMPLEX, name: 'East gate', aliases: EAST_ALIASES },
  { complex: COMPLEX, name: 'West gate', aliases: WEST_ALIASES },
] as const;

const TEAMS = [
  { name: 'Team A', capabilities: ['van', 'medical'] },
  { name: 'Team B', capabilities: ['foot', 'van'] },
  { name: 'Team C', capabilities: ['boat'] },
];

interface SeedCase {
  label: string;
  need: Need;
  place: string;
  condition: string;
  accessPointId: string;
  teamName: string;
}

export function insertAccessPoint(
  db: Db,
  roomId: string,
  point: { complex: string; name: string; aliases: string[] },
): string {
  const id = newId('ap');
  db.run(
    `INSERT INTO access_points (id, room_id, complex, name, aliases)
     VALUES (:id, :room, :complex, :name, :aliases)`,
    { id, room: roomId, ...point, aliases: JSON.stringify(point.aliases) },
  );
  return id;
}

export function insertTeams(db: Db, roomId: string): { teamId: string; name: string }[] {
  return TEAMS.map(({ name, capabilities }) => {
    const teamId = newId('team');
    db.run(
      'INSERT INTO teams (id, room_id, name, capabilities) VALUES (:id, :room, :name, :caps)',
      { id: teamId, room: roomId, name, caps: JSON.stringify(capabilities) },
    );
    return { teamId, name };
  });
}

function insertAcceptedCase(db: Db, roomId: string, seed: SeedCase): void {
  const team = db.get<{ id: string }>(
    'SELECT id FROM teams WHERE room_id = :room AND name = :name',
    { room: roomId, name: seed.teamName },
  );
  if (!team) throw new Error(`Seed team ${seed.teamName} is missing`);
  const caseId = newId('case');
  const assignmentId = newId('asg');
  const time = now();
  db.run(
    `INSERT INTO cases (id, room_id, label, need, complex, access_point_id, status,
                        current_version, created_at)
     VALUES (:id, :room, :label, :need, :complex, :ap, 'accepted', 1, :time)`,
    {
      id: caseId,
      room: roomId,
      label: seed.label,
      need: seed.need,
      complex: COMPLEX,
      ap: seed.accessPointId,
      time,
    },
  );
  db.run(
    `INSERT INTO case_versions (case_id, version, room_id, place, condition, need,
                                access_point_id, observed_at, confirmed_at)
     VALUES (:id, 1, :room, :place, :condition, :need, :ap, :time, :time)`,
    {
      id: caseId,
      room: roomId,
      place: seed.place,
      condition: seed.condition,
      need: seed.need,
      ap: seed.accessPointId,
      time,
    },
  );
  db.run(
    `INSERT INTO assignments (id, room_id, case_id, team_id, status, created_at)
     VALUES (:id, :room, :case, :team, 'accepted', :time)`,
    { id: assignmentId, room: roomId, case: caseId, team: team.id, time },
  );
  db.run(
    `INSERT INTO acks (assignment_id, item_type, item_id, version, acked_at)
     VALUES (:assignment, 'case', :case, 1, :time)`,
    { assignment: assignmentId, case: caseId, time },
  );
}

/** Entrances and two families. The room and its teams must exist already. */
export function seedRoomData(db: Db, roomId: string): void {
  const [eastGate, westGate] = SEED_ENTRANCES;
  const east = insertAccessPoint(db, roomId, eastGate);
  const west = insertAccessPoint(db, roomId, westGate);
  insertAcceptedCase(db, roomId, {
    label: 'Family B',
    need: 'water',
    place: 'Flat 102',
    condition: 'No drinking water',
    accessPointId: east,
    teamName: 'Team B',
  });
  insertAcceptedCase(db, roomId, {
    label: 'Family C',
    need: 'evacuation',
    place: 'Flat 305',
    condition: 'Water on the ground floor',
    accessPointId: west,
    teamName: 'Team C',
  });
}
