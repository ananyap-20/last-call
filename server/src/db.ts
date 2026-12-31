import { randomBytes } from 'node:crypto';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';

const SCHEMA_VERSION = 1;

// Same as section 4 of the master prompt, plus:
// - reports.form: what the sender picked in the form, kept apart from confirmed data
// - case_versions.need and access_point_id: so teams are also told when these change
// - one_active_warning: the database itself refuses duplicate active warnings
// - plain indexes on room_id for the one-second polling
const SCHEMA = `
CREATE TABLE rooms (
  id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL DEFAULT 1,
  ai_calls INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE access_points (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  complex TEXT NOT NULL,
  name TEXT NOT NULL,
  aliases TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE teams (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  name TEXT NOT NULL,
  capabilities TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE cases (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  label TEXT NOT NULL,
  need TEXT,
  complex TEXT,
  access_point_id TEXT REFERENCES access_points(id),
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN
    ('new','reviewed','assigned','accepted','on_site','outcome_reported','closed')),
  unreachable INTEGER NOT NULL DEFAULT 0,
  needs_more_help INTEGER NOT NULL DEFAULT 0,
  current_version INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE access_tokens (
  token_hash TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  role TEXT NOT NULL CHECK (role IN ('intake','coordinator','team','resident')),
  team_id TEXT REFERENCES teams(id),
  case_id TEXT REFERENCES cases(id)
);

CREATE TABLE reports (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  event_id TEXT NOT NULL,
  case_id TEXT REFERENCES cases(id),
  team_id TEXT REFERENCES teams(id),
  source_role TEXT NOT NULL,
  original_text TEXT,
  audio_path TEXT,
  transcript TEXT,
  form TEXT,
  observed_at TEXT,
  client_sent_at TEXT,
  received_at TEXT NOT NULL,
  ai_status TEXT NOT NULL DEFAULT 'pending' CHECK (ai_status IN
    ('pending','processing','done','failed','skipped')),
  ai_attempts INTEGER NOT NULL DEFAULT 0,
  ai_next_at TEXT,
  ai_error TEXT,
  proposal TEXT,
  review_status TEXT NOT NULL DEFAULT 'pending' CHECK (review_status IN
    ('pending','confirmed','rejected')),
  UNIQUE (room_id, event_id)
);

CREATE TABLE case_versions (
  case_id TEXT NOT NULL REFERENCES cases(id),
  version INTEGER NOT NULL,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  place TEXT,
  condition TEXT,
  need TEXT,
  access_point_id TEXT REFERENCES access_points(id),
  source_report_id TEXT REFERENCES reports(id),
  observed_at TEXT,
  confirmed_at TEXT NOT NULL,
  PRIMARY KEY (case_id, version)
);

CREATE TABLE assignments (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  case_id TEXT NOT NULL REFERENCES cases(id),
  team_id TEXT NOT NULL REFERENCES teams(id),
  status TEXT NOT NULL DEFAULT 'assigned' CHECK (status IN
    ('assigned','accepted','declined','on_site','done','cancelled')),
  outcome TEXT,
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX one_active_assignment
  ON assignments(case_id, team_id)
  WHERE status IN ('assigned','accepted','on_site');

CREATE TABLE warnings (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  access_point_id TEXT NOT NULL REFERENCES access_points(id),
  transport_mode TEXT NOT NULL CHECK (transport_mode IN ('foot','van','boat','unknown')),
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN
    ('confirmed','needs_recheck','cleared')),
  version INTEGER NOT NULL DEFAULT 1,
  source_report_id TEXT REFERENCES reports(id),
  observed_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX one_active_warning
  ON warnings(room_id, access_point_id, transport_mode)
  WHERE status <> 'cleared';

CREATE TABLE acks (
  assignment_id TEXT NOT NULL REFERENCES assignments(id),
  item_type TEXT NOT NULL CHECK (item_type IN ('case','warning')),
  item_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  acked_at TEXT NOT NULL,
  PRIMARY KEY (assignment_id, item_type, item_id, version)
);

CREATE INDEX access_points_room ON access_points(room_id);
CREATE INDEX teams_room ON teams(room_id);
CREATE INDEX cases_room ON cases(room_id);
CREATE INDEX tokens_room ON access_tokens(room_id);
CREATE INDEX reports_room ON reports(room_id, received_at);
CREATE INDEX reports_ai_queue ON reports(ai_status, received_at);
CREATE INDEX case_versions_room ON case_versions(room_id);
CREATE INDEX assignments_room ON assignments(room_id);
`;

export type Params = Record<string, SQLInputValue>;

/** Small wrapper over node:sqlite. All calls are synchronous, so a request never interleaves. */
export class Db {
  readonly #db: DatabaseSync;
  readonly #statements = new Map<string, StatementSync>();

  constructor(file: string) {
    this.#db = new DatabaseSync(file, { enableForeignKeyConstraints: true, timeout: 5000 });
    this.#db.exec('PRAGMA journal_mode = WAL');
    this.#createSchema();
  }

  #createSchema(): void {
    const row = this.get<{ user_version: number }>('PRAGMA user_version');
    if (row?.user_version === SCHEMA_VERSION) return;
    if (row?.user_version !== 0) {
      throw new Error('The database was made by another version of this app. Use a new DATA_DIR.');
    }
    this.tx(() => {
      this.#db.exec(SCHEMA);
      this.#db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    });
  }

  #prepare(sql: string): StatementSync {
    const cached = this.#statements.get(sql);
    if (cached) return cached;
    const statement = this.#db.prepare(sql);
    this.#statements.set(sql, statement);
    return statement;
  }

  get<T>(sql: string, params: Params = {}): T | undefined {
    return this.#prepare(sql).get(params) as T | undefined;
  }

  all<T>(sql: string, params: Params = {}): T[] {
    return this.#prepare(sql).all(params) as T[];
  }

  /** Returns the number of changed rows. */
  run(sql: string, params: Params = {}): number {
    return Number(this.#prepare(sql).run(params).changes);
  }

  /** Runs fn in one transaction. Never do network or file work inside. */
  tx<T>(fn: () => T): T {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.#db.exec('COMMIT');
      return result;
    } catch (error) {
      if (this.#db.isTransaction) this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  /** A transaction that changes one room. It also raises the room's revision for sync. */
  roomTx<T>(roomId: string, fn: () => T): T {
    return this.tx(() => {
      const result = fn();
      this.run('UPDATE rooms SET revision = revision + 1 WHERE id = :room', { room: roomId });
      return result;
    });
  }

  close(): void {
    this.#statements.clear();
    this.#db.close();
  }
}

export const now = (): string => new Date().toISOString();

export const newId = (prefix: string): string => `${prefix}_${randomBytes(8).toString('hex')}`;
