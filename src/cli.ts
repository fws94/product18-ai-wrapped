import { parseArgs } from 'node:util';
import { randomBytes } from 'node:crypto';
import { launch, render } from './browser.js';
import { compose, type Report } from './cards.js';
import { demo } from './demo.js';
import { WrappedError, type Privacy, type BrowserName, type ErrorCode } from './model.js';
import { confirmInTerminal, review, type Proof } from './preview.js';
import { scan } from './sources.js';
import { pages, summarize } from './stats.js';
import { clean, destination, publish, withRun } from './storage.js';
import { clock, defaultYear } from './time.js';

const help = `AI Wrapped · 本地年终报告
  ai-wrapped doctor                         检查离线浏览器和渲染环境
  ai-wrapped demo [--preview]               只用内置合成数据，直接保存或先预览
  ai-wrapped generate --caller cli          读取本机 Claude Code 日志并确认导出
  ./bin/ai-wrapped-host.sh generate         宿主入口，启动 Node 前清理调试设置
  ai-wrapped clean                          只清理异常退出遗留的私有运行目录

  --year YYYY                               1–2 月默认上一年，其余月份默认当年
  --tz Asia/Shanghai                        默认系统时区
  --input PATH                              只读指定的 projects 目录或 JSONL，可重复
  --output PATH                             新目录或空目录，默认 ~/Downloads/ai-wrapped-YYYY
  --caller cli                              独立命令行
  --browser auto|chromium|chrome|msedge     优先已安装的 Playwright Chromium
  --ui window|terminal                      默认独立窗口，终端确认仅限独立 CLI
  --keyword 关键词                          封面使用一至两个汉字
  --hide-exact-dates  --hide-late-night-time  --hide-catchphrases  --hide-topics
  --redact-terms 名称,代号                  可重复，任一词命中即阻止导出
  --allow-mini-card                         低样本时仅生成一张，零提问仍不生成
  --allow-in-repo                           允许写入 Git 工作区，仅限独立 CLI
  --help                                    显示帮助`;

const errors: Record<ErrorCode, string> = {
  invalid_arguments: '参数无效。请用 --help 查看用法。',
  parse_failed: '日志无法解析。请检查 JSONL 文件是否完整。',
  input_unavailable: '无法读取输入，请检查日志目录与权限。',
  local_ui_unavailable: '独立预览不可用。请在本机独立终端使用 --caller cli --ui terminal。',
  browser_unavailable: '未找到可用的浏览器。请安装 Chromium 或使用 --browser chrome / msedge。',
  privacy_blocked: '隐私检查未通过，未导出。请调整封面词或隐私开关。',
  unsafe_output: '输出位置存在隐私风险。请使用 Git 仓库外的独立目录。',
  output_exists: '输出目录已有内容，请选择空目录或新目录。',
  unsafe_state: '私有运行目录不可用，请检查所有者、权限和位置。',
  render_failed: '离线渲染失败或版面尺寸异常，未导出。',
  io_error: '本地读写失败，请检查空间与权限。',
  setup_required: '请先在项目目录运行 npm ci 和 npm run build。',
};
type Caller = 'cli' | 'host-agent';
export type Status = 'ok' | 'error' | 'cancelled' | 'insufficient_data' | 'low_sample';
interface Result { status: Status; error_code?: ErrorCode }

function parse(args: string[], caller: Caller) {
  const string = { type: 'string' } as const, flag = { type: 'boolean' } as const;
  const { values: v, positionals } = parseArgs({ args, allowPositionals: true, strict: true, options: {
    caller: string, mode: string, input: { type: 'string', multiple: true }, year: string,
    tz: string, output: string, browser: string, ui: string, keyword: string,
    'hide-exact-dates': flag, 'hide-late-night-time': flag, 'hide-catchphrases': flag,
    'hide-topics': flag, 'redact-terms': { type: 'string', multiple: true },
    'allow-mini-card': flag, 'allow-in-repo': flag,
    preview: flag, help: { type: 'boolean', short: 'h' },
  } });
  const command = v.help || !args.length ? 'help' : positionals[0] ?? 'generate';
  const agent = caller === 'host-agent';
  const zone = v.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  clock(zone);
  const year = v.year === undefined ? defaultYear(zone) : Number(v.year);
  const browser = v.browser ?? 'auto';
  const ui = v.ui ?? 'window';
  const inputs = v.input ?? [];
  if (positionals.length > 1 || !['help', 'generate', 'clean', 'demo', 'doctor'].includes(command) ||
      (v.caller ?? 'cli') !== caller || (v.mode ?? 'local-only') !== 'local-only' ||
      !['auto', 'chromium', 'chrome', 'msedge'].includes(browser) ||
      !['window', 'terminal'].includes(ui) ||
      (agent && (ui !== 'window' || v['allow-in-repo'] || !['generate', 'doctor'].includes(command))) ||
      (v.preview && command !== 'demo') || (command !== 'generate' && inputs.length) ||
      inputs.some(p => !p.trim()) || v.output?.trim() === '' ||
      (v.year !== undefined && !/^\d{4}$/.test(v.year)) || year < 1000 || year > 9998 ||
      (v.keyword !== undefined && !/^\p{Script=Han}{1,2}$/u.test(v.keyword))) {
    throw new WrappedError('invalid_arguments');
  }
  const privacy: Privacy = {
    hideExactDates: Boolean(v['hide-exact-dates']), hideLateNightTime: Boolean(v['hide-late-night-time']),
    hideTopics: Boolean(v['hide-topics']), hideCatchphrases: Boolean(v['hide-catchphrases']),
    keyword: v.keyword ?? '',
  };
  return { command, zone, year, browser: browser as BrowserName, ui, inputs, privacy,
    allow: Boolean(v['allow-in-repo']), mini: Boolean(v['allow-mini-card']), output: v.output,
    terms: [...new Set((v['redact-terms'] ?? []).flatMap(group => group.split(',')).map(t => t.trim()).filter(Boolean))],
    preview: v.preview };
}

