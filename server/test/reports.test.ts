import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { CreateReportResponse, IntakeSync } from '../../shared/types.ts';
import {
  api,
  createRoom,
  errorCode,
  must,
  report,
  startServer,
  sync,
  type TestServer,
  typeErrors,
} from './helpers.ts';

let server: TestServer;
before(async () => {
  server = await startServer();
});
after(() => server.close());

test('a new room has the sample families, teams and entrances', async () => {
  const { tokens } = await createRoom(server);
  const state = await sync(server, tokens.coordinator);
  assert.deepEqual(
    state.cases.map((c) => [c.label, c.status]),
    [
      ['Family B', 'accepted'],
      ['Family C', 'accepted'],
    ],
  );
  assert.deepEqual(
    state.accessPoints.map((a) => a.name),
    ['East gate', 'West gate'],
  );
  const busy = state.assignments.map((a) => state.teams.find((t) => t.id === a.teamId)?.name);
  assert.deepEqual(busy, ['Team B', 'Team C']);
  assert.ok(state.assignments.every((a) => a.status === 'accepted' && !a.caseAckPending));
});

test('tokens are stored only as hashes', async () => {
  const { tokens } = await createRoom(server);
  const dump = JSON.stringify(server.db.all('SELECT * FROM access_tokens'));
  assert.ok(Buffer.from(tokens.coordinator, 'base64url').length >= 32);
  assert.ok(!dump.includes(tokens.coordinator) && !dump.includes(tokens.intake));
});

test('a typed report appears in the coordinator sync, and types match', async () => {
  const { tokens } = await createRoom(server);
  const sent = await report(server, tokens.intake, 'Hum flat 204 mein hain, madad chahiye', {
    label: 'Family D',
    need: 'evacuation',
  });
  assert.ok(sent.residentToken);
  const state = await sync(server, tokens.coordinator);
  const saved = must(state.reports[0]);
  assert.equal(saved.id, sent.reportId);
  assert.equal(saved.text, 'Hum flat 204 mein hain, madad chahiye');
  assert.equal(saved.reviewStatus, 'pending');
  assert.equal(saved.form?.need, 'evacuation');
  assert.deepEqual(saved.flags, ['time_unknown']);
  const kase = must(state.cases.find((c) => c.id === sent.caseId));
  assert.deepEqual([kase.label, kase.status, kase.currentVersion], ['Family D', 'new', 0]);
  const intake = await sync<IntakeSync>(server, tokens.intake);
  assert.deepEqual(Object.keys(intake).sort(), ['complexes', 'notice', 'revision', 'role']);
  assert.deepEqual(
    typeErrors([
      { type: 'CoordinatorSync', json: state },
      { type: 'IntakeSync', json: intake },
      { type: 'CreateReportResponse', json: sent },
    ]),
    [],
  );
});

test('the same eventId twice creates one report and one case', async () => {
  const { tokens } = await createRoom(server);
  const body = { eventId: randomUUID(), text: 'Help' };
  const send = () => api<CreateReportResponse>(server, tokens.intake, 'POST', '/reports', body);
  const results = await Promise.all([send(), send(), send()]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 200, 201]);
  assert.equal(new Set(results.map((r) => r.body.reportId)).size, 1);
  const state = await sync(server, tokens.coordinator);
  assert.equal(state.reports.length, 1);
  assert.equal(state.cases.length, 3);
});

test('an eventId of another sender is refused and leaks no token', async () => {
  const { tokens } = await createRoom(server);
  const eventId = randomUUID();
  await report(server, tokens.intake, 'Help', { eventId });
  const team = must(tokens.teams[0]).token;
  const result = await api(server, team, 'POST', '/reports', { eventId, text: 'Help' });
  assert.equal(result.status, 409);
  assert.equal(errorCode(result), 'event_id_used');
});

test('bad input gives 400 with a clear message', async () => {
  const { tokens } = await createRoom(server);
  const eventId = randomUUID();
  for (const body of [
    { eventId },
    { text: 'no id' },
    { eventId: 'short', text: 'x' },
    { eventId, text: 'x'.repeat(2001) },
    { eventId, text: 'x', observedAt: 'yesterday' },
  ]) {
    const result = await api(server, tokens.intake, 'POST', '/reports', body);
    assert.equal(result.status, 400, JSON.stringify(body).slice(0, 80));
  }
  assert.equal((await api(server, tokens.intake, 'POST', '/reports', { eventId, text: 'x'.repeat(40_000) })).status, 413);
  assert.equal((await sync(server, tokens.coordinator)).reports.length, 0);
});

test('an observation time in the future counts as unknown', async () => {
  const { tokens } = await createRoom(server);
  const observedAt = new Date(Date.now() + 3_600_000).toISOString();
  await report(server, tokens.intake, 'Help', { observedAt });
  const saved = must((await sync(server, tokens.coordinator)).reports[0]);
  assert.equal(saved.observedAt, null);
});

test('missing and wrong tokens get 401', async () => {
  assert.equal((await api(server, null, 'GET', '/sync')).status, 401);
  assert.equal((await api(server, 'x'.repeat(43), 'GET', '/sync')).status, 401);
});

test('sync answers 304 until something changes', async () => {
  const { tokens } = await createRoom(server);
  const first = await api(server, tokens.coordinator, 'GET', '/sync');
  const headers = { 'If-None-Match': must(first.headers.get('etag')) };
  assert.equal((await api(server, tokens.coordinator, 'GET', '/sync', undefined, headers)).status, 304);
  assert.equal((await api(server, tokens.intake, 'GET', '/sync', undefined, headers)).status, 200);
  await report(server, tokens.intake, 'Help');
  assert.equal((await api(server, tokens.coordinator, 'GET', '/sync', undefined, headers)).status, 200);
});
