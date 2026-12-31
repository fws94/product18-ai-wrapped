import { createHash } from 'node:crypto';
import { extname } from 'node:path';
import type { Category, Dataset, MessageRecord, Role, SourceManifest, ToolEventRecord, UsageRecord } from './model.js';
import { signals } from './privacy.js';
import { timestamp } from './time.js';

type Json = Record<string, unknown>;
const obj = (v: unknown): Json =>
  typeof v === 'object' && v && !Array.isArray(v) ? v as Json : {};
const str = (v: unknown) => typeof v === 'string' ? v.trim() : '';
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
export const digest = (...fields: unknown[]) =>
  createHash('sha256').update(JSON.stringify(fields)).digest('hex');
const id = (v: unknown) => str(v) ? digest(str(v)) : null;

function usageParts(value: unknown) {
  const u = obj(value);
  const input = u.input_tokens, output = u.output_tokens;
  const read = u.cache_read_input_tokens ?? 0;
  const detail = obj(u.cache_creation);
  const short = detail.ephemeral_5m_input_tokens ?? 0;
  const long = detail.ephemeral_1h_input_tokens ?? 0;
  if (!count(short) || !count(long)) return null;
  const write = u.cache_creation_input_tokens ?? (short + long);
  if (!count(input) || !count(output) || !count(read) || !count(write)) return null;
  const total = input + output + read + write;
  if (!count(total)) return null;
  const tiers: Record<string, number> = {};
  if (short + long > write) {
    if (write) tiers.unknown_tier = write;
  } else {
    if (short) tiers.ephemeral_5m = short;
    if (long) tiers.ephemeral_1h = long;
    if (write > short + long) tiers.unknown_tier = write - short - long;
  }
  return {
    uncached_input_tokens: input, cache_read_tokens: read,
    cache_write_tokens: write, cache_write_breakdown_json: tiers,
    output_tokens: output, total_throughput_tokens: total,
    reasoning_tokens_included: count(u.reasoning_tokens) && u.reasoning_tokens <= output
      ? u.reasoning_tokens : null,
  };
}

// A streaming response can occur in multiple JSONL rows. Retain a single complete
// observation, never sum snapshots or take individual maxima across rows.
function combine(previous: UsageRecord, next: UsageRecord) {
  const rank = (r: UsageRecord) => r.cache_write_breakdown_json.unknown_tier ?? 0;
  const same = next.total_throughput_tokens === previous.total_throughput_tokens;
  const best = next.total_throughput_tokens > previous.total_throughput_tokens ||
    (same && rank(next) < rank(previous)) ? next : previous;
  const timed = best.timestamp_utc ? best : previous.timestamp_utc ? previous : next;
  return {
    ...best, dedup_status: 'merged' as const, timestamp_utc: timed.timestamp_utc,
    timestamp_source: timed.timestamp_source, request_id: previous.request_id ?? next.request_id,
    subagent_session_id: previous.subagent_session_id ?? next.subagent_session_id,
  };
}

function combineTool(previous: ToolEventRecord, next: ToolEventRecord): ToolEventRecord {
  // Use the earliest dated observation for attribution. A sparse duplicate can
  // fill missing metadata but cannot erase the time or reassign the call.
  const preferNext = next.timestamp_utc && (!previous.timestamp_utc || next.timestamp_utc < previous.timestamp_utc);
  const [primary, extra] = preferNext ? [next, previous] : [previous, next];
  return {
    ...primary,
    request_id: primary.request_id ?? extra.request_id,
    subagent_id: primary.subagent_id ?? extra.subagent_id,
    language_detected: primary.language_detected ?? extra.language_detected,
    tool_category: primary.tool_category === 'other' ? extra.tool_category : primary.tool_category,
  };
}

function category(name: string): Category {
  switch (name.toLowerCase()) {
    case 'read': case 'grep': case 'glob': case 'ls': return 'file_read';
    case 'edit': case 'write': case 'multiedit': case 'notebookedit': return 'file_edit';
    case 'bash': case 'powershell': return 'shell_exec';
    case 'webfetch': case 'websearch': return 'web_search';
    case 'task': case 'agent': return 'subagent_spawn';
    default: return name.startsWith('mcp__') ? 'mcp_call' : 'other';
  }
}
const languages = new Map(Object.entries({
  '.js': 'JavaScript', '.jsx': 'JavaScript', '.ts': 'TypeScript', '.tsx': 'TypeScript',
  '.py': 'Python', '.rs': 'Rust', '.go': 'Go', '.swift': 'Swift', '.java': 'Java',
  '.cpp': 'C++', '.c': 'C', '.cs': 'C#', '.kt': 'Kotlin', '.md': 'Markdown', '.sh': 'Shell',
}));

