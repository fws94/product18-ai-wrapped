import { combineUsage, digest } from './claude.js';
import { ImportFacts, modelName, obj, str, utc, type Row } from './import-facts.js';
import { normalizeUsage } from './meter.js';
import { WrappedError, type Dataset, type UsageRecord } from './model.js';
import { lines } from './streams.js';

const protocols = {
  openai_responses: ['openai-api', 'openai'],
  openai_chat_completions: ['openai-api', 'openai'],
  anthropic_messages: ['anthropic-api', 'anthropic'],
  gemini_generate_content: ['gemini-api', 'google'],
} as const;

function protocol(row: Row) {
  if (row.object === 'response') return 'openai_responses';
  if (row.object === 'chat.completion') return 'openai_chat_completions';
  if (row.type === 'message' && row.usage) return 'anthropic_messages';
  if (row.usageMetadata) return 'gemini_generate_content';
  return null;
}

// API responses supply telemetry only. A response payload cannot establish
// which input was human, or whether the generated text was ever displayed.
export async function readApi(files: { path: string; scope: string }[]): Promise<Dataset> {
  const data: Dataset = { manifests: [], messages: [], usage: [], tools: [] };
  for (const [scope, group] of Map.groupBy(files, f => f.scope)) {
    const accounts = new Map<string, ImportFacts>();
    let skipped = 0;
    for (const { path } of group) {
      try {
        for await (const raw of lines(path)) {
          if (raw === '') continue;
          let row: Row;
          try { row = obj(JSON.parse(raw ?? '')); } catch { skipped++; continue; }
          const api = protocol(row);
          if (!api) { skipped++; continue; }
          const [source, provider] = protocols[api];
          const facts = accounts.get(source) ?? new ImportFacts(source, scope);
          accounts.set(source, facts);
          facts.files.add(path);
          const id = str(row.request_id) || str(row.requestId) || str(row.id) || str(row.responseId);
          const parts = normalizeUsage(api, row.usageMetadata ?? row.usage);
          if (!id || !parts) { facts.meta.skipped_lines++; continue; }
          const request = digest(id);
          const uid = digest(facts.meta.source_id, request);
          const time = utc(row.timestamp) ?? utc(row.created_at) ?? utc(row.created) ?? utc(row.createTime);
          const usage: UsageRecord = {
            source, account_scope: facts.meta.account_scope, usage_uid: uid, request_id: request,
            session_id: str(row.session_id) ? digest(str(row.session_id)) : request,
            message_id: request, subagent_session_id: null, timestamp_utc: time,
            timestamp_source: time ? 'event_native' : 'missing', provider, api_protocol: api,
            model_canonical: modelName(row.model ?? row.modelVersion) ?? 'unknown',
            metric_kind: 'incremental_delta', billing_semantics: provider === 'anthropic' ? 'additive' : 'inclusive',
            ...parts, measurement_tier: 'exact_telemetry', estimation_method: null, dedup_status: 'unique',
          };
          const prev = facts.usage.get(uid);
          facts.usage.set(uid, prev ? combineUsage(prev, usage) : usage);
        }
      } catch { skipped++; }
    }
    for (const facts of accounts.values()) {
      facts.meta.skipped_lines += skipped;
      skipped = 0;
      facts.appendTo(data);
    }
    if (skipped) (data.failedSources ??= []).push('api');
  }
  if (files.length && !data.usage.length) throw new WrappedError('parse_failed');
  return data;
}
