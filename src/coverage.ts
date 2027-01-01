import type { SourceManifest } from './model.js';
import { clock } from './time.js';

type Interval = [number, number];
const day = 86_400_000;
function union(items: Interval[]): Interval[] {
  const result: Interval[] = [];
  for (const [start, end] of items.sort(([a], [b]) => a - b)) {
    const last = result.at(-1);
    if (!last || start > last[1]) result.push([start, end]);
    else last[1] = Math.max(last[1], end);
  }
  return result;
}

function intersect(a: Interval[], b: Interval[]) {
  const result: Interval[] = [];
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    const start = Math.max(a[i][0], b[j][0]), end = Math.min(a[i][1], b[j][1]);
    if (start < end) result.push([start, end]);
    if (a[i][1] <= b[j][1]) i++;
    else j++;
  }
  return result;
}

const duration = (items: Interval[]) => items.reduce((sum, [a, b]) => sum + b - a, 0);

// Find the first instant belonging to the target wall-clock year, including
// zones that change offset at midnight. Do not mix intervals from other years.
function yearStart(year: number, zone: string) {
  const local = clock(zone);
  let lo = Date.UTC(year, 0, 1) - day, hi = lo + 2 * day;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (local(new Date(mid)).year < year) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function overlap(manifests: SourceManifest[], year: number, zone: string) {
  const none = { days: 0, fraction: 0, comparable: false, intervals: [] as Interval[] };
  if (manifests.length < 2 || manifests.some(m => m.coverage_completeness !== 'verified_complete' ||
      m.skipped_lines || m.unassigned_timestamp_records || !m.coverage_intervals_json.length)) return none;
  const window: Interval[] = [[yearStart(year, zone), yearStart(year + 1, zone)]];
  const sets: Interval[][] = [];
  for (const meta of manifests) {
    const times = meta.coverage_intervals_json.map(([start, end]): Interval => [Date.parse(start), Date.parse(end)]);
    if (times.some(([a, b]) => !(a < b))) return none;
    sets.push(intersect(union(times), window));
  }
  const intervals = sets.reduce(intersect);
  const ms = duration(intervals);
  const fraction = ms / (duration(union(sets.flat())) || 1);
  return { days: ms / day, fraction, comparable: ms >= day * 7 && fraction >= 0.70, intervals };
}

const labels = new Map(Object.entries({
  'claude-code': 'Claude Code', 'claude-web': 'Claude 网页版', chatgpt: 'ChatGPT', codex: 'Codex',
  'gemini-cli': 'Gemini CLI', cursor: 'Cursor', antigravity: 'Antigravity', deepseek: 'DeepSeek',
  kimi: 'Kimi', doubao: '豆包', generic: '对话导出', exports: '导出文件', api: 'API',
  'openai-api': 'OpenAI API', 'anthropic-api': 'Claude API', 'gemini-api': 'Gemini API',
}));
export const sourceLabel = (name: string) => labels.get(name) ?? '其他记录';
export const completeness = { verified_complete: '已确认', unknown: '完整性未知',
  known_gaps: '有缺档', retention_truncated: '保留期受限' };

export function family(model: string) {
  if (model.startsWith('claude-')) return 'Claude';
  if (/^(?:o[134]|gpt-)/.test(model)) return 'OpenAI';
  if (model.startsWith('gemini-')) return 'Gemini';
  return '其他模型';
}
