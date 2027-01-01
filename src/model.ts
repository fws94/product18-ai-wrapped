/** In-memory contracts. No message text or tool arguments survive normalization. */
export type Tier = 'exact_telemetry' | 'text_estimated' | 'self_reported';
export type Origin = 'event_native' | 'inherited_from_turn' | 'missing';
export type Role = 'user_human' | 'system_context' | 'assistant_visible' |
  'assistant_reasoning' | 'tool_result' | 'subagent_internal';
export type Category = 'file_read' | 'file_edit' | 'shell_exec' | 'web_search' |
  'mcp_call' | 'subagent_spawn' | 'other';

export interface SourceManifest {
  source_id: string;
  adapter_name: string;
  adapter_version: string;
  confidence?: 'low';
  external_coverage?: boolean;
  client_version: string | null;
  account_scope: string;
  measurement_tier: Tier | null;
  coverage_intervals_json: [string, string][];
  coverage_completeness: 'verified_complete' | 'retention_truncated' | 'known_gaps' | 'unknown';
  unassigned_timestamp_records: number;
  retention_days: number;
  skipped_lines: number;
  files: number;
}

interface Fact {
  source: string;
  account_scope: string;
  session_id: string;
  request_id: string | null;
  timestamp_utc: string | null;
}

export interface Signals {
  polite: boolean;
  correction: boolean;
  opening?: string;
  topic?: string;
}

export interface MessageRecord extends Fact {
  record_uid: string;
  message_id: string;
  parent_message_id: string | null;
  actor_role: Role;
  is_active_branch: boolean;
  is_retry: boolean;
  is_archived: boolean;
  visible_char_count: number;
  content_sha256: string;
  signals?: Signals;
  model_canonical?: string;
}

export interface UsageRecord extends Fact {
  usage_uid: string;
  message_id: string;
  subagent_session_id: string | null;
  timestamp_source: Origin;
  provider: string;
  api_protocol: 'anthropic_messages' | 'openai_responses' | 'openai_chat_completions' |
    'codex_rollout' | 'gemini_generate_content';
  model_canonical: string;
  metric_kind: 'incremental_delta' | 'cumulative_snapshot' | 'text_estimate';
  billing_semantics: 'additive' | 'inclusive';
  uncached_input_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  cache_write_breakdown_json: Record<string, number>;
  output_tokens: number;
  reasoning_tokens_included: number | null;
  total_throughput_tokens: number;
  unattributed_tokens?: number;
  measurement_tier: Tier;
  estimation_method: string | null;
  dedup_status: 'unique' | 'merged' | 'fork_baseline_subtracted';
}

export interface ToolEventRecord extends Fact {
  tool_uid: string;
  parent_message_id: string;
  subagent_id: string | null;
  tool_category: Category;
  language_detected: string | null;
  status: 'called' | 'success' | 'error';
}

export interface Dataset {
  failedSources?: string[];
  manifests: SourceManifest[];
  messages: MessageRecord[];
  usage: UsageRecord[];
  tools: ToolEventRecord[];
}

export type ErrorCode = 'invalid_arguments' | 'parse_failed' | 'input_unavailable' |
  'local_ui_unavailable' | 'browser_unavailable' | 'privacy_blocked' | 'unsafe_output' |
  'output_exists' | 'unsafe_state' | 'render_failed' | 'io_error' | 'setup_required';

export class WrappedError extends Error {
  constructor(readonly code: ErrorCode, readonly field?: string) {
    super(code);
  }
}

export interface Privacy {
  closing?: string;
  supplement?: string;
  hideExactDates: boolean;
  hideLateNightTime: boolean;
  hideCatchphrases: boolean;
  hideTopics: boolean;
  keyword: string;
}
export const defaults: Privacy = {
  hideExactDates: false, hideLateNightTime: false, hideCatchphrases: false,
  hideTopics: false, keyword: '',
};
export type BrowserName = 'auto' | 'chromium' | 'chrome' | 'msedge';
