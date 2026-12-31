import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { ROOT_DIR, loadConfig } from '../src/config.ts';
import { api, createRoom, errorCode, startServer, typeErrors } from './helpers.ts';

const SAMPLES = path.join(ROOT_DIR, 'docs', 'samples');
const SAMPLE_TYPES: Record<string, string> = {
  'create-room.json': 'CreateRoomResponse',
  'create-report.json': 'CreateReportResponse',
  'error.json': 'ApiError',
  'sync-intake.json': 'IntakeSync',
  'sync-coordinator.json': 'CoordinatorSync',
  'sync-team.json': 'TeamSync',
  'sync-resident.json': 'ResidentSync',
};

test('every sample file matches its type in shared/types.ts', () => {
  assert.deepEqual(readdirSync(SAMPLES).sort(), Object.keys(SAMPLE_TYPES).sort());
  const values = Object.entries(SAMPLE_TYPES).map(([file, type]) => ({
    type,
    json: JSON.parse(readFileSync(path.join(SAMPLES, file), 'utf8')) as unknown,
  }));
  assert.deepEqual(typeErrors(values), []);
});

test('the type check notices a wrong sample', () => {
  const wrong = { ok: true, database: 'yes', speech: false, llm: false };
  assert.equal(typeErrors([{ type: 'HealthResponse', json: wrong }]).length, 1);
});

test('health reports the database and missing AI keys', async (t) => {
  const server = await startServer();
  t.after(() => server.close());
  const response = await fetch(`${server.url}/api/health`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, database: true, speech: false, llm: false });
});

test('an unknown API address returns the standard error', async (t) => {
  const server = await startServer();
  t.after(() => server.close());
  const { tokens } = await createRoom(server);
  const response = await api(server, tokens.intake, 'GET', '/nothing');
  assert.equal(response.status, 404);
  assert.equal(errorCode(response), 'not_found');
});

test('invalid settings name the variable but not its value', () => {
  assert.throws(
    () => loadConfig({ LLM_BASE_URL: 'secret-looking-value' }),
    (error: Error) => /LLM_BASE_URL/.test(error.message) && !/secret/.test(error.message),
  );
});

test('a provider counts as configured only when all three values are set', () => {
  const partial = loadConfig({ LLM_BASE_URL: 'https://example.test/v1', LLM_API_KEY: 'x' });
  assert.equal(partial.llm, null);
});
