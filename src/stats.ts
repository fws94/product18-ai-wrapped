import { WrappedError, type Dataset } from './model.js';
import { clock } from './time.js';
import { canonical, price, priceDate, publicModel } from './meter.js';
import { completeness, family, overlap, sourceLabel } from './coverage.js';

function increment(map: Map<string, number>, key?: string) {
  if (key) map.set(key, (map.get(key) ?? 0) + 1);
}
function ranked(map: Map<string, number>) {
  return [...map].sort(([a, x], [b, y]) => y - x || a.localeCompare(b, 'zh-CN'));
}
const keyOf = (source: string, account: string) => source + '/' + account;
const elapsed = (start: string, end: string) => start ? 1 + (Date.parse(end) - Date.parse(start)) / 86400000 : 0;
const toolsByKind = { file_read: '阅读文件', file_edit: '编辑文件', shell_exec: '运行命令', web_search: '联网检索',
  mcp_call: '连接工具', subagent_spawn: '委派任务', other: '其他操作' };

export function summarize(data: Dataset, year: number, zone: string) {
  const local = clock(zone);
  const activity = new Map<string, number>();
  const sessions = new Map<string, number>();
  const openings = new Map<string, number>();
  const topics = new Map<string, number>();
  const sources = new Map<string, { source: string; start: string; end: string; prompts: number; total: number }>();
  const categories = new Map<string, number>();
  const observed = new Set<string>();
  const models = new Set<string>();
  const hours: number[] = Array(24).fill(0);
  const months = Array.from({ length: 12 }, (_, i) => ({ month: i + 1, n: 0, topics: new Map<string, number>() }));
  let prompts = 0, replies = 0, written = 0, received = 0, polite = 0, corrections = 0;
  let night = 0, latest = '', latestDate = '', calls = 0, tools = 0;
  let input = 0, read = 0, write = 0, output = 0, subagent = 0, unattributed = 0, usd = 0, priced = 0;
  const include = (fact: { timestamp_utc: string | null; account_scope: string; source: string }) => {
    if (!fact.timestamp_utc) return;
    const point = local(fact.timestamp_utc);
    if (point.year !== year) return;
    observed.add(point.date);
    const key = keyOf(fact.source, fact.account_scope);
    const stats = sources.get(key) ?? { source: fact.source, start: point.date, end: point.date, prompts: 0, total: 0 };
    if (stats.start > point.date) stats.start = point.date;
    if (stats.end < point.date) stats.end = point.date;
    sources.set(key, stats);
    return { ...point, stats, key };
  };
  for (const m of data.messages) {
    if (!m.is_active_branch || !m.visible_char_count ||
        (m.actor_role !== 'assistant_visible' && (m.actor_role !== 'user_human' || m.is_retry))) continue;
    const point = include(m);
    if (!point) continue;
    if (m.model_canonical && m.model_canonical !== 'unknown') models.add(canonical(m.model_canonical));
    if (m.actor_role === 'assistant_visible') {
      replies++;
      received += m.visible_char_count;
      continue;
    }
    prompts++;
    point.stats.prompts++;
    hours[point.hour]++;
    const month = months[point.month - 1];
    month.n++;
    increment(month.topics, m.signals?.topic);
    written += m.visible_char_count;
    increment(activity, point.date);
    increment(sessions, point.key + '/' + m.session_id);
    if (m.signals?.polite) polite++;
    if (m.signals?.correction) corrections++;
    increment(openings, m.signals?.opening);
    increment(topics, m.signals?.topic);
    if (point.hour === 23 || point.hour < 5) {
      night++;
      if (!latest || (point.hour !== 23 && latest.startsWith('23')) ||
          ((point.hour === 23) === latest.startsWith('23') && point.time > latest)) {
        latest = point.time;
        latestDate = point.date;
      }
    }
  }
  for (const u of data.usage) {
    if (u.measurement_tier !== 'exact_telemetry') continue;
    const point = include(u);
    if (!point) continue;
    calls++;
    point.stats.total += u.total_throughput_tokens;
    if (u.model_canonical && u.model_canonical !== 'unknown') models.add(canonical(u.model_canonical));
    input += u.uncached_input_tokens;
    read += u.cache_read_tokens;
    write += u.cache_write_tokens;
    output += u.output_tokens;
    unattributed += u.unattributed_tokens ?? 0;
    const amount = price(u);
    usd += amount.usd;
    priced += amount.priced;
    if (u.subagent_session_id) subagent += u.total_throughput_tokens;
  }
  for (const event of data.tools) {
    if (!include(event)) continue;
    increment(categories, toolsByKind[event.tool_category]);
    tools++;
  }
  const total = input + read + write + output + unattributed;
  if (!Number.isSafeInteger(total)) throw new WrappedError('parse_failed');
  const days = activity.size;
  const dates = [...observed].sort();
  const start = dates[0] ?? '', end = dates.at(-1) ?? '';
  const span = elapsed(start, end);
  const [peakDay, peakCount] = ranked(activity)[0] ?? ['', 0];
  const longest = ranked(sessions)[0]?.[1] ?? 0;
  const manifests = data.manifests.filter(m => sources.has(keyOf(m.adapter_name, m.account_scope)));
  const sourceStats = [...sources.entries()].map(([key, entry]) => {
    const meta = manifests.find(m => keyOf(m.adapter_name, m.account_scope) === key);
    return { ...entry, label: sourceLabel(entry.source), weak: meta?.confidence === 'low',
      state: completeness[meta?.coverage_completeness ?? 'unknown'], external: Boolean(meta?.external_coverage) };
  });
  const sourceNames = [...new Set(sourceStats.map(s => s.label))];
  const comparison = overlap(manifests, year, zone);
  if (manifests.length !== sources.size || data.failedSources?.length || sourceStats.some(s => !s.total)) comparison.comparable = false;
  const distribution = new Map<string, number>();
  const contributing = new Set<string>();
  const modelLabels = [...models].map(m => publicModel(m)).filter(m => m !== undefined);
  const singleFamily = new Set([...models].map(family)).size === 1;
  if (comparison.comparable || sources.size === 1) {
    for (const u of data.usage) {
      if (u.measurement_tier !== 'exact_telemetry' || !u.timestamp_utc || !u.total_throughput_tokens) continue;
      const stamp = Date.parse(u.timestamp_utc);
      if (sources.size === 1 ? local(u.timestamp_utc).year !== year :
          !comparison.intervals.some(([a, b]) => a <= stamp && stamp < b)) continue;
      contributing.add(keyOf(u.source, u.account_scope));
      const exact = singleFamily && publicModel(u.model_canonical);
      increment(distribution, exact || (u.model_canonical === 'unknown' ? '型号未知' : family(u.model_canonical)));
    }
  }
  if (sources.size > 1 && contributing.size !== sources.size) {
    comparison.comparable = false;
    distribution.clear();
  }
  const ordered = [...activity.keys()].sort();
  let streak = 0, current = 0, prior = '';
  for (const date of ordered) {
    current = elapsed(prior, date) === 2 ? current + 1 : 1;
    streak = Math.max(streak, current);
    prior = date;
  }
  const peakHour = hours.indexOf(Math.max(...hours));
  const top = ranked(topics)[0];
  const timeline = months.filter(m => m.n).map(m => ({ month: m.month, n: m.n, topic: ranked(m.topics)[0]?.[0] }));
  const quarters = new Set(timeline.map(m => Math.floor((m.month - 1) / 3))).size;
  const coverage = total ? priced / total : 0;
  return {
    year, zone, days, start, end, span, prompts, sessions: sessions.size, replies, written, received, tools, calls,
    input, read, write, output, total, subagent, polite, corrections, longest, peakDay, peakCount,
    night, latest, latestDate, toolTypes: categories.size, sourceCount: sources.size, sourceNames, sourceStats,
    hours, streak, timeline, quarters, peakHour, modelLabels, modelCount: models.size, distribution: ranked(distribution),
    humanSpan: elapsed(ordered[0], prior), daily: Object.fromEntries(activity),
    comparison, topics: ranked(topics), toolCounts: ranked(categories),
    classified: [...topics.values()].reduce((a, b) => a + b, 0),
    coverage, priceDate, cost: coverage >= 0.5 ? usd : null, unattributed,
    cacheHit: input + read + write ? read / (input + read + write) : null,
    ratio: written && received ? received / written : null,
    average: prompts ? Math.round(written / prompts) : 0,
    phrases: ranked(openings).filter(([, n]) => n >= 3).slice(0, 3),
    topic: top && top[1] >= 3 ? top[0] : undefined,
    failures: [...new Set((data.failedSources ?? []).map(sourceLabel))],
    retention: [...new Set(manifests.filter(m => m.adapter_name === 'claude-code').map(m => m.retention_days))].sort((a, b) => a - b),
    skipped: data.manifests.reduce((sum, m) => sum + m.skipped_lines, 0),
    undated: data.manifests.reduce((sum, m) => sum + m.unassigned_timestamp_records, 0),
  };
}
export type Stats = ReturnType<typeof summarize>;
export type PageId = 'P1' | 'P2' | 'P3' | 'P4' | 'P5' | 'P6' | 'P7' | 'P8' | 'mini';