const contextPrefix = /^<(?:local-command-(?:stdout|stderr|caveat)|command-(?:name|message|args)|task-notification|teammate-message|ide_[\w-]+|system-reminder|user-prompt-submit-hook)\b/iu;

function visible(blocks: string[], role: 'user' | 'assistant') {
  // Match delimiters on the full message (even a tag can straddle blocks).
  // Keep block boundaries when filtering command output and joining prose.
  const text = blocks.join('');
  const tags = role === 'user'
    ? /<(\/?)(system-reminder|ide_[\w-]+)(?=[\s/>])[^<>]*>/giu
    : /<(\/?)(system-reminder)(?=[\s/>])[^<>]*>/giu;
  const hidden: string[] = [];
  const parts: string[] = [];
  let tag = tags.exec(text);
  let cursor = 0, end = 0;
  for (const block of blocks) {
    end += block.length;
    let part = '';
    while (tag && tag.index < end) {
      if (!hidden.length) part += text.slice(cursor, tag.index);
      const name = tag[2].toLowerCase();
      if (tag[1]) {
        if (hidden.at(-1) === name) hidden.pop();
      } else if (!tag[0].endsWith('/>')) hidden.push(name);
      cursor = tags.lastIndex;
      tag = tags.exec(text);
    }
    if (!hidden.length && cursor < end) part += text.slice(cursor, end);
    cursor = Math.max(end, cursor);
    part = part.trim();
    if (part && (role === 'assistant' || !contextPrefix.test(part))) parts.push(part);
  }
  return parts.join('\n');
}

export function manifest(root: string, retentionDays = 30): SourceManifest {
  const scope = digest(root);
  return {
    source_id: digest('claude-code', scope), adapter_name: 'claude-code', adapter_version: '1',
    account_scope: scope, client_version: null, measurement_tier: null,
    coverage_intervals_json: [], coverage_completeness: 'unknown', files: 0,
    unassigned_timestamp_records: 0, skipped_lines: 0, retention_days: retentionDays,
  };
}

export class ClaudeCollector {
  private messages = new Map<string, MessageRecord>();
  private usage = new Map<string, UsageRecord>();
  private tools = new Map<string, ToolEventRecord>();
  private results = new Map<string, 'success' | 'error'>();
  private aliases = new Map<string, string>();
  private observed = new Map<string, [string, string]>();

  constructor(readonly meta: SourceManifest) {}

