import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, offline, load, render, validateSize } from '../dist/browser.js';
import { compose } from '../dist/cards.js';
import { html } from '../dist/html.js';
import { defaults } from '../dist/model.js';
import { demo } from '../dist/demo.js';
import { summarize } from '../dist/stats.js';
import { review } from '../dist/preview.js';
import { sample, zone } from './helpers.mjs';

let browser;
before(async () => { browser = await launch('auto', true); });
after(async () => { await browser?.close(); });

test('T03a escape the attack text and enforce CSP in the preview, even when JS is enabled', async t => {
  const { context, blocked } = await offline(browser, true);
  t.after(() => context.close());
  const page = await context.newPage();
  const dialogs = [], requests = [], violations = [], responses = [], failures = [];
  const events = await context.newCDPSession(page);
  await events.send('Network.enable');
  events.on('Network.loadingFailed', event => failures.push(event.blockedReason));
  page.on('response', response => responses.push(response.url()));
  page.on('dialog', d => { dialogs.push(d.message()); void d.dismiss(); });
  page.on('request', r => requests.push(r.url()));
  page.on('console', event => { if (event.type() === 'error') violations.push(event.text()); });
  const hostile = '<script>alert(1)</script><img src="https://evil.example/x">';
  const s = sample(36, 6, 2026, hostile);
  const report = compose(s, defaults, false, []);
  assert.ok(report.cards.every(c => !c.markup.includes('evil.example')));
  await load(page, html`<div title="${hostile}">${hostile}</div>`.value);
  assert.equal(await page.locator('div').textContent(), hostile);
  assert.equal(await page.locator('img,script').count(), 0);
  assert.deepEqual(requests, []);
  assert.deepEqual(failures, []);
  // Second independent control: even a markup insertion outside the normal
  // escaped path cannot execute in the local preview or initiate a fetch.
  await load(page, hostile);
  assert.equal(violations.some(v => /script/iu.test(v)), true);
  assert.equal(violations.some(v => /image/iu.test(v)), true);
  assert.deepEqual(dialogs, []);
  assert.deepEqual(blocked, []);
  // Chromium may emit a request lifecycle event for a rejected load. CDP must
  // attribute the failure to CSP, before routing, DNS or a response.
  assert.deepEqual(failures, ['csp']);
  assert.ok(requests.every(url => url === 'https://evil.example/x'));
  assert.deepEqual(responses, []);
});

test('T12b actual year-specific browser output for 2026 and 2027, text-only and mini layouts', async () => {
  for (const year of [2026, 2027]) {
    const s = summarize(demo(year), year, zone);
    const report = compose(s, defaults, false, []);
    assert.equal(report.cards.length, 4);
    assert.match(report.cards[0].markup, new RegExp(year + '，我和 AI'));
    assert.match(report.cards.at(-1).markup, new RegExp(String(year + 1)));
    assert.ok(report.xhs.includes('#' + year + '年度总结'));
    const images = await render(browser, report, []);
    assert.equal(images.length, 4);
    for (const image of images) {
      validateSize(image);
      assert.deepEqual([image.readUInt32BE(16), image.readUInt32BE(20)], [1080, 1440]);
      assert.ok(image.length > 10000);
    }
  }
  for (const [stats, n] of [[sample(15, 15), 3], [sample(6, 2), 1]]) {
    const r = compose(stats, { ...defaults, keyword: '问' }, true, []);
    assert.equal((await render(browser, r, [])).length, n);
  }
});

test('large values, long persona names and missing dimensions fit the printable area', async t => {
  const { context, blocked } = await offline(browser, false);
  t.after(() => context.close());
  const page = await context.newPage();
  const s = summarize(demo(2026), 2026, zone);
  const reports = [99999, 999999, 9999999, 999999999].map(n =>
    compose({ ...s, span: 365, days: 360, prompts: n, longest: n, peakCount: n, polite: n,
      corrections: n, total: n * 1257, calls: n, received: n * 600, written: n * 120,
      night: n, ratio: 13500.15 }, defaults, false, []));
  reports.push(compose(sample(30, 7), { ...defaults, hideCatchphrases: true }, false, []));
  await load(page, reports.flatMap(r => r.cards.map(c => c.markup)).join(''));
  const overflow = await page.evaluate(() => {
    return [...document.querySelectorAll('.card')].flatMap(card => {
      const footer = card.querySelector('footer').getBoundingClientRect();
      const issues = [];
      for (const child of [card, ...card.querySelectorAll('*:not(svg *)')]) {
        if (child.clientWidth > 0 && child.scrollWidth > child.clientWidth + 1)
          issues.push('width ' + child.className);
        if (child.parentElement === card && child.tagName !== 'FOOTER' &&
            child.getBoundingClientRect().bottom > footer.top)
          issues.push('height ' + child.className);
      }
      return issues;
    });
  });
  assert.deepEqual(overflow, []);
  assert.deepEqual(blocked, []);
});

test('editing the local proof requires a new confirmation, invalid edits stay local and locked options stay on', async () => {
  const s = summarize(demo(2026), 2026, zone);
  const proof = { stats: s, privacy: { ...defaults, hideExactDates: true }, mini: false, terms: ['隐私'],
    output: '/synthetic/<preview-only>', allowInRepo: false };
  let saved;
  const interaction = review(browser, proof, async report => { saved = report; });
  const end = Date.now() + 5000;
  while (!browser.contexts()[0]?.pages().length && Date.now() < end) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  const page = browser.contexts()[0].pages()[0];
  page.setDefaultTimeout(10000);
  try {
    await page.setViewportSize({ width: 1240, height: 960 });
    await page.waitForSelector('body[data-ready=true]');
    assert.ok(await page.isDisabled('#hideExactDates'));
    assert.equal(await page.locator('.output').textContent(), proof.output);
    assert.equal(await page.locator('preview-only').count(), 0);
    await page.fill('#keyword', '隐私');
    await page.click('#refresh');
    await page.waitForSelector('body[data-ready=true] #notice:has-text("未通过")');
    assert.equal(saved, undefined);
    assert.equal(await page.locator('.word').textContent(), '推敲');
    await page.fill('#keyword', '新知');
    for (const flag of ['hideCatchphrases', 'hideTopics', 'hideLateNightTime']) {
      await page.check('#' + flag);
    }
    await page.click('#confirm');
    await page.waitForSelector('body[data-ready=true] .word:has-text("新知")');
    assert.equal(saved, undefined);
    const preview = await page.locator('pre').first().textContent();
    assert.doesNotMatch(preview, /请帮我|10 月|代码调试|02:40/);
    await page.click('#confirm');
    await page.click('#done');
    assert.equal(await interaction, true);
    assert.equal(saved.word, '新知');
    assert.equal(saved.xhs, preview);
  } finally {
    if (!page.isClosed()) await page.close();
    await interaction.catch(() => {});
  }
});

test('final scan is repeated on actual card text before the browser emits a PNG', async () => {
  const r = compose(sample(6, 2), defaults, true, []);
  r.cards[0].markup = r.cards[0].markup.replace('初见', 'sk-test-example');
  await assert.rejects(render(browser, r, []), { code: 'privacy_blocked' });
});
