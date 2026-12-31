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
  CoordinatorSync,
  CreateReportResponse,
  CreateRoomResponse,
} from '../../shared/types.ts';
import { createApp } from '../src/app.ts';
import { type Config, loadConfig, ROOT_DIR } from '../src/config.ts';
import { Db } from '../src/db.ts';

export interface TestServer {
  url: string;
  config: Config;
  db: Db;
  close(): Promise<void>;
}

/** Starts the real app on a random port with a temporary database. */
export async function startServer(overrides: Partial<Config> = {}): Promise<TestServer> {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'last-call-test-'));
  mkdirSync(path.join(dataDir, 'audio'));
  const config: Config = { ...loadConfig({}), dataDir, ...overrides };
  const db = new Db(path.join(dataDir, 'test.db'));
  const app = createApp({ config, db });
  const server = await new Promise<Server>((resolve) => {
    const started = app.listen(0, '127.0.0.1', () => resolve(started));
  });
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    config,
    db,
    async close() {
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
