import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { launch } from '../dist/browser.js';

test('landing page fits mobile and desktop, cycles samples and copies each command with a manual fallback', async t => {
  const browser = await launch('auto', true);
  t.after(() => browser.close());
  const page = await browser.newPage({viewport: {width: 390, height: 844}, reducedMotion: 'reduce'});
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://wrapped.test' ||
        !/^\/(?:index\.html|style\.css|page\.js|samples\/P[148]\.webp)$/.test(url.pathname)) {
      errors.push(url.href);
      return route.abort();
    }
    return route.fulfill({path: fileURLToPath(new URL('../web' + url.pathname, import.meta.url))});
  });
  // Keep both branches isolated from the computer's clipboard.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {value: {
      writeText: async text => { window.lastCopy = text; },
    }});
    document.execCommand = () => false;
  });
  await page.goto('https://wrapped.test/index.html');
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({width, height: 844});
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    assert.equal(await page.locator('li').evaluateAll(items => items.every(item => {
      const style = getComputedStyle(item, '::before');
      return style.position === 'static' || parseFloat(getComputedStyle(item).paddingLeft) > 30;
    })), true);
  }
  await page.setViewportSize({width: 390, height: 844});
  assert.deepEqual(await page.locator('img').evaluateAll(images =>
    images.map(image => [image.naturalWidth, image.naturalHeight])), [[540, 720], [540, 720], [540, 720]]);
  await page.click('#next');
  assert.equal(await page.locator('#caption').innerText(), '人机脾气');
  await page.click('#prev');
  await page.click('#prev');
  assert.equal(await page.locator('.front img').getAttribute('alt'), '年度人格');
  await page.click('.primary');
  const install = await page.locator('#install').textContent();
  assert.equal(await page.evaluate(() => window.lastCopy), install);
  assert.ok(install.endsWith('npm run demo -- --preview'));
  await page.click('[data-copy="generate"]');
  assert.equal(await page.evaluate(() => window.lastCopy), 'node bin/ai-wrapped.mjs generate --caller cli');
  await page.evaluate(() => { navigator.clipboard.writeText = async () => { throw new Error('blocked'); }; });
  await page.click('.primary');
  await page.waitForSelector('#feedback:has-text("手动复制")');
  assert.equal(await page.evaluate(() => window.getSelection().toString()), install);
  assert.deepEqual(errors, []);
});
