import { applyCoverage, withDictionary } from './settings.js';
import { parseArgs } from 'node:util';
import { randomBytes } from 'node:crypto';
import { launch, render } from './browser.js';
import { compose, type Report } from './cards.js';
import { enhance } from './enhance.js';
import { material, safeEnhancement, type Edition } from './letter.js';
import { demo } from './demo.js';
import { WrappedError, type Privacy, type BrowserName, type ErrorCode } from './model.js';
import { confirmInTerminal, review, type Proof } from './preview.js';
import { scan, localSources } from './sources.js';
import { pages, summarize } from './stats.js';
import { clean, destination, publish, withRun } from './storage.js';
import { clock, defaultYear } from './time.js';

const help = `AI Wrapped · 本地年终报告
  ai-wrapped doctor                         检查离线浏览器和渲染环境
  ai-wrapped demo [--preview]               只用内置合成数据，直接保存或先预览
  ai-wrapped generate --caller cli          读取本机支持的工具日志并确认导出
  ./bin/ai-wrapped-host.sh generate         宿主入口，启动 Node 前清理调试设置
  ai-wrapped clean                          只清理异常退出遗留的私有运行目录

  --year YYYY                               1–2 月默认上一年，其余月份默认当年
  --tz Asia/Shanghai                        默认系统时区
  --input PATH                              只读指定的日志、导出文件或目录，可重复
  --sources LIST                            仅扫描指定客户端，按逗号分隔，与 --input 互斥
                                            claude-code,codex,gemini-cli,antigravity,cursor
  --coverage PATH                           可选的来源覆盖清单，不从首尾日期推定完整性
  --dictionary PATH                         本地礼貌、纠错补充词表（JSON）
  --platform xhs|wechat|clean               默认 xhs，wechat 需 --landing-url HTTPS地址
  --tone literary|playful|factual            回信文风，默认克制文艺
  --ai-enhanced                             达到回信门槛后，在独立窗口逐字确认才请求润色
  --provider openai|ollama --model NAME     仅限增强模式，默认 openai / gpt-4o-mini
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
  parse_failed: '未能读取有效记录。请检查导出结构、日志格式或 Cursor 数据库的一致读取权限。',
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
    dictionary: string, coverage: string, sources: string, platform: string, 'landing-url': string, tone: string,
    'ai-enhanced': flag, provider: string, model: string,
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
  const platform = v.platform ?? 'xhs', tone = v.tone ?? 'literary';
  const provider = v.provider ?? 'openai';
  const model = v.model ?? (provider === 'openai' ? 'gpt-4o-mini' : 'qwen3:8b');
  const sources = v.sources?.split(',').map(s => s.trim());
  if (([v.dictionary, v.coverage].some(p => p !== undefined && (!p.trim() || command !== 'generate'))) ||
      (v.sources !== undefined && (inputs.length || command !== 'generate' ||
      sources?.some(s => !localSources.some(name => name === s)))) ||
      (v['ai-enhanced'] && (command !== 'generate' || ui !== 'window' || v.mode === 'local-only')) ||
      (!v['ai-enhanced'] && (v.provider !== undefined || v.model !== undefined)) ||
      !['openai', 'ollama'].includes(provider) || !/^[a-z0-9][a-z0-9_.:-]{0,128}$/i.test(model) ||
      !['literary','playful','factual'].includes(tone) || !['xhs','wechat','clean'].includes(platform) ||
      (platform === 'wechat') !== (v['landing-url'] !== undefined) ||
      positionals.length > 1 || !['help', 'generate', 'clean', 'demo', 'doctor'].includes(command) ||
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
  const edition: Edition = { platform: platform as Edition['platform'], tone: tone as Edition['tone'], landing: v['landing-url'] };
  return { edition, dictionary: v.dictionary, coverage: v.coverage, selected: localSources.filter(s => !sources || sources.includes(s)),
    ai: v['ai-enhanced'] ? { provider: provider as 'openai' | 'ollama', model } : undefined,
    command, zone, year, browser: browser as BrowserName, ui, inputs, privacy,
    allow: Boolean(v['allow-in-repo']), mini: Boolean(v['allow-mini-card']), output: v.output,
    terms: [...new Set((v['redact-terms'] ?? []).flatMap(group => group.split(',')).map(t => t.trim()).filter(Boolean))],
    preview: v.preview };
}

type Options = ReturnType<typeof parse>;
type Log = (message: string) => void;

async function generate(o: Options, log: Log, runDir: string): Promise<Status> {
  const synthetic = o.command === 'demo';
  const configs = [o.dictionary, o.coverage].filter(path => path !== undefined);
  const data = synthetic ? demo(o.year) : await withDictionary(o.dictionary, () => scan(o.inputs, o.selected, configs));
  if (o.coverage) await applyCoverage(data, o.coverage);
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
  const edition = o.edition;
  const proof: Proof = { stats: s, edition, requestedAI: Boolean(o.ai), output, privacy: o.privacy, terms: o.terms, mini: o.mini, allowInRepo: o.allow, synthetic };
  // Preflight the local fallback and destination before even opening Gate A.
  const draft = compose(s, proof.privacy, proof.mini, proof.terms, synthetic, edition);
  if (o.ai && draft.cards.some(card => card.id === 'P7')) {
    const response = await enhance(material(s, o.privacy, edition), runDir, o.browser, { ...o.ai, terms: o.terms });
    edition.enhancement = safeEnhancement(response, s, o.privacy, o.terms);
  }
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
    return await withRun(id, async (runDir): Promise<Result> => {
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
      return { status: await generate(o, log, runDir) };
    });
  } catch (err) {
    const code = err instanceof WrappedError ? err.code : 'io_error';
    log(errors[code] + (err instanceof WrappedError && err.field ? `（${err.field}）` : ''));
    return { status: 'error', error_code: code };
  }
}
