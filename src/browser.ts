import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import type { Report } from './cards.js';
import { documentHTML } from './html.js';
import { WrappedError, type BrowserName } from './model.js';
import { lint } from './privacy.js';

export async function launch(name: BrowserName, headless: boolean) {
  const channels = name === 'auto' ? ['chromium', 'chrome', 'msedge'] : [name];
  for (const channel of channels) {
    try {
      return await chromium.launch({
        env: Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'AI_WRAPPED_OPENAI_API_KEY')),
        channel: channel === 'chromium' ? undefined : channel,
        headless, timeout: 12000,
        // CPU rasterization keeps SVG texture and glyph antialiasing independent
        // of the current GPU profile and contention with a separate preview.
        args: ['--disable-gpu', '--disable-background-networking', '--disable-component-update', '--disable-sync',
          '--disable-extensions', '--no-first-run', '--no-default-browser-check',
          '--host-resolver-rules=MAP * ~NOTFOUND', '--disable-breakpad', '--disable-domain-reliability',
          '--disable-client-side-phishing-detection', '--disable-default-apps', '--disable-translate',
          '--disable-search-engine-choice-screen', '--disable-quic', '--window-size=1240,940'],
      });
    } catch { /* try the next installed browser, never download one */ }
  }
  throw new WrappedError(headless ? 'browser_unavailable' : 'local_ui_unavailable');
}

export async function offline(browser: Browser, preview: boolean) {
  const context = await browser.newContext({
    offline: true, serviceWorkers: 'block', acceptDownloads: false, javaScriptEnabled: preview,
    locale: 'zh-CN', timezoneId: 'UTC', colorScheme: 'light', reducedMotion: 'reduce',
    ...(preview ? { viewport: null } : { viewport: { width: 540, height: 720 }, deviceScaleFactor: 2 }),
  });
  const blocked: string[] = [];
  await context.route('**/*', route => {
    blocked.push(route.request().resourceType());
    return route.abort();
  });
  return { context, blocked };
}

export async function load(page: Page, markup: string, extraCSS = '') {
  await page.setContent(documentHTML(markup, extraCSS), { waitUntil: 'load' });
  await page.evaluate(async () => { await document.fonts.ready; });
}

export function validateSize(png: Buffer) {
  if (!png.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ||
      png.readUInt32BE(16) !== 1080 || png.readUInt32BE(20) !== 1440) {
    throw new WrappedError('render_failed');
  }
}

export async function render(browser: Browser, report: Report, terms: string[]) {
  let context: BrowserContext | undefined;
  try {
    const isolated = await offline(browser, false);
    context = isolated.context;
    const page = await context.newPage();
    await load(page, report.cards.map(card => card.markup).join(''));
    const pngs: Buffer[] = [];
    for (const [i, card] of report.cards.entries()) {
      const surface = page.locator('.card').nth(i);
      lint(await surface.innerText(), terms, card.id);
      const dimensions = await surface.evaluate(el => [el.scrollWidth, el.scrollHeight]);
      if (dimensions[0] !== 540 || dimensions[1] !== 720) throw new WrappedError('render_failed');
      const png = await surface.screenshot({ type: 'png', animations: 'disabled', timeout: 12000 });
      validateSize(png);
      pngs.push(png);
    }
    if (isolated.blocked.length) throw new WrappedError('render_failed');
    return pngs;
  } catch (err) {
    if (err instanceof WrappedError) throw err;
    throw new WrappedError('render_failed');
  } finally {
    await context?.close().catch(() => {});
  }
}
