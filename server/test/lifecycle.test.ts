import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { AccessPoint } from '../../shared/types.ts';
import { sweep } from '../src/cleanup.ts';
import { ROOT_DIR } from '../src/config.ts';
import { makeWav, proposal, startFakeProvider } from './fake-provider.ts';
import {
  api,
  createRoom,
  errorCode,
  must,
  ok,
  openRoom,
  report,
  sendAudio,
  settled,
  startServer,
  sync,
  type TestServer,
} from './helpers.ts';

const HOUR = 60 * 60 * 1000;

test('reset affects one room only, and its main tokens still work', async (t) => {
  const server = await startServer();
  t.after(() => server.close());
  const room = await openRoom(server);
  const other = await openRoom(server);
  for (const each of [room, other]) {
    const { caseId } = await each.addFamily({ label: 'Family D', entrance: 'East gate' });
    await each.assignAndAccept(caseId, 'Team A');
    await each.block(await each.entrance('East gate'));
    await ok<AccessPoint>(server, each.coordinator, 'POST', '/access-points', { complex: 'X', name: 'Y' });
    await sendAudio(server, each.intake, makeWav(1));
  }
  const { residentToken } = await room.addFamily({ label: 'Family E' });
  const untouched = JSON.stringify(await other.state());
  const before = await room.state();
  server.db.run('UPDATE rooms SET ai_calls = 7 WHERE id = :id', { id: room.roomId });

  assert.equal((await api(server, room.team('Team A').token, 'POST', '/rooms/reset')).status, 403);
  await ok(server, room.coordinator, 'POST', '/rooms/reset');

  const state = await room.state();
  assert.deepEqual(state.cases.map((c) => c.label), ['Family B', 'Family C']);
  assert.deepEqual([state.reports, state.warnings], [[], []]);
  assert.deepEqual(state.accessPoints.map((a) => a.name), ['East gate', 'West gate']);
  assert.ok(state.revision > before.revision, 'open screens must notice the reset');
  assert.equal(state.ai.callsUsed, 7, 'reset does not give new AI calls');
  assert.equal((await room.teamView('Team B')).length, 1);
  await sync(server, room.intake);
  assert.equal((await api(server, residentToken, 'GET', '/sync')).status, 401);
  assert.equal(JSON.stringify(await other.state()), untouched);
  assert.equal(readdirSync(path.join(server.config.dataDir, 'audio')).length, 1);
});

test('an AI answer for a report that was just removed is thrown away', async (t) => {
  const fake = await startFakeProvider();
  const server = await startServer({ llm: fake.provider });
  t.after(async () => {
    await server.close();
    await fake.close();
  });
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  let asked = () => {};
  const waiting = new Promise<void>((resolve) => (asked = resolve));
  fake.reply = async () => {
    asked();
    await gate;
    return proposal({ place: 'Old place' });
  };
  const room = await openRoom(server);
  await report(server, room.intake, 'Before reset');
  await waiting;
  await ok(server, room.coordinator, 'POST', '/rooms/reset');
  fake.reply = () => proposal({ place: 'New place' });
  release();
  const next = await report(server, room.intake, 'After reset');
  const saved = await settled(server, room.coordinator, next.reportId);
  assert.equal(saved.proposal?.place, 'New place');
  assert.ok(!JSON.stringify(await room.state()).includes('Old place'));
});

test('rooms and their recordings are deleted after 48 hours', async (t) => {
  const server = await startServer();
  t.after(() => server.close());
  const old = await openRoom(server);
  await sendAudio(server, old.intake, makeWav(1));
  await old.block(await old.entrance('East gate'));
  const young = await openRoom(server);
  const age = (id: string, hours: number) =>
    server.db.run('UPDATE rooms SET created_at = :time WHERE id = :id', {
      id,
      time: new Date(Date.now() - hours * HOUR).toISOString(),
    });
  age(old.roomId, 49);
  age(young.roomId, 47);
  sweep(server.db, server.config);
  assert.equal((await api(server, old.coordinator, 'GET', '/sync')).status, 401);
  assert.equal((await young.state()).cases.length, 2);
  assert.deepEqual(readdirSync(path.join(server.config.dataDir, 'audio')), []);
});

test('limits: rooms per IP and writes per token, but never reads', async (t) => {
  const server = await startServer({ roomsPerHourPerIp: 2, writesPerMinutePerToken: 3 });
  t.after(() => server.close());
  const { tokens } = await createRoom(server);
  await createRoom(server);
  const third = await api(server, null, 'POST', '/rooms');
  assert.deepEqual([third.status, errorCode(third)], [429, 'too_many_requests']);
  for (let i = 0; i < 3; i++) await report(server, tokens.intake, 'Help');
  const fourth = await api(server, tokens.intake, 'POST', '/reports', { eventId: 'e'.repeat(20), text: 'x' });
  assert.equal(fourth.status, 429);
  for (let i = 0; i < 10; i++) await sync(server, tokens.intake);
  await report(server, must(tokens.teams[0]).token, 'Another token is not affected');
});

