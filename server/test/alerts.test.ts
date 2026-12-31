import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { AccessPoint } from '../../shared/types.ts';
import { api, errorCode, must, ok, openRoom, report, startServer, type TestServer } from './helpers.ts';

let server: TestServer;
before(async () => {
  server = await startServer();
});
after(() => server.close());

const NONE = { updates: [], warnings: [] };

test('a family moves to the terrace: only its team is alerted', async () => {
  const room = await openRoom(server);
  const { caseId, residentToken } = await room.addFamily({ label: 'Family D', entrance: 'East gate' });
  const id = await room.assignAndAccept(caseId, 'Team A');
  assert.deepEqual(await room.alerts('Team A'), NONE, 'accepting acknowledges the current version');

  await room.updateFamily(residentToken, caseId, { place: 'Terrace', condition: 'Water rising' });
  assert.deepEqual((await room.alerts('Team A')).updates, ['Family D']);
  assert.deepEqual(await room.alerts('Team B'), NONE);
  assert.deepEqual(await room.alerts('Team C'), NONE);
  const brief = must((await room.teamView('Team A'))[0]).case;
  assert.deepEqual([brief.previousPlace, brief.place, brief.version], ['Flat 204', 'Terrace', 2]);
  assert.equal((await room.assignmentOf(id)).caseAckPending, true);

  assert.equal((await room.ack('Team A', id, 'case', caseId, 2)).status, 200);
  assert.deepEqual(await room.alerts('Team A'), NONE);
  const seen = await room.assignmentOf(id);
  assert.deepEqual([seen.caseVersionSeen, seen.caseAckPending], [2, false]);
});

test('a late "flat 204" message is flagged and the place stays terrace', async () => {
  const room = await openRoom(server);
  const { caseId, residentToken } = await room.addFamily({ label: 'Family D' });
  await room.updateFamily(residentToken, caseId, { place: 'Terrace' }, '2026-01-01T11:00:00.000Z');
  const flagsOf = async (id: string) =>
    must((await room.state()).reports.find((r) => r.id === id)).flags;

  const late = await report(server, residentToken, 'Mummy flat २०४ mein hain', {
    observedAt: '2026-01-01T10:30:00.000Z',
  });
  assert.deepEqual(await flagsOf(late.reportId), ['older_than_current', 'matches_earlier_place']);
  const forward = await report(server, residentToken, 'Flat no. 204, please help');
  assert.deepEqual(await flagsOf(forward.reportId), ['matches_earlier_place', 'time_unknown']);
  const current = await report(server, residentToken, 'Hum terrace par hain, 204 mein nahi', {
    observedAt: '2026-01-01T11:30:00.000Z',
  });
  assert.deepEqual(await flagsOf(current.reportId), []);

  const kase = await room.caseById(caseId);
  assert.deepEqual([kase.versions.at(-1)?.place, kase.currentVersion], ['Terrace', 2]);
});

test('two updates before a team acknowledges show one combined change', async () => {
  const room = await openRoom(server);
  const { caseId, residentToken } = await room.addFamily({ label: 'Family D' });
  await room.assignAndAccept(caseId, 'Team A');
  await room.updateFamily(residentToken, caseId, { place: 'Third floor' });
  await room.updateFamily(residentToken, caseId, { place: 'Terrace', condition: 'Water rising' });
  const brief = must((await room.teamView('Team A'))[0]).case;
  assert.deepEqual(brief.changes, [
    { field: 'place', from: 'Flat 204', to: 'Terrace' },
    { field: 'condition', from: null, to: 'Water rising' },
  ]);
  assert.equal(brief.lastSeenVersion, 1);
});

