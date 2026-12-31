import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { startServer } from './helpers.ts';

test('serves the built website, with index.html for its own pages', async (t) => {
  // A pretend build in a temporary folder. The real one is client/dist.
  const clientDist = mkdtempSync(path.join(tmpdir(), 'last-call-site-'));
  t.after(() => rmSync(clientDist, { recursive: true, force: true }));
  mkdirSync(path.join(clientDist, 'assets'));
  writeFileSync(path.join(clientDist, 'index.html'), '<h1>site</h1>');
  writeFileSync(path.join(clientDist, 'assets', 'app.js'), 'export {}');
  const server = await startServer({ clientDist });
  t.after(() => server.close());
  const get = async (url: string) => {
    const response = await fetch(server.url + url);
    return { status: response.status, text: await response.text(), headers: response.headers };
  };

  for (const page of ['/', '/join', '/team/cases/1']) {
    const reply = await get(page);
    assert.deepEqual([reply.status, reply.text], [200, '<h1>site</h1>'], page);
    assert.equal(reply.headers.get('cache-control'), 'no-cache', page);
  }
  assert.match((await get('/assets/app.js')).headers.get('content-type') ?? '', /javascript/);
  assert.equal((await get('/assets/old.js')).status, 404, 'a missing file must not become HTML');
  assert.match((await get('/dev')).text, /Last Call/);
  const api = await get('/api/nothing');
  assert.deepEqual([api.status, JSON.parse(api.text).error.code], [401, 'bad_token'], 'never HTML');
});

test('works without a built website', async (t) => {
  const server = await startServer({ clientDist: path.join(tmpdir(), 'last-call-no-such-folder') });
  t.after(() => server.close());
  const home = await fetch(`${server.url}/`);
  assert.equal(home.status, 404);
  assert.equal(((await home.json()) as { error: { code: string } }).error.code, 'not_found');
  assert.equal((await fetch(`${server.url}/dev`)).status, 200);
});
