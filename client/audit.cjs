const { chromium } = require('playwright'),
  path = require('node:path'),
  assert = require('node:assert/strict');
(async () => {
  const b = await chromium.launch({
    channel: process.env.BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined),
  });
  try {
    const p = await b.newPage();
    const errors = [];
    p.on('pageerror', (e) => {
      console.log(e.message);
      errors.push(e.message);
    });
    p.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text().slice(0, 200));
    });
    await p.setViewportSize({ width: 1200, height: 630 });
    await p.goto(require('url').pathToFileURL(path.resolve('index.html')).href);
    await p.waitForTimeout(2000);
    if (process.argv.includes('--social')) {
      await p.addStyleTag({
        content: 'header,footer,.next{visibility:hidden!important}#home p{font-size:25px}',
      });
      await p.screenshot({ path: 'art/social.jpg', quality: 94 });
      return;
    }
    for (const [width, height] of [
      [1280, 720],
      [375, 740],
      [320, 568],
      [768, 1024],
      [844, 390],
      [1440, 900],
    ]) {
      await p.setViewportSize({ width, height });
      await p.waitForTimeout(430);
      await p.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
      await p.waitForTimeout(250);
      const state = await p.evaluate(() => {
        const rect = (sel) => document.querySelector(sel).getBoundingClientRect();
        const head = rect('header'),
          foot = rect('footer');
        return {
          flow: document.documentElement.className,
          overflow: document.documentElement.scrollWidth > innerWidth,
          nav: rect('nav').left - rect('.brand').right,
          grid: Math.abs(head.left - rect('#home .copy').left),
          focus: document.querySelector('a').focus(),
          bounds: [...document.querySelectorAll('.copy')].map((e) => {
            let r = e.getBoundingClientRect();
            return Math.round(Math.min(r.top - head.bottom, foot.top - r.bottom));
          }),
          world: rect('.world').width,
        };
      });
      console.log(width, state);
      assert(!state.overflow && state.nav >= 0 && state.grid < 2 && state.world >= width - 1);
      if (width !== 1280 && width !== 375) continue;
      const stats = await p.evaluate(async () => {
        const samples = [];
        let start = performance.now(),
          last = start;
        await new Promise((resolve) => {
          function frame(t) {
            let n = Math.max(0, (t - start) / 5200);
            if (n > 1) return resolve();
            if (t - last > 0) samples.push(t - last);
            last = t;
            scrollTo({ top: (1 - Math.cos(n * Math.PI * 2)) * 1.5 * innerHeight, behavior: 'instant' });
            requestAnimationFrame(frame);
          }
          requestAnimationFrame(frame);
        });
        return [
          Math.round((1000 * samples.length) / 5200),
          Math.round(Math.max(...samples)),
          samples.filter((x) => x > 41.67).length,
        ];
      });
      console.log('fps, longest frame ms, frames over 41.67ms', stats);
      for (const reverse of [false, true]) {
        const frames = [
          0, 0.28, 0.39, 0.46, 0.49, 0.5, 0.51, 0.56, 0.65, 0.74, 1, 1.33, 1.48, 1.5, 1.52, 1.69, 2, 2.33,
          2.48, 2.5, 2.52, 2.69, 3,
        ];
        for (const [j, n] of (reverse ? frames.reverse() : frames).entries()) {
          await p.evaluate((y) => scrollTo({ top: y, behavior: 'instant' }), n * height);
          await p.waitForTimeout(190);
          await p.screenshot({
            path: 'dist/' + width + '-' + Number(reverse) + '-' + j + '.jpg',
            quality: 65,
          });
        }
      }
    }
    await p.emulateMedia({ reducedMotion: 'reduce' });
    await p.waitForTimeout(600);
    console.log(
      'reduced',
      await p.evaluate(() => [
        matchMedia('(prefers-reduced-motion: reduce)').matches,
        document.documentElement.className,
      ]),
    );
    assert.equal(await p.locator('html').getAttribute('class'), 'flow');
    assert.deepEqual(errors, []);
    console.log('audit complete');
  } finally {
    await b.close();
  }
})();
