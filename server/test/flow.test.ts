import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { CoordinatorSync, ResidentSync, TeamSync } from '../../shared/types.ts';
import {
  api,
  errorCode,
  must,
  ok,
  openRoom,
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

test('report, confirm, assign, accept, on site, outcome and close, all without AI', async () => {
  const room = await openRoom(server);
  const sent = await report(server, room.intake, 'Hum flat 204 mein hain');
  const caseId = must(sent.caseId);
  const residentToken = must(sent.residentToken);
  const resident = () => sync<ResidentSync>(server, residentToken);

  const waiting = must((await room.state()).reports[0]);
  assert.equal(waiting.aiStatus, 'skipped');
  assert.match(must(waiting.aiMessage), /fill manually/);
  assert.deepEqual((await resident()).case.reviewed, false);

  const early = await api(server, room.coordinator, 'POST', '/assignments', {
    caseId,
    teamId: room.team('Team A').teamId,
  });
  assert.deepEqual([early.status, errorCode(early)], [409, 'not_reviewed']);

  await room.review(sent.reportId, {
    decision: 'confirm',
    kind: 'new_request',
    baseVersion: 0,
    label: 'Family D',
    need: 'evacuation',
    place: 'Flat 204',
    accessPointId: await room.entrance('East gate'),
  });
  const kase = await room.caseById(caseId);
  assert.deepEqual([kase.status, kase.currentVersion, kase.complex], ['reviewed', 1, 'Shanti Residency']);
  assert.equal((await resident()).case.reviewed, true);

  const { id } = await room.assign(caseId, 'Team A');
  assert.equal((await room.caseById(caseId)).status, 'assigned');
  assert.equal((await resident()).case.teamAccepted, false);

  const steps: [Record<string, unknown>, string][] = [
    [{ status: 'accepted', caseVersion: 1 }, 'accepted'],
    [{ status: 'on_site' }, 'on_site'],
    [{ status: 'done', outcome: 'Moved to the shelter' }, 'outcome_reported'],
  ];
  for (const [body, status] of steps) {
    await room.setStatus('Team A', id, body);
    assert.equal((await room.caseById(caseId)).status, status);
  }
  const view = await resident();
  assert.deepEqual([view.case.teamAccepted, view.case.teams], [true, ['Team A']]);
  assert.ok(!JSON.stringify(view).includes('Moved to the shelter'), 'the outcome is internal');

  await ok(server, room.coordinator, 'PATCH', `/cases/${caseId}`, { status: 'closed' });
  assert.equal((await room.caseById(caseId)).status, 'closed');
  assert.deepEqual(typeErrors([{ type: 'ResidentSync', json: await resident() }]), []);
});

test('live team and coordinator replies match the shared types', async () => {
  const room = await openRoom(server);
  const { caseId, residentToken } = await room.addFamily({ label: 'Family D', entrance: 'East gate' });
  await room.assignAndAccept(caseId, 'Team A');
  await room.updateFamily(residentToken, caseId, { place: 'Terrace' });
  await room.block(await room.entrance('East gate'));
  const team = await sync<TeamSync>(server, room.team('Team A').token);
  const coordinator = await sync<CoordinatorSync>(server, room.coordinator);
  assert.ok(must(team.assignments[0]).warnings.length > 0);
  assert.deepEqual(
    typeErrors([
      { type: 'TeamSync', json: team },
      { type: 'CoordinatorSync', json: coordinator },
    ]),
    [],
  );
});

test('declining returns the case to reviewed, unless another team is active', async () => {
  const room = await openRoom(server);
  const { caseId } = await room.addFamily({ label: 'Family D' });
  const a = await room.assign(caseId, 'Team A');
  const b = await room.assignAndAccept(caseId, 'Team B');
  await room.setStatus('Team A', a.id, { status: 'declined' });
  assert.equal((await room.caseById(caseId)).status, 'accepted');
  await room.setStatus('Team B', b, { status: 'declined' });
  assert.equal((await room.caseById(caseId)).status, 'reviewed');
  assert.equal((await room.teamView('Team A')).length, 0);
  await room.assign(caseId, 'Team A');
  assert.equal((await room.caseById(caseId)).status, 'assigned');
});

test('impossible status changes are rejected and repeats are harmless', async () => {
  const room = await openRoom(server);
  const { caseId } = await room.addFamily({ label: 'Family D' });
  const { id } = await room.assign(caseId, 'Team A');
  const patch = (body: unknown) =>
    api(server, room.team('Team A').token, 'PATCH', `/assignments/${id}`, body);
  assert.equal(errorCode(await patch({ status: 'on_site' })), 'invalid_status');
  assert.equal((await patch({ status: 'closed' })).status, 400);
  assert.equal((await patch({ status: 'accepted' })).status, 200);
  assert.equal((await patch({ status: 'accepted' })).status, 200);
  assert.equal((await patch({ status: 'on_site' })).status, 200);
  assert.equal(errorCode(await patch({ status: 'done' })), 'outcome_required');
  assert.equal(errorCode(await patch({ status: 'declined' })), 'invalid_status');
  const again = await api(server, room.coordinator, 'POST', '/assignments', {
    caseId,
    teamId: room.team('Team A').teamId,
  });
  assert.equal(errorCode(again), 'already_assigned');
});

test('two reviews from the same base version: one succeeds, one gets 409', async () => {
  const room = await openRoom(server);
  const { caseId, residentToken } = await room.addFamily({ label: 'Family D' });
  const first = await report(server, residentToken, 'Ab terrace par hain');
  const second = await report(server, residentToken, 'Ab lobby mein hain');
  const send = (id: string, place: string) =>
    api(server, room.coordinator, 'POST', `/reports/${id}/review`, {
      decision: 'confirm',
      kind: 'household_update',
      baseVersion: 1,
      place,
    });
  const results = await Promise.all([
    send(first.reportId, 'Terrace'),
    send(second.reportId, 'Lobby'),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  const kase = await room.caseById(caseId);
  assert.equal(kase.currentVersion, 2);
  const pending = (await room.state()).reports.filter((r) => r.reviewStatus === 'pending');
  assert.equal(pending.length, 1, 'the refused review changed nothing');
});

test('a confirmed update keeps what the message did not mention, and old versions stay', async () => {
  const room = await openRoom(server);
  const { caseId, residentToken } = await room.addFamily({ label: 'Family D', entrance: 'East gate' });
  await room.updateFamily(residentToken, caseId, { place: null, condition: 'Water rising' });
  const kase = await room.caseById(caseId);
  assert.deepEqual(
    kase.versions.map((v) => [v.version, v.place, v.condition]),
    [
      [1, 'Flat 204', null],
      [2, 'Flat 204', 'Water rising'],
    ],
  );
  assert.equal(kase.accessPointId, await room.entrance('East gate'));
});

test('rejecting changes nothing, and a report is reviewed only once', async () => {
  const room = await openRoom(server);
  const { caseId, residentToken } = await room.addFamily({ label: 'Family D' });
  const sent = await report(server, residentToken, 'Galti se bheja');
  await room.review(sent.reportId, { decision: 'reject' });
  assert.equal((await room.caseById(caseId)).currentVersion, 1);
  const again = await api(server, room.coordinator, 'POST', `/reports/${sent.reportId}/review`, {
    decision: 'reject',
  });
  assert.equal(errorCode(again), 'already_reviewed');
});

test('families are never linked by guesswork', async () => {
  const room = await openRoom(server);
  const { caseId } = await room.addFamily({ label: 'Family D' });
  const same = await report(server, room.intake, 'Madad chahiye');
  assert.notEqual(same.caseId, caseId);
  const call = await report(server, room.coordinator, 'Phone call about Family D');
  assert.equal(call.caseId, null);
  const review = (body: Record<string, unknown>) =>
    api(server, room.coordinator, 'POST', `/reports/${call.reportId}/review`, {
      decision: 'confirm',
      kind: 'household_update',
      place: 'Terrace',
      ...body,
    });
  assert.equal(errorCode(await review({})), 'case_required');
  assert.equal(errorCode(await review({ caseId })), 'base_version_required');
  assert.equal((await review({ caseId, baseVersion: 1 })).status, 200);
  const caller = await report(server, room.coordinator, 'New family on the phone');
  const created = await room.review(caller.reportId, {
    decision: 'confirm',
    kind: 'new_request',
    label: 'Family E',
  });
  assert.equal((await room.caseById(must(created.caseId))).label, 'Family E');
});

test('a closed case needs an explicit reopen', async () => {
  const room = await openRoom(server);
  const { caseId, residentToken } = await room.addFamily({ label: 'Family D' });
  const assignment = await room.assignAndAccept(caseId, 'Team A');
  await ok(server, room.coordinator, 'PATCH', `/cases/${caseId}`, { status: 'closed' });
  assert.equal((await room.assignmentOf(assignment)).status, 'cancelled');
  const sent = await report(server, residentToken, 'Paani phir se badh raha hai');
  const url = `/reports/${sent.reportId}/review`;
  const body = { decision: 'confirm', kind: 'household_update', baseVersion: 1, place: 'Terrace' };
  assert.equal(errorCode(await api(server, room.coordinator, 'POST', url, body)), 'case_closed');
  await ok(server, room.coordinator, 'POST', url, { ...body, reopen: true });
  assert.equal((await room.caseById(caseId)).status, 'reviewed');
  const patch = await api(server, room.team('Team A').token, 'PATCH', `/cases/${caseId}`, { status: 'closed' });
  assert.equal(patch.status, 403, 'only a coordinator can close');
});

test('unreachable families stay visible, and more help can be marked', async () => {
  const room = await openRoom(server);
  const { caseId } = await room.addFamily({ label: 'Family D' });
  await room.assignAndAccept(caseId, 'Team A');
  await ok(server, room.coordinator, 'PATCH', `/cases/${caseId}`, { unreachable: true, needsMoreHelp: true });
  const kase = await room.caseById(caseId);
  assert.deepEqual([kase.unreachable, kase.needsMoreHelp, kase.status], [true, true, 'accepted']);
  assert.equal(must((await room.teamView('Team A'))[0]).case.unreachable, true);
});

test('a team sees and changes only its own cases', async () => {
  const room = await openRoom(server);
  const { caseId } = await room.addFamily({ label: 'Family D' });
  const id = await room.assignAndAccept(caseId, 'Team A');
  const teamB = room.team('Team B').token;
  const view = JSON.stringify(await sync(server, teamB));
  assert.ok(!view.includes('Family D') && !view.includes('Family C') && !view.includes(caseId));
  const attempts = [
    api(server, teamB, 'PATCH', `/assignments/${id}`, { status: 'on_site' }),
    room.ack('Team B', id, 'case', caseId, 1),
    api(server, teamB, 'POST', '/reports', { eventId: 'e'.repeat(20), text: 'x', assignmentId: id }),
  ];
  for (const attempt of attempts) assert.equal((await attempt).status, 404);
  assert.equal((await room.assignmentOf(id)).status, 'accepted');
});

test('a resident sees only their own case', async () => {
  const room = await openRoom(server);
  const mine = await room.addFamily({ label: 'Family D' });
  const other = await room.addFamily({ label: 'Family E', place: 'Flat 999' });
  const a = await room.assignAndAccept(mine.caseId, 'Team A');
  await report(server, room.team('Team A').token, 'Internal crew note', { assignmentId: a });
  const view = await sync<ResidentSync>(server, mine.residentToken);
  const text = JSON.stringify(view);
  for (const secret of ['Family B', 'Family E', 'Flat 999', other.caseId, 'Internal crew note', 'token']) {
    assert.ok(!text.includes(secret), secret);
  }
  assert.equal(view.messages.length, 1);
  // A caseId in the body must not move the message to another family.
  const sent = await report(server, mine.residentToken, 'Hello', { caseId: other.caseId });
  assert.equal(sent.caseId, mine.caseId);
});

test('each role can only use its own actions', async () => {
  const room = await openRoom(server);
  const { residentToken } = await room.addFamily({ label: 'Family D' });
  const coordinatorOnly: [string, string][] = [
    ['POST', '/reports/x/review'],
    ['POST', '/access-points'],
    ['POST', '/assignments'],
    ['PATCH', '/cases/x'],
    ['POST', '/warnings'],
    ['PATCH', '/warnings/x'],
  ];
  for (const token of [room.intake, residentToken, room.team('Team A').token]) {
    for (const [method, url] of coordinatorOnly) {
      assert.equal((await api(server, token, method, url, {})).status, 403, `${method} ${url}`);
    }
  }
  for (const token of [room.intake, residentToken, room.coordinator]) {
    assert.equal((await api(server, token, 'POST', '/acks', {})).status, 403);
    assert.equal((await api(server, token, 'PATCH', '/assignments/x', {})).status, 403);
  }
});
