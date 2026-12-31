import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import type {
  ApiError,
  AssignmentResponse,
  CoordinatorAssignment,
  CoordinatorCase,
  CoordinatorSync,
  CreateReportResponse,
  CreateRoomResponse,
  ReviewResponse,
  TeamAssignment,
  TeamSync,
} from '../../shared/types.ts';
import { AiWorker } from '../src/ai/worker.ts';
import { createApp } from '../src/app.ts';
import { type Config, loadConfig, ROOT_DIR } from '../src/config.ts';
import { Db } from '../src/db.ts';

export interface TestServer {
  url: string;
  config: Config;
  db: Db;
  worker: AiWorker;
  close(): Promise<void>;
}

/** Starts the real app on a random port with a temporary database. */
export async function startServer(overrides: Partial<Config> = {}): Promise<TestServer> {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'last-call-test-'));
  mkdirSync(path.join(dataDir, 'audio'));
  const config: Config = { ...loadConfig({}), dataDir, roomsPerHourPerIp: 1000, ...overrides };
  const db = new Db(path.join(dataDir, 'test.db'));
  const worker = new AiWorker(db, config);
  worker.start();
  const app = createApp({ config, db, kickAi: worker.kick });
  const server = await new Promise<Server>((resolve) => {
    const started = app.listen(0, '127.0.0.1', () => resolve(started));
  });
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    config,
    db,
    worker,
    async close() {
      await worker.stop();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      db.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

/**
 * Checks JSON against a type in shared/types.ts with the real TypeScript compiler.
 * Returns the compiler messages, so an empty list means it matches.
 */
export function typeErrors(values: { type: string; json: unknown }[]): string[] {
  const file = path.join(ROOT_DIR, 'shared', '__check__.ts');
  const names = [...new Set(values.map((value) => value.type))].join(', ');
  const source = [
    `import type { ${names} } from './types.ts';`,
    ...values.map(({ type, json }, i) => `export const v${i}: ${type} = ${JSON.stringify(json)};`),
  ].join('\n');
  const options: ts.CompilerOptions = {
    strict: true,
    noEmit: true,
    allowImportingTsExtensions: true,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    target: ts.ScriptTarget.ES2022,
    types: [],
  };
  const host = ts.createCompilerHost(options);
  const { getSourceFile, fileExists, readFile } = host;
  host.getSourceFile = (name, languageVersion, ...rest) =>
    path.resolve(name) === file
      ? ts.createSourceFile(name, source, languageVersion)
      : getSourceFile(name, languageVersion, ...rest);
  host.fileExists = (name) => path.resolve(name) === file || fileExists(name);
  host.readFile = (name) => (path.resolve(name) === file ? source : readFile(name));
  const program = ts.createProgram([file], options, host);
  return ts
    .getPreEmitDiagnostics(program)
    .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, ' '));
}

export interface ApiResult<T = unknown> {
  status: number;
  body: T;
  headers: Headers;
}

