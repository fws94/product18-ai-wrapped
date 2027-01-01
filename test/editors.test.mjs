import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { readCursor, readGemini } from '../dist/editors.js';
import { summarize } from '../dist/stats.js';
import { stamp, temporary, zone } from './helpers.mjs';

test('T13 readonly snapshot sees a live WAL but not uncommitted rows, skips diff blobs', async t => {
  const scope = await temporary(t);
  const path = join(scope, 'state.vscdb');
  const db = new DatabaseSync(path);
  t.after(() => db.close());
  db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE cursorDiskKV(key TEXT PRIMARY KEY, value BLOB)');
  const insert = db.prepare('INSERT INTO cursorDiskKV VALUES(?,?)');
  const add = id => insert.run('bubbleId:one:' + id, JSON.stringify({ type: 1, text: '保密', createdAt: stamp }));
  add(1);
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  add(2);
  db.exec("INSERT INTO cursorDiskKV VALUES('diff:1',zeroblob(5000000)); BEGIN IMMEDIATE");
  add(3);
  const data = await readCursor([{ path, scope }]);
  assert.equal(data.messages.length, 2);
  assert.equal(data.manifests[0].skipped_lines, 0);
  assert.equal(summarize(data, 2026, zone).prompts, 2);
  assert.doesNotMatch(JSON.stringify(data), /保密/);
  db.exec('ROLLBACK');
  assert.equal(db.prepare('SELECT count(*) AS n FROM cursorDiskKV').get().n, 3);
});

const head = { sessionId: '4e9dfcd5-1111-4222-8333-444455556666', projectHash: 'project', startTime: stamp };
const row = (id, type, content) => ({ id, type, timestamp: stamp, content });
const tokens = { input: 1800, output: 320, cached: 1024, thoughts: 210, total: 2330 };

test('T14 Gemini replay merges partial fields, drops rewound turns, scopes nested delegates, dedups copies', async t => {
  const scope = await temporary(t);
  const dir = join(scope, 'chats');
  await mkdir(join(dir, head.sessionId), { recursive: true });
  const save = async (path, rows) => {
    await writeFile(path, rows.map(r => JSON.stringify(r)).join('\n'));
    return { path, scope };
  };
  const rows = [head, row('msg-1', 'user', '查查测试'), row('msg-2', 'gemini', [{text:'回答'}]),
    { id: 'msg-2', tokens }, row('msg-3', 'user', '谢谢，重来'), { $rewindTo:'msg-3' },
    row('msg-4', 'user', '补充测试')];
  const main = await save(join(dir, 'session-main.jsonl'), rows);
  const sub = await save(join(dir, head.sessionId, 'sub.jsonl'), [{ ...head, sessionId: 'sub' },
    row('sub-1','user','谢谢'), { ...row('sub-2','gemini','内部'), tokens: { input:900, output:150, thoughts:80, total:1130 } }]);
  const copy = await save(join(dir, 'copy.jsonl'), rows.slice(0, 5));
  const data = await readGemini([main, copy, sub, main, sub]);
  const s = summarize(data, 2026, zone);
  assert.deepEqual([s.prompts, s.received, s.polite, s.corrections, s.total, s.subagent, s.read], [2, 2, 0, 0, 3460, 1130, 1024]);
  assert.equal(data.messages.filter(m => !m.is_active_branch).length, 1);
  assert.equal(data.messages.filter(m => m.actor_role === 'subagent_internal').length, 2);
  assert.doesNotMatch(JSON.stringify(data), /补充|内部|回答/);
});

test('legacy Gemini session retains real usage even after a rewind, explicit child rollups count once', async t => {
  const scope = await temporary(t);
  const path = join(scope, 'session-old.json');
  const messages = [row('u','user','你好'), { ...row('a','gemini','回复'), tokens, includedSubagentSessionIds:['sub'] }, { $rewindTo:'a' }];
  await writeFile(path, JSON.stringify({ ...head, messages }));
  const child = join(scope, 'session-sub.json');
  await writeFile(child, JSON.stringify({ ...head, sessionId: 'sub', kind:'subagent',
    messages: [{ ...row('id','gemini','内容'), tokens }] }));
  const s = summarize(await readGemini([{ path, scope }, {path:child, scope}]), 2026, zone);
  assert.deepEqual([s.prompts, s.received, s.total], [1, 0, 2330]);
});

test('Gemini patches update text, remove prompts and order the branch for subsequent rewinds', async t => {
  const scope = await temporary(t);
  const path = join(scope, 'session-edits.jsonl');
  const rows = [head, row('a', 'user', '谢谢别乱改'), row('b', 'user', '不对'), row('c', 'user', '谢谢'),
    { ...row('d', 'gemini', '最初的回复'), tokens }, row('e', 'user', '谢谢'),
    { $patch: { id: 'a', content: '继续' } },
    { $patch: { updates: [{ id: 'd', content: [{ text: '好' }, { text: '内部', thought: true }] }],
      removeIds: ['b'], orderIds: ['c', 'e'] } },
    { $rewindTo: 'c' }, { $patch: { id: 'c', content: '被撤回' } },
  ];
  await writeFile(path, rows.map(r => JSON.stringify(r)).join('\n'));
  const data = await readGemini([{ path, scope }]);
  const s = summarize(data, 2026, zone);
  assert.deepEqual([s.prompts, s.written, s.received, s.polite, s.corrections, s.total], [1, 2, 1, 0, 0, 2330]);
  assert.equal(data.messages.filter(m => !m.is_active_branch).length, 3);
});

test('Gemini clears the branch on unknown rewind, preserves usage backfills and allows replacement turns', async t => {
  const scope = await temporary(t);
  const path = join(scope, 'session-fresh.jsonl');
  const rows = [head, row('a', 'user', '谢谢'), row('b', 'gemini', '旧回复'), row('c', 'user', '不对'),
    { $rewindTo: 'missing' }, { id: 'b', tokens }, row('a', 'user', '继续')];
  await writeFile(path, rows.map(r => JSON.stringify(r)).join('\n'));
  const data = await readGemini([{ path, scope }]);
  const s = summarize(data, 2026, zone);
  assert.deepEqual([s.prompts, s.written, s.received, s.polite, s.corrections, s.total], [1, 2, 0, 0, 0, 2330]);
});
