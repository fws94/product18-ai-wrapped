import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { locations, scan } from '../dist/sources.js';
import { summarize } from '../dist/stats.js';
import { clock, defaultYear, timestamp } from '../dist/time.js';
import { assistant, user, units, zone, collect, temporary } from './helpers.mjs';

test('Claude Code discovery honors a single explicit config, XDG and the historical default', () => {
  assert.deepEqual(locations([], { CLAUDE_CONFIG_DIR: '/special', XDG_CONFIG_HOME: '/xdg' }, '/home'),
    [join('/special', 'projects')]);
  assert.deepEqual(locations([], { XDG_CONFIG_HOME: '/xdg' }, '/home'),
    [join('/xdg', 'claude', 'projects'), join('/home', '.claude', 'projects')]);
  assert.deepEqual(locations([], {}, '/home'), [join('/home', '.config', 'claude', 'projects'),
    join('/home', '.claude', 'projects')]);
});

test('streaming scan, corrupted lines, linked copies, nested subagents and retention metadata', async t => {
  const root = await temporary(t), projects = join(root, 'projects'), nested = join(projects, 's', 'subagents');
  await mkdir(nested, { recursive: true });
  await writeFile(join(root, 'settings.json'), JSON.stringify({ cleanupPeriodDays: 75 }));
  await writeFile(join(projects, 's.jsonl'), [
    JSON.stringify(user('1', '继续')), 'broken', JSON.stringify(user('2', '继续')),
    JSON.stringify(assistant('a', '回答')),
  ].join('\r\n'));
  await writeFile(join(nested, 'agent-123.jsonl'), [
    JSON.stringify(user('3', '谢谢')), JSON.stringify(assistant('b', '背景回复')),
  ].join('\n'));
  if (process.platform !== 'win32') await symlink(projects, join(nested, 'loop'));
  const data = await scan([projects, projects, join(projects, 's.jsonl')]);
  const s = summarize(data, 2026, zone);
  assert.equal(data.manifests.length, 1);
  assert.equal(data.manifests[0].files, 2);
  assert.equal(data.manifests[0].retention_days, 75);
  assert.equal(data.manifests[0].coverage_completeness, 'known_gaps');
  assert.equal(data.manifests[0].skipped_lines, 1);
  assert.equal(s.total, 24000);
  assert.equal(s.subagent, 12000);
  assert.equal(s.prompts, 2);
  assert.equal(s.polite, 0);
  assert.equal(s.received, 2);
  assert.equal(JSON.stringify(data).includes('背景回复'), false);
  assert.equal(JSON.stringify(data).includes(projects), false);
});

test('individual files within one projects tree share a request namespace without including siblings', async t => {
  const root = await temporary(t);
  const target = join(root, 'projects');
  const files = [];
  for (const folder of ['original', 'copy', 'ignored']) {
    const dir = join(target, folder);
    await mkdir(dir, { recursive: true });
    const file = join(dir, 'session.jsonl');
    await writeFile(file, [user('one', '请帮我'), assistant(folder === 'ignored' ? 'extra' : 'same', '回复')]
      .map(r => JSON.stringify(r)).join('\n'));
    files.push(file);
  }
  const data = await scan(files.slice(0, 2));
  assert.equal(data.manifests.length, 1);
  assert.equal(data.manifests[0].files, 2);
  assert.equal(data.messages.length, 2);
  assert.equal(data.usage.length, 1);
  assert.equal(summarize(data, 2026, zone).total, 12000);
});

test('empty, missing and malformed inputs stay distinct and do not trigger fallback scans', async t => {
  const dir = await temporary(t);
  assert.deepEqual((await scan([dir])).messages, []);
  const path = join(dir, 'damaged.jsonl');
  await assert.rejects(scan([path]), { code: 'input_unavailable' });
  await writeFile(path, '{"broken":\nnot json');
  await assert.rejects(scan([path]), { code: 'parse_failed' });
});

