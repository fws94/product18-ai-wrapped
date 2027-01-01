import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import { readCodex } from '../dist/codex.js';
import { price } from '../dist/meter.js';
import { summarize } from '../dist/stats.js';
import { temporary, zone } from './helpers.mjs';

const at = t => new Date(Date.UTC(2026, 11, 30, 0, 0, t)).toISOString();
const row = (type, payload, second) => ({
  type, payload, timestamp: typeof second === 'number' ? at(second) : second,
});
const head = (id, second = 0, meta = {}) => row('session_meta', { id, cli_version: '1.12.2', ...meta }, second);
const units = n => ({ input_tokens: n, output_tokens: 0, total_tokens: n });
const snap = (second, value, extra) => row('event_msg', { type: 'token_count',
  info: { total_token_usage: typeof value === 'number' ? units(value) : value, ...extra },
}, second);
const user = (second, message) => row('event_msg', { type: 'user_message', message }, second);
const tool = (second, call_id) => row('response_item', { type: 'function_call', name: 'exec_command', call_id,
  arguments: 'SYNTHETIC_TOOL_ARGUMENTS' }, second);
async function save(scope, name, items) {
  const path = join(scope, name);
  await mkdir(dirname(path), { recursive: true });
  const text = items.map(v => JSON.stringify(v)).join('\n');
  await writeFile(path, name.endsWith('.zst') ? zstdCompressSync(Buffer.from(text)) : text);
  return { path, scope };
}

test('T06 C: difference inclusive components inside a session. No extra usage for a heartbeat', async t => {
  const scope = await temporary(t);
  const counter = n => ({ input_tokens: n * 10000, cached_input_tokens: n * 6000, cache_write_input_tokens: n * 1000,
    output_tokens: n * 2000, reasoning_output_tokens: n * 100 });
  const file = await save(scope, 'rollout-snap.jsonl', [head('s'), row('turn_context', { model: 'gpt-6.1-terra' }, 0),
    snap(1, counter(5)), snap(2, counter(6)), snap(3, counter(6))]);
  const data = await readCodex([file]);
  assert.equal(data.usage.length, 2);
  const u = data.usage[1];
  assert.deepEqual([u.uncached_input_tokens, u.cache_read_tokens, u.cache_write_tokens, u.output_tokens,
    u.reasoning_tokens_included, u.total_throughput_tokens], [3000, 6000, 1000, 2000, 100, 12000]);
  assert.equal(price(u).priced, 11000);
  assert.equal(u.request_id, null);
  assert.equal(u.timestamp_utc, at(2));
  assert.equal(u.metric_kind, 'cumulative_snapshot');
});

test('T07: equal counters in two distinct sessions, overlapping compressed archives, explicit fork', async t => {
  const scope = await temporary(t);
  const first = [head('1'), snap(0, 0), user(1, '继续'), snap(2, 100)];
  const second = [head('2'), snap(0, 0), user(1, '继续'), snap(2, 100)];
  const full = [...first, tool(2, 'call'), user(3, '继续'), snap(4, 260), snap(5, 260)];
  const files = [
    await save(scope, 'archived_sessions/rollout-1.jsonl.zst', full),
    await save(scope, 'sessions/rollout-1.jsonl', first),
    await save(scope, 'sessions/rollout-2.jsonl', second),
    await save(scope, 'archived_sessions/rollout-2.jsonl.zst', second),
  ];
  const initial = await readCodex([...files, ...files]);
  assert.equal(initial.manifests[0].files, 4);
  assert.equal(initial.usage.length, 3);
  assert.equal(initial.messages.filter(m => m.is_archived).length, 1);
  assert.equal(summarize(initial, 2026, zone).total, 360);
  files.push(await save(scope, 'sessions/rollout-fork.jsonl', [
    head('3', 6, { forked_from_id: '1' }), ...full.slice(1), user(7, '继续'), snap(8, 310),
  ]));
  const data = await readCodex(files);
  const s = summarize(data, 2026, zone);
  assert.deepEqual([s.prompts, s.total, s.tools], [4, 410, 1]);
  assert.equal(data.usage.filter(u => u.dedup_status === 'fork_baseline_subtracted').length, 1);
  assert.equal(data.usage.find(u => u.dedup_status === 'fork_baseline_subtracted').total_throughput_tokens, 50);
});

test('T07: parent prefix, explicit baseline and independent account namespaces', async t => {
  const scope = await temporary(t);
  const first = [head('a'), user(1, '继续'), snap(2, 100), user(4, '再试一次'), snap(5, 200)];
  const parent = await save(scope, 'rollout-a.jsonl', first);
  const implicit = await save(scope, 'rollout-b.jsonl', [head('b', 3), ...first.slice(1, 3), user(6, '请继续'), snap(7, 175)]);
  const explicit = await save(scope, 'rollout-c.jsonl', [head('c', 3, { fork_baseline: units(100) }), snap(8, 125)]);
  const data = await readCodex([implicit, explicit, parent, { ...parent, scope: scope + '-second' }]);
  const s = summarize(data, 2026, zone);
  assert.deepEqual([s.prompts, s.total, s.sourceCount], [5, 500, 2]);
});