test('acknowledging version 2 does not clear version 3', async () => {
  const room = await openRoom(server);
  const { caseId, residentToken } = await room.addFamily({ label: 'Family D' });
  const id = await room.assignAndAccept(caseId, 'Team A');
  await room.updateFamily(residentToken, caseId, { place: 'Third floor' });
  await room.updateFamily(residentToken, caseId, { place: 'Terrace' });
  assert.equal((await room.ack('Team A', id, 'case', caseId, 2)).status, 200);
  const brief = must((await room.teamView('Team A'))[0]).case;
  assert.equal(brief.needsAck, true);
  assert.deepEqual(brief.changes, [{ field: 'place', from: 'Third floor', to: 'Terrace' }]);
  assert.equal((await room.ack('Team A', id, 'case', caseId, 4)).status, 400, 'no such version');
});

test('east gate blocked: east teams are warned, the west team is not', async () => {
  const room = await openRoom(server);
  const { caseId } = await room.addFamily({ label: 'Family D', entrance: 'East gate' });
  await room.assignAndAccept(caseId, 'Team A');
  const crew = await report(server, room.team('Team A').token, 'East gate par ped gira hai, van nahi aa sakti');
  const review = await room.review(crew.reportId, {
    decision: 'confirm',
    kind: 'access_report',
    accessPointId: await room.entrance('East gate'),
    transportMode: 'van',
    accessStatus: 'blocked',
    description: 'Tree fallen',
  });
  assert.equal(review.warningVersion, 1);
  const text = 'East gate: van access blocked. Tree fallen. Other ways in are unknown.';
  assert.deepEqual(await room.alerts('Team A'), { updates: [], warnings: [`Family D: ${text}`] });
  assert.deepEqual(await room.alerts('Team B'), { updates: [], warnings: [`Family B: ${text}`] });
  assert.deepEqual(await room.alerts('Team C'), NONE);
  assert.ok(!JSON.stringify(await room.teamView('Team B')).includes('Family D'));
});

test('a family added after the warning gets it, and a new team gets brief and warnings', async () => {
  const room = await openRoom(server);
  await room.block(await room.entrance('East gate'));
  const { caseId, residentToken } = await room.addFamily({ label: 'Family D', entrance: 'East gate' });
  await room.updateFamily(residentToken, caseId, { place: 'Terrace' });
  await room.assign(caseId, 'Team A');
  const assigned = must((await room.teamView('Team A'))[0]);
  assert.deepEqual([assigned.status, assigned.case.place, assigned.case.version], ['assigned', 'Terrace', 2]);
  assert.equal((await room.alerts('Team A')).warnings.length, 1);

  await room.setStatus('Team A', assigned.id, { status: 'accepted' });
  const alerts = await room.alerts('Team A');
  assert.deepEqual([alerts.updates.length, alerts.warnings.length], [0, 1], 'accepting does not acknowledge warnings');
});

test("one team's acknowledgement does not clear another team's alert", async () => {
  const room = await openRoom(server);
  const { caseId, residentToken } = await room.addFamily({ label: 'Family D', entrance: 'East gate' });
  const a = await room.assignAndAccept(caseId, 'Team A');
  await room.assignAndAccept(caseId, 'Team C');
  const warning = await room.block(await room.entrance('East gate'));
  await room.updateFamily(residentToken, caseId, { place: 'Terrace' });
  await room.ack('Team A', a, 'warning', warning.id, 1);
  await room.ack('Team A', a, 'case', caseId, 2);
  assert.deepEqual(await room.alerts('Team A'), NONE);
  const other = await room.alerts('Team C');
  assert.deepEqual([other.updates.length, other.warnings.length], [1, 1]);
  const recipients = must((await room.state()).warnings[0]).recipients;
  assert.deepEqual(recipients.map((r) => r.acknowledged).sort(), [false, false, true]);
});

