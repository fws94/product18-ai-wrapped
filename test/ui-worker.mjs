import { chromium } from 'playwright-core';
import { appendFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Socket } from 'node:net';
const log = text => appendFileSync(process.env.TEST_AUDIT, text + '\n', { mode: 0o600 });
const mode = process.env.TEST_ACTION;
const realLaunch = chromium.launch.bind(chromium);
const connect = Socket.prototype.connect;
Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (typeof options === 'number' || options?.port) {
    log('unexpected TCP connection');
    throw new Error('unexpected TCP connection');
  }
  return connect.apply(this, args);
};

chromium.launch = async options => {
  console.log('SYNTHETIC_PRIVATE_PREVIEW', process.env.HOME);
  console.error('SYNTHETIC_PRIVATE_PREVIEW', process.env.HOME);
  const state = join(process.env.XDG_STATE_HOME, 'ai-wrapped', 'runs', process.argv[2]);
  log('mode ' + (statSync(state).mode & 0o777).toString(8));
  if (mode === 'unavailable') throw new Error('SYNTHETIC_PRIVATE_PREVIEW ui unavailable');
  const browser = await realLaunch({ ...options, headless: process.env.TEST_HEADED ? options.headless : true });
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async config => {
    if (!config.offline || config.serviceWorkers !== 'block') log('unexpected context');
    const ctx = await newContext(config);
    ctx.on('request', request => {
      if (!request.url().startsWith('data:')) log('unexpected page request');
    });
    if (!options.headless) ctx.on('page', async page => {
      try {
        await page.waitForSelector('body[data-ready=true]', { timeout: 12000 });
        if (!(await page.locator('.output').textContent()).includes('SYNTHETIC_PRIVATE_PREVIEW')) {
          log('missing private preview');
        }
        log('preview');
        if (mode === 'close') return await page.close();
        if (mode === 'cancel') return await page.click('#cancel');
        await page.click('#confirm');
        await page.click('#done', { timeout: 30000 });
        log('done');
      } catch (err) {
        log('driver error ' + err.name);
        await browser.close();
      }
    });
    return ctx;
  };
  return browser;
};
await import('../bin/worker.mjs');
