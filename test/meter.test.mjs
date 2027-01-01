import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readApi } from '../dist/api.js';
import { normalizeUsage, price, priceDate } from '../dist/meter.js';
import { temporary } from './helpers.mjs';

const response = { input_tokens: 10000, output_tokens: 2000,
  input_tokens_details: { cached_tokens: 6000, cache_write_tokens: 1000 },
  output_tokens_details: { reasoning_tokens: 1200 } };
const api = { provider: 'openai', model_canonical: 'gpt-6.1-terra', measurement_tier: 'exact_telemetry' };
const normalized = row => normalizeUsage('openai_responses', row);

test('T06 A1, A3 and B: exclusive 12,000 components, unknown tier and split write prices', () => {
  const one = normalized(response);
  assert.deepEqual(one, {
    uncached_input_tokens: 3000, cache_read_tokens: 6000, cache_write_tokens: 1000,
    cache_write_breakdown_json: { unknown_tier: 1000 }, output_tokens: 2000,
    reasoning_tokens_included: 1200, total_throughput_tokens: 12000,
  });
  const estimate = price({ ...api, ...one });
  assert.equal(estimate.usd, (3000 + 6000 * 0.05 + 2000 * 5) / 1e6);
  assert.equal((100 * estimate.priced / one.total_throughput_tokens).toFixed(1), '91.7');
  const split = normalized({ input_tokens: 12000, output_tokens: 0, input_tokens_details: {
    cached_tokens: 4000, cache_write_tokens: 7000, cache_write_tokens_details: {
      ttl_30m_tokens: 3000, ttl_12h_tokens: 4000,
    },
  } });
  assert.deepEqual(split.cache_write_breakdown_json, { retention_30m: 3000, retention_12h: 4000 });
  assert.deepEqual(price({ ...api, ...split }), { usd: (13750 + 1000 + 4000 * 0.05) / 1e6, priced: 12000 });
  const claude = normalizeUsage('anthropic_messages', { input_tokens: 3000, output_tokens: 2000,
    cache_read_input_tokens: 6000, cache_creation: { ephemeral_5m_input_tokens: 1000 } });
  assert.equal(claude.total_throughput_tokens, 12000);
  assert.deepEqual(price({ ...api, ...claude, provider: 'anthropic', model_canonical: 'claude-sonnet-4-20250514' }),
    { usd: (3000 * 3 + 6000 * 0.3 + 1000 * 3.75 + 2000 * 15) / 1e6, priced: 12000 });
  assert.match(priceDate, /^\d{4}-\d\d-\d\d$/);
});

test('T06 A2: independent equal API responses add, repeated request IDs only contribute once', async t => {
  const scope = await temporary(t);
  const path = join(scope, 'responses.jsonl');
  const reply = id => ({ object: 'response', id, model: api.model_canonical, created_at: 1770000012,
    usage: response, output: 'DO_NOT_KEEP' });
  await writeFile(path, [reply('r1'), reply('r2'), reply('r1'), reply('')].map(x => JSON.stringify(x)).join('\n'));
  const data = await readApi([{ path, scope }]);
  assert.equal(data.usage.length, 2);
  assert.equal(data.usage.reduce((n, r) => n + r.total_throughput_tokens, 0), 24000);
  assert.equal(data.usage.reduce((n, r) => n + price(r).priced, 0), 22000);
  assert.equal(data.usage.reduce((n, r) => n + price(r).usd, 0), 0.0266);
  assert.equal(data.manifests[0].skipped_lines, 1);
  assert.equal(data.messages.length, 0);
  assert.doesNotMatch(JSON.stringify(data), /DO_NOT_KEEP/);
});

test('Chat Completions and Gemini keep their own fields and do not add included reasoning twice', () => {
  const chat = normalizeUsage('openai_chat_completions', { prompt_tokens: 10000, completion_tokens: 2000,
    prompt_tokens_details: { cached_tokens: 7000 }, completion_tokens_details: { reasoning_tokens: 1500 } });
  assert.equal(chat.total_throughput_tokens, 12000);
  assert.equal(chat.reasoning_tokens_included, 1500);
  assert.equal(normalizeUsage('openai_chat_completions', response), null);
  const gemini = { promptTokenCount: 1800, cachedContentTokenCount: 1024, candidatesTokenCount: 320,
    thoughtsTokenCount: 210, totalTokenCount: 2330 };
  const g = row => normalizeUsage('gemini_generate_content', { ...gemini, ...row });
  assert.equal(g({}).output_tokens, 530);
  assert.deepEqual(g({ candidatesTokenCount: 530 }), g({}));
  assert.equal(g({ toolUsePromptTokenCount: 12, totalTokenCount: 2342 }).uncached_input_tokens, 788);
  assert.equal(g({ totalTokenCount: 2451 }), null);
  assert.deepEqual(normalizeUsage('gemini_generate_content', {
    input: 1800, cached: 1024, output: 320, thoughts: 210, total: 2330,
  }), g({}));
});

test('invalid counts are rejected. Price coverage excludes non-telemetry and unknown models', () => {
  for (const input_tokens of [-1, 1.5, Number.MAX_SAFE_INTEGER, '10000', 6999]) {
    assert.equal(normalized({ ...response, input_tokens }), null);
  }
  const record = { ...api, ...normalized(response) };
  for (const patch of [{ model_canonical: 'gpt-unlisted' }, { provider: 'other' },
    { measurement_tier: 'text_estimated' }, { measurement_tier: 'self_reported' }]) {
    assert.deepEqual(price({ ...record, ...patch }), { usd: 0, priced: 0 });
  }
  const long = n => price({ ...api, ...normalized({ input_tokens: n, output_tokens: 2 }) });
  assert.equal(long(272000).usd, 0.27201);
  assert.equal(long(272001).usd, 0.544017);
});