export function pages(s: Stats, allowMini: boolean, phase: 2 | 3 = 3): PageId[] {
  if (!s.prompts) return [];
  if (s.days < 3 || s.prompts < 10) return allowMini ? ['mini'] : [];
  const ids: PageId[] = ['P1', 'P2'];
  if (s.days >= 7 && s.prompts >= 20) ids.push('P3');
  if (s.prompts >= 30) ids.push('P4');
  if (s.sourceNames.length >= 2 || s.modelCount >= 2 || s.tools >= 20 || s.classified >= 50) ids.push('P5');
  if (phase >= 3) {
    if (s.humanSpan >= 60 && (s.quarters >= 2 || s.timeline.length >= 3)) ids.push('P6');
    if (s.days >= 14 && s.prompts >= 50) ids.push('P7');
  }
  return [...ids, 'P8'];
}

export function persona(s: Stats) {
  const kind = s.polite / s.prompts >= 0.25;
  const exact = s.corrections / s.prompts >= 0.15;
  const nocturnal = s.night / s.prompts >= 0.3;
  const long = s.longest >= 8;
  const trait = kind ? (exact ? '温和而严谨的' : '有礼的') : exact ? '严谨的' : '直率的';
  const type = nocturnal ? '深夜提问者' : long ? '追问家' : s.toolTypes >= 3 ? '实验派' :
    s.average >= 80 ? '长文作者' : s.peakCount / s.prompts >= 0.4 ? '冲刺选手' :
    s.days >= 60 ? '长跑选手' : s.average <= 15 ? '短句派' : '观察家';
  const keyword = long ? '推敲' : nocturnal ? '夜读' : s.average <= 15 ? '精简' :
    exact ? '求真' : kind ? '礼遇' : '探索';
  const verdict = nocturnal ? `${s.night} 次提问，落在夜里十一点到清晨五点。` :
    long ? `最长的一场对话，你一连问了 ${s.longest} 次。` :
    `平均 ${s.average} 个字，是你一次提问的长度。`;
  const wish = long ? '愿每一次追问，都能再靠近答案一点。' :
    nocturnal ? '愿深夜的好奇，都有白天的回音。' :
    '愿你继续把脑海里的问号，写成下一行。';
  // Rates are personal, bounded observations, not percentile rankings.
  const axes: [string, number][] = [
    ['活跃度', s.days / s.span], ['礼貌度', s.polite / s.prompts],
    ['夜行度', s.night / s.prompts], ['追问度', (s.prompts - s.sessions) / s.prompts],
  ];
  if (s.ratio != null) axes.push(['扩写度', s.received / (s.received + s.written)]);
  return { trait, type, keyword, verdict, wish, axes };
}
