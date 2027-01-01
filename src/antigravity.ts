import { lstat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { combineUsage, digest } from './claude.js';
import { ImportFacts, key, modelName, obj, str, textContent, utc, type Row } from './import-facts.js';
import { normalizeUsage } from './meter.js';
import type { Category, MessageRecord, Role, UsageRecord } from './model.js';
import { lines } from './streams.js';

function category(name: string): Category {
  if (/^(?:read_file|view_file|list_directory|list_dir|grep_search|find_by_name|read)$/.test(name)) return 'file_read';
  if (/^(?:write_to_file|write_file|edit_file|replace_file_content|multi_replace_file_content|edit)$/.test(name)) return 'file_edit';
  if (/^(?:run_command|bash|shell)$/.test(name)) return 'shell_exec';
  if (/^(?:search_web|read_url_content)$/.test(name)) return 'web_search';
  if (/^(?:call_mcp_tool|mcp_)/.test(name)) return 'mcp_call';
  if (/^(?:invoke_subagent|spawn_agent)$/.test(name)) return 'subagent_spawn';
  return 'other';
}

function addUsage(facts: ImportFacts, row: Row, record: MessageRecord) {
  const u = obj(row.usageMetadata ?? row.usage_metadata ?? row.usage ?? row);
  const model = record.model_canonical;
  let protocol: UsageRecord['api_protocol'];
  if (u.promptTokenCount != null || u.input != null || model?.startsWith('gemini-') && u.input_tokens != null) {
    protocol = 'gemini_generate_content';
  } else if (u.prompt_tokens != null) protocol = 'openai_chat_completions';
  else if (u.input_tokens == null) return;
  else if (model?.startsWith('claude-') || u.cache_creation_input_tokens != null || u.cache_read_input_tokens != null) {
    protocol = 'anthropic_messages';
  } else if (model?.startsWith('gpt-') || u.input_tokens_details != null || row.api_protocol === 'openai_responses') {
    protocol = 'openai_responses';
  } else return; // Generic counters alone do not identify cache semantics or provider.
  const fields = protocol === 'gemini_generate_content' && u.input_tokens != null ? {
    input: u.input_tokens, output: u.output_tokens, cached: u.cached_input_tokens ?? u.cache_read_tokens,
    thoughts: u.thinking_tokens, total: u.total_tokens,
  } : u;
  const usage = normalizeUsage(protocol, fields);
  if (!usage) { facts.meta.skipped_lines++; return; }
  const { source, account_scope, session_id, request_id, message_id, timestamp_utc } = record;
  const uid = digest(facts.meta.source_id, request_id ?? digest(session_id, message_id));
  const previous = facts.usage.get(uid);
  const provider = protocol === 'gemini_generate_content' ? 'google' :
    protocol === 'anthropic_messages' ? 'anthropic' : 'openai';
  const current: UsageRecord = {
    source, account_scope, session_id, request_id, message_id, ...usage, usage_uid: uid,
    timestamp_utc, timestamp_source: timestamp_utc ? 'event_native' : 'missing',
    subagent_session_id: record.actor_role === 'subagent_internal' ? session_id : null,
    provider, api_protocol: protocol, model_canonical: model ?? 'unknown', metric_kind: 'incremental_delta',
    billing_semantics: provider === 'anthropic' ? 'additive' : 'inclusive',
    measurement_tier: 'exact_telemetry', estimation_method: null, dedup_status: 'unique',
  };
  facts.usage.set(uid, previous ? combineUsage(previous, current) : current);
}

function step(facts: ImportFacts, row: Row, index: number, conversation: string) {
  const type = str(row.type ?? row.role).replace(/^CORTEX_STEP_TYPE_/, '').toUpperCase();
  if (!type) { facts.meta.skipped_lines++; return false; }
  const assistant = type === 'PLANNER_RESPONSE' || type === 'ASSISTANT';
  const human = type === 'USER_INPUT' || type === 'USER';
  const tool = type === 'TOOL_CALL';
  if (!assistant && !human && !tool) {
    return ['SYSTEM_MESSAGE', 'CONVERSATION_HISTORY', 'CHECKPOINT', 'ERROR_MESSAGE'].includes(type);
  }
  let text = textContent(row.content ?? row.text ?? row.message);
  const source = str(row.source).toUpperCase();
  let role: Role = assistant ? 'assistant_visible' : human ? 'user_human' : 'system_context';
  if (row.is_subagent || row.subagent_id || source.includes('SUBAGENT')) role = 'subagent_internal';
  else if (human) {
    if (source && !['USER', 'USER_EXPLICIT', 'HUMAN'].includes(source)) role = 'system_context';
    const match = /<USER_REQUEST>([^]*?)<\/USER_REQUEST>/i.exec(text);
    if (match) text = match[1].trim();
    else if (/<USER_REQUEST>|<ADDITIONAL_METADATA>/i.test(text)) role = 'system_context';
  }
  const session = digest(key(row.session_id ?? row.conversation_id) || conversation);
  const id = key(row.id ?? row.step_index ?? row.message_id) || String(index);
  const record = facts.add({ session, id, time: utc(row.created_at ?? row.timestamp), role, text,
    model: modelName(row.model ?? row.model_name), request: key(row.request_id), retry: row.is_retry === true });
  if (assistant) addUsage(facts, row, record);
  const calls = tool ? [row] : assistant && Array.isArray(row.tool_calls) ? row.tool_calls : [];
  for (const [i, value] of calls.entries()) {
    const call = obj(value);
    const name = str(call.name ?? call.tool_name ?? obj(call.function).name).toLowerCase();
    if (!name) continue;
    const uid = digest(facts.meta.source_id, session, key(call.id ?? call.tool_call_id) || digest(id, i));
    const time = utc(call.created_at) ?? record.timestamp_utc;
    const prior = facts.tools.get(uid);
    if (prior?.timestamp_utc && (!time || prior.timestamp_utc <= time)) continue;
    facts.tools.set(uid, {
      source: facts.source, account_scope: facts.meta.account_scope, session_id: session, tool_uid: uid,
      parent_message_id: record.message_id, request_id: record.request_id,
      timestamp_utc: time,
      subagent_id: role === 'subagent_internal' ? session : null,
      tool_category: category(name), language_detected: null, status: 'called',
    });
  }
  return true;
}

// The full transcript mirrors physical line numbers, not chronological order.
// Read it lazily and validate step identity before replacing truncated fields.
export async function readTranscript(facts: ImportFacts, path: string) {
  const dir = dirname(path);
  const conversation = basename(dirname(dir)) === '.system_generated' ? basename(dirname(dirname(dir))) : basename(dir);
  const fullPath = join(dir, 'transcript_full.jsonl');
  const full = (await lstat(fullPath).catch(() => null))?.isFile() ? lines(fullPath) : null;
  let index = 0, cursor = 0, recognized = false;
  try {
    for await (const raw of lines(path)) {
      index++;
      if (raw === '') continue;
      let row: Row;
      try { row = obj(JSON.parse(raw ?? '')); }
      catch { facts.meta.skipped_lines++; continue; }
      if (Array.isArray(row.truncated_fields) && row.truncated_fields.length) {
        try {
          let line: string | null = null;
          while (full && cursor < index) { line = (await full.next()).value ?? null; cursor++; }
          const expanded = obj(JSON.parse(line ?? ''));
          if (expanded.type !== row.type || expanded.step_index !== row.step_index) throw new Error('unaligned');
          row = {...row, ...expanded};
        } catch { facts.meta.skipped_lines++; }
      }
      if (step(facts, row, index, conversation)) recognized = true;
    }
  } finally { await full?.return(undefined); }
  return recognized;
}
