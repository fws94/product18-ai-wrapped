import { readFileSync } from 'node:fs';
import { readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { launch, load, offline } from './browser.js';
import { html } from './html.js';
import { discard, endpoints, freeze, infer, instruction, type Draft, type Frozen, type Enhancement } from './inference.js';
import { WrappedError, type BrowserName } from './model.js';

type Options = Pick<Draft, 'model' | 'provider'> & { terms?: string[] };
const style = ['preview', 'enhance'].map(name =>
  readFileSync(new URL(`../assets/${name}.css`, import.meta.url), 'utf8')).join('\n');

function gate(draft: Draft, frozen: Frozen | undefined, notice: string) {
  const cloud = draft.provider === 'openai';
  return html`<div class="shell gate">
    <main class="proof"><div class="brand"><span></span> AI WRAPPED · 01 / 02</div>
      <h1>要让 AI 润色这份年报吗？</h1>
      <p>这里只有一次独立请求，没有对话历史或可调用的工具。发送后，仍需在下一步确认成品。</p>
      <section><label for="material">本次素材</label>
        <p>请逐字核对。可以删减内容，避免添加姓名、项目名或其他私人信息。</p>
        <textarea id="material" maxlength="3000" autocomplete="off" spellcheck="false" disabled>
${draft.material}</textarea>
      </section>
      <section><h2>固定指令</h2><p id="instruction">${instruction}</p></section>
      <details><summary>核对完整请求体 · JSON</summary>
        <pre id="payload">${frozen?.body ?? '当前设置无法生成请求。'}</pre>
      </details>
    </main>
    <aside class="panel">
      <div class="eyebrow">发送前确认</div><h2>接收方与模型</h2>
      <label>提供方<select id="provider" disabled>
        <option value="openai" ${cloud ? 'selected' : ''}>OpenAI · 云端</option>
        <option value="ollama" ${cloud ? '' : 'selected'}>Ollama · 本机</option>
      </select></label>
      <label>模型<input id="model" maxlength="129" autocomplete="off" spellcheck="false" value="${draft.model}" disabled></label>
      <p>请求地址</p><code id="endpoint">${endpoints[draft.provider]}</code>
      <p class="warning" id="locality">${frozen?.locality ?? '尚未通过校验'}</p>
      <p>${cloud ? '确认后素材将发送到 OpenAI，可能产生 API 费用。' :
        '发送前会再次核对本机服务与模型，校验失败将继续使用本地模板。'}</p>
      <p>请求体 SHA-256</p><code id="sha">${frozen?.sha256 ?? '无'}</code>
      <div id="notice" role="alert">${notice}</div>
      <button id="approve" disabled>${cloud ? '确认发送至 OpenAI 云端' : '确认使用本机模型'}</button>
      <button id="decline" disabled>不发送，用本地模板</button>
      <p>发送前关闭本窗口也会继续使用本地模板。修改素材、模型或提供方后需重新核对。</p>
    </aside></div>`.value;
}

function ask(page: Page, draft: Draft, frozen?: Frozen) {
  return page.evaluate(({ draft, frozen, instruction }) => new Promise<{ action: string; next: Draft }>(resolve => {
    const control = (id: string) => document.getElementById(id) as HTMLInputElement;
    const material = control('material'), provider = control('provider'), model = control('model');
    const approve = control('approve'), decline = control('decline'), notice = control('notice');
    const fields = [material, provider, model, approve, decline];
    let edited = false;
    function refresh() {
      edited = true;
      control('sha').textContent = '已失效';
      control('payload').textContent = '请先更新请求。';
      control('locality').textContent = '等待重新校验';
      control('endpoint').textContent = '请先更新请求。';
      approve.disabled = false;
      approve.textContent = '更新请求，重新核对';
      notice.textContent = '原请求已失效。更新只会重新校验和展示请求，不会发送素材。';
    }
    document.oninput = document.onchange = refresh;
    provider.onchange = () => { model.value = provider.value === 'ollama' ? 'qwen3:8b' : 'gpt-4o-mini'; };
    function choose(send: boolean) {
      const next = { material: material.value, model: model.value, provider: provider.value as Draft['provider'] };
      // Recheck the displayed tuple and exact body, even for changes without an input event.
      const matches = frozen && !edited && draft.provider === next.provider && draft.model === next.model &&
        draft.material === next.material && control('endpoint').textContent === frozen.endpoint &&
        control('locality').textContent === frozen.locality && control('sha').textContent === frozen.sha256 &&
        control('payload').textContent === frozen.body && control('instruction').textContent === instruction;
      const action = !send ? 'decline' : matches ? 'approve' : 'update';
      for (const field of fields) field.disabled = true;
      notice.textContent = action === 'approve' ? '正在请求润色…' : '正在处理…';
      resolve({ action, next });
    }
    approve.onclick = () => choose(true);
    decline.onclick = () => choose(false);
    document.onkeydown = event => { if (event.key === 'Escape') decline.click(); };
    for (const field of fields) field.disabled = false;
    approve.disabled = !frozen;
    document.body.dataset.ready = 'true';
  }), { draft, frozen, instruction });
}

export async function reviewEnhancement(browser: Browser, runDir: string, initial: Draft,
  terms: string[] = []): Promise<Enhancement | null> {
  const { context, blocked } = await offline(browser, true);
  const path = join(runDir, 'frozen_request.json');
  try {
    const page = await context.newPage();
    let draft = initial;
    while (true) {
      let frozen: Frozen | undefined;
      let notice = '';
      if (draft.provider === 'openai' && !process.env.AI_WRAPPED_OPENAI_API_KEY?.trim()) {
        notice = '未配置 AI_WRAPPED_OPENAI_API_KEY。可切换到本机模型或使用模板。';
      } else {
        try {
          frozen = await freeze(draft, terms);
        } catch (e) {
          notice = e instanceof WrappedError ? `${e.field} 未通过隐私检查，请修改。` :
            draft.provider === 'ollama' ? '请检查素材、模型和 Ollama 云功能关闭状态。' : '请缩短素材并检查模型名与特殊字符。';
        }
      }
      if (frozen) await writeFile(path, frozen.body, { flag: 'wx', mode: 0o600 });
      try {
        await load(page, gate(draft, frozen, notice), style);
        if (blocked.length) return null;
        const { action, next } = await ask(page, draft, frozen);
        if (blocked.length || action === 'decline') return null;
        if (action === 'approve' && frozen) {
          if (next.provider !== frozen.provider || next.model !== frozen.model || next.material !== frozen.material ||
              !Buffer.from(frozen.body).equals(await readFile(path))) return null;
          return await infer(frozen, terms);
        }
        draft = next;
      } finally {
        if (frozen) {
          discard(frozen);
          await unlink(path);
        }
      }
    }
  } catch {
    // Closing, missing capabilities, changed locality, transport and response
    // failures all continue with the local report. Never retry another target.
    return null;
  } finally {
    await context.close().catch(() => {});
  }
}

export async function enhance(material: string, runDir: string, browser: BrowserName,
  options: Options): Promise<Enhancement | null> {
  let window: Browser | undefined;
  try {
    window = await launch(browser, false);
    return await reviewEnhancement(window, runDir, {
      material, model: options.model, provider: options.provider,
    }, options.terms);
  } catch {
    return null;
  } finally {
    await window?.close().catch(() => {});
  }
}