test('human-only signals and visible counts, including mixed tool blocks, retries and system context', () => {
  const hidden = '谢谢，重来。SYNTHETIC_SECRET';
  const data = collect([
    user('one', '继续'), user('two', '继续'), user('one', '继续'),
    { ...user('3', hidden), isMeta: true }, { ...user('4', hidden), isCompactSummary: true },
    { ...user('5', hidden), isSidechain: true }, { ...user('6', hidden), isRetry: true },
    { ...user('8', hidden), isActiveBranch: false }, user('tool', [
      { type: 'tool_result', tool_use_id: 'id', content: hidden, is_error: true },
      { type: 'text', text: hidden },
    ]), { ...user('legacy-tool', hidden), toolUseResult: { stdout: hidden } },
    user('command', '<local-command-stdout>' + hidden), user('9', '<system-reminder>' + hidden + '</system-reminder>请帮我'),
    assistant('reply', [
      { type: 'thinking', thinking: hidden }, { type: 'text', text: '回复' },
      { type: 'tool_use', id: 'id', name: 'Write', input: { file_path: '/Users/user/hidden.ts' } },
    ]), assistant('reply', [{ type: 'tool_use', id: 'id', name: 'Write', input: { file_path: 'file.ts' } }]),
  ]);
  const s = summarize(data, 2026, zone);
  assert.deepEqual([s.prompts, s.written, s.received, s.polite, s.corrections], [3, 7, 2, 1, 0]);
  assert.deepEqual(new Set(data.messages.map(m => m.actor_role)), new Set([
    'user_human', 'system_context', 'subagent_internal', 'assistant_reasoning', 'tool_result', 'assistant_visible',
  ]));
  assert.equal(s.total, 12000);
  assert.equal(s.tools, 1);
  assert.equal(data.tools[0].language_detected, 'TypeScript');
  assert.equal(data.tools[0].tool_category, 'file_edit');
  assert.equal(data.tools[0].status, 'error');
  assert.doesNotMatch(JSON.stringify(data), /SYNTHETIC_SECRET|hidden\.ts|\/Users\/user/);
});

test('request deduplication retains telemetry, even for two identical consecutive requests', () => {
  const partial = assistant('a', '同一块', { ...units, output_tokens: 0 });
  const full = assistant('a', '同一块');
  for (const rows of [[partial, full], [full, partial]]) {
    const data = collect([...rows, full, assistant('b', '同一块')]);
    const s = summarize(data, 2026, zone);
    assert.equal(s.calls, 2);
    assert.equal(s.total, 24000);
    assert.equal(s.received, 6);
    assert.equal(s.cacheHit, 0.6);
    assert.deepEqual(data.usage[0].cache_write_breakdown_json, { ephemeral_5m: 300, ephemeral_1h: 700 });
    assert.equal(data.usage[0].dedup_status, 'merged');
  }
});

test('missing request ID, fallback promoted on later block, unknown write tiers and no cross-account merge', async t => {
  const raw = { ...units, cache_creation: { ephemeral_5m_input_tokens: 900 } };
  const a = assistant('a', '第一条', raw);
  const b = assistant('b', '第二条', raw);
  const data = collect([{ ...a, requestId: '' }, { ...b, requestId: null }, a, { ...a, requestId: undefined }]);
  assert.equal(data.usage.length, 2);
  assert.equal(data.usage.find(r => r.request_id)?.dedup_status, 'merged');
  for (const u of data.usage) {
    assert.equal(u.cache_write_breakdown_json.unknown_tier, 100);
    assert.equal(Object.values(u.cache_write_breakdown_json).reduce((x, y) => x + y), u.cache_write_tokens);
  }
  const root = await temporary(t);
  const dirs = [join(root, 'personal'), join(root, 'work')];
  for (const dir of dirs) {
    await mkdir(dir);
    const sameTool = assistant('a', [{ type: 'tool_use', id: 'shared', name: 'Read' }], raw);
    await writeFile(join(dir, 'copy.jsonl'), [a, sameTool].map(row => JSON.stringify(row)).join('\n'));
  }
  const ds = await scan(dirs);
  assert.equal(summarize(ds, 2026, zone).total, 24000);
  assert.notEqual(ds.usage[0].account_scope, ds.usage[1].account_scope);
  assert.notEqual(ds.usage[0].usage_uid, ds.usage[1].usage_uid);
  assert.notEqual(ds.tools[0].tool_uid, ds.tools[1].tool_uid);
  assert.notEqual(ds.messages[0].record_uid, ds.messages[1].record_uid);
});

test('T12a half-open year applies to individual messages, model usage and tools, not sessions', () => {
  const left = '2026-12-31T15:59:59.500Z', right = '2026-12-31T16:00:00.000Z';
  const tool = id => [{ type: 'tool_use', name: 'Bash', id }];
  const data = collect([user('1', '提问', left), user('2', '追问', right),
    assistant('first', tool('t1'), units, left), assistant('next', tool('t2'), units, right),
    assistant('missing', [], units, null), user('undated', '缺时间', 'bad'),
  ]);
  const before = summarize(data, 2026, zone), after = summarize(data, 2027, zone);
  for (const s of [before, after]) {
    assert.deepEqual([s.total, s.prompts, s.tools, s.undated], [12000, 1, 1, 2]);
  }
  assert.equal(before.start, '2026-12-31');
  assert.equal(after.start, '2027-01-01');
  assert.equal(summarize(data, 2026, 'UTC').total, 24000);
  assert.equal(data.usage[2].timestamp_source, 'missing');
  assert.equal(timestamp('2026-02-30T00:00:00Z'), null);
  assert.equal(timestamp('2026-01-01T00:00:00'), null);
  assert.equal(defaultYear(zone, new Date('2027-02-28T15:59:59Z')), 2026);
  assert.equal(defaultYear(zone, new Date('2027-02-28T16:00:00Z')), 2027);
  assert.throws(() => clock('wrong/zone'), { code: 'invalid_arguments' });
});
