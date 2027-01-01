import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureZip } from '../test/export-zip.mjs';
import { readExports } from '../dist/exports.js';

const shards = 64, count = 1024;
let bytes = 0;
function* entries() {
  yield ['user.json', '{"id":"synthetic"}'];
  const reply = 'a'.repeat(8000);
  for (let i = 0; i < shards; i++) {
    const rows = Array.from({length: count}, (_, j) => ({
      id: i * count + j, current_node: 'a',
      mapping: {
        u: {parent: null, message: {author: {role: 'user'}, content: {parts: ['继续']}, create_time: 1780000000}},
        a: {parent: 'u', message: {author: {role: 'assistant'}, content: {parts: [reply]}, create_time: 1780000001}},
      },
    }));
    const content = JSON.stringify(rows);
    bytes += Buffer.byteLength(content);
    yield ['conversations-' + String(i).padStart(3, '0') + '.json', content];
  }
}

if (process.argv[2] === '--read') {
  const data = await readExports([{path: process.argv[3], scope: 'synthetic'}]);
  const peakMiB = process.resourceUsage().maxRSS / 1024;
  assert.equal(data.manifests.length, 1);
  assert.equal(data.manifests[0].files, shards);
  assert.equal(data.messages.length, shards * count * 2);
  assert.equal(data.failedSources, undefined);
  console.log(data.messages.length + ' 条消息，解析进程峰值 RSS ' + peakMiB.toFixed(1) + ' MiB');
  assert.ok(peakMiB < 512);
} else {
  const dir = await mkdtemp(join(tmpdir(), 'ai-wrapped-bench-'));
  try {
    const path = join(dir, 'synthetic.zip');
    await writeFile(path, fixtureZip(entries()));
    console.log(shards + ' 个分片，解压后 ' + (bytes / 1024 ** 2).toFixed(1) + ' MiB');
    assert.ok(bytes >= 500 * 1024 ** 2);
    // Run parsing in a fresh process so generating the fixture does not affect peak RSS.
    execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--read', path], {stdio: 'inherit'});
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
}
