// Reads waiting reports and stores a suggestion. It can write only the AI fields of a report,
// so whatever a message or a model says, it can never confirm or change a case or a warning.
import { readFile } from 'node:fs/promises';
import { audioFile } from '../audio.ts';
import type { Config } from '../config.ts';
import type { Db, Params } from '../db.ts';
import { now } from '../db.ts';
import { logError, logInfo } from '../log.ts';
import { AI_MESSAGES } from '../reports.ts';
import type { AccessPointRow, ReportRow } from '../rows.ts';
import { EXTRACTION_JSON_SCHEMA, extract, type ExtractionInput } from './extraction.ts';
import { createLlm, type Llm } from './llm.ts';
import { type CallOptions, ProviderError } from './provider.ts';
import { createSpeech, type Speech } from './speech.ts';

const MAX_ATTEMPTS = 3;
const RETRY_FACTOR = 4;
const POLL_MS = 500;

const HOUR_MS = 60 * 60 * 1000;

/** AI is not used for this report. The message tells the coordinator why. */
class SkipError extends Error {}

export const createExtractionLlm = (provider: NonNullable<Config['llm']>): Llm =>
  createLlm(provider, 'flood_report', EXTRACTION_JSON_SCHEMA);

export class AiWorker {
  readonly #db: Db;
  readonly #config: Config;
  readonly #speech: Speech | null;
  readonly #llm: Llm | null;
  readonly #stop = new AbortController();
  readonly #running = new Set<Promise<void>>();
  #timer: NodeJS.Timeout | undefined;
  #hour = { start: 0, calls: 0 };

  constructor(db: Db, config: Config) {
    this.#db = db;
    this.#config = config;
    this.#speech = config.speech && createSpeech(config.speech, config.speechMinIntervalMs);
    this.#llm = config.llm && createExtractionLlm(config.llm);
  }

  start(): void {
    this.#releaseStuck();
    this.#timer = setInterval(() => this.kick(), POLL_MS);
    this.kick();
  }