type Options = ReturnType<typeof parse>;
type Log = (message: string) => void;

async function generate(o: Options, log: Log): Promise<Status> {
  const synthetic = o.command === 'demo';
  const data = synthetic ? demo(o.year) : await scan(o.inputs);
  const s = summarize(data, o.year, o.zone);
  if (!s.prompts) {
    log(`${o.year} 年没有可归年的有效提问，未生成卡片。请检查年份、时区、日志保留期或 --input。`);
    return 'insufficient_data';
  }
  if (!pages(s, o.mini).length) {
    log(`仅有 ${s.days} 个活跃日、${s.prompts} 次提问。完整报告至少需要 3 天和 10 次提问。可选 --allow-mini-card。`);
    return 'low_sample';
  }
  const output = await destination(o.output, o.year, o.allow);
  const proof: Proof = { stats: s, output, privacy: o.privacy, terms: o.terms, mini: o.mini, allowInRepo: o.allow, synthetic };
  const draft = compose(s, proof.privacy, proof.mini, proof.terms, synthetic);
  const save = async (report: Report) => {
    const browser = await launch(o.browser, true);
    try {
      const images = await render(browser, report, o.terms);
      await publish(output, o.allow, s.year, report, images, o.terms);
    } catch (err) {
      if (err instanceof WrappedError) throw err;
      throw new WrappedError('io_error');
    } finally {
      await browser.close().catch(() => {});
    }
  };
  if (synthetic && !o.preview) {
    await save(draft);
  } else if (o.ui === 'terminal') {
    if (!await confirmInTerminal(proof, draft)) return 'cancelled';
    await save(draft);
  } else {
    const browser = await launch(o.browser, false);
    try {
      if (!await review(browser, proof, save)) return 'cancelled';
    } finally {
      await browser.close().catch(() => {});
    }
  }
  log(`${synthetic ? '合成样例 · ' : ''}已保存 ${draft.cards.length} 张图片与两份配文到 ${output}`);
  return 'ok';
}

export async function run(args: string[], caller: Caller, id = randomBytes(16).toString('hex')): Promise<Result> {
  const log: Log = text => { if (caller === 'cli') process.stdout.write(text + '\n'); };
  let o: Options;
  try {
    o = parse(args, caller);
  } catch {
    log(errors.invalid_arguments);
    return { status: 'error', error_code: 'invalid_arguments' };
  }
  try {
    if (o.command === 'help') {
      log(help);
      return { status: 'ok' };
    }
    if (o.command === 'clean') {
      log(`已移除 ${await clean()} 个闲置运行目录。`);
      return { status: 'ok' };
    }
    return await withRun(id, async (): Promise<Result> => {
      if (o.command === 'doctor') {
        const browser = await launch(o.browser, true);
        try {
          const s = summarize(demo(o.year), o.year, o.zone);
          const report = compose(s, o.privacy, false, [], true);
          await render(browser, report, []);
          log(`环境检查通过 · Node ${process.version} · Chromium ${browser.version()} · 离线渲染 1080 × 1440`);
          return { status: 'ok' };
        } finally {
          await browser.close().catch(() => {});
        }
      }
      return { status: await generate(o, log) };
    });
  } catch (err) {
    const code = err instanceof WrappedError ? err.code : 'io_error';
    log(errors[code] + (err instanceof WrappedError && err.field ? `（${err.field}）` : ''));
    return { status: 'error', error_code: code };
  }
}
