// Drives the built website against the real server and database in a real browser.
// Only the paid AI provider is replaced. Run from the repo root: npm run test:e2e
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { EMPTY_PROPOSAL, chat, startFakeProvider } from '../server/test/fake-provider.ts';
import { startServer } from '../server/test/helpers.ts';

const shots = process.env.SHOTS;
const fake = await startFakeProvider();
fake.reply = (request) => {
  if (request.path.endsWith('/audio/transcriptions'))
    return { json: { text: 'Hum terrace par hain' } };
  const { messages } = JSON.parse(request.body);
  const input = JSON.parse(messages.find((m) => m.role === 'user').content);
  const text = JSON.stringify(input);
  const gate = (name) => input.entrances.find((e) => e.name === name)?.id ?? null;
  const reply = (fields) => chat({ ...EMPTY_PROPOSAL, ...fields });
  if (text.includes('ped gira'))
    return reply({
      kind: 'access_report',
      accessPointId: gate('East gate'),
      transportMode: 'van',
      accessStatus: 'blocked',
    });
  if (text.includes('terrace par'))
    return reply({ kind: 'household_update', place: 'Terrace', condition: 'Water rising' });
  if (text.includes('stuck in Flat 204'))
    return reply({
      kind: 'new_request',
      need: 'evacuation',
      complex: 'Shanti Residency',
      place: 'Flat 204',
      accessPointId: gate('East gate'),
    });
  return reply({ uncertain: true });
};
const settings = { llm: fake.provider, speech: fake.provider, speechMinIntervalMs: 0 };
// CLUSTER=1 runs the Vercel version: two instances, a random balancer and a real Redis.
const server = process.env.CLUSTER
  ? await (await import('../server/test/cluster.ts')).startCluster(fake.provider)
  : await startServer(settings);
const browser = await chromium.launch({
  executablePath: process.env.BROWSER_PATH,
  channel: process.env.BROWSER_CHANNEL,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
});
const errors = [];
let step = 'start';
let page;
async function open(viewport = { width: 1440, height: 1000 }) {
  const context = await browser.newContext({ viewport, permissions: ['microphone'] });
  const p = await context.newPage();
  p.setDefaultTimeout(8000);
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('dialog', (d) => d.accept());
  p.on('response', (r) => {
    if (r.status() >= 400) errors.push(`${r.status()} ${new URL(r.url()).pathname}`);
  });
  await p.goto(server.url + '/demo.html');
  await p.getByRole('heading', { name: 'Ask for help' }).waitFor();
  return p;
}
const panel = (n, p = page) => p.locator('.grid > section').nth(n);
const button = (where, name) => where.getByRole('button', { name, exact: true });
let shot = 0;
async function test(name, run) {
  step = name;
  await run();
  if (shots) await page.screenshot({ path: `${shots}/${String(++shot).padStart(2, '0')}.png`, fullPage: true });
  console.log('ok  ' + name);
}

