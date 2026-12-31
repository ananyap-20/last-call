// Problems and missing tests found in the final review.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, test } from 'node:test';
import type { CreateReportResponse, ResidentSync, TeamSync } from '../../shared/types.ts';
import { AI_MESSAGES } from '../src/reports.ts';
import { type FakeProvider, makeWav, proposal, startFakeProvider } from './fake-provider.ts';
import {
  api, errorCode, must, ok, openRoom, report, sendAudio, settled, startServer, sync, type TestServer, until,
} from './helpers.ts';

let fake: FakeProvider;
let server: TestServer;
beforeEach(async () => {
  fake = await startFakeProvider();
  server = await startServer();
});
afterEach(async () => {
  await server.close();
  await fake.close();
});

async function withAi(overrides: Parameters<typeof startServer>[0] = {}): Promise<void> {
  await server.close();
  server = await startServer({
    llm: fake.provider, speech: fake.provider, speechMinIntervalMs: 0, aiRetryBaseMs: 5, ...overrides,
  });
}

test('a building name written another way never drops the entrance or its warnings', async () => {
  const room = await openRoom(server);
  const { caseId, residentToken } = await room.addFamily({ label: 'D', entrance: 'East gate' });
  await room.assignAndAccept(caseId, 'Team A');
  await room.block(await room.entrance('East gate'));
  for (const complex of ['Shanti', 'शांति रेसिडेंसी', 'shanti  residency']) {
    await room.updateFamily(residentToken, caseId, { complex });
    assert.equal(must((await room.teamView('Team A'))[0]).warnings.length, 1, complex);
    assert.equal((await room.caseById(caseId)).complex, 'Shanti Residency');
  }
  const patch = (body: object) => api(server, room.coordinator, 'PATCH', `/cases/${caseId}`, body);
  assert.equal(errorCode(await patch({ complex: 'Shanti' })), 'entrance_mismatch');
  // Choosing "no entrance" is a clear decision, and the family is then marked.
  assert.equal((await patch({ complex: 'Shanti', accessPointId: null })).status, 200);
  assert.equal((await room.caseById(caseId)).entranceCheck, 'entrance_unknown_check_manually');
});

test('moving to another known building drops the old entrance', async () => {
  const room = await openRoom(server);
  await ok(server, room.coordinator, 'POST', '/access-points', { complex: 'Ganga Heights', name: 'Main gate' });
  const { caseId, residentToken } = await room.addFamily({ label: 'D', entrance: 'East gate' });
  await room.updateFamily(residentToken, caseId, { complex: 'ganga heights' });
  const moved = await room.caseById(caseId);
  assert.deepEqual([moved.complex, moved.accessPointId], ['Ganga Heights', null]);
});

test('closing a case does not tell the family that no team came', async () => {
  const room = await openRoom(server);
  const { caseId, residentToken } = await room.addFamily({ label: 'D' });
  await room.assignAndAccept(caseId, 'Team A');
  await room.assign(caseId, 'Team B');
  await ok(server, room.coordinator, 'PATCH', `/cases/${caseId}`, { status: 'closed' });
  const view = await sync<ResidentSync>(server, residentToken);
  assert.deepEqual([view.case.teamAccepted, view.case.teams], [true, ['Team A']]);
});

test('an update without a time does not hide that a later message is old', async () => {
  const room = await openRoom(server);
  const { caseId, residentToken } = await room.addFamily({ label: 'D' });
  await room.updateFamily(residentToken, caseId, { place: 'Terrace' }, '2026-01-01T12:00:00.000Z');
  const undated = await report(server, residentToken, 'Very cold');
  await room.review(undated.reportId, {
    decision: 'confirm', kind: 'household_update', baseVersion: 2, condition: 'Cold',
  });
  const late = await report(server, residentToken, 'Lobby', { observedAt: '2026-01-01T09:00:00.000Z' });
  const shown = must((await room.state()).reports.find((r) => r.id === late.reportId));
  assert.deepEqual(shown.flags, ['older_than_current']);
});