  ingest(value: unknown, fileKey: string, index: number, agentKey?: string) {
    const row = obj(value);
    if (!str(row.type)) {
      this.meta.skipped_lines++;
      return;
    }
    if (row.type !== 'user' && row.type !== 'assistant' && row.type !== 'system') return;
    const m = obj(row.message);
    const assistant = row.type === 'assistant';
    const session = id(row.sessionId) ?? fileKey;
    const request = id(row.requestId) ?? id(row.request_id);
    const message = id(m.id) ?? id(row.uuid) ?? id(row.messageId) ?? digest(session, index, row);
    const agent = id(row.agentId) ?? agentKey ?? (row.isSidechain === true ? session : null);
    const utc = timestamp(row.timestamp) ?? timestamp(m.timestamp);
    const fact = {
      source: 'claude-code', account_scope: this.meta.account_scope, session_id: session,
      timestamp_utc: utc, request_id: request,
    };
    if (/^\d+\.\d+\.\d+$/.test(str(row.version))) this.meta.client_version = str(row.version);
    if (utc) {
      const day = utc.slice(0, 10);
      const [start, end] = this.observed.get(day) ?? [utc, utc];
      this.observed.set(day, [utc < start ? utc : start, utc > end ? utc : end]);
    }
    const parts = typeof m.content === 'string' ? [{ type: 'text', text: m.content }]
      : Array.isArray(m.content) ? m.content.map(obj) : [];
    const toolResult = row.toolUseResult != null || parts.some(p => p.type === 'tool_result');
    const internal = row.type === 'system' || row.isMeta === true || row.isCompactSummary === true ||
      row.isApiErrorMessage === true || row.isSynthetic === true || m.model === '<synthetic>' ||
      (m.role != null && m.role !== row.type);
    const texts: string[] = [];
    let reasoning = false;
    for (const [i, block] of parts.entries()) {
      // Preserve whitespace inside a tag split between its name and attributes.
      if (block.type === 'text' && typeof block.text === 'string' && block.text) texts.push(block.text);
      if (block.type === 'thinking' || block.type === 'redacted_thinking') reasoning = true;
      if (block.type === 'tool_result' && str(block.tool_use_id)) {
        this.results.set(digest(this.meta.source_id, str(block.tool_use_id)), block.is_error === true ? 'error' : 'success');
      }
      if (assistant && block.type === 'tool_use') {
        const uid = digest(this.meta.source_id, str(block.id) || digest(session, message, i));
        const extension = extname(str(obj(block.input).file_path)).toLowerCase();
        const current: ToolEventRecord = {
          ...fact, tool_uid: uid, parent_message_id: message, subagent_id: agent,
          tool_category: category(str(block.name)), language_detected: languages.get(extension) ?? null,
          status: 'called',
        };
        const previous = this.tools.get(uid);
        this.tools.set(uid, previous ? combineTool(previous, current) : current);
      }
    }
    const add = (role: Role, text = '') => {
      const hash = digest(text);
      // Identical text in different human turns remains distinct. Assistant content
      // blocks may share a message ID even when only one of them carries usage.
      const uid = digest(this.meta.account_scope, session, message, role, assistant ? hash : null);
      const eligible = role === 'assistant_visible' || role === 'user_human';
      if (this.messages.get(uid)?.timestamp_utc) return;
      this.messages.set(uid, {
        ...fact, record_uid: uid, parent_message_id: id(row.parentUuid), message_id: message,
        actor_role: role, is_active_branch: row.isActiveBranch !== false,
        is_retry: row.isRetry === true || Boolean(row.retryOf), is_archived: false,
        visible_char_count: eligible ? Array.from(text.replace(/\s/gu, '')).length : 0,
        content_sha256: hash, signals: role === 'user_human' ? signals(text) : undefined,
      });
    };
    if (agent) add('subagent_internal');
    else if (internal) add('system_context');
    else if (toolResult) add('tool_result');
    else if (assistant) {
      const text = visible(texts, 'assistant');
      if (reasoning) add('assistant_reasoning');
      if (text) add('assistant_visible', text);
    } else if (texts.length) {
      const text = visible(texts, 'user');
      if (text) add('user_human', text);
      else if (texts.some(part => part.trim())) add('system_context');
    }

    if (!assistant || !m.usage || m.model === '<synthetic>') return;
    const usage = usageParts(m.usage);
    if (!usage) {
      this.meta.skipped_lines++;
      return;
    }
    // Provider IDs are account-local, but primary keys span the entire dataset.
    const alias = digest(this.meta.source_id, session, message);
    const known = this.aliases.get(alias);
    const uid = request ? digest(this.meta.source_id, request) : known ?? alias;
    // If a later block supplies a previously missing request ID, move the fallback
    // observation to the stable key. Never combine two explicit distinct requests.
    if (request && known === alias && uid !== alias) {
      const fallback = this.usage.get(alias);
      if (fallback) {
        const moved = { ...fallback, usage_uid: uid, request_id: request };
        const existing = this.usage.get(uid);
        this.usage.set(uid, existing ? combine(existing, moved) : moved);
        this.usage.delete(alias);
      }
    }
    this.aliases.set(alias, uid);
    const current: UsageRecord = {
      ...fact, ...usage, usage_uid: uid, message_id: message, subagent_session_id: agent,
      timestamp_source: utc ? 'event_native' : 'missing', provider: 'anthropic',
      api_protocol: 'anthropic_messages', model_canonical: /^claude-[a-z0-9.-]+$/.test(str(m.model))
        ? str(m.model) : 'unknown',
      metric_kind: 'incremental_delta', billing_semantics: 'additive',
      measurement_tier: 'exact_telemetry', estimation_method: null, dedup_status: 'unique',
    };
    const prev = this.usage.get(uid);
    this.usage.set(uid, prev ? combine(prev, current) : current);
  }

  finish(): Dataset {
    const messages = [...this.messages.values()];
    const usage = [...this.usage.values()];
    const tools = [...this.tools.values()];
    for (const tool of tools) tool.status = this.results.get(tool.tool_uid) ?? 'called';
    this.meta.coverage_intervals_json = [...this.observed.values()].sort(([a], [b]) => a.localeCompare(b));
    this.meta.measurement_tier = usage.length ? 'exact_telemetry' : null;
    this.meta.unassigned_timestamp_records = [messages, usage, tools].reduce(
      (total, rows) => total + rows.filter(row => !row.timestamp_utc).length, 0);
    if (this.meta.skipped_lines || this.meta.unassigned_timestamp_records) {
      this.meta.coverage_completeness = 'known_gaps';
    }
    return { manifests: [this.meta], messages, usage, tools };
  }
}