try {
  page = await open();
  const resident = panel(0);
  const desk = panel(1);
  const crew = panel(2);
  const inbox = desk.getByRole('button', { name: /^Inbox/ });
  const cases = desk.getByRole('button', { name: /^Cases/ });
  const report = desk.locator('article').first();

  await test('a resident request reaches the desk and gets an AI suggestion', async () => {
    await button(resident, 'Use example').click();
    await button(resident, 'Send request').click();
    await resident.getByRole('heading', { name: 'Your request' }).waitFor();
    await inbox.filter({ hasText: '1' }).waitFor();
    await report.getByText('AI · Done').waitFor();
    assert.equal(await report.getByLabel('Current location').inputValue(), 'Flat 204');
    await button(report, 'Confirm report').click();
    await desk.getByText('No reports waiting').waitFor();
  });
  const family = desk.locator('article').filter({ has: page.getByRole('heading', { name: 'Family 204' }) });
  await test('assign and accept', async () => {
    await cases.click();
    const option = await family.locator('select[name=teamId] option', { hasText: 'Team A' }).getAttribute('value');
    await family.locator('select[name=teamId]').selectOption(option);
    await button(family, 'Assign crew').click();
    await button(crew, 'Accept').click();
    await button(crew, 'Arrived on site').waitFor();
    await resident.locator('li.complete', { hasText: 'Crew accepted' }).waitFor();
  });
  await test('a move alerts only that family’s crew', async () => {
    await button(resident, 'Use example').click();
    await button(resident, 'Send update').click();
    await inbox.click();
    await report.getByText('AI · Done').waitFor();
    assert.equal(await report.getByLabel('Current location').inputValue(), 'Terrace');
    await button(report, 'Confirm report').click();
    await crew.getByText('Family update', { exact: true }).waitFor();
    await crew.getByText('Flat 204 → Terrace').waitFor();
    for (const other of ['Team B', 'Team C']) {
      await button(crew, other).click();
      await crew.getByText(other + ' ·').waitFor();
      assert.equal(await crew.getByText('Family update', { exact: true }).count(), 0, other);
    }
    await button(crew, 'Team A').click();
    await button(crew, 'Acknowledge update').click();
    await crew.getByText('Family update', { exact: true }).waitFor({ state: 'detached' });
    await resident.getByRole('heading', { name: 'Terrace' }).waitFor();
  });
  await test('a blocked gate warns every crew there and no one else', async () => {
    await crew.getByText('Report a blocked entrance').click();
    await button(crew, 'Use example').first().click();
    await button(crew, 'Report obstacle').click();
    await report.getByText('AI · Done').waitFor();
    await report.getByLabel(/Public description/).fill('Tree across the gate');
    await button(report, 'Confirm report').click();
    await button(crew, 'Acknowledge warning').waitFor();
    await button(crew, 'Team B').click();
    await button(crew, 'Acknowledge warning').waitFor();
    await button(crew, 'Team C').click();
    await crew.getByText('Family C').waitFor();
    assert.equal(await button(crew, 'Acknowledge warning').count(), 0);
    await button(crew, 'Team A').click();
    await button(crew, 'Acknowledge warning').click();
    await crew.locator('.amber').getByText('Seen').waitFor();
    await button(crew, 'Team B').click();
    await button(crew, 'Acknowledge warning').waitFor();
  });
  await test('a new entrance can be added and blocked', async () => {
    await button(desk, 'Gates').click();
    await desk.locator('summary', { hasText: 'Add entrance' }).click();
    await desk.getByLabel('Building').fill('Shanti Residency');
    await desk.getByLabel('Entrance name').fill('North gate');
    await button(desk, 'Add entrance').click();
    const select = desk.getByLabel('Affected entrance');
    const option = select.locator('option', { hasText: 'North gate' });
    await option.waitFor({ state: 'attached' });
    await select.selectOption(await option.getAttribute('value'));
    await desk.getByLabel('Travel by').selectOption('foot');
    await desk.getByLabel(/Public description/).fill('Deep water');
    await button(desk, 'Send warning').click();
    await desk.getByText(/North gate.*Deep water|Deep water.*North gate/).first().waitFor();
  });
  await test('a voice note is recorded, transcribed and played back', async () => {
    await button(resident, 'Record voice · 25s').click();
    await resident.getByRole('button', { name: /Stop · 1s/ }).click();
    await resident.locator('audio').waitFor();
    await button(resident, 'Send update').click();
    await inbox.click();
    await report.getByText('Hum terrace par hain').waitFor();
    await report.locator('audio[src^=blob]').waitFor();
    await button(report, 'Reject').click();
    await desk.getByText('No reports waiting').waitFor();
  });
  await test('a late AI result opens the entrance form', async () => {
    await resident.getByLabel('What has changed?').fill('East gate par ped gira hai');
    await button(resident, 'Send update').click();
    await report.getByText('AI · Done').waitFor();
    await report.getByLabel('Affected entrance').waitFor();
    await button(report, 'Reject').click();
    await desk.getByText('No reports waiting').waitFor();
  });
  await test('refresh keeps the room and the family link', async () => {
    await page.reload();
    await resident.getByRole('heading', { name: 'Your request' }).waitFor();
    await resident.getByRole('heading', { name: 'Terrace' }).waitFor();
    await cases.filter({ hasText: '3' }).waitFor();
  });
  await test('a second visitor gets a separate room', async () => {
    const other = await open();
    await panel(1, other).getByRole('button', { name: 'Cases 2' }).waitFor();
    await other.context().close();
  });
  await test('a private link opens one role', async () => {
    await button(crew, 'Link').click();
    const url = await page.getByLabel('Role URL').inputValue();
    await button(page.locator('dialog'), 'Close').click();
    const phone = await browser.newPage({ viewport: { width: 375, height: 740 } });
    await phone.goto(url);
    await phone.getByRole('heading', { name: 'In the field' }).waitFor();
    assert(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await phone.close();
  });
  await test('reset restores the sample families', async () => {
    await button(page, 'Reset').click();
    await cases.filter({ hasText: 'Cases 2' }).waitFor();
    await resident.getByRole('heading', { name: 'Ask for help' }).waitFor();
  });
  assert.deepEqual(errors, []);
  console.log('all end-to-end checks passed');
} catch (error) {
  console.error('FAILED at: ' + step, errors);
  if (shots) await page?.screenshot({ path: `${shots}/failed.png`, fullPage: true });
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser.close();
  await server.close();
  await fake.close();
}
