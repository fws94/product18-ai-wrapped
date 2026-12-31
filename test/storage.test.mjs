import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { clean, withRun, destination, publish } from '../dist/storage.js';
import { sample, temporary } from './helpers.mjs';
import { defaults } from '../dist/model.js';
import { compose } from '../dist/cards.js';

test('T04 Git directory, linked worktree, aliases and fallback Downloads', async t => {
  const root = await temporary(t);
  const project = join(root, 'repo');
  await mkdir(join(project, '.git'), { recursive: true });
  const dest = join(project, 'output', 'nested');
  await assert.rejects(destination(dest, 2026, false), { code: 'unsafe_output' });
  await assert.rejects(destination(join(project, '.git', 'out'), 2026, true), { code: 'unsafe_output' });
  assert.equal(existsSync(join(project, 'output')), false);
  assert.ok(await destination(dest, 2026, true));
  const worktree = join(root, 'worktree');
  await mkdir(worktree);
  await writeFile(join(worktree, '.git'), 'gitdir: fixture');
  await assert.rejects(destination(join(worktree, 'out'), 2026, false), { code: 'unsafe_output' });
  if (process.platform !== 'win32') {
    const alias = join(root, 'alias');
    await symlink(project, alias);
    await assert.rejects(destination(join(alias, 'new-folder', 'out'), 2026, false), { code: 'unsafe_output' });
    const redirect = join(project, 'redirect');
    await symlink(root, redirect);
    await assert.rejects(destination(join(redirect, 'out'), 2026, false), { code: 'unsafe_output' });
  }
  assert.ok(await destination(join(root, 'Downloads', 'ai-wrapped-2026'), 2026, false));
});

test('private run directories and markers are cleaned after errors, active runs and unrelated files survive clean', async t => {
  const root = await temporary(t);
  const key = process.platform === 'win32' ? 'LOCALAPPDATA' : 'XDG_STATE_HOME';
  const previous = process.env[key], originalTemp = process.env.TMPDIR;
  process.env[key] = root;
  t.after(() => { if (previous == null) delete process.env[key]; else process.env[key] = previous; });
  const runs = join(root, 'ai-wrapped', 'runs');
  const id = randomBytes(16).toString('hex');
  await assert.rejects(withRun(id, async () => {
    if (process.platform !== 'win32') {
      assert.equal((await stat(join(runs, id))).mode & 0o777, 0o700);
      assert.equal((await stat(join(runs, id, '.owner'))).mode & 0o777, 0o600);
    }
    const old = join(runs, '1'.repeat(32));
    await mkdir(old);
    await writeFile(join(old, '.owner'), '2000000000');
    await mkdir(join(runs, 'not-a-run'));
    assert.equal(await clean(), 1);
    assert.equal(existsSync(join(runs, id)), true);
    throw new Error('synthetic crash');
  }), /synthetic crash/);
  assert.deepEqual(await readdir(runs), ['not-a-run']);
  assert.equal(process.env.TMPDIR, originalTemp);
});

test('publish rechecks privacy and repository markers at commit time and preserves prior files', async t => {
  const dir = await temporary(t);
  const dest = await destination(join(dir, 'result'), 2026, false);
  const r = compose(sample(6, 2), defaults, true, []);
  const images = [Buffer.from('fixture')];
  await assert.rejects(publish(dest, false, 2026, { ...r, wechat: 'sk-test-synthetic' }, images, []),
    { code: 'privacy_blocked' });
  assert.equal(existsSync(dest), false);
  await mkdir(join(dir, '.git'));
  await assert.rejects(publish(dest, false, 2026, r, images, []), { code: 'unsafe_output' });
  assert.equal(existsSync(dest), false);
  await mkdir(dest);
  await writeFile(join(dest, 'existing'), 'keep me');
  await assert.rejects(publish(dest, true, 2026, r, images, []), { code: 'output_exists' });
  assert.equal(await readFile(join(dest, 'existing'), 'utf8'), 'keep me');
});
