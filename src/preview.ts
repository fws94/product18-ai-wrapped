import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { isDeepStrictEqual } from 'node:util';
import type { Browser, Page } from 'playwright-core';
import { load, offline } from './browser.js';
import { compose, type Report } from './cards.js';
import { html, plain } from './html.js';
import { WrappedError, type Privacy } from './model.js';
import type { Stats } from './stats.js';

export interface Proof {
  stats: Stats;
  privacy: Privacy;
  terms: string[];
  mini: boolean;
  output: string;
  allowInRepo: boolean;
  synthetic?: boolean;
}

const style = readFileSync(new URL('../assets/preview.css', import.meta.url), 'utf8');
const switches = [
  ['hideExactDates', '隐藏具体月日'], ['hideLateNightTime', '隐藏深夜时刻'],
  ['hideTopics', '隐藏常聊话题'], ['hideCatchphrases', '隐藏高频开场白'],
] as const;

function warnings({ stats: s, allowInRepo, synthetic }: Proof) {
  return [
    synthetic ? '本次只使用 Claude Code 合成样例，未读取个人日志。' :
      `本次统计来自 ${s.sourceCount} 处 Claude Code 日志。清理周期设置或默认值为 ${s.retention.join(' / ')} 天，记录可能不完整。`,
    ...(s.skipped || s.undated ? [`跳过 ${s.skipped} 条异常数据。另有 ${s.undated} 条记录缺少时间，未计入年度统计。`] : []),
    ...(allowInRepo ? ['你已允许写入 Git 仓库，请勿提交私人报告。'] : []),
  ];
}

function previewBody(proof: Proof, privacy: Privacy, report: Report, message: string) {
  const s = proof.stats;
  const [note, ...alerts] = warnings(proof);
  const intro = html`<div class="shell"><main class="proof">
    <div class="brand"><span></span> AI WRAPPED · ${s.year}</div>
    <h1>你的年度记录</h1>
    <p>${report.cards.length} 张卡片　·　1080 × 1440　·　仅在本机生成</p>
    <div class="gallery">`;
  const images = report.cards.map(card => `<div class="frame">${card.markup}</div>`).join('');
  const outro = html`</div>
    <details open><summary>分享配文</summary><div class="captions">
      <div><h3>小红书 · 前三行为备选标题</h3><pre>${report.xhs}</pre></div>
      <div><h3>朋友圈</h3><pre>${report.wechat}</pre></div>
    </div></details>
    </main><aside class="panel">
      <div class="eyebrow">本地预览　/　分享前确认</div>
      <h2>哪些内容可以保留？</h2>
      <label>封面关键词<input id="keyword" type="text" maxlength="4" value="${report.word}" autocomplete="off" spellcheck="false"></label>
      ${switches.map(([key, label]) => html`<label>${label}<input type="checkbox" id="${key}"
        ${privacy[key] ? 'checked' : ''} ${proof.privacy[key] ? 'disabled' : ''}></label>`)}
      <button id="refresh">更新预览</button><div id="notice" role="alert">${message}</div>
      <hr><p>${note}</p>${alerts.map(text => html`<p class="warning">${text}</p>`)}
      <p>保存到</p><div class="output">${proof.output}</div>
      <div class="actions"><button id="cancel">取消</button><button id="confirm">确认并保存</button></div>
      <p>只保存图片和配文，不会自动发布。关闭窗口即取消。</p>
    </aside></div>`;
  return intro.value + images + outro.value;
}