test('a repeat report on the same obstacle raises the version and alerts again', async () => {
  const room = await openRoom(server);
  const east = await room.entrance('East gate');
  const first = await room.block(east);
  const teamB = must((await room.teamView('Team B'))[0]);
  await room.ack('Team B', teamB.id, 'warning', first.id, 1);
  assert.deepEqual(await room.alerts('Team B'), NONE);

  const again = await report(server, room.team('Team A').token, 'East gate abhi bhi band');
  const review = await room.review(again.reportId, {
    decision: 'confirm',
    kind: 'access_report',
    accessPointId: east,
    transportMode: 'van',
    accessStatus: 'blocked',
    description: 'Tree and a pole',
  });
  assert.deepEqual([review.warningId, review.warningVersion], [first.id, 2]);
  assert.equal((await room.state()).warnings.length, 1);
  assert.equal((await room.alerts('Team B')).warnings.length, 1);
  await room.ack('Team B', teamB.id, 'warning', first.id, 1);
  assert.equal((await room.alerts('Team B')).warnings.length, 1, 'an old version stays old');
  assert.equal((await room.block(east, 'boat')).version, 1, 'another mode is another warning');
});

test('a new entrance created during the test works the same way', async () => {
  const room = await openRoom(server);
  const point = await ok<AccessPoint>(server, room.coordinator, 'POST', '/access-points', {
    complex: 'Ganga Heights',
    name: 'North gate',
    aliases: ['uttar gate'],
  });
  const { caseId } = await room.addFamily({ label: 'Family N', entrance: 'North gate' });
  assert.equal((await room.caseById(caseId)).complex, 'Ganga Heights');
  await room.assignAndAccept(caseId, 'Team A');
  await room.block(point.id, 'foot', 'Deep water');
  assert.deepEqual((await room.alerts('Team A')).warnings, [
    'Family N: North gate: access on foot blocked. Deep water. Other ways in are unknown.',
  ]);
  assert.deepEqual(await room.alerts('Team B'), NONE);
  const copy = await api(server, room.coordinator, 'POST', '/access-points', {
    complex: 'ganga heights',
    name: 'NORTH GATE',
  });
  assert.equal(errorCode(copy), 'entrance_exists');
});

test('a case with no entrance is marked for manual checking', async () => {
  const room = await openRoom(server);
  await ok(server, room.coordinator, 'POST', '/access-points', { complex: 'Other Towers', name: 'Gate' });
  const near = await room.addFamily({ label: 'Near', complex: 'Shanti Residency' });
  const far = await room.addFamily({ label: 'Far', complex: 'Other Towers' });
  const unknown = await room.addFamily({ label: 'Unknown' });
  const misspelt = await room.addFamily({ label: 'Misspelt', complex: 'Shanti Resi' });
  const check = async (id: string) => (await room.caseById(id)).entranceCheck;
  assert.equal(await check(near.caseId), null, 'no warning yet');
  const warning = await room.block(await room.entrance('East gate'));
  const manual = 'entrance_unknown_check_manually';
  assert.equal(await check(misspelt.caseId), manual, 'a building we do not know may be this one');
  assert.deepEqual(
    [await check(near.caseId), await check(far.caseId), await check(unknown.caseId)],
    [manual, null, manual],
  );
  await room.assign(near.caseId, 'Team A');
  assert.equal(must((await room.teamView('Team A'))[0]).case.entranceCheck, manual);

  const west = await room.entrance('West gate');
  await ok(server, room.coordinator, 'PATCH', `/cases/${near.caseId}`, { accessPointId: west });
  assert.equal(await check(near.caseId), null);
  await ok(server, room.coordinator, 'PATCH', `/warnings/${warning.id}`, { status: 'cleared', baseVersion: 1 });
  assert.equal(await check(unknown.caseId), null);
});

test('changing the entrance or need tells the team of that family', async () => {
  const room = await openRoom(server);
  const { caseId } = await room.addFamily({ label: 'Family D', entrance: 'East gate' });
  await room.assignAndAccept(caseId, 'Team A');
  const west = await room.entrance('West gate');
  await ok(server, room.coordinator, 'PATCH', `/cases/${caseId}`, { accessPointId: west, need: 'medical' });
  const brief = must((await room.teamView('Team A'))[0]).case;
  assert.deepEqual(brief.changes, [
    { field: 'need', from: 'evacuation', to: 'medical' },
    { field: 'entrance', from: 'East gate', to: 'West gate' },
  ]);
  const stale = await api(server, room.coordinator, 'PATCH', `/cases/${caseId}`, { need: 'food', baseVersion: 1 });
  assert.equal(errorCode(stale), 'version_conflict');
});

