import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { Report } from './cards.js';
import { WrappedError } from './model.js';
import { lint } from './privacy.js';

async function info(path: string) {
  try {
    return await lstat(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw err;
  }
}

async function outsideGit(path: string, allow: boolean) {
  for (let dir = path; ; dir = dirname(dir)) {
    if (basename(dir).toLowerCase() === '.git') throw new WrappedError('unsafe_output');
    if (!allow && await info(dir)) {
      if (await info(join(dir, '.git')) ||
          (await info(join(dir, 'HEAD')) && await info(join(dir, 'objects')) && await info(join(dir, 'refs')))) {
        throw new WrappedError('unsafe_output');
      }
    }
    if (dirname(dir) === dir) break;
  }
}

// Check both the path the user typed and the real target of every existing
// ancestor, including worktrees where .git is a plain file, before mkdir.
export async function checkPath(path: string, allow = false) {
  const absolute = resolve(path);
  if (/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(absolute)) throw new WrappedError('unsafe_output');
  const dest = await info(absolute);
  if (dest && !dest.isDirectory()) throw new WrappedError('unsafe_output');
  await outsideGit(absolute, allow);
  let current = absolute;
  while (!(await info(current))) current = dirname(current);
  const canonical = resolve(await realpath(current), relative(current, absolute));
  if (canonical !== absolute) await outsideGit(canonical, allow);
  return canonical;
}

async function privateDir(path: string) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const record = await lstat(path);
  if (!record.isDirectory() || (process.platform !== 'win32' &&
      ((record.mode & 0o077) || record.uid !== process.getuid?.()))) throw new WrappedError('unsafe_state');
}

async function runs() {
  const home = process.platform === 'win32' ? process.env.LOCALAPPDATA : process.env.XDG_STATE_HOME;
  const base = join(home && isAbsolute(home) ? home : join(homedir(), '.local', 'state'), 'ai-wrapped');
  try {
    await checkPath(base);
    await privateDir(base);
    const root = join(base, 'runs');
    await privateDir(root);
    return root;
  } catch {
    throw new WrappedError('unsafe_state');
  }
}

export async function withRun<T>(id: string, execute: (runDir: string) => Promise<T>): Promise<T> {
  if (!/^[a-f0-9]{32}$/.test(id)) throw new WrappedError('unsafe_state');
  const run = join(await runs(), id);
  await mkdir(run, { mode: 0o700 });
  const prev = { TMPDIR: process.env.TMPDIR, TMP: process.env.TMP, TEMP: process.env.TEMP };
  try {
    await writeFile(join(run, '.owner'), String(process.pid), { mode: 0o600, flag: 'wx' });
    // Confine Playwright scratch profiles and pipes to the per-run directory.
    process.env.TMPDIR = process.env.TMP = process.env.TEMP = run;
    return await execute(run);
  } finally {
    for (const [name, value] of Object.entries(prev)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(run, { recursive: true, force: true, maxRetries: 3 });
  }
}

export async function clean() {
  const root = await runs();
  let count = 0;
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[a-f0-9]{32}$/.test(entry.name)) continue;
    const run = join(root, entry.name);
    const marker = join(run, '.owner');
    if (!(await info(marker))?.isFile()) continue;
    const pid = Number(await readFile(marker, 'utf8'));
    if (!Number.isSafeInteger(pid) || pid <= 0) continue;
    try {
      process.kill(pid, 0);
      continue;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ESRCH') continue;
    }
    await rm(run, { recursive: true, force: true });
    count++;
  }
  return count;
}

export async function destination(path: string | undefined, year: number, allow: boolean) {
  if (path !== undefined) {
    const root = await checkPath(path, allow);
    if (await info(root) && (await readdir(root)).length) throw new WrappedError('output_exists');
    return root;
  }
  const base = join(homedir(), 'Downloads', `ai-wrapped-${year}`);
  let out = base;
  for (let n = 2; await info(out); n++) out = `${base}-${n}`;
  return checkPath(out, allow);
}

export async function publish(output: string, allow: boolean, year: number,
  report: Report, images: Buffer[], terms: string[]) {
  if (images.length !== report.cards.length || !images.length) throw new WrappedError('render_failed');
  lint(report.xhs, terms, '小红书配文');
  lint(report.wechat, terms, '朋友圈配文');
  const root = await destination(output, year, allow);
  if (root !== output) throw new WrappedError('unsafe_output');
  const parent = dirname(root);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  if (await checkPath(root, allow) !== root) throw new WrappedError('unsafe_output');
  const staging = await mkdtemp(join(parent, '.ai-wrapped-'));
  const put = (name: string, content: Buffer | string) =>
    writeFile(join(staging, name), content, { mode: 0o600, flag: 'wx' });
  try {
    for (const [i, card] of report.cards.entries()) {
      await put(`${year}-0${i + 1}-${card.id}.png`, images[i]);
    }
    await put(`${year}-xiaohongshu.txt`, report.xhs + '\n');
    await put(`${year}-wechat.txt`, report.wechat + '\n');
    await destination(root, year, allow);
    await rename(staging, root);
  } catch (err) {
    await rm(staging, { recursive: true, force: true });
    throw err;
  }
}