async function choose(page: Page, rendered: Privacy) {
  // No executable code in the generated HTML. Attach fixed local controls via
  // Playwright's private pipe rather than serving a page over a listening port.
  return page.evaluate(initial => new Promise<{ action: string; privacy: Privacy }>(resolve => {
    const input = (id: string) => document.getElementById(id) as HTMLInputElement;
    const settings = () => ({
      keyword: input('keyword').value.trim(), hideTopics: input('hideTopics').checked,
      hideCatchphrases: input('hideCatchphrases').checked,
      hideLateNightTime: input('hideLateNightTime').checked,
      hideExactDates: input('hideExactDates').checked,
    });
    const keys = Object.keys(initial) as (keyof Privacy)[];
    const changed = (current: Privacy) => keys.some(key => current[key] !== initial[key]);
    const sync = () => {
      const dirty = changed(settings());
      input('confirm').textContent = dirty ? '先查看改动' : '确认并保存';
      input('notice').textContent = dirty ? '更新预览后，再确认保存。' : '';
    };
    document.oninput = sync;
    // The form is already visible while fonts load. Respect edits made before
    // listeners were installed, both on initial load and on every refresh.
    if (changed(settings())) sync();
    for (const id of ['refresh', 'confirm', 'cancel']) {
      input(id).onclick = () => {
        const privacy = settings();
        const action = id === 'confirm' && changed(privacy) ? 'refresh' : id;
        for (const control of document.querySelectorAll<HTMLInputElement | HTMLButtonElement>('button,input')) {
          control.disabled = true;
        }
        input('notice').textContent = action === 'confirm' ? '正在本机生成图片…' : '';
        resolve({ action, privacy });
      };
    }
    document.onkeydown = event => { if (event.key === 'Escape') input('cancel').click(); };
    document.body.dataset.ready = 'true';
  }), rendered);
}

export async function review(browser: Browser, proof: Proof, save: (report: Report) => Promise<void>) {
  const { context, blocked } = await offline(browser, true).catch(() => {
    throw new WrappedError('local_ui_unavailable');
  });
  let displayed = false;
  try {
    const page = await context.newPage();
    let privacy = proof.privacy;
    let report = compose(proof.stats, privacy, proof.mini, proof.terms, proof.synthetic);
    let notice = '';
    while (true) {
      await load(page, previewBody(proof, privacy, report, notice), style);
      if (blocked.length) throw new WrappedError('local_ui_unavailable');
      displayed = true;
      const rendered = { ...privacy, keyword: report.word };
      const result = await choose(page, rendered);
      if (result.action === 'cancel') return false;
      if (result.action === 'confirm' && isDeepStrictEqual(result.privacy, rendered)) break;
      try {
        const updated = compose(proof.stats, result.privacy, proof.mini, proof.terms, proof.synthetic);
        report = updated;
        privacy = result.privacy;
        notice = '预览已更新，请核对卡片和下方配文。';
      } catch (err) {
        if (!(err instanceof WrappedError)) throw err;
        notice = err.code === 'privacy_blocked' ? `${err.field} 未通过隐私检查，已保留上版。` :
          '请输入一至两个汉字，已保留上版。';
      }
    }
    await save(report);
    // Once the atomic write succeeded, closing the confirmation window is not a cancellation.
    try {
      await load(page, html`<main class="saved"><div class="brand"><span></span> AI WRAPPED</div>
        <h1>已保存到本机</h1><p>${report.cards.length} 张图片和两份配文已就绪。</p>
        <div class="output">${proof.output}</div><button id="done">完成</button></main>`.value, style);
      await page.evaluate(() => new Promise<void>(resolve => {
        document.getElementById('done')!.onclick = () => resolve();
        setTimeout(resolve, 30000);
      }));
    } catch { /* the output is already saved */ }
    return true;
  } catch (e) {
    if (e instanceof WrappedError) throw e;
    if (displayed && (!browser.isConnected() || context.pages().every(page => page.isClosed()))) return false;
    throw new WrappedError('local_ui_unavailable');
  } finally {
    await context.close().catch(() => {});
  }
}

export async function confirmInTerminal(proof: Proof, report: Report) {
  if (!stdin.isTTY || !stdout.isTTY) throw new WrappedError('local_ui_unavailable');
  const rl = createInterface({ input: stdin, output: stdout });
  try {
    stdout.write([
      ...warnings(proof), ...report.cards.map(card => plain(card.markup)),
      '小红书（前三行为备选标题）', report.xhs, '朋友圈', report.wechat,
      `仅本机保存至 ${proof.output}。如需调整隐私开关，请取消后重新运行。`,
    ].join('\n\n') + '\n');
    const response = await rl.question('确认保存？[y/N] ');
    return /^(y|yes|确认)$/iu.test(response.trim());
  } finally {
    rl.close();
  }
}
