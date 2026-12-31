import { createReadStream } from 'node:fs';
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { ClaudeCollector, digest, manifest } from './claude.js';
import { WrappedError, type Dataset } from './model.js';

/** Explicit --input may point to a single JSONL or a projects directory. Never
 * fall back to the user's private default locations if a supplied path is bad. */
export function locations(input: string[], env = process.env, home = homedir()): string[] {
  if (input.length) return input.map(path => resolve(path));
  if (env.CLAUDE_CONFIG_DIR) return [join(env.CLAUDE_CONFIG_DIR, 'projects')];
  return [join(env.XDG_CONFIG_HOME || join(home, '.config'), 'claude', 'projects'),
    join(home, '.claude', 'projects')];
}

async function retention(root: string) {
  if (basename(root) === 'projects') {
    const path = join(dirname(root), 'settings.json');
    try {
      const meta = await lstat(path);
      if (meta.isFile() && meta.size < 1024 * 1024) {
        const days = JSON.parse(await readFile(path, 'utf8')).cleanupPeriodDays;
        if (Number.isSafeInteger(days) && days >= 0) return days as number;
      }
    } catch { /* optional client preference */ }
  }
  return 30;
}

async function* logs(root: string): AsyncGenerator<string> {
  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(root, entry.name);
    if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) yield* logs(path);
    else if (entry.isFile() && entry.name.endsWith('.jsonl')) yield path;
  }
}

// Ignore an oversized record without buffering the rest of that line in memory.
async function* lines(path: string, max = 16 * 1024 * 1024) {
  let rest = '';
  let skip = false;
  for await (const chunk of createReadStream(path, { encoding: 'utf8' })) {
    const pieces = (chunk as string).split('\n');
    for (const [i, piece] of pieces.entries()) {
      if (rest.length + piece.length > max) skip = true;
      if (!skip) rest += piece;
      if (i !== pieces.length - 1) {
        yield skip ? null : rest.trim();
        skip = false;
        rest = '';
      }
    }
  }
  if (rest || skip) yield skip ? null : rest.trim();
}

function projectRoot(root: string, file: boolean) {
  const start = file ? dirname(root) : root;
  for (let dir = start; ; dir = dirname(dir)) {
    if (basename(dir) === 'projects') return dir;
    if (dirname(dir) === dir) return start;
  }
}

async function* inputs(paths: string[]) {
  const scanned = new Set<string>();
  for (const root of new Set(paths)) {
    const info = await stat(root);
    for await (const path of info.isFile() ? [root] : logs(root)) {
      if (scanned.has(path)) continue;
      scanned.add(path);
      yield path;
    }
  }
}

export async function scan(input: string[]): Promise<Dataset> {
  const data: Dataset = { manifests: [], messages: [], usage: [], tools: [] };
  const accounts = new Map<string, string[]>();
  for (const candidate of locations(input)) {
    let root: string;
    try {
      root = await realpath(candidate);
    } catch (e) {
      if (!input.length && (e as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw new WrappedError('input_unavailable');
    }
    const info = await stat(root);
    if (!info.isDirectory() && !(info.isFile() && root.endsWith('.jsonl'))) {
      throw new WrappedError('input_unavailable');
    }
    // Paths inside the same projects tree share one request namespace. Group
    // only the explicitly supplied inputs, without widening the set of files read.
    const scope = projectRoot(root, info.isFile());
    const paths = accounts.get(scope) ?? [];
    paths.push(root);
    accounts.set(scope, paths);
  }
  let bad = 0, good = 0;
  for (const [scope, paths] of accounts) {
    const meta = manifest(scope, await retention(scope));
    const collector = new ClaudeCollector(meta);
    for await (const path of inputs(paths)) {
      meta.files++;
      const key = digest(basename(path, '.jsonl'));
      const agent = /(?:^|[\\/])(?:subagents[\\/]|agent-[^\\/]+\.jsonl$)/.test(path) ? key : undefined;
      let line = 0;
      for await (const raw of lines(path)) {
        line++;
        if (raw === '') continue;
        let value: unknown;
        try {
          if (!raw) throw new Error();
          value = JSON.parse(raw);
        } catch {
          bad++;
          meta.skipped_lines++;
          continue;
        }
        const before = meta.skipped_lines;
        collector.ingest(value, key, line, agent);
        if (before === meta.skipped_lines) good++;
        else bad++;
      }
    }
    const batch = collector.finish();
    if (meta.files) data.manifests.push(meta);
    for (const item of batch.messages) data.messages.push(item);
    for (const item of batch.usage) data.usage.push(item);
    for (const item of batch.tools) data.tools.push(item);
  }
  if (bad && !good && !data.messages.length) throw new WrappedError('parse_failed');
  return data;
}
