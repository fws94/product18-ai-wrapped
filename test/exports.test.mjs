import assert from 'node:assert/strict';
import { copyFile, mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { conversations } from '../dist/export-files.js';
import { scan } from '../dist/sources.js';
import { summarize } from '../dist/stats.js';
import { fixtureZip } from './export-zip.mjs';
import { stamp, temporary, zone } from './helpers.mjs';

const date = Date.parse(stamp) / 1000;
const stats = data => summarize(data, 2026, zone);
const chat = (id = 'c', current_node = 'answer', update_time = date) => {
  const node = (parent, role, text, fields = {}) => ({
    parent, message: {author: {role}, content: {parts: [text]}, create_time: date, ...fields},
  });
  return {id, current_node, update_time, mapping: {
    root: {parent: null, message: null},
    first: node('root', 'user', '继续'),
    hidden: node('first', 'user', '谢谢', {metadata: {is_visually_hidden_from_conversation: true}}),
    rejected: node('first', 'user', '不对 PRIVATE_EDIT'),
    second: node('hidden', 'user', '继续'),
    tool: node('second', 'tool', 'PRIVATE_TOOL'),
    code: node('tool', 'assistant', 'PRIVATE_TOOL_INPUT', {recipient: 'browser'}),
    answer: node('code', 'assistant', '好的', {metadata: {model_slug: 'gpt-4o'}}),
  }};
};
const claude = {uuid: 'c', created_at: stamp, chat_messages: [
  {uuid: '1', sender: 'human', text: '谢谢', created_at: stamp},
  {uuid: '2', sender: 'assistant', text: '回复', created_at: stamp, content: [
    {type: 'thinking', text: 'PRIVATE_CHAIN'}, {type: 'text', text: '回复'},
  ]},
]};

test('T05/T08 structure separates web exports, expands shards, ignores hidden branches and repeated imports', async t => {
  const dir = await temporary(t);
  const path = join(dir, 'conversations-000.json');
  await writeFile(path, JSON.stringify([null, {}, chat()]));
  await writeFile(join(dir, 'conversations-001.json'), JSON.stringify([chat('d')]));
  const other = join(dir, 'conversations.json');
  await writeFile(other, JSON.stringify([claude]));
  const data = await scan([path, path, other]);
  const s = stats(data);
  assert.equal(data.manifests.length, 2);
  assert.deepEqual(data.manifests.map(m => m.adapter_name).sort(), ['chatgpt', 'claude-web']);
  assert.ok(data.manifests.every(m => m.measurement_tier === 'text_estimated'));
  assert.equal(data.manifests.find(m => m.adapter_name === 'chatgpt').files, 2);
  assert.deepEqual([s.prompts, s.written, s.received, s.polite, s.corrections], [5, 10, 6, 1, 0]);
  assert.equal(data.messages.filter(m => !m.is_active_branch).length, 2);
  assert.equal(data.usage.length, 0);
  assert.doesNotMatch(JSON.stringify(data), /PRIVATE_|conversations\.json/);
});

test('ZIPs de-duplicate by stable account ID across exports, newest leaf wins, separate accounts survive', async t => {
  const dir = await temporary(t);
  const paths = [];
  for (const [account, id, row] of [
    ['account-a', 'a', chat('c', 'rejected', date - 1)],
    ['account-a', 'b', chat()],
    ['account-a', 'c', chat()],
    ['account-b', 'd', chat()],
  ]) {
    const target = join(dir, id);
    await mkdir(target);
    const path = join(target, 'export.zip');
    await writeFile(path, fixtureZip([
      ['sub/conversations-000.json', JSON.stringify([row])],
      ['sub/user.json', JSON.stringify({id: account})],
      ['media/blob.dat', 'never extracted'],
    ]));
    paths.push(path);
  }
  const data = await scan(paths);
  const s = stats(data);
  assert.equal(data.manifests.length, 2);
  assert.equal(s.prompts, 4);
  assert.equal(s.corrections, 0);
  assert.equal(s.received, 4);
  assert.doesNotMatch(JSON.stringify(data), /account-[ab]|PRIVATE_|\.zip/);
});

test('JSON framing accepts BOM, split UTF-8 and escaped quotes/brackets, rejects trailing fragments', async () => {
  const fields = [{a: '问\\" \",{[]{},]★', b: [1, 2, [{s: '继续'}]]}, {c: 2}];
  const split = value => Readable.from([...Buffer.from(value)].map(byte => Buffer.from([byte])));
  const source = value => conversations({stream: split(value), id: 'file', scope: 'account'});
  assert.deepEqual(await Array.fromAsync(source('\ufeff' + JSON.stringify(fields))), fields);
  await assert.rejects(Array.fromAsync(source('[{},]')));
  await assert.rejects(Array.fromAsync(source('[{"a":3}]{"oops":1}')));
});

test('unknown signatures, cycles, malformed files and sibling links cannot add invisible turns', async t => {
  const dir = await temporary(t);
  const bad = chat();
  bad.mapping.first.parent = 'second';
  const path = join(dir, 'conversations.json');
  await writeFile(path, JSON.stringify([bad, {mapping: [], current_node: 'oops'}, {chat_messages: []}]));
  await assert.rejects(scan([path]), {code: 'parse_failed'});
  const archive = join(dir, 'damaged.zip');
  await writeFile(archive, 'not a zip');
  const good = join(dir, 'conversations-000.json');
  await writeFile(good, JSON.stringify([claude]));
  if (process.platform !== 'win32') await symlink(path, join(dir, 'conversations-001.json'));
  const data = await scan([path, archive, good]);
  assert.equal(stats(data).prompts, 1);
  assert.deepEqual(data.failedSources, ['exports']);
  assert.equal(data.manifests[0].coverage_completeness, 'known_gaps');
});

test('Antigravity uses matching full transcript rows, excludes injected context and counts actual calls once', async t => {
  const dir = join(await temporary(t), 'brain', 'opaque-session', '.system_generated', 'logs');
  await mkdir(dir, {recursive: true});
  const rows = [
    {type: 'SYSTEM_MESSAGE', content: 'PRIVATE_SYSTEM'},
    {type: 'USER_INPUT', source: 'USER_EXPLICIT', content: '<USER_REQUEST>谢谢</USER_REQUEST><ADDITIONAL_METADATA>PRIVATE_CONTROL</ADDITIONAL_METADATA>'},
    {type: 'PLANNER_RESPONSE', content: '回复', model: 'gemini-2.5-pro', thinking: 'PRIVATE_CHAIN',
      tool_calls: [{name: 'run_command', args: {command: 'PRIVATE_ARG'}}],
      usageMetadata: {promptTokenCount: 50, candidatesTokenCount: 20, totalTokenCount: 70}},
    {type: 'RUN_COMMAND', content: 'PRIVATE_OUTPUT'},
    {type: 'USER_INPUT', source: 'SYSTEM', content: 'PRIVATE_REMINDER'},
    {type: 'PLANNER_RESPONSE', content: '完成'},
  ].map((row, step_index) => ({...row, created_at: stamp, step_index}));
  const jsonl = rows => rows.map(row => JSON.stringify(row)).join('\n');
  await writeFile(join(dir, 'transcript_full.jsonl'), jsonl(rows));
  rows[1] = {...rows[1], truncated_fields: ['content'], content: '谢...'};
  await writeFile(join(dir, 'transcript.jsonl'), jsonl(rows));
  const data = await scan([dir]);
  const s = stats(data);
  assert.deepEqual([s.prompts, s.written, s.polite, s.received, s.tools, s.total], [1, 2, 1, 4, 1, 70]);
  assert.equal(data.tools[0].tool_category, 'shell_exec');
  assert.equal(data.manifests[0].files, 1);
  assert.equal(data.manifests[0].measurement_tier, 'exact_telemetry');
  assert.doesNotMatch(JSON.stringify(data), /PRIVATE_|opaque-session/);
});

test('DeepSeek fragments exclude thoughts, generic JSON and text keep repeated turns but skip exact TXT copies', async t => {
  const dir = await temporary(t);
  const row = {id: 'id', mapping: {
    root: {parent: null, message: null}, m: {parent: 'root', message: {inserted_at: stamp, fragments: [
      {type: 'REQUEST', content: '谢谢'}, {type: 'THINK', content: 'PRIVATE'}, {type: 'RESPONSE', content: '回复'},
    ]}},
  }};
  await writeFile(join(dir, 'deep.zip'), fixtureZip([['chat_sessions/session.json', JSON.stringify(row)]]));
  await writeFile(join(dir, 'kimi.json'), JSON.stringify({platform: 'Kimi', messages: [
    {role: 'user', timestamp: date * 1000, content: '继续'},
    {role: 'assistant', timestamp: date * 1000, content: '回复'},
    {role: 'user', content: 'PRIVATE_UNDATED'},
  ]}));
  const path = join(dir, 'chat.txt');
  await writeFile(path, ['平台：豆包', '[' + stamp + '] 用户：继续', '[' + stamp + '] 用户：继续',
    '## [' + stamp + '] **助手**', '回复'].join('\n'));
  await copyFile(path, join(dir, 'copy.md'));
  const data = await scan([dir]);
  assert.deepEqual(data.manifests.map(m => m.adapter_name).sort(), ['deepseek', 'doubao', 'kimi']);
  assert.equal(data.manifests.find(m => m.adapter_name === 'doubao').confidence, 'low');
  assert.equal(data.usage.length, 0);
  const s = stats(data);
  assert.deepEqual([s.prompts, s.written, s.received, s.undated], [4, 8, 6, 1]);
  assert.doesNotMatch(JSON.stringify(data), /PRIVATE/);
});
