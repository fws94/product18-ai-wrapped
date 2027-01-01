// npm run build && node scripts/bench-codex.mjs [logical MiB]
// A disposable synthetic rollout containing bulk tool output alongside
// real user, assistant, command and token_count rows. Never reads defaults.
import assert from 'node:assert/strict';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createZstdCompress } from 'node:zlib';
import { readCodex } from '../dist/codex.js';

const mib = 1024 * 1024;
const target = Number(process.argv[2] ?? 500) * mib;
assert.ok(Number.isSafeInteger(target) && target > 0);
const dir = await mkdtemp(join(tmpdir(), 'wrapped-codex-'));
const path = join(dir, 'rollout-synthetic.jsonl.zst');
let bytes = 0, turns = 0;
const output = 'SYNTHETIC LOG 1234567890'.repeat(680);
function row(type, payload) {
  const timestamp = new Date(Date.UTC(2026, 0, 1) + turns * 60000).toISOString();
  const result = JSON.stringify({ type, timestamp, payload }) + '\n';
  bytes += Buffer.byteLength(result);
  return result;
}
function* generate() {
  yield row('session_meta', { id: 'synthetic', cli_version: '1.0.0' });
  yield row('turn_context', { model: 'gpt-5.3-codex' });
  while (bytes < target) {
    turns++;
    yield row('event_msg', { type: 'user_message', message: '请测试命令 ' + turns }) +
      row('response_item', { type: 'function_call', call_id: String(turns), name: 'exec_command' }) +
      row('response_item', { type: 'function_call_output', call_id: String(turns), output }) +
      row('event_msg', { type: 'agent_message', message: '步骤完成' }) +
      row('event_msg', { type: 'token_count', info: { total_token_usage: {
        input_tokens: turns * 5000, cached_input_tokens: turns * 2500, output_tokens: turns * 100,
      } } });
  }
}
try {
  await pipeline(generate(), createZstdCompress(), createWriteStream(path));
  const file = await stat(path);
  const start = performance.now();
  const data = await readCodex([{ path, scope: dir }]);
  assert.equal(data.messages.length, 2 * turns);
  assert.equal(data.tools.length, turns);
  assert.equal(data.usage.length, turns);
  assert.equal(data.usage.reduce((acc, u) => acc + u.total_throughput_tokens, 0), 5100 * turns);
  const peakMiB = process.resourceUsage().maxRSS / 1024;
  console.log(JSON.stringify({ bytes, compressedBytes: file.size, turns, peakMiB,
    parseMs: Math.round(performance.now() - start) }));
  assert.ok(peakMiB < 512);
} finally {
  await rm(dir, { recursive: true, force: true });
}
