// Vercel can run several instances, each with its own temporary SQLite file.
// Redis holds the real copy of every room. An instance loads a room when its copy is old, and
// saves it before it answers a change. One lock per room keeps changes in order.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { audioFile } from '../src/audio.ts';
import { ROOM_LIFETIME_MS } from '../src/cleanup.ts';
import type { Config } from '../src/config.ts';
import type { Db, Params } from '../src/db.ts';
import { logError } from '../src/log.ts';
import type { Redis } from './redis.ts';

type Row = Params;
type Snapshot = Record<string, Row[]>;
type Handler = (req: IncomingMessage, res: ServerResponse) => void;

const LIFETIME_SECONDS = Math.ceil(ROOM_LIFETIME_MS / 1000);
const LOCK_MS = 15_000;
const LOCK_WAIT_MS = 10_000;
const AI_WAIT_MS = 50_000;
/** Marks a waiting report that another instance is already working on. */
const TAKEN = '9999-01-01T00:00:00.000Z';
const UNLOCK =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";
const AI_FIELDS = ['transcript', 'ai_status', 'ai_attempts', 'ai_next_at', 'ai_error', 'proposal'];

// Parents first, because of foreign keys.
const TABLES = [
  'rooms',
  'access_points',
  'teams',
  'cases',
  'access_tokens',
  'reports',
  'case_versions',
  'assignments',
  'warnings',
  'acks',
] as const;
const whereRoom = (table: string): string =>
  table === 'rooms'
    ? 'id = :room'
    : table === 'acks'
      ? 'assignment_id IN (SELECT id FROM assignments WHERE room_id = :room)'
      : 'room_id = :room';

const keys = {
  room: (id: string) => `lc:room:${id}`,
  version: (id: string) => `lc:version:${id}`,
  lock: (id: string) => `lc:lock:${id}`,
  token: (hash: string) => `lc:token:${hash}`,
  audio: (name: string) => `lc:audio:${name}`,
};

export class SharedRooms {
  readonly #db: Db;
  readonly #config: Config;
  readonly #redis: Redis;
  readonly #keepAlive: (work: Promise<unknown>) => void;
  readonly #roomOfToken = new Map<string, string>();
  /** The stored version that our local copy matches. */
  readonly #versions = new Map<string, string>();
  readonly #queues = new Map<string, Promise<unknown>>();
  /** Reports that this instance sends to the AI. */
  readonly #ownReports = new Set<string>();

  constructor(db: Db, config: Config, redis: Redis, keepAlive: (work: Promise<unknown>) => void) {
    this.#db = db;
    this.#config = config;
    this.#redis = redis;
    this.#keepAlive = keepAlive;
  }

