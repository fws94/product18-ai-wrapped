import { basename } from 'node:path';
import { digest } from './claude.js';
import { ImportFacts, modelName, obj, str, textContent, utc, type Row } from './import-facts.js';
import { normalizeUsage } from './meter.js';
import { WrappedError, type Category, type Dataset, type MessageRecord, type ToolEventRecord,
  type UsageRecord } from './model.js';
import { lines } from './streams.js';

type File = { path: string; scope: string };
type Counters = NonNullable<ReturnType<typeof normalizeUsage>> & { unattributed_tokens?: number };
interface Snapshot {
  timestamp_utc: string | null;
  value: Counters;
  model: string;
  incremental: boolean;
  last: Counters | null;
}
interface Session {
  id: string;
  provider: 'openai' | 'unknown';
  start: string | null;
  parent: string | null;
  baseline: Counters | null;
  agent: boolean;
  messages: MessageRecord[];
  tools: ToolEventRecord[];
  series: Snapshot[];
}

const archived = (path: string) => /(?:^|[\\/])archived_sessions[\\/]/.test(path);
const count = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

// A total without a split is useful for throughput. Do not invent a number
// of input tokens, a cache hit rate, or a price for that part.
function unclassified(n: number): Counters {
  return { uncached_input_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0,
    cache_write_breakdown_json: {}, output_tokens: 0, reasoning_tokens_included: null,
    total_throughput_tokens: n, unattributed_tokens: n };
}

function counters(raw: unknown): Counters | null {
  if (count(raw)) return unclassified(raw);
  const row = obj(raw);
  if ((row.input_tokens == null || row.output_tokens == null) && count(row.total_tokens)) {
    return unclassified(row.total_tokens);
  }
  return normalizeUsage('codex_rollout', row);
}

const total = (c: Counters | null) => c?.total_throughput_tokens ?? 0;
const input = (c: Counters) => c.uncached_input_tokens + c.cache_read_tokens + c.cache_write_tokens;

function delta(now: Counters, last: Counters | null): Counters {
  if (!last || !total(last)) return now;
  const n = total(now) - total(last);
  if (now.unattributed_tokens || last.unattributed_tokens) return unclassified(n);
  const tiers: Row = {};
  for (const key of ['retention_30m', 'retention_12h']) {
    tiers[key] = Math.max(0, (now.cache_write_breakdown_json[key] ?? 0) - (last.cache_write_breakdown_json[key] ?? 0));
  }
  // Difference the inclusive provider counters first, then split input.
  return normalizeUsage('codex_rollout', {
    input_tokens: input(now) - input(last),
    cached_input_tokens: now.cache_read_tokens - last.cache_read_tokens,
    cache_write_input_tokens: now.cache_write_tokens - last.cache_write_tokens,
    cache_write_breakdown: tiers,
    output_tokens: now.output_tokens - last.output_tokens,
    reasoning_output_tokens: now.reasoning_tokens_included != null && last.reasoning_tokens_included != null
      ? now.reasoning_tokens_included - last.reasoning_tokens_included : null,
    total_tokens: n,
  }) ?? unclassified(n);
}

function category(name: string): Category {
  switch (name) {
    case 'apply_patch': case 'write_file': return 'file_edit';
    case 'shell': case 'shell_command': case 'exec_command': case 'local_shell_call': return 'shell_exec';
    case 'read_file': case 'list_dir': case 'grep_files': return 'file_read';
    case 'web_search': case 'web_search_call': return 'web_search';
    case 'spawn_agent': return 'subagent_spawn';
    default: return name.startsWith('mcp__') ? 'mcp_call' : 'other';
  }
}

