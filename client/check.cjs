const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const load = (name) => require('../docs/samples/' + name + '.json');
(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.BROWSER_PATH,
    channel: process.env.BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined),
    headless: true,
  });
  try {
    const p = await browser.newPage();
    p.setDefaultTimeout(10000);
    const errors = [],
      writes = [];
    p.on('pageerror', (e) => errors.push(e.message));
    const click = (name) => p.getByRole('button', { name, exact: true }).first().click();
    let fail = true;
    await p.route('**/*', async (route) => {
      const req = route.request(),
        file = new URL(req.url()).pathname.slice(1);
      if (!file.startsWith('api/')) return route.fulfill({ path: path.resolve('dist', file) });
      if (file === 'api/rooms') return route.fulfill({ json: load('create-room') });
      const role = req.headers().authorization.split(' ')[1].split('-')[0].split('_')[0];
      if (file === 'api/sync') return route.fulfill({ json: load('sync-' + role) });
      writes.push([file, req.postDataJSON()]);
      if (fail) {
        fail = false;
        return route.fulfill({ status: 429, json: { error: { message: 'Retry' } } });
      }
      return route.fulfill({
        json: file === 'api/reports' ? { residentToken: 'resident-token' } : { ok: true },
      });
    });
    await p.goto('http://localhost/demo.html');
    await click('Use example');
    await click('Send request');
    await click('Retry same report');
    await p.getByText('Your request').waitFor();
    assert.deepEqual(writes[0], writes[1]);
    await click('Confirm report');
    await click('Acknowledge update');
    await click('Acknowledge warning');
    await click('Gates');
    await click('Recheck');
    await click('Cases 1');
    await click('Link');
    assert((await p.locator('dialog rect').count()) > 20);
    await click('Close');
    assert.equal(writes[2][1].baseVersion, 2);
    assert.equal(writes[3][1].itemType, 'case');
    assert.equal(writes[4][1].itemType, 'warning');
    assert.equal(writes[5][1].status, 'needs_recheck');
    await p.setViewportSize({ width: 375, height: 740 });
    for (const name of ['Resident', 'Coordinator', 'Responder']) {
      await click(name);
      assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name);
    }
    await click('Walkthrough');
    await click('Next');
    await click('End guide');
    await p.goto('http://localhost/index.html');
    for (const id of ['home', 'family', 'teams', 'try']) {
      await p.locator('#' + id).evaluate((el) => el.scrollIntoView({ behavior: 'instant' }));
      await p.waitForTimeout(900);
      const box = await p.locator('#' + id + ' .copy').boundingBox();
      assert(box.y > 60 && box.y + box.height < 695, id);
    }
    await p.locator('.launch').click();
    // The same tab returns to the same room and family.
    await p.getByText('Your request').waitFor();
    assert.deepEqual(errors, []);
    console.log('browser checks passed');
  } finally {
    await browser.close();
  }
})();
