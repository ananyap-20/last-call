import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import ts from 'typescript';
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