test('T12c: unfiltered session baseline across local midnight, undated snapshot excluded but advances baseline', async t => {
  const scope = await temporary(t);
  const file = await save(scope, 'rollout-year.jsonl', [
    head('s'), snap('2026-12-31T15:59:59.500Z', 1000), snap('2026-12-31T16:00:00.000Z', 1300),
    snap(null, 1400), snap('2027-01-01T16:00:00Z', 1400),
  ]);
  const data = await readCodex([file]);
  assert.equal(summarize(data, 2026, zone).total, 1000);
  assert.equal(summarize(data, 2027, zone).total, 300);
  assert.equal(summarize(data, 2026, 'UTC').total, 1300);
  assert.equal(data.manifests[0].unassigned_timestamp_records, 1);
  assert.equal(data.usage[2].timestamp_source, 'missing');
});

test('UI messages, retries, tool results, child dispatch and model context stay separate', async t => {
  const scope = await temporary(t);
  const item = (role, text) => row('response_item', { type: 'message', role,
    content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] }, 1);
  const parent = await save(scope, 'rollout-a.jsonl', [head('a'), item('user', 'SYNTHETIC_CONTEXT'), user(1, '请继续'),
    item('user', '请继续'), item('assistant', '你好'), row('event_msg', { type: 'agent_message', message: '你好' }, 2),
    tool(2, 'same'), tool(2, 'same'), row('response_item', { type: 'function_call_output', output: 'SYNTHETIC' }, 3),
    row('event_msg', { type: 'user_message', message: '别乱改', is_retry: true }, 4), snap(5, 100)]);
  const sub = await save(scope, 'rollout-b.jsonl', [head('b', 1, { source: { subagent: { thread_spawn: {} } } }),
    user(2, '谢谢，重来'), item('assistant', 'SYNTHETIC'), snap(3, 300)]);
  const old = await save(scope, 'rollout-c.jsonl', [head('c'), item('user', '<environment_context>谢谢'),
    item('user', '继续'), item('assistant', '好')]);
  const data = await readCodex([parent, sub, old]);
  const s = summarize(data, 2026, zone);
  assert.deepEqual([s.prompts, s.written, s.received, s.tools, s.total, s.subagent, s.polite, s.corrections],
    [2, 5, 3, 1, 400, 300, 1, 0]);
  assert.doesNotMatch(JSON.stringify(data), /SYNTHETIC|请继续|谢谢|别乱改/);
});

test('malformed archive is isolated and total-only snapshots never manufacture component prices', async t => {
  const scope = await temporary(t);
  const bad = join(scope, 'bad.jsonl.zst');
  await writeFile(bad, 'truncated');
  const file = await save(scope, 'rollout-sparse.jsonl', [head('s', 0, { model: 'gpt-5.4' }),
    snap(1, { total_tokens: 100 }), snap(2, { total_tokens: 130 }), snap(3, { total_tokens: 130 })]);
  const data = await readCodex([file, { path: bad, scope }]);
  assert.equal(data.usage.length, 2);
  assert.equal(data.usage[1].unattributed_tokens, 30);
  assert.equal(summarize(data, 2026, zone).total, 130);
  assert.deepEqual(price(data.usage[1]), { usd: 0, priced: 0 });
  assert.equal(data.manifests[0].coverage_completeness, 'known_gaps');
});

test('Mixed-version rollouts prefer UI events per turn. External model providers have no OpenAI tariff', async t => {
  const scope = await temporary(t);
  const file = await save(scope, 'rollout-resume.jsonl', [
    head('resumed', 0, { model_provider: 'external', model: 'gpt-5.4' }),
    row('response_item', { type: 'message', role: 'user', content: [{type: 'input_text', text: '继续'}] }, 1),
    row('event_msg', { type: 'task_complete' }, 2),
    user(3, '谢谢'), row('response_item', { type: 'message', role: 'user', content: '谢谢' }, 4),
    tool(4, 't'), tool(null, 't'),
    snap(5, 120, { last_token_usage: { input_tokens: 100, output_tokens: 20 } }),
  ]);
  const data = await readCodex([file]);
  const s = summarize(data, 2026, zone);
  assert.deepEqual([s.prompts, s.polite, s.tools, s.total, s.input, s.output, s.cost], [2, 1, 1, 120, 120, 0, null]);
});

test('A batch with active, archived and compressed copies uses one account through normal discovery', async t => {
  const { scan } = await import('../dist/sources.js');
  const scope = await temporary(t);
  const rows = [head('shared'), user(1, '继续'), snap(2, 100)];
  const a = await save(scope, 'sessions/2026/12/30/rollout-a.jsonl', rows);
  const b = await save(scope, 'archived_sessions/rollout-a.jsonl.zst', [...rows, snap(3, 150)]);
  const data = await scan([b.path, scope, a.path]);
  const s = summarize(data, 2026, zone);
  assert.deepEqual([s.prompts, s.sourceCount, s.total], [1, 1, 150]);
  assert.equal(data.manifests[0].files, 2);
});

test('A fork without header time uses its first observation as the latest possible cut', async t => {
  const scope = await temporary(t);
  const parent = await save(scope, 'rollout-parent.jsonl', [head('p'), snap(1, 100), snap(2, 260), snap(7, 600)]);
  const child = await save(scope, 'rollout-child.jsonl', [head('c', null, { forked_from_id: 'p' }),
    snap(3, 260), snap(4, 300)]);
  const data = await readCodex([parent, child]);
  assert.equal(summarize(data, 2026, zone).total, 640);
});