test('only allowed origins may use the API from a browser', async (t) => {
  const server = await startServer({ allowedOrigins: ['http://localhost:5173'] });
  t.after(() => server.close());
  const health = (origin: string, method = 'GET') =>
    fetch(`${server.url}/api/health`, { method, headers: { Origin: origin } });
  const good = await health('http://localhost:5173');
  assert.equal(good.headers.get('access-control-allow-origin'), 'http://localhost:5173');
  assert.equal((await health('http://localhost:5173', 'OPTIONS')).status, 204);
  assert.equal((await health(server.url)).status, 200, 'our own pages');
  const bad = await health('https://evil.example');
  assert.equal(bad.status, 403);
  assert.equal(bad.headers.get('access-control-allow-origin'), null);
});

// ---------------------------------------------------------------- the real process

interface RunningServer {
  target: TestServer;
  child: ChildProcess;
  output: () => string;
}

async function startProcess(dataDir: string, llm: { baseUrl: string }): Promise<RunningServer> {
  const child = spawn(process.execPath, ['server/src/index.ts'], {
    cwd: ROOT_DIR,
    env: {
      PATH: process.env.PATH,
      PORT: '0',
      DATA_DIR: dataDir,
      LLM_BASE_URL: llm.baseUrl,
      LLM_API_KEY: 'secret-key-value',
      LLM_MODEL: 'fake',
      SPEECH_BASE_URL: '',
      SPEECH_API_KEY: '',
      SPEECH_MODEL: '',
    },
  });
  let output = '';
  const url = await new Promise<string>((resolve, reject) => {
    const read = (chunk: Buffer) => {
      output += chunk.toString();
      const found = /http:\/\/localhost:\d+/.exec(output)?.[0];
      if (found) resolve(found);
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.on('exit', () => reject(new Error(`server stopped: ${output}`)));
  });
  return { target: { url } as TestServer, child, output: () => output };
}

test('a killed server keeps its data and continues waiting AI work', async (t) => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'last-call-restart-'));
  const fake = await startFakeProvider();
  t.after(async () => {
    await fake.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  let asked = () => {};
  const waiting = new Promise<void>((resolve) => (asked = resolve));
  fake.reply = () => {
    asked();
    return { hang: true };
  };

  const first = await startProcess(dataDir, fake.provider);
  const room = await openRoom(first.target);
  const { caseId } = await room.addFamily({ label: 'Family D', entrance: 'East gate' });
  await room.assignAndAccept(caseId, 'Team A');
  await room.block(await room.entrance('East gate'));
  const sent = await report(first.target, room.intake, 'Private words from a family');
  await waiting;
  const before = await room.state();
  first.child.kill('SIGKILL');
  await once(first.child, 'exit');

  fake.reply = () => proposal({ place: 'Terrace' });
  const second = await startProcess(dataDir, fake.provider);
  const saved = await settled(second.target, room.coordinator, sent.reportId);
  assert.deepEqual([saved.aiStatus, saved.proposal?.place], ['done', 'Terrace']);
  const after = await sync(second.target, room.coordinator);
  for (const key of ['cases', 'assignments', 'warnings', 'accessPoints', 'teams'] as const) {
    assert.deepEqual(after[key], before[key], key);
  }

  second.child.kill('SIGTERM');
  const [code] = (await once(second.child, 'exit')) as [number];
  assert.equal(code, 0);
  assert.match(second.output(), /Stopped cleanly/);
  const logs = first.output() + second.output();
  for (const secret of ['Private words', 'secret-key-value', room.coordinator, must(sent.residentToken)]) {
    assert.ok(!logs.includes(secret), 'logs must not contain private data');
  }
});

test('a graceful stop puts running AI work back in the queue', async (t) => {
  const fake = await startFakeProvider();
  const server = await startServer({ llm: fake.provider });
  t.after(async () => {
    await server.close();
    await fake.close();
  });
  let asked = () => {};
  const waiting = new Promise<void>((resolve) => (asked = resolve));
  fake.reply = () => {
    asked();
    return { hang: true };
  };
  const room = await openRoom(server);
  await report(server, room.intake, 'Help');
  await waiting;
  await server.worker.stop();
  const row = server.db.get<object>('SELECT ai_status, ai_attempts FROM reports');
  assert.deepEqual({ ...row }, { ai_status: 'pending', ai_attempts: 0 });
});