test('a team that has not accepted yet sees the latest brief, not an update alert', async () => {
  const room = await openRoom(server);
  const { caseId, residentToken } = await room.addFamily({ label: 'D' });
  await room.assign(caseId, 'Team A');
  await room.updateFamily(residentToken, caseId, { place: 'Terrace' });
  const { case: brief } = must((await room.teamView('Team A'))[0]);
  assert.deepEqual([brief.place, brief.needsAck], ['Terrace', false]);
});

test('an intake retry returns a working family link, and old links are limited', async () => {
  const room = await openRoom(server);
  const body = { eventId: randomUUID(), text: 'Help' };
  const links: string[] = [];
  for (let i = 0; i < 8; i++) {
    const sent = await ok<CreateReportResponse>(server, room.intake, 'POST', '/reports', body);
    links.push(must(sent.residentToken));
  }
  const view = await sync<ResidentSync>(server, must(links.at(-1)));
  assert.equal(view.messages[0]?.text, 'Help');
  const working = await Promise.all(links.map((link) => api(server, link, 'GET', '/sync')));
  assert.equal(working.filter((r) => r.status === 200).length, 5);
});

test('new links do not give extra writes, and reset is limited too', async () => {
  await server.close();
  server = await startServer({ writesPerMinutePerToken: 3 });
  const room = await openRoom(server);
  const body = { eventId: randomUUID(), text: 'Help' };
  const send = () => ok<CreateReportResponse>(server, room.intake, 'POST', '/reports', body);
  const [one, two] = [must((await send()).residentToken), must((await send()).residentToken)];
  const statuses = [];
  for (const link of [one, two, one, two]) {
    statuses.push((await api(server, link, 'POST', '/reports', { eventId: randomUUID(), text: 'x' })).status);
  }
  assert.deepEqual(statuses, [201, 201, 201, 429]);
  const resets = [];
  for (let i = 0; i < 4; i++) resets.push((await api(server, room.coordinator, 'POST', '/rooms/reset')).status);
  assert.deepEqual(resets, [200, 200, 200, 429]);
});

test('a wrong size in the WAV header does not get around the time limit', async () => {
  const room = await openRoom(server);
  const wav = makeWav(40);
  wav.writeUInt32LE(100, 40);
  const result = await sendAudio(server, room.intake, wav);
  assert.equal(errorCode(result), 'audio_too_long');
});