export async function api<T = unknown>(
  server: TestServer,
  token: string | null,
  method: string,
  url: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<ApiResult<T>> {
  const response = await fetch(`${server.url}/api${url}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return {
    status: response.status,
    body: (text ? JSON.parse(text) : null) as T,
    headers: response.headers,
  };
}

/** Like api(), but fails the test when the server refuses. */
export async function ok<T>(...args: Parameters<typeof api>): Promise<T> {
  const result = await api<T>(...args);
  assert.ok(result.status < 300, `${args[2]} ${args[3]}: ${JSON.stringify(result.body)}`);
  return result.body;
}

export const errorCode = (result: ApiResult): string => (result.body as ApiError).error.code;

export const createRoom = (server: TestServer): Promise<CreateRoomResponse> =>
  ok(server, null, 'POST', '/rooms');

export const sync = <T = CoordinatorSync>(server: TestServer, token: string): Promise<T> =>
  ok(server, token, 'GET', '/sync');

export const report = (
  server: TestServer,
  token: string,
  text: string,
  extra: Record<string, unknown> = {},
): Promise<CreateReportResponse> =>
  ok(server, token, 'POST', '/reports', { eventId: randomUUID(), text, ...extra });

/** Array item that must exist. */
export function must<T>(value: T | undefined | null, what = 'value'): T {
  assert.ok(value !== undefined && value !== null, `${what} is missing`);
  return value;
}

/** One room with short names for the actions that tests repeat. All of it is real HTTP. */
export async function openRoom(server: TestServer) {
  const { tokens, roomId } = await createRoom(server);
  const team = (name: string) => must(tokens.teams.find((t) => t.name === name));
  const { coordinator, intake } = tokens;
  const state = () => sync(server, coordinator);

  const caseById = async (id: string): Promise<CoordinatorCase> =>
    must((await state()).cases.find((c) => c.id === id));
  const entrance = async (name: string): Promise<string> =>
    must((await state()).accessPoints.find((a) => a.name === name)).id;
  const review = (reportId: string, body: Record<string, unknown>): Promise<ReviewResponse> =>
    ok(server, coordinator, 'POST', `/reports/${reportId}/review`, body);
  const assign = (caseId: string, teamName: string): Promise<AssignmentResponse> =>
    ok(server, coordinator, 'POST', '/assignments', { caseId, teamId: team(teamName).teamId });
  const setStatus = (teamName: string, id: string, body: Record<string, unknown>) =>
    ok<AssignmentResponse>(server, team(teamName).token, 'PATCH', `/assignments/${id}`, body);

  /** Resident asks, coordinator confirms. */
  const addFamily = async (fields: {
    label: string;
    place?: string;
    entrance?: string;
    complex?: string;
  }) => {
    const sent = await report(server, intake, 'Madad chahiye', {
      observedAt: '2026-01-01T10:00:00.000Z',
    });
    const caseId = must(sent.caseId);
    await review(sent.reportId, {
      decision: 'confirm',
      kind: 'new_request',
      baseVersion: 0,
      label: fields.label,
      need: 'evacuation',
      place: fields.place ?? 'Flat 204',
      ...(fields.complex ? { complex: fields.complex } : {}),
      ...(fields.entrance ? { accessPointId: await entrance(fields.entrance) } : {}),
    });
    return { caseId, residentToken: must(sent.residentToken) };
  };

  /** A follow-up from the family that the coordinator confirms. */
  const updateFamily = async (
    residentToken: string,
    caseId: string,
    changes: Record<string, unknown>,
    observedAt = '2026-01-01T11:00:00.000Z',
  ) => {
    const sent = await report(server, residentToken, 'Update', { observedAt });
    return review(sent.reportId, {
      decision: 'confirm',
      kind: 'household_update',
      baseVersion: (await caseById(caseId)).currentVersion,
      ...changes,
    });
  };

  const assignAndAccept = async (caseId: string, teamName: string): Promise<string> => {
    const { id } = await assign(caseId, teamName);
    await setStatus(teamName, id, { status: 'accepted' });
    return id;
  };

  const block = (accessPointId: string, transportMode = 'van', description = 'Tree fallen') =>
    ok<{ id: string; version: number }>(server, coordinator, 'POST', '/warnings', {
      accessPointId,
      transportMode,
      description,
    });

  const teamView = async (name: string): Promise<TeamAssignment[]> =>
    (await sync<TeamSync>(server, team(name).token)).assignments;

  /** Labels of families with an unread household update, and unread warnings, for one team. */
  const alerts = async (name: string) => {
    const assignments = await teamView(name);
    return {
      updates: assignments.filter((a) => a.case.needsAck).map((a) => a.case.label),
      warnings: assignments.flatMap((a) =>
        a.warnings.filter((w) => w.needsAck).map((w) => `${a.case.label}: ${w.text}`),
      ),
    };
  };

  const ack = (teamName: string, assignmentId: string, itemType: string, itemId: string, version: number) =>
    api(server, team(teamName).token, 'POST', '/acks', { assignmentId, itemType, itemId, version });

  const assignmentOf = async (id: string): Promise<CoordinatorAssignment> =>
    must((await state()).assignments.find((a) => a.id === id));

  return {
    roomId, tokens, coordinator, intake, team, state, caseById, entrance, review, assign,
    setStatus, addFamily, updateFamily, assignAndAccept, block, teamView, alerts, ack, assignmentOf,
  };
}

/** Asks again until the condition holds. */
export async function until<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 5000;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    assert.ok(Date.now() < deadline, `timed out, last value: ${JSON.stringify(value).slice(0, 500)}`);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

/** Waits until AI has finished with a report, whatever the result. */
export const settled = async (server: TestServer, coordinator: string, reportId: string) =>
  until(
    async () => must((await sync(server, coordinator)).reports.find((r) => r.id === reportId)),
    (r) => r.aiStatus !== 'pending' && r.aiStatus !== 'processing',
  );

export async function sendAudio(
  server: TestServer,
  token: string,
  wav: Uint8Array,
  fields: Record<string, string> = {},
  fileName = 'recording.wav',
): Promise<ApiResult<CreateReportResponse>> {
  const form = new FormData();
  for (const [key, value] of Object.entries({ eventId: randomUUID(), ...fields })) form.append(key, value);
  form.append('audio', new Blob([Uint8Array.from(wav)]), fileName);
  const response = await fetch(`${server.url}/api/reports`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  return {
    status: response.status,
    body: (await response.json()) as CreateReportResponse,
    headers: response.headers,
  };
}
