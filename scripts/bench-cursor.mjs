// npm run build && node scripts/bench-cursor.mjs
// Build a disposable 10 GiB SQLite database. No Cursor installation required.
// A committed WAL row and a pending write coexist during the read.
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat, statfs } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { readCursor } from '../dist/editors.js';

const gib = 1024 ** 3;
const free = await statfs(tmpdir());
if (free.bavail * free.bsize <= 20 * gib) throw new Error('Benchmark requires more than 20 GiB free');
const scope = await mkdtemp(join(tmpdir(), 'wrapped-cursor-'));
const path = join(scope, 'state.vscdb');
let writer;
try {
  writer = new DatabaseSync(path);
  // Minimize setup I/O. The file is new and only this process uses it.
  writer.exec(`PRAGMA page_size=32768; PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF;
    CREATE TABLE cursorDiskKV(key TEXT PRIMARY KEY, value BLOB); BEGIN`);
  const bulk = writer.prepare('INSERT INTO cursorDiskKV VALUES(?, zeroblob(8388608))');
  const insert = writer.prepare('INSERT INTO cursorDiskKV VALUES(?, ?)');
  const bubble = i => insert.run('bubbleId:test:' + i, JSON.stringify({
    type: 1, createdAt: '2026-04-01T12:00:00.000Z', text: '测试消息 ' + i,
  }));
  // Indexed and non-indexed payloads, 640 large matching records and
  // 640 unrelated diffs, interleaved with 1,280 regular messages.
  for (let i = 0; i < 1280; i++) {
    bulk.run((i % 2 ? 'agentKv:test:' : 'diff:') + i);
    bubble(i);
  }
  writer.exec('COMMIT; PRAGMA synchronous=NORMAL; PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0');
  writer.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  const bytes = (await stat(path)).size;
  assert.ok(bytes >= 10 * gib);
  bubble(1280);
  writer.exec('BEGIN IMMEDIATE');
  bubble(1281);
  const walBytes = (await stat(path + '-wal')).size;
  assert.ok(walBytes > 0);
  const start = performance.now();
  const data = await readCursor([{ path, scope }]);
  assert.equal(data.messages.length, 1281);
  assert.equal(data.manifests[0].skipped_lines, 640);
  const parseMs = Math.round(performance.now() - start);
  assert.equal((await stat(path + '-wal')).size, walBytes);
  writer.exec('ROLLBACK');
  assert.equal(writer.prepare('SELECT count(*) AS n FROM cursorDiskKV').get().n, 2561);
  assert.equal(writer.prepare('PRAGMA quick_check').get().quick_check, 'ok');
  console.log(JSON.stringify({ bytes, walBytes, messages: data.messages.length, parseMs,
    peakMiB: process.resourceUsage().maxRSS / 1024 }));
} finally {
  try { writer?.close(); } finally { await rm(scope, { recursive: true, force: true }); }
}