test('a broken upload is a 400', async () => {
  const room = await openRoom(server);
  const response = await fetch(`${server.url}/api/reports`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${room.intake}`, 'Content-Type': 'multipart/form-data; boundary=x' },
    body: '--x\r\nContent-Disposition: form-data; name="audio"; filename="a.wav"\r\n\r\nRIFF',
  });
  assert.equal(response.status, 400);
});

test('when the disk is nearly full, recordings stop but typed reports still work', async () => {
  const { tokens } = await openRoom(server);
  server.config.minFreeDiskBytes = Number.MAX_SAFE_INTEGER;
  const refused = await sendAudio(server, tokens.intake, makeWav(1));
  assert.deepEqual([refused.status, errorCode(refused)], [503, 'server_full']);
  assert.equal((await api(server, null, 'POST', '/rooms')).status, 503);
  assert.ok((await report(server, tokens.intake, 'Help')).reportId);
});

test('a full room stays fast to read', async () => {
  const room = await openRoom(server);
  const { caseId } = await room.addFamily({ label: 'D' });
  const add = server.db;
  add.tx(() => {
    for (let i = 2; i <= 200; i++) {
      add.run(
        `INSERT INTO case_versions (case_id, version, room_id, place, confirmed_at)
         VALUES (:c, :v, :r, :p, '2026-01-01T10:00:00.000Z')`,
        { c: caseId, v: i, r: room.roomId, p: `Flat ${i}` },
      );
    }
    for (let i = 0; i < 400; i++) {
      add.run(
        `INSERT INTO reports (id, room_id, event_id, case_id, source_role, original_text, received_at, ai_status)
         VALUES (:id, :r, :id, :c, 'coordinator', :t, '2026-01-01T10:00:00.000Z', 'skipped')`,
        { id: `rep_${i}`, r: room.roomId, c: caseId, t: 'word '.repeat(400) },
      );
    }
  });
  const start = performance.now();
  await room.state();
  const ms = performance.now() - start;
  assert.ok(ms < 1500, `took ${Math.round(ms)} ms`);
});

test('a family cannot get endless versions', async () => {
  const room = await openRoom(server);
  const { caseId } = await room.addFamily({ label: 'D' });
  server.db.run('UPDATE cases SET current_version = 200 WHERE id = :id AND room_id = :room', {
    id: caseId, room: room.roomId,
  });
  const result = await api(server, room.coordinator, 'PATCH', `/cases/${caseId}`, { need: 'food' });
  assert.deepEqual([result.status, errorCode(result)], [429, 'too_many_versions']);
});

for (const action of ['reset', 'reject'] as const) {
  test(`after a ${action} during voice to text, the words are not sent to the LLM`, async () => {
    await withAi();
    const room = await openRoom(server);
    let release = () => {};
    const waiting = new Promise<void>((resolve) => (release = resolve));
    fake.reply = async (request) => {
      if (!request.path.endsWith('/transcriptions')) return proposal({});
      await waiting;
      return { json: { text: 'Private words' } };
    };
    const { body } = await sendAudio(server, room.intake, makeWav(1));
    await until(async () => fake.requests.length, (n) => n === 1);
    if (action === 'reset') await ok(server, room.coordinator, 'POST', '/rooms/reset');
    else await room.review(body.reportId, { decision: 'reject' });
    release();
    await new Promise((resolve) => setTimeout(resolve, 150)); // time for a wrong second call
    assert.equal(fake.requests.length, 1);
    assert.equal((await room.state()).ai.callsUsed, 1);
  });
}

test('a report that was reviewed during an AI call is not tried again', async () => {
  await withAi();
  const room = await openRoom(server);
  let release = () => {};
  const waiting = new Promise<void>((resolve) => (release = resolve));
  fake.reply = async () => {
    await waiting;
    return { status: 503 };
  };
  const sent = await report(server, room.intake, 'Help');
  await until(async () => fake.requests.length, (n) => n === 1);
  await room.review(sent.reportId, { decision: 'reject' });
  release();
  assert.equal((await settled(server, room.coordinator, sent.reportId)).aiStatus, 'skipped');
  assert.equal(fake.requests.length, 1);
});

test('all rooms together have an hourly AI limit', async () => {
  await withAi({ aiCallsPerHour: 1 });
  const [one, two] = [await openRoom(server), await openRoom(server)];
  const first = await report(server, one.intake, 'Help');
  await settled(server, one.coordinator, first.reportId);
  const second = await report(server, two.intake, 'Help');
  const result = await settled(server, two.coordinator, second.reportId);
  assert.deepEqual([result.aiStatus, result.aiMessage], ['skipped', AI_MESSAGES.busy]);
  assert.equal(fake.requests.length, 1);
});

test('a room that used little AI goes before a busy room', async () => {
  await withAi({ aiConcurrency: 1 });
  const [busy, quiet] = [await openRoom(server), await openRoom(server)];
  let release = () => {};
  const waiting = new Promise<void>((resolve) => (release = resolve));
  fake.reply = async () => {
    await waiting;
    return proposal({});
  };
  for (const text of ['busy 1', 'busy 2', 'busy 3']) await report(server, busy.intake, text);
  await until(async () => fake.requests.length, (n) => n === 1);
  const last = await report(server, quiet.intake, 'quiet 1');
  release();
  await settled(server, quiet.coordinator, last.reportId);
  assert.match(must(fake.requests[1]).body, /quiet 1/);
  assert.ok((await sync<TeamSync>(server, quiet.team('Team A').token)).team);
});