  /** Runs one API request with an up-to-date room. */
  async handle(req: IncomingMessage, res: ServerResponse, next: Handler): Promise<void> {
    const token = /^Bearer ([\w-]{20,200})$/.exec(req.headers.authorization ?? '')?.[1];
    const roomId = token && (await this.#findRoom(token));
    const changes = req.method === 'POST' || req.method === 'PATCH';
    if (!roomId) {
      if (!token && changes) this.#saveNewRoom(res);
      next(req, res);
      return;
    }
    if (!changes) {
      await this.#inTurn(roomId, () => this.#refresh(roomId));
      if (req.url?.endsWith('/audio')) await this.#loadAudio(roomId, req.url);
      next(req, res);
      return;
    }
    await this.#locked(roomId, async () => {
      await this.#refresh(roomId);
      await this.#runAndSave(roomId, req, res, next);
    });
  }

  async #findRoom(token: string): Promise<string | null> {
    const hash = createHash('sha256').update(token).digest('hex');
    const known = this.#roomOfToken.get(hash);
    if (known) return known;
    const found = await this.#redis.run<string | null>('GET', keys.token(hash));
    if (found) this.#roomOfToken.set(hash, found);
    return found;
  }

  /** Holds the answer back until the room is stored, so the next request always finds it. */
  #beforeAnswer(res: ServerResponse, save: (body: unknown) => Promise<void>): Promise<void> {
    return new Promise((resolve) => {
      const end = res.end.bind(res) as (...args: unknown[]) => ServerResponse;
      let started = false;
      res.once('close', () => {
        if (!started) resolve();
      });
      res.end = ((...args: unknown[]) => {
        if (started) return res;
        started = true;
        const ready = res.statusCode < 400 ? save(args[0]) : Promise.resolve();
        ready
          .then(() => end(...args))
          .catch((error: unknown) => {
            logError('could not store the room', error);
            res.destroy(); // no false receipt: the app will offer a retry
          })
          .finally(resolve);
        return res;
      }) as typeof res.end;
    });
  }

  #runAndSave(
    roomId: string,
    req: IncomingMessage,
    res: ServerResponse,
    next: Handler,
  ): Promise<void> {
    const saved = this.#beforeAnswer(res, async () => {
      this.#takeReports(roomId);
      await this.#save(roomId);
    }).catch(() => {});
    next(req, res);
    return saved.then(() => {
      // A change that was not stored must not stay in our copy either.
      if (res.destroyed && !res.writableFinished) this.#versions.delete(roomId);
    });
  }

  #saveNewRoom(res: ServerResponse): void {
    void this.#beforeAnswer(res, async (body) => {
      const { roomId } = JSON.parse(String(body)) as { roomId?: string };
      if (roomId) await this.#save(roomId);
    });
  }

  // ------------------------------------------------------------------ turns and locks

  /** One task at a time per room inside this instance. */
  #inTurn<T>(roomId: string, task: () => Promise<T>): Promise<T> {
    const before = this.#queues.get(roomId) ?? Promise.resolve();
    const run = before.catch(() => {}).then(task);
    this.#queues.set(roomId, run);
    const clean = () => {
      if (this.#queues.get(roomId) === run) this.#queues.delete(roomId);
    };
    run.then(clean, clean);
    return run;
  }

  /** One change at a time per room over all instances. */
  #locked<T>(roomId: string, task: () => Promise<T>): Promise<T> {
    return this.#inTurn(roomId, async () => {
      const owner = randomUUID();
      const end = Date.now() + LOCK_WAIT_MS;
      while (!(await this.#redis.run('SET', keys.lock(roomId), owner, 'NX', 'PX', LOCK_MS))) {
        if (Date.now() > end) throw new Error('The room is busy');
        await sleep(40 + Math.random() * 40);
      }
      try {
        return await task();
      } finally {
        await this.#redis
          .run('EVAL', UNLOCK, 1, keys.lock(roomId), owner)
          .catch((error: unknown) => logError('could not release a room lock', error));
      }
    });
  }

  // ------------------------------------------------------------------ load and save

  async #refresh(roomId: string): Promise<void> {
    const version = await this.#redis.run<string | null>('GET', keys.version(roomId));
    if (version !== null && version === this.#versions.get(roomId)) return;
    const stored = await this.#redis.run<string | null>('GET', keys.room(roomId));
    if (!stored) return;
    const { version: loaded, tables } = JSON.parse(stored) as { version: string; tables: Snapshot };
    this.#replace(roomId, tables);
    this.#versions.set(roomId, loaded);
  }

  #export(roomId: string): Snapshot {
    const tables: Snapshot = {};
    for (const table of TABLES) {
      tables[table] = this.#db.all<Row>(
        `SELECT * FROM ${table} WHERE ${whereRoom(table)} ORDER BY rowid`,
        { room: roomId },
      );
    }
    tables.reports = (tables.reports ?? []).map((row) =>
      row.ai_status === 'pending' || row.ai_status === 'processing'
        ? { ...row, ai_status: 'pending', ai_next_at: TAKEN }
        : row,
    );
    return tables;
  }

  /** Swaps our copy for the stored one, but keeps the AI work that is running here. */
  #replace(roomId: string, tables: Snapshot): void {
    this.#db.tx(() => {
      const own = this.#db
        .all<Row>('SELECT * FROM reports WHERE room_id = :room', { room: roomId })
        .filter((row) => this.#ownReports.has(String(row.id)));
      for (const table of TABLES.toReversed()) {
        this.#db.run(`DELETE FROM ${table} WHERE ${whereRoom(table)}`, { room: roomId });
      }
      for (const table of TABLES) {
        for (const row of tables[table] ?? []) {
          const columns = Object.keys(row);
          this.#db.run(
            `INSERT INTO ${table} (${columns.join(', ')}) VALUES (:${columns.join(', :')})`,
            row,
          );
        }
      }
      for (const row of own) this.#writeAiFields(row);
    });
  }

  #writeAiFields(row: Row): void {
    const values = Object.fromEntries(AI_FIELDS.map((name) => [name, row[name] ?? null]));
    this.#db.run(
      `UPDATE reports SET ${AI_FIELDS.map((name) => `${name} = :${name}`).join(', ')}
       WHERE id = :id AND room_id = :room`,
      { ...values, id: row.id ?? null, room: row.room_id ?? null },
    );
  }

  async #save(roomId: string): Promise<void> {
    // Far above any count made by one instance alone, so ETags never clash between instances.
    this.#db.run('UPDATE rooms SET revision = MAX(revision + 1, :time) WHERE id = :room', {
      time: Date.now(),
      room: roomId,
    });
    const tables = this.#export(roomId);
    const version = randomUUID();
    const commands: (string | number)[][] = [
      ['SET', keys.room(roomId), JSON.stringify({ version, tables }), 'EX', LIFETIME_SECONDS],
      ['SET', keys.version(roomId), version, 'EX', LIFETIME_SECONDS],
    ];
    for (const { token_hash: hash } of tables.access_tokens ?? []) {
      if (this.#roomOfToken.has(String(hash))) continue;
      commands.push(['SET', keys.token(String(hash)), roomId, 'EX', LIFETIME_SECONDS]);
    }
    for (const { audio_path: name } of tables.reports ?? []) {
      if (!name || this.#storedAudio.has(String(name))) continue;
      const file = audioFile(this.#config, String(name));
      if (!existsSync(file)) continue;
      const data = readFileSync(file).toString('base64');
      await this.#redis.run('SET', keys.audio(String(name)), data, 'EX', LIFETIME_SECONDS);
      this.#storedAudio.add(String(name));
    }
    await this.#redis.all(commands);
    this.#versions.set(roomId, version);
    for (const { token_hash: hash } of tables.access_tokens ?? []) {
      this.#roomOfToken.set(String(hash), roomId);
    }
  }

  readonly #storedAudio = new Set<string>();

  async #loadAudio(roomId: string, url: string): Promise<void> {
    const id = /\/reports\/([^/]+)\/audio$/.exec(url)?.[1];
    const name = this.#db.get<{ audio_path: string | null }>(
      'SELECT audio_path FROM reports WHERE id = :id AND room_id = :room',
      { id: id ?? '', room: roomId },
    )?.audio_path;
    if (!name || existsSync(audioFile(this.#config, name))) return;
    const data = await this.#redis.run<string | null>('GET', keys.audio(name));
    if (data) writeFileSync(audioFile(this.#config, name), Buffer.from(data, 'base64'));
  }

  // ------------------------------------------------------------------ AI results

  /** The worker of this instance reads the reports that arrived here. */
  #takeReports(roomId: string): void {
    const waiting = this.#db.all<{ id: string }>(
      `SELECT id FROM reports WHERE room_id = :room AND ai_status IN ('pending', 'processing')
       AND (ai_next_at IS NULL OR ai_next_at <> :taken)`,
      { room: roomId, taken: TAKEN },
    );
    for (const { id } of waiting) {
      if (this.#ownReports.has(id)) continue;
      this.#ownReports.add(id);
      this.#keepAlive(
        this.#shareAiResult(roomId, id).catch((error: unknown) =>
          logError('could not store an AI result', error),
        ),
      );
    }
  }

  async #shareAiResult(roomId: string, id: string): Promise<void> {
    const read = () =>
      this.#db.get<Row>('SELECT * FROM reports WHERE id = :id AND room_id = :room', {
        id,
        room: roomId,
      });
    const end = Date.now() + AI_WAIT_MS;
    let row: Row | undefined;
    do {
      await sleep(200);
      row = read();
    } while (
      row &&
      (row.ai_status === 'pending' || row.ai_status === 'processing') &&
      Date.now() < end
    );
    await this.#locked(roomId, async () => {
      const calls = this.#calls(roomId);
      const result = read();
      this.#ownReports.delete(id);
      await this.#refresh(roomId);
      if (!result || !read()) return; // the room was reset
      if (result.ai_status === 'pending' || result.ai_status === 'processing') {
        result.ai_status = 'failed';
        result.ai_error = 'AI could not read this. Fill manually.';
      }
      this.#db.roomTx(roomId, () => {
        this.#writeAiFields(result);
        this.#db.run('UPDATE rooms SET ai_calls = MAX(ai_calls, :calls) WHERE id = :room', {
          calls,
          room: roomId,
        });
      });
      await this.#save(roomId);
    });
  }

  #calls(roomId: string): number {
    return (
      this.#db.get<{ ai_calls: number }>('SELECT ai_calls FROM rooms WHERE id = :room', {
        room: roomId,
      })?.ai_calls ?? 0
    );
  }
}
