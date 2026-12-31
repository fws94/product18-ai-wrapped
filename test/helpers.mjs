import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { manifest, ClaudeCollector } from '../dist/claude.js';
import { summarize } from '../dist/stats.js';

export const zone = 'Asia/Shanghai';
export const stamp = '2026-04-21T08:22:33Z';
export const user = (uuid, content, timestamp = stamp) =>
  ({ type: 'user', sessionId: 's', timestamp, uuid, message: { role: 'user', content } });
export const units = { input_tokens: 3000, output_tokens: 2000, cache_read_input_tokens: 6000,
  cache_creation_input_tokens: 1000, cache_creation: { ephemeral_5m_input_tokens: 300, ephemeral_1h_input_tokens: 700 } };
export const assistant = (requestId, content, usage = units, timestamp = stamp) =>
  ({ type: 'assistant', sessionId: 's', requestId, timestamp,
    message: { id: 'm' + requestId, model: 'claude-sonnet-4-20250514', role: 'assistant', content, usage } });
export function collect(rows) {
  const reader = new ClaudeCollector(manifest('synthetic'));
  rows.forEach((row, i) => reader.ingest(row, 'sample', i));
  return reader.finish();
}
export function sample(prompts, days, year = 2026, text = '谢谢，请给我一个例子') {
  const rows = Array.from({ length: prompts }, (_, i) =>
    user('u' + i, text, new Date(Date.UTC(year, 1, 1 + (i % days), 6, i % 60)).toISOString()));
  return summarize(collect(rows), year, zone);
}
export async function temporary(t) {
  const path = await mkdtemp(join(tmpdir(), 'ai-wrapped-test-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}
