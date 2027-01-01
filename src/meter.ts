import { readFileSync } from 'node:fs';
import type { UsageRecord } from './model.js';

type Protocol = UsageRecord['api_protocol'];
type Json = Record<string, unknown>;
type Parts = Pick<UsageRecord, 'uncached_input_tokens' | 'cache_read_tokens' | 'cache_write_tokens' |
  'cache_write_breakdown_json' | 'output_tokens' | 'reasoning_tokens_included' | 'total_throughput_tokens'>;

const obj = (value: unknown): Json => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Json : {};
const count = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

// Exactly one billable component per token. An incomplete breakdown never
// authorizes pricing the unclassified remainder as the cheapest write tier.
function parts(input: unknown, output: unknown, read: unknown, write: unknown,
    breakdown: Json, reasoning: unknown, additive = false): Parts | null {
  if (!count(input) || !count(output) || !count(read)) return null;
  const tiers: Record<string, number> = {};
  let known = 0;
  for (const [key, amount] of Object.entries(breakdown)) {
    if (!count(amount)) return null;
    if (amount) tiers[key] = amount;
    known += amount;
  }
  const written = write ?? known;
  if (!count(written) || !count(known)) return null;
  const plain = additive ? input : input - read - written;
  const total = plain + read + written + output;
  if (!count(plain) || !count(total)) return null;
  if (known < written) tiers.unknown_tier = written - known;
  return {
    uncached_input_tokens: plain, cache_read_tokens: read, cache_write_tokens: written,
    cache_write_breakdown_json: known <= written ? tiers : written ? { unknown_tier: written } : {},
    output_tokens: output, reasoning_tokens_included: count(reasoning) && reasoning <= output ? reasoning : null,
    total_throughput_tokens: total,
  };
}

// Depending on the Gemini version, thoughts and tool prompt tokens may
// already be included. Require a unique split consistent with the native sum.
function gemini(u: Json): Parts | null {
  const input = u.promptTokenCount ?? u.input;
  const output = u.candidatesTokenCount ?? u.output;
  const tools = u.toolUsePromptTokenCount ?? u.tool ?? u.tools ?? 0;
  const thoughts = u.thoughtsTokenCount ?? u.thoughts ?? 0;
  const total = u.totalTokenCount ?? u.total;
  if (!count(input) || !count(output) || !count(tools) || !count(thoughts)) return null;
  const results: Parts[] = [];
  for (const addedInput of new Set([0, tools])) {
    for (const addedOutput of new Set([0, thoughts])) {
      const i = input + addedInput, o = output + addedOutput;
      if (total != null && total !== i + o || thoughts > o) continue;
      const result = parts(i, o, u.cachedContentTokenCount ?? u.cached ?? 0, 0, {}, thoughts);
      if (result) results.push(result);
    }
  }
  return results.length === 1 ? results[0] : null;
}

/** Accept one API response, or a Codex delta after session reconciliation. */
export function normalizeUsage(protocol: Protocol, raw: unknown): Parts | null {
  const u = obj(raw);
  if (protocol === 'gemini_generate_content') return gemini(u);
  if (protocol === 'anthropic_messages') {
    const creation = obj(u.cache_creation);
    return parts(u.input_tokens, u.output_tokens, u.cache_read_input_tokens ?? 0, u.cache_creation_input_tokens, {
      ephemeral_5m: creation.ephemeral_5m_input_tokens ?? u.ephemeral_5m_input_tokens ?? 0,
      ephemeral_1h: creation.ephemeral_1h_input_tokens ?? u.ephemeral_1h_input_tokens ?? 0,
    }, u.reasoning_tokens, true);
  }
  const chat = protocol === 'openai_chat_completions';
  const input = obj(chat ? u.prompt_tokens_details : u.input_tokens_details);
  const output = obj(chat ? u.completion_tokens_details : u.output_tokens_details);
  const detail = obj(input.cache_write_tokens_details ?? u.cache_write_tokens_details ??
    u.cache_write_breakdown_json ?? u.cache_write_breakdown);
  const result = parts(chat ? u.prompt_tokens : u.input_tokens, chat ? u.completion_tokens : u.output_tokens,
    input.cached_tokens ?? u.cached_input_tokens ?? u.cached_tokens ?? 0,
    input.cache_write_tokens ?? u.cache_write_tokens ?? u.cache_write_input_tokens, {
      retention_30m: detail.ttl_30m_tokens ?? detail.retention_30m ?? u.retention_30m ?? 0,
      retention_12h: detail.ttl_12h_tokens ?? detail.retention_12h ?? u.retention_12h ?? 0,
    }, output.reasoning_tokens ?? u.reasoning_output_tokens ?? u.reasoning_tokens);
  return u.total_tokens == null || result?.total_throughput_tokens === u.total_tokens ? result : null;
}

interface Rate {
  provider: string;
  model_canonical: string;
  aliases: string[];
  input_per_1m: number;
  output_per_1m: number;
  cache_read_per_1m: number;
  cache_write_per_1m_by_tier: Record<string, number>;
  long_context?: { above: number; input_factor: number; output_factor: number };
}
const catalog: { effective_date: string; models: Rate[] } =
  JSON.parse(readFileSync(new URL('../assets/pricing_catalog.json', import.meta.url), 'utf8'));
export const priceDate = catalog.effective_date;
const byModel = new Map<string, Rate>();
const names = new Map<string, string>();
// Never put a log-supplied model or deployment name on a share card.
export const canonical = (name: string) => names.get(name) ?? name;
export const publicModel = (name: string) => names.get(name);
for (const rate of catalog.models) {
  for (const name of [rate.model_canonical, ...rate.aliases]) {
    byModel.set(rate.provider + '/' + name, rate);
    names.set(name, rate.model_canonical);
  }
}

/** Reference amount at standard text API rates. Keep missing prices out of
 * the coverage numerator, including unknown cache-write retention periods. */
export function price(record: UsageRecord): { usd: number; priced: number } {
  const rate = byModel.get(record.provider + '/' + record.model_canonical);
  if (!rate || record.measurement_tier !== 'exact_telemetry') return { usd: 0, priced: 0 };
  const input = record.uncached_input_tokens, read = record.cache_read_tokens, output = record.output_tokens;
  const long = rate.long_context && input + read + record.cache_write_tokens > rate.long_context.above
    ? rate.long_context : null;
  let cost = input * rate.input_per_1m + read * rate.cache_read_per_1m;
  let priced = input + read + output;
  const writes = rate.cache_write_per_1m_by_tier;
  for (const [key, n] of Object.entries(record.cache_write_breakdown_json)) {
    const unit = key === 'unknown_tier' ? writes.default : writes[key];
    if (!Number.isFinite(unit)) continue;
    cost += n * unit;
    priced += n;
  }
  const usd = (cost * (long?.input_factor ?? 1) + output * rate.output_per_1m * (long?.output_factor ?? 1)) / 1e6;
  return { usd, priced };
}