  /** Starts as many waiting reports as allowed. Safe to call at any time. */
  readonly kick = (): void => {
    if (!this.#timer || this.#stop.signal.aborted) return;
    try {
      while (this.#running.size < this.#config.aiConcurrency) {
        const report = this.#claimNext();
        if (!report) return;
        const job = this.#process(report)
          .catch((error: unknown) => logError(`AI job for ${report.id} broke`, error))
          .finally(() => {
            this.#running.delete(job);
            this.kick();
          });
        this.#running.add(job);
      }
    } catch (error) {
      logError('AI queue problem', error);
    }
  };

  /** Stops new work and puts unfinished reports back in the queue. */
  async stop(): Promise<void> {
    clearInterval(this.#timer);
    this.#stop.abort();
    await Promise.all(this.#running);
    this.#releaseStuck();
  }

  /** An interrupted try does not count as a failed one. */
  #releaseStuck(): void {
    const rooms = this.#db.all<{ room_id: string }>(
      "SELECT DISTINCT room_id FROM reports WHERE ai_status = 'processing'",
    );
    for (const { room_id: room } of rooms) {
      this.#db.roomTx(room, () =>
        this.#db.run(
          `UPDATE reports SET ai_status = 'pending', ai_attempts = MAX(ai_attempts - 1, 0)
           WHERE ai_status = 'processing' AND room_id = :room`,
          { room },
        ),
      );
    }
  }

  /** Rooms that used less AI go first, so one busy room cannot hold up the others. */
  #claimNext(): ReportRow | undefined {
    const next = this.#db.get<{ id: string; room_id: string }>(
      `SELECT id, room_id FROM reports
       WHERE ai_status = 'pending' AND (ai_next_at IS NULL OR ai_next_at <= :now)
       ORDER BY (SELECT ai_calls FROM rooms WHERE rooms.id = reports.room_id), received_at
       LIMIT 1`,
      { now: now() },
    );
    if (!next) return undefined;
    return this.#db.roomTx(next.room_id, () =>
      this.#db.get<ReportRow>(
        `UPDATE reports SET ai_status = 'processing', ai_attempts = ai_attempts + 1
         WHERE id = :id AND room_id = :room RETURNING *`,
        { id: next.id, room: next.room_id },
      ),
    );
  }

  /** Writes only while we still own the report. After a reset there is nothing to write to. */
  #save(report: ReportRow, assignments: string, values: Params): void {
    this.#db.roomTx(report.room_id, () =>
      this.#db.run(
        `UPDATE reports SET ${assignments}
         WHERE id = :id AND room_id = :room AND ai_status = 'processing'`,
        { ...values, id: report.id, room: report.room_id },
      ),
    );
  }

  #finish(report: ReportRow, status: 'failed' | 'skipped', message: string): void {
    this.#save(report, 'ai_status = :status, ai_error = :message', { status, message });
  }

  /** Stops when the room was reset, a person already decided, or the room's calls are used up. */
  #checkStillNeeded(report: ReportRow): void {
    const row = this.#db.get<{ review_status: string; ai_calls: number }>(
      `SELECT p.review_status, r.ai_calls FROM reports p JOIN rooms r ON r.id = p.room_id
       WHERE p.id = :id AND p.room_id = :room`,
      { id: report.id, room: report.room_id },
    );
    if (row?.review_status !== 'pending') throw new SkipError(AI_MESSAGES.reviewed);
    if (row.ai_calls >= this.#config.aiCallsPerRoom) throw new SkipError(AI_MESSAGES.limit);
  }

  /** One limit for all rooms together. It starts again after a restart. */
  #countHourly(): void {
    const time = Date.now();
    const { start, calls } = time - this.#hour.start < HOUR_MS ? this.#hour : { start: time, calls: 0 };
    if (calls >= this.#config.aiCallsPerHour) throw new SkipError(AI_MESSAGES.busy);
    this.#hour = { start, calls: calls + 1 };
  }

  #callOptions(report: ReportRow): CallOptions {
    return {
      timeoutMs: this.#config.aiTimeoutMs,
      signal: this.#stop.signal,
      spend: () => {
        this.#checkStillNeeded(report);
        this.#countHourly();
        const allowed = this.#db.run(
          `UPDATE rooms SET ai_calls = ai_calls + 1, revision = revision + 1
           WHERE id = :room AND ai_calls < :limit`,
          { room: report.room_id, limit: this.#config.aiCallsPerRoom },
        );
        if (allowed === 0) throw new SkipError(AI_MESSAGES.limit);
      },
    };
  }

  async #process(report: ReportRow): Promise<void> {
    try {
      const transcript = await this.#transcript(report);
      const message = [report.original_text, transcript].filter(Boolean).join('\n');
      if (!message) {
        this.#finish(report, 'skipped', AI_MESSAGES.speechUnavailable);
        return;
      }
      if (!this.#llm) {
        this.#finish(report, 'skipped', AI_MESSAGES.unavailable);
        return;
      }
      const proposal = await extract(
        this.#llm,
        this.#extractionInput(report, message),
        this.#callOptions(report),
      );
      this.#save(report, "ai_status = 'done', ai_error = NULL, proposal = :proposal", {
        proposal: JSON.stringify(proposal),
      });
    } catch (error) {
      this.#handleFailure(report, error);
    }
  }

  async #transcript(report: ReportRow): Promise<string | null> {
    if (!report.audio_path || report.transcript || !this.#speech) return report.transcript;
    this.#checkStillNeeded(report); // before waiting for a turn, which would delay others
    const wav = await readFile(audioFile(this.#config, report.audio_path));
    const transcript = await this.#speech.transcribe(new Uint8Array(wav), this.#callOptions(report));
    // Saved at once, so a later retry does not pay for the same recording again.
    this.#save(report, 'transcript = :transcript', { transcript });
    return transcript;
  }

  #extractionInput(report: ReportRow, message: string): ExtractionInput {
    const scope = { room: report.room_id };
    const currentCase = this.#db.get<NonNullable<ExtractionInput['currentCase']>>(
      `SELECT v.place, v.condition, v.need, v.access_point_id AS accessPointId
       FROM cases c
       JOIN case_versions v
         ON v.case_id = c.id AND v.room_id = c.room_id AND v.version = c.current_version
       WHERE c.id = :case AND c.room_id = :room`,
      { ...scope, case: report.case_id },
    );
    const entrances = this.#db.all<AccessPointRow>(
      'SELECT * FROM access_points WHERE room_id = :room ORDER BY rowid',
      scope,
    );
    return {
      message,
      currentCase: currentCase ?? null,
      entrances: entrances.map(({ id, complex, name, aliases }) => ({
        id,
        complex,
        name,
        aliases: JSON.parse(aliases) as string[],
      })),
    };
  }

  #handleFailure(report: ReportRow, error: unknown): void {
    if (error instanceof SkipError) {
      this.#finish(report, 'skipped', error.message);
      return;
    }
    if (this.#stop.signal.aborted) return; // stop() puts it back in the queue
    const known = error instanceof ProviderError ? error : null;
    if (!known) logError(`AI job for ${report.id} failed`, error);
    if (known?.retryable && report.ai_attempts < MAX_ATTEMPTS) {
      const backoff = this.#config.aiRetryBaseMs * RETRY_FACTOR ** (report.ai_attempts - 1);
      const wait = Math.max(backoff, known.retryAfterMs);
      logInfo(`AI job for ${report.id}: ${known.code}, trying again in ${wait} ms`);
      this.#save(report, "ai_status = 'pending', ai_next_at = :next", {
        next: new Date(Date.now() + wait).toISOString(),
      });
      return;
    }
    logInfo(`AI job for ${report.id} gave up: ${known?.code ?? 'internal'}`);
    this.#finish(
      report,
      'failed',
      known?.code === 'no_speech' ? AI_MESSAGES.noSpeech : AI_MESSAGES.failed,
    );
  }
}
