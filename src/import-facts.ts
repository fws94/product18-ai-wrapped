import { digest, manifest } from './claude.js';
import type { Dataset, MessageRecord, Role, ToolEventRecord, UsageRecord } from './model.js';
import { signals } from './privacy.js';
import { timestamp } from './time.js';

export type Row = Record<string, unknown>;
export const obj = (v: unknown): Row => v && typeof v === 'object' && !Array.isArray(v) ? v as Row : {};
export const str = (v: unknown) => typeof v === 'string' ? v.trim() : '';
export const key = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) ? String(v) : str(v);
export function utc(v: unknown) {
  if (typeof v === 'string' && /^\d{10}(?:\.\d+)?$|^\d{13}$/.test(v)) v = Number(v);
  if (typeof v !== 'number') return timestamp(v);
  const date = new Date(v < 1e11 ? v * 1000 : v);
  return Number.isFinite(date.valueOf()) && date.getUTCFullYear() <= 9999 && date.getUTCFullYear() >= 1970
    ? date.toISOString() : null;
}

export function textContent(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  const content = obj(value);
  const type = str(content.content_type ?? content.type);
  if (type && !['text', 'multimodal_text', 'input_text', 'output_text'].includes(type)) return '';
  const parts = content.parts ?? value;
  if (!Array.isArray(parts)) return str(content.text);
  return parts.map(part => {
    if (typeof part === 'string') return part;
    const block = obj(part);
    return ['text', 'input_text', 'output_text'].includes(str(block.type)) ? str(block.text) : '';
  }).join('\n').trim();
}

export function modelName(value: unknown) {
  const name = str(value).toLowerCase();
  return /^(?:(?:gpt|claude|gemini|deepseek|kimi|doubao)-[a-z0-9.-]{1,60}|o[134](?:-[a-z0-9.-]{1,40})?)$/.test(name)
    ? name : undefined;
}

export type Platform = 'chatgpt' | 'claude-web' | 'antigravity' | 'deepseek' | 'kimi' | 'doubao' | 'generic';
type Source = Platform | 'cursor' | 'gemini-cli' | 'openai-api' | 'anthropic-api' | 'gemini-api' | 'codex';

interface Turn {
  session: string;
  id: string;
  parent?: string;
  request?: string;
  time: string | null;
  role: Role;
  text: string;
  active?: boolean;
  retry?: boolean;
  archived?: boolean;
  model?: string;
}

/** One platform/account pair. Only opaque IDs, counts and predefined labels survive ingestion. */
export class ImportFacts {
  readonly meta;
  readonly files = new Set<string>();
  readonly messages = new Map<string, MessageRecord>();
  readonly tools = new Map<string, ToolEventRecord>();
  readonly usage = new Map<string, UsageRecord>();
  // A newer ChatGPT archive can select a different visible leaf in the same tree.
  readonly branches = new Map<string, { updated: string; active: MessageRecord[] }>();

  constructor(readonly source: Source, scope: string) {
    this.meta = manifest(digest(source, scope), 0);
    this.meta.source_id = digest(source, this.meta.account_scope);
    this.meta.adapter_name = source;
    this.meta.measurement_tier = 'text_estimated';
  }

  add(turn: Turn) {
    const { account_scope } = this.meta;
    const visible = turn.role === 'user_human' || turn.role === 'assistant_visible';
    const text = visible ? turn.text : '';
    const content_sha256 = digest(text);
    const record_uid = digest(this.source, account_scope, turn.session, turn.id, turn.parent,
      turn.time, turn.role, content_sha256);
    const previous = this.messages.get(record_uid);
    if (previous) return previous;
    let chars = 0;
    for (const char of text) if (!/\s/u.test(char)) chars++;
    const record: MessageRecord = {
      source: this.source, account_scope, session_id: turn.session, record_uid,
      request_id: turn.request ? digest(turn.request) : null,
      message_id: digest(turn.id), parent_message_id: turn.parent ? digest(turn.parent) : null,
      actor_role: turn.role, timestamp_utc: turn.time, is_active_branch: turn.active ?? true,
      is_retry: turn.retry ?? false, is_archived: turn.archived ?? false, content_sha256,
      visible_char_count: chars, signals: turn.role === 'user_human' && chars ? signals(text) : undefined,
      model_canonical: turn.model,
    };
    this.messages.set(record_uid, record);
    return record;
  }

  appendTo(data: Dataset) {
    const observed = new Map<string, [string, string]>();
    const append = <T extends {timestamp_utc: string | null}>(items: Map<string, T>, out: T[]) => {
      for (const fact of items.values()) {
        out.push(fact);
        const stamp = fact.timestamp_utc;
        if (!stamp) { this.meta.unassigned_timestamp_records++; continue; }
        const day = stamp.slice(0, 10);
        const range = observed.get(day);
        if (!range) observed.set(day, [stamp, stamp]);
        else if (stamp < range[0]) range[0] = stamp;
        else if (stamp > range[1]) range[1] = stamp;
      }
    };
    append(this.messages, data.messages);
    append(this.tools, data.tools);
    append(this.usage, data.usage);
    this.meta.files = this.files.size;
    if (this.usage.size) this.meta.measurement_tier = 'exact_telemetry';
    this.meta.coverage_intervals_json = [...observed.values()].sort(([a], [b]) => a.localeCompare(b));
    if (this.meta.skipped_lines || this.meta.unassigned_timestamp_records) this.meta.coverage_completeness = 'known_gaps';
    data.manifests.push(this.meta);
  }
}