test('a "clear" report only suggests. The coordinator clears the warning', async () => {
  const room = await openRoom(server);
  const east = await room.entrance('East gate');
  const warning = await room.block(east);
  const sent = await report(server, room.team('Team B').token, 'East gate khul gaya');
  await room.review(sent.reportId, {
    decision: 'confirm',
    kind: 'access_report',
    accessPointId: east,
    transportMode: 'van',
    accessStatus: 'clear',
    description: 'Gate looks open',
  });
  assert.equal((await room.alerts('Team B')).warnings.length, 1);

  const patch = (body: unknown) =>
    api(server, room.coordinator, 'PATCH', `/warnings/${warning.id}`, body);
  assert.equal((await patch({ status: 'needs_recheck', baseVersion: 1 })).status, 200);
  assert.equal(must(must((await room.teamView('Team B'))[0]).warnings[0]).status, 'needs_recheck');
  await room.block(east);
  assert.equal(errorCode(await patch({ status: 'cleared', baseVersion: 1 })), 'version_conflict');
  assert.equal((await patch({ status: 'cleared', baseVersion: 2 })).status, 200);
  assert.deepEqual(await room.alerts('Team B'), NONE);
  assert.equal(errorCode(await patch({ status: 'needs_recheck', baseVersion: 2 })), 'invalid_status');
  assert.equal((await room.block(east)).version, 1, 'after clearing, a new warning starts');
});

test('a team never accepts details it has not seen', async () => {
  const room = await openRoom(server);
  const { caseId, residentToken } = await room.addFamily({ label: 'Family D' });
  const { id } = await room.assign(caseId, 'Team A');
  await room.updateFamily(residentToken, caseId, { place: 'Terrace' });
  const accept = (caseVersion: number) =>
    api(server, room.team('Team A').token, 'PATCH', `/assignments/${id}`, { status: 'accepted', caseVersion });
  assert.equal(errorCode(await accept(1)), 'version_conflict');
  assert.equal((await accept(2)).status, 200);
});

test('a token from room 1 gets 404 for anything in room 2', async () => {
  const one = await openRoom(server);
  const two = await openRoom(server);
  const { caseId, residentToken } = await two.addFamily({ label: 'Family D' });
  const pending = await report(server, residentToken, 'Secret of room two');
  const east = await two.entrance('East gate');
  const warning = await two.block(east);
  const { id: assignmentId } = await two.assign(caseId, 'Team A');
  const own = await one.addFamily({ label: 'Own' });
  const before = JSON.stringify(await two.state());

  const asCoordinator: [string, string, unknown][] = [
    ['POST', `/reports/${pending.reportId}/review`, { decision: 'reject' }],
    ['PATCH', `/cases/${caseId}`, { status: 'closed' }],
    ['PATCH', `/cases/${own.caseId}`, { accessPointId: east }],
    ['POST', '/assignments', { caseId, teamId: one.team('Team A').teamId }],
    ['POST', '/assignments', { caseId: own.caseId, teamId: two.team('Team A').teamId }],
    ['POST', '/warnings', { accessPointId: east, transportMode: 'van', description: 'x' }],
    ['PATCH', `/warnings/${warning.id}`, { status: 'cleared', baseVersion: 1 }],
    ['POST', '/reports', { eventId: 'e'.repeat(20), text: 'x', caseId }],
  ];
  for (const [method, url, body] of asCoordinator) {
    assert.equal((await api(server, one.coordinator, method, url, body)).status, 404, `${method} ${url}`);
  }
  const teamOne = one.team('Team A').token;
  assert.equal((await api(server, teamOne, 'PATCH', `/assignments/${assignmentId}`, { status: 'accepted' })).status, 404);
  assert.equal((await one.ack('Team A', assignmentId, 'case', caseId, 1)).status, 404);
  assert.ok(!JSON.stringify(await one.state()).includes('Secret of room two'));
  assert.equal(JSON.stringify(await two.state()), before, 'room 2 did not change');
});
