import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, writeFile, readdir, stat, mkdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { temporary, user, zone } from './helpers.mjs';

const app = fileURLToPath(new URL('../bin/ai-wrapped.mjs', import.meta.url));
const skill = fileURLToPath(new URL('../skills/ai-wrapped/run.mjs', import.meta.url));
function run(root, args, entry = app) {
  const { status, stdout, stderr, error } = spawnSync(process.execPath, [entry, ...args], {
    encoding: 'utf8', timeout: 45000, env: { ...process.env, XDG_STATE_HOME: join(root, 'state'),
      LOCALAPPDATA: join(root, 'state'), CLAUDE_CONFIG_DIR: join(root, 'synthetic') },
  });
  if (error) throw error;
  assert.equal(stderr, '');
  return { status, stdout };
}
function receipt(execution, status, error_code) {
  assert.equal(execution.status, status === 'error' ? 1 : 0);
  const reply = JSON.parse(execution.stdout);
  assert.match(reply.run_id, /^[\da-f]{32}$/);
  delete reply.run_id;
  assert.deepEqual(reply, error_code ? { status, error_code } : { status });
}

test('CLI and Skill keep malformed flags, private paths and no-UI attempts inside the status envelope', async t => {
  const root = await temporary(t);
  const missing = join(root, 'SYNTHETIC_PREVIEW');
  receipt(run(root, ['generate', '--input', missing, '--caller=host-agent']), 'error', 'input_unavailable');
  for (const args of [['--invalid', missing], ['--mode', 'ai-enhanced'], ['--caller', 'cli'],
    ['--year', '2e03'], ['--ui', 'terminal'], ['--allow-in-repo'], ['--tz', 'bad/tz'],
    ['--year', '9999'], ['demo'], ['clean'], ['--input=']]) {
    receipt(run(root, args, skill), 'error', 'invalid_arguments');
  }
  assert.equal(existsSync(missing), false);
});

test('T10a/b no output for zero and low samples, no auto-accept in a shell pipe', async t => {
  const root = await temporary(t);
  const path = join(root, 'empty.jsonl');
  const dest = join(root, 'output');
  const args = ['generate', '--input', path, '--output', dest, '--year', '2026'];
  await writeFile(path, '');
  receipt(run(root, [...args, '--allow-mini-card'], skill), 'insufficient_data');
  await writeFile(path, Array.from({ length: 6 }, (_, n) =>
    JSON.stringify(user(n.toString(), '问好', `2026-05-0${n % 2 + 1}T12:01:00Z`))).join('\n'));
  receipt(run(root, args, skill), 'low_sample');
  const cli = run(root, [...args, '--caller', 'cli', '--allow-mini-card', '--ui', 'terminal']);
  assert.equal(cli.status, 1);
  assert.equal(existsSync(dest), false);
  assert.deepEqual(await readdir(join(root, 'state', 'ai-wrapped', 'runs')), []);
});

test('T04 real CLI rejects an in-repo target before opening UI, respects --redact-terms', async t => {
  const root = await temporary(t);
  const file = join(root, 'sample.jsonl');
  const args = ['generate', '--input', file, '--year', '2026', '--allow-mini-card'];
  await writeFile(file, JSON.stringify(user('1', '你好')));
  await mkdir(join(root, 'repo', '.git'), { recursive: true });
  const dest = join(root, 'repo', 'output');
  receipt(run(root, [...args, '--output', dest], skill), 'error', 'unsafe_output');
  receipt(run(root, [...args, '--output', join(root, 'out'), '--redact-terms', '初见'], skill), 'error', 'privacy_blocked');
  assert.equal(existsSync(dest), false);
  assert.equal(existsSync(join(root, 'out')), false);
});

test('each repeated --redact-terms group blocks export independently', async t => {
  const root = await temporary(t);
  const dest = join(root, 'private');
  for (let i = 0; i < 3; i++) {
    const words = ['甲乙', '丙丁', '戊己'];
    words[i] = '远航, 青山 ,青山';
    const result = run(root, ['demo', '--keyword', '青山', '--output', dest,
      ...words.flatMap(group => ['--redact-terms', group])]);
    assert.equal(existsSync(dest), false);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /隐私检查未通过/);
  }
});

test('T12b CLI demo reads no user inputs and writes only PNGs and copy with a dynamic year', async t => {
  const root = await temporary(t);
  const path = join(root, 'wrapped');
  const args = ['demo', '--year', '2027', '--tz', zone, '--hide-exact-dates', '--hide-late-night-time',
    '--hide-topics', '--hide-catchphrases', '--output', path];
  const fake = join(root, 'synthetic', 'projects');
  await mkdir(fake, { recursive: true });
  await writeFile(join(fake, 'invalid.jsonl'), 'private broken input');
  const result = run(root, args);
  assert.equal(result.status, 0, result.stdout);
  const files = await readdir(path);
  assert.deepEqual(files.sort(), ['2027-01-P1.png', '2027-02-P2.png', '2027-03-P3.png',
    '2027-04-P4.png', '2027-05-P5.png', '2027-06-P6.png', '2027-07-P7.png', '2027-08-P8.png', '2027-wechat.txt', '2027-xiaohongshu.txt']);
  if (process.platform !== 'win32') assert.equal((await stat(path)).mode & 0o777, 0o700);
  for (const name of files) {
    const file = join(path, name);
    if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
    const bytes = await readFile(file);
    if (name.endsWith('.png')) assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [1080, 1440]);
    else {
      assert.match(bytes.toString(), /2027/);
      assert.match(bytes.toString(), /合成样例/);
      assert.doesNotMatch(bytes.toString(), /本机可读/);
      assert.doesNotMatch(bytes.toString(), /2026|02:40|请帮我|代码调试|10 月/);
    }
  }
  assert.equal(run(root, args).status, 1);
  assert.deepEqual(await readdir(join(root, 'state', 'ai-wrapped', 'runs')), []);
});