const context = /^(?:# AGENTS\.md instructions for |<(?:environment_context|permissions instructions|turn_aborted|collaboration_mode|skill|subagent_notification|user_instructions|instructions|system-reminder)\b)/i;

async function readFile(file: File, facts: ImportFacts): Promise<Session | null> {
  const { path, scope } = file;
  const local = new ImportFacts('codex', scope);
  const isArchive = archived(path);
  const fallback = basename(path).replace(/\.jsonl(?:\.zst|\.gz)?$/i, '');
  const s: Session = { id: digest(fallback), provider: 'openai', start: null, parent: null, baseline: null,
    agent: false, messages: [], tools: [], series: [] };
  const responseMessages: MessageRecord[] = [];
  const eventRoles = new Set<string>();
  // Old turns sometimes have only response_item. Prefer UI events per
  // turn so a resumed session doesn't erase the older history.
  function finishTurn() {
    for (const message of responseMessages) if (!eventRoles.has(message.actor_role)) s.messages.push(message);
    responseMessages.length = 0;
    eventRoles.clear();
  }
  let model = 'unknown', line = 0, recognized = false, header = false;
  try {
    for await (const raw of lines(path)) {
      line++;
      if (raw === '') continue;
      let row: Row;
      try { row = obj(JSON.parse(raw ?? '')); } catch { facts.meta.skipped_lines++; continue; }
      const p = obj(row.payload);
      const time = utc(row.timestamp) ?? utc(p.timestamp);
      if (row.type === 'session_meta') {
        // A rollout can contain older session_meta rows copied from a parent.
        if (header) continue;
        recognized = header = true;
        s.id = digest(str(p.id) || str(p.session_id) || fallback);
        s.start = utc(p.timestamp) ?? time;
        s.agent = obj(p.source).subagent != null || p.source === 'subagent' ||
          p.thread_source === 'subagent' || Boolean(p.agent_role || p.agent_nickname || p.agent_path);
        const parent = str(p.forked_from_id) || str(p.forked_from) || (!s.agent && str(p.parent_session_id));
        s.parent = parent ? digest(parent) : null;
        s.baseline = counters(p.fork_baseline);
        if (str(p.model_provider) && p.model_provider !== 'openai') s.provider = 'unknown';
        model = modelName(p.model) ?? model;
        if (/^\d+\.\d+\.\d+$/.test(str(p.cli_version))) facts.meta.client_version = str(p.cli_version);
        continue;
      }
      if (row.type === 'turn_context') {
        recognized = true;
        model = modelName(p.model) ?? model;
        continue;
      }
      const event = row.type === 'event_msg';
      if (!event && row.type !== 'response_item') continue;
      recognized = true;
      if (event && ['task_complete', 'turn_complete', 'turn_aborted'].includes(str(p.type))) {
        finishTurn();
        continue;
      }
      if (event && p.type === 'token_count') {
        if (!p.info) continue; // rate-limit-only notification
        const info = obj(p.info);
        const incremental = info.total_token_usage == null;
        const value = counters(info.total_token_usage ?? info.last_token_usage);
        if (!value) { facts.meta.skipped_lines++; continue; }
        const prior = s.series.at(-1);
        if (!incremental && !prior?.incremental && total(value) === total(prior?.value ?? null)) continue;
        s.series.push({ timestamp_utc: time, value, model: modelName(p.model) ?? model,
          incremental, last: incremental ? null : counters(info.last_token_usage) });
        continue;
      }
      if (event ? p.type === 'user_message' || p.type === 'agent_message' :
        p.type === 'message' && (p.role === 'user' || p.role === 'assistant')) {
        const human = event ? p.type === 'user_message' : p.role === 'user';
        const text = event ? str(p.message) : textContent(p.content);
        if (!text || p.is_meta === true || p.is_internal === true || (!event && human && context.test(text))) continue;
        const role = s.agent ? 'subagent_internal' : human ? 'user_human' : 'assistant_visible';
        const message = local.add({
          session: s.id, id: str(p.id) || String(line), role, text, time, archived: isArchive,
          retry: p.is_retry === true || p.isRetry === true || Boolean(p.retry_of || p.retryOf),
          model: human ? undefined : model,
        });
        if (event) { s.messages.push(message); eventRoles.add(role); }
        else responseMessages.push(message);
        continue;
      }
      if (event || !['function_call', 'custom_tool_call', 'local_shell_call', 'web_search_call'].includes(str(p.type))) continue;
      const call = str(p.call_id) || str(p.id);
      const parent = digest(call || [s.id, line]);
      const id = digest(facts.meta.source_id, s.id, parent);
      s.tools.push({
        source: 'codex', account_scope: facts.meta.account_scope, session_id: s.id, request_id: null,
        timestamp_utc: time, tool_uid: id, parent_message_id: parent, subagent_id: s.agent ? s.id : null,
        tool_category: category(str(p.name) || str(p.type)), language_detected: null, status: 'called',
      });
    }
  } catch { facts.meta.skipped_lines++; }
  finishTurn();
  if (!recognized) { facts.meta.skipped_lines++; return null; }
  return s;
}

function order<T extends { timestamp_utc: string | null }>(rows: T[]) {
  // Stable sort preserves log order within one millisecond. An undated
  // snapshot must still advance the baseline at its original position.
  if (rows.every(r => r.timestamp_utc)) rows.sort((a, b) => a.timestamp_utc!.localeCompare(b.timestamp_utc!));
}

const messageKey = (m: MessageRecord) => m.timestamp_utc + '/' + m.actor_role + '/' + m.content_sha256;
const snapshotKey = (s: Snapshot) => s.timestamp_utc + '/' + total(s.value) + '/' + s.incremental;

// Count occurrences instead of coalescing equal prompts within a session.
// Active records win ties. An archived copy may contain additional history.
function merge<T>(a: T[], b: T[], key: (row: T) => string) {
  const left = new Map<string, number>();
  for (const row of a) {
    const k = key(row);
    left.set(k, (left.get(k) ?? 0) + 1);
  }
  for (const row of b) {
    const k = key(row), n = left.get(k) ?? 0;
    if (n) left.set(k, n - 1);
    else a.push(row);
  }
}

function reconcile(s: Session, copy: Session) {
  s.start ??= copy.start;
  s.parent ??= copy.parent;
  s.baseline ??= copy.baseline;
  s.agent ||= copy.agent;
  merge(s.messages, copy.messages, messageKey);
  merge(s.series, copy.series, snapshotKey);
  merge(s.tools, copy.tools, call => call.tool_uid);
}

function prefix<T>(a: T[], b: T[], key: (row: T) => string) {
  let n = 0;
  while (n < a.length && n < b.length && key(a[n]) === key(b[n])) n++;
  return n;
}

// A numerical coincidence alone is not a fork. In the absence of an
// explicit reference, require both a matching dated conversation prefix
// and a matching dated snapshot inherited before the child was created.
function historyKey(s: Session) {
  const message = s.messages[0], snapshot = s.series[0];
  if (!message?.timestamp_utc || !snapshot?.timestamp_utc || snapshot.incremental || s.agent) return;
  return messageKey(message) + '/' + snapshotKey(snapshot);
}

function emit(s: Session, parent: Session | undefined, facts: ImportFacts) {
  const fork = Boolean(s.parent || s.baseline || parent);
  const inherited = (stamp: string | null) => fork && stamp && s.start && stamp < s.start;
  const n = parent ? prefix(s.messages, parent.messages, messageKey) : 0;
  for (let i = n; i < s.messages.length; i++) {
    const m = s.messages[i];
    if (!inherited(m.timestamp_utc)) facts.messages.set(m.record_uid, m);
  }
  const parentCalls = new Set(parent?.tools.map(t => t.parent_message_id));
  for (const tool of s.tools) {
    if (inherited(tool.timestamp_utc) || parentCalls.has(tool.parent_message_id)) continue;
    const old = facts.tools.get(tool.tool_uid);
    if (!old?.timestamp_utc || tool.timestamp_utc && old.timestamp_utc > tool.timestamp_utc) {
      facts.tools.set(tool.tool_uid, tool);
    }
  }

  const shared = parent ? prefix(s.series, parent.series, snapshotKey) : 0;
  let baseline = s.baseline;
  if (!baseline && parent && !shared) {
    // Some exported forks have a parent ID but omit their own creation
    // time. Only consider parent observations already made at the cut.
    const cut = s.start ?? s.series[0]?.timestamp_utc;
    if (cut) baseline = parent.series.findLast(p => p.timestamp_utc && p.timestamp_utc <= cut && !p.incremental)?.value ?? null;
  }
  let extra = 0;
  for (const [i, current] of s.series.entries()) {
    const { value, timestamp_utc, incremental, last } = current;
    if (i < shared || inherited(timestamp_utc)) {
      if (!incremental && total(value) > total(baseline)) baseline = value;
      continue;
    }
    let parts: Counters;
    if (incremental) {
      parts = value;
      extra += total(value);
    } else {
      const n = total(value) - total(baseline) - extra;
      if (n <= 0) continue; // heartbeat or stale copy
      parts = extra ? unclassified(n) : delta(value, baseline);
      // A stale last_token_usage must not overwrite a valid difference.
      // Use the single-request split only when the cumulative split was
      // missing, or the first fork record includes an implicit parent base.
      if (last && ((parts.unattributed_tokens && total(last) === n) ||
          (fork && !baseline && !extra && total(last) < n))) parts = last;
      baseline = value;
      extra = 0;
    }
    if (!total(parts)) continue;
    const id = digest(facts.meta.source_id, s.id, i, timestamp_utc);
    const usage: UsageRecord = {
      source: 'codex', account_scope: facts.meta.account_scope, session_id: s.id, request_id: null,
      usage_uid: id, message_id: id, subagent_session_id: s.agent ? s.id : null,
      timestamp_utc, timestamp_source: timestamp_utc ? 'event_native' : 'missing',
      provider: s.provider, api_protocol: 'codex_rollout', model_canonical: current.model,
      metric_kind: incremental ? 'incremental_delta' : 'cumulative_snapshot',
      billing_semantics: 'inclusive', ...parts, measurement_tier: 'exact_telemetry', estimation_method: null,
      dedup_status: fork ? 'fork_baseline_subtracted' : 'unique',
    };
    facts.usage.set(id, usage);
  }
}

export async function readCodex(files: File[]): Promise<Dataset> {
  const data: Dataset = { manifests: [], messages: [], tools: [], usage: [] };
  let valid = false;
  for (const [scope, group] of Map.groupBy(files, f => f.scope)) {
    const facts = new ImportFacts('codex', scope);
    const sessions = new Map<string, Session>();
    for (const file of group.sort((a, b) => Number(archived(a.path)) - Number(archived(b.path)))) {
      if (facts.files.has(file.path)) continue;
      facts.files.add(file.path);
      const current = await readFile(file, facts);
      if (!current) continue;
      valid = true;
      const original = sessions.get(current.id);
      if (original) reconcile(original, current);
      else sessions.set(current.id, current);
    }
    const history = new Map<string, Session>();
    for (const s of sessions.values()) {
      order(s.messages);
      order(s.series);
      const key = historyKey(s);
      if (!key || !s.start) continue;
      const oldest = history.get(key);
      if (!oldest || s.start < oldest.start!) history.set(key, s);
    }
    for (const s of sessions.values()) {
      let parent = s.parent ? sessions.get(s.parent) : undefined;
      if (!s.parent && s.start) {
        const other = history.get(historyKey(s) ?? '');
        if (other && other.start! < s.start && s.series[0].timestamp_utc! < s.start) parent = other;
      }
      emit(s, parent, facts);
    }
    facts.appendTo(data);
  }
  if (files.length && !valid) throw new WrappedError('parse_failed');
  return data;
}
