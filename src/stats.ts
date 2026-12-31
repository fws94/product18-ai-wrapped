import type { Dataset } from './model.js';
import { WrappedError } from './model.js';
import { clock } from './time.js';

function increment(map: Map<string, number>, key?: string) {
  if (key) map.set(key, (map.get(key) ?? 0) + 1);
}
function ranked(map: Map<string, number>) {
  return [...map].sort(([a, x], [b, y]) => y - x || a.localeCompare(b, 'zh-CN'));
}

export function summarize(data: Dataset, year: number, zone: string) {
  const local = clock(zone);
  const activity = new Map<string, number>();
  const sessions = new Map<string, number>();
  const openings = new Map<string, number>();
  const topics = new Map<string, number>();
  const sources = new Set<string>();
  const categories = new Set<string>();
  const observed = new Set<string>();
  let prompts = 0, replies = 0, written = 0, received = 0, polite = 0, corrections = 0;
  let night = 0, latest = '', calls = 0, tools = 0;
  let input = 0, read = 0, write = 0, output = 0, subagent = 0;
  const include = (fact: { timestamp_utc: string | null; account_scope: string }) => {
    if (!fact.timestamp_utc) return;
    const point = local(fact.timestamp_utc);
    if (point.year !== year) return;
    observed.add(point.date);
    sources.add(fact.account_scope);
    return point;
  };
  for (const m of data.messages) {
    const point = include(m);
    if (!point || !m.is_active_branch) continue;
    if (m.actor_role === 'assistant_visible') {
      replies++;
      received += m.visible_char_count;
    }
    if (m.actor_role !== 'user_human' || m.is_retry || !m.visible_char_count) continue;
    prompts++;
    written += m.visible_char_count;
    increment(activity, point.date);
    increment(sessions, m.account_scope + '/' + m.session_id);
    if (m.signals?.polite) polite++;
    if (m.signals?.correction) corrections++;
    increment(openings, m.signals?.opening);
    increment(topics, m.signals?.topic);
    if (point.hour === 23 || point.hour < 5) {
      night++;
      // Order 23:xx before the hours after midnight.
      if (!latest || (point.time.slice(0, 2) !== '23' && latest.slice(0, 2) === '23') ||
          ((point.hour === 23) === latest.startsWith('23') && point.time > latest)) latest = point.time;
    }
  }
  for (const u of data.usage) {
    if (u.measurement_tier !== 'exact_telemetry' || !include(u)) continue;
    calls++;
    input += u.uncached_input_tokens;
    read += u.cache_read_tokens;
    write += u.cache_write_tokens;
    output += u.output_tokens;
    if (u.subagent_session_id) subagent += u.total_throughput_tokens;
  }
  for (const event of data.tools) {
    if (!include(event)) continue;
    categories.add(event.tool_category);
    tools++;
  }
  const total = input + read + write + output;
  if (!Number.isSafeInteger(total)) throw new WrappedError('parse_failed');
  const days = activity.size;
  const dates = [...observed].sort();
  const start = dates[0] ?? '', end = dates.at(-1) ?? '';
  const span = dates.length ? 1 + (Date.parse(end) - Date.parse(start)) / 86400000 : 0;
  const [peakDay, peakCount] = ranked(activity)[0] ?? ['', 0];
  const longest = ranked(sessions)[0]?.[1] ?? 0;
  const manifests = data.manifests.filter(m => sources.has(m.account_scope));
  const top = ranked(topics)[0];
  return {
    year, zone, days, start, end, span, prompts, sessions: sessions.size, replies, written, received, tools, calls,
    input, read, write, output, total, subagent, polite, corrections, longest, peakDay, peakCount,
    night, latest, toolTypes: categories.size, sourceCount: sources.size,
    cacheHit: input + read + write ? read / (input + read + write) : null,
    ratio: written && received ? received / written : null,
    average: prompts ? Math.round(written / prompts) : 0,
    phrases: ranked(openings).filter(([, n]) => n >= 3).slice(0, 3),
    topic: top && top[1] >= 3 ? top[0] : undefined,
    retention: [...new Set(manifests.map(m => m.retention_days))].sort((a, b) => a - b),
    skipped: data.manifests.reduce((sum, m) => sum + m.skipped_lines, 0),
    undated: data.manifests.reduce((sum, m) => sum + m.unassigned_timestamp_records, 0),
  };
}
export type Stats = ReturnType<typeof summarize>;
export type PageId = 'P1' | 'P2' | 'P4' | 'P8' | 'mini';

export function pages(s: Stats, allowMini: boolean): PageId[] {
  if (!s.prompts) return [];
  if (s.days < 3 || s.prompts < 10) return allowMini ? ['mini'] : [];
  return s.prompts >= 30 ? ['P1', 'P2', 'P4', 'P8'] : ['P1', 'P2', 'P8'];
}

export function persona(s: Stats) {
  const kind = s.polite / s.prompts >= 0.25;
  const exact = s.corrections / s.prompts >= 0.15;
  const nocturnal = s.night / s.prompts >= 0.3;
  const long = s.longest >= 8;
  const trait = kind ? '有礼的' : exact ? '严谨的' : s.average >= 50 ? '细致的' : '直率的';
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
