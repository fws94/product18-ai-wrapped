import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { launch, offline, load, render, validateSize } from '../dist/browser.js';
import { compose } from '../dist/cards.js';
import { html } from '../dist/html.js';
import { defaults } from '../dist/model.js';
import { demo } from '../dist/demo.js';
import { summarize } from '../dist/stats.js';
import { review } from '../dist/preview.js';
import { destination, publish } from '../dist/storage.js';
import { sample, temporary, zone } from './helpers.mjs';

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
    assert.deepEqual(report.cards.map(c => c.id), ['P1','P2','P3','P4','P5','P6','P7','P8']);
    assert.match(report.cards[0].markup, new RegExp(year + '，我和 AI'));
    assert.match(report.cards.at(-1).markup, new RegExp(String(year + 1)));
    assert.ok(report.xhs.includes('#' + year + '年度总结'));
    const images = await render(browser, report, []);
    assert.equal(images.length, 8);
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

test('edits while loading the initial and refreshed preview must be shown before saving', async t => {
  const output = await destination(join(await temporary(t), 'saved'), 2026, false);
  const proof = { stats: summarize(demo(2026), 2026, zone), privacy: defaults,
    mini: false, terms: [], output, allowInRepo: false, synthetic: true };
  const opened = Promise.withResolvers();
  const driver = {
    isConnected: () => browser.isConnected(),
    async newContext(options) {
      const context = await browser.newContext(options);
      context.on('page', page => {
        // Deterministically exercise the interval between DOM creation and
        // binding handlers after fonts.ready, independent of the font cache.
        const setContent = page.setContent.bind(page);
        let renders = 0;
        page.setContent = async (...args) => {
          await setContent(...args);
          if (++renders <= 2) await page.evaluate(n => {
            if (n === 1) document.querySelector('#hideExactDates').click();
            else {
              document.querySelector('#hideLateNightTime').click();
              document.querySelector('#keyword').value = '新知';
            }
          }, renders);
        };
        opened.resolve(page);
      });
      return context;
    },
  };
  const saves = [];
  const interaction = review(driver, proof, async report => {
    saves.push(report);
    await publish(output, false, 2026, report, await render(browser, report, []), []);
  });
  const page = await Promise.race([opened.promise, interaction]);
  assert.notEqual(typeof page, 'boolean', 'preview never opened');
  page.setDefaultTimeout(15000);
  const preview = page.locator('pre').first();
  try {
    await page.waitForSelector('body[data-ready=true]');
    assert.match(await page.textContent('.panel'), /合成样例，未读取个人日志/);
    assert.equal(await page.isChecked('#hideExactDates'), true);
    assert.match(await preview.textContent(), /10 月 8 日/);
    assert.equal(await page.textContent('#confirm'), '先查看改动');
    await page.click('#confirm');
    await page.waitForSelector('body[data-ready=true] pre:has-text("最忙的那天")');
    assert.equal(saves.length, 0);
    assert.equal(await page.isChecked('#hideLateNightTime'), true);
    assert.match(await preview.textContent(), /02:40/);
    assert.equal(await page.textContent('#confirm'), '先查看改动');
    await page.click('#confirm');
    await page.waitForSelector('body[data-ready=true] .word:has-text("新知")');
    assert.equal(saves.length, 0);
    const shown = await preview.textContent();
    assert.doesNotMatch(shown, /10 月 8 日|2026\.10\.02|02:40/);
    assert.equal(await page.textContent('#confirm'), '确认并保存');
    // A change without an input event must still be caught at click time.
    await page.evaluate(() => { document.querySelector('#hideCatchphrases').checked = true; });
    await page.click('#confirm');
    await page.waitForSelector('body[data-ready=true] .note-title:has-text("我的提问习惯")');
    assert.equal(saves.length, 0);
    const final = await preview.textContent();
    await page.click('#confirm');
    await page.click('#done');
    assert.equal(await interaction, true);
    assert.equal(saves.length, 1);
    assert.equal(saves[0].xhs, final);
    assert.equal(await readFile(join(output, '2026-xiaohongshu.txt'), 'utf8'), final + '\n');
    assert.match(await readFile(join(output, '2026-wechat.txt'), 'utf8'), /新知/);
    assert.doesNotMatch(JSON.stringify(saves[0]), /10 月 8 日|2026\.10\.02|02:40|请帮我/);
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

test('annual heat map and WeChat export, scan the actual back cover QR and check letter layout', async t => {
  const { default: jsQR } = await import('jsqr');
  const { PNG } = await import('pngjs');
  const { context } = await offline(browser, false);
  t.after(() => context.close());
  const page = await context.newPage();
  const s = sample(720, 300, 2026, '请帮我调试代码');
  const landing = 'https://wrapped.example/zh/';
  const r = compose(s, { ...defaults, supplement:'DeepSeek', closing:'明年再聚。' }, false, [],
    false, { platform:'wechat', landing, tone:'factual' });
  await load(page, r.cards.map(c=>c.markup).join(''));
  assert.equal(await page.locator('svg.annual rect').count(),365);
  assert.equal(await page.locator('.card:not(.P8) .qr').count(),0);
  assert.ok(await page.evaluate(() => document.querySelector('.letter').getBoundingClientRect().bottom <
    document.querySelector('.signature').getBoundingClientRect().top));
  const result = await render(browser,r,[]);
  const {width,height,data} = PNG.sync.read(result.at(-1));
  assert.equal(jsQR(new Uint8ClampedArray(data),width,height)?.data, landing);
});

test('local proof reviews a personal signoff, self-report and hidden dates together', async () => {
  const stats = summarize(demo(2026),2026,zone);
  const proof = { stats, privacy: defaults, terms: [], mini:false, allowInRepo:false, output:'/synthetic/report' };
  let saved;
  const interaction = review(browser, proof, async r=>{ saved = r; });
  const end = Date.now()+5000;
  while (!browser.contexts()[0]?.pages().length && Date.now()<end) await new Promise(r=>setTimeout(r,10));
  const page = browser.contexts()[0].pages()[0];
  page.setDefaultTimeout(10000);
  try {
    await page.waitForSelector('body[data-ready=true]');
    await page.fill('#closing', '来年，再留一页。');
    await page.selectOption('#supplement', {label:'Kimi'});
    await page.check('#hideExactDates');
    await page.click('#confirm');
    await page.waitForSelector('body[data-ready=true] .letter:has-text("来年，再留一页")');
    assert.ok(await page.locator('.supplement').innerText().then(s=>s.includes('Kimi')));
    assert.equal(saved,undefined);
    await page.click('#confirm');
    await page.click('#done');
    assert.equal(await interaction,true);
    assert.match(saved.cards[1].markup,/个人自述/);
    assert.match(saved.cards[6].markup,/来年，再留一页/);
    assert.doesNotMatch(JSON.stringify(saved), /2026\.10\.02|10 月 8 日/);
  } finally {
    if (!page.isClosed()) await page.close();
    await interaction.catch(()=>{});
  }
});
