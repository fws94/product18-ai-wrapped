import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { isDeepStrictEqual } from 'node:util';
import type { Browser, Page } from 'playwright-core';
import { load, offline } from './browser.js';
import { compose, type Report } from './cards.js';
import { html, plain } from './html.js';
import { WrappedError, type Privacy } from './model.js';
import type { Edition } from './letter.js';
import type { Stats } from './stats.js';

export interface Proof {
  stats: Stats;
  edition?: Edition;
  requestedAI?: boolean;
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

function warnings({ stats: s, allowInRepo, synthetic, edition, requestedAI }: Proof) {
  return [
    synthetic ? '本次只使用 Claude Code 合成样例，未读取个人日志。' :
      `仅统计本机可读的 ${s.sourceNames.join('、')} 记录，未包含已清理或未导入的对话。`,
    ...(!synthetic && s.retention.length ? [`Claude Code 清理周期设置或默认值为 ${s.retention.join(' / ')} 天。`] : []),
    ...(s.failures.length ? [`${s.failures.join('、')} 部分输入不可用。请检查导出结构、权限和数据库状态。`] : []),
    ...(s.sourceStats.some(x => x.external) ? ['覆盖区间按指定的外部清单判断，请核实清单与本次输入一致。'] : []),
    ...(s.sourceStats.some(x => x.weak) ? ['纯文本格式缺少稳定 ID，导入可信度较低。'] : []),
    ...(requestedAI ? [edition?.enhancement ? '已使用经授权的润色结果，请逐项核对。更改隐藏项将恢复本地回信。' :
      '当前使用本地文案。未达到回信门槛、拒绝发送或增强不可用时均保留本地版本。'] : []),
    ...(edition?.landing ? [`封底二维码指向 ${edition.landing}`] : []),
    ...(s.skipped || s.undated ? [`跳过 ${s.skipped} 条异常数据。另有 ${s.undated} 条记录缺少时间，未计入年度统计。`] : []),
    ...(allowInRepo ? ['你已允许写入 Git 仓库，请勿提交私人报告。'] : []),
  ];
}

function previewBody(proof: Proof, privacy: Privacy, report: Report, message: string) {
  const s = proof.stats;
  const [note, ...alerts] = warnings(proof);
  const displayDate = (date: string) => privacy.hideExactDates ? date.slice(0, 7) : date;
  const hasLetter = report.cards.some(c => c.id === 'P7');
  const intro = html`<div class="shell"><main class="proof">
    <div class="brand"><span></span> AI WRAPPED · ${s.year}</div>
    <h1>你的年度记录</h1>
    <p>${report.cards.length} 张卡片　·　1080 × 1440　·　${proof.edition?.enhancement ? 'AI 润色 · 本机出图' : '本地生成'}</p>
    <div class="gallery">`;
  const images = report.cards.map(card => `<div class="frame">${card.markup}</div>`).join('');
  const outro = html`</div>
    <details><summary>来源与计量范围</summary>
      ${s.sourceStats.map(entry => html`<p>${entry.label} · ${displayDate(entry.start)} 至 ${displayDate(entry.end)} · ${entry.state} · ${entry.prompts} 次提问
        ${entry.total ? ' · 遥测 ' + entry.total.toLocaleString('en-US') + ' Token' : ' · 可见文字'}</p>`)}
      ${s.total ? html`<p>主会话 ${s.total - s.subagent} Token · 子代理 ${s.subagent} Token。
        ${s.priceDate.slice(0, 7)} 价目表覆盖 ${(s.coverage * 100).toFixed(1)}%，参考费用仅含已定价部分。覆盖不足一半时不显示金额。</p>` : ''}
    </details>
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
      ${hasLetter ? html`<label class="letter-label">改写回信结尾（可选，限两句）
        <textarea id="closing" maxlength="36" autocomplete="off" spellcheck="false">${privacy.closing ?? ''}</textarea></label>` : ''}
      ${!proof.synthetic && report.cards.length > 1 ? html`
        <label>还常用哪个平台？
          <select id="supplement"><option value="">不补充</option>
          ${['DeepSeek', 'Kimi', '豆包'].map(name => html`<option ${privacy.supplement === name ? 'selected' : ''}>${name}</option>`)}
          </select></label><small>仅标注为个人自述，单独列在账单上。</small>` : ''}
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
      closing: input('closing')?.value.trim() ?? '', supplement: input('supplement')?.value ?? '',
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
        for (const control of document.querySelectorAll<HTMLInputElement | HTMLButtonElement>('button,input,textarea,select')) {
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
    proof = { ...proof };
    let privacy: Privacy = { closing: '', supplement: '', ...proof.privacy };
    let report = compose(proof.stats, privacy, proof.mini, proof.terms, proof.synthetic, proof.edition);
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
        if (switches.some(([key]) => proof.privacy[key] && !result.privacy[key])) throw new WrappedError('invalid_arguments');
        const visibilityChanged = switches.some(([key]) => result.privacy[key] !== privacy[key]);
        const edition = visibilityChanged ? { ...proof.edition, enhancement: undefined } : proof.edition;
        const updated = compose(proof.stats, result.privacy, proof.mini, proof.terms, proof.synthetic, edition);
        proof.edition = edition;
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
