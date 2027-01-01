import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { readApi } from './api.js';
import { ClaudeCollector, digest, manifest } from './claude.js';
import { readCodex } from './codex.js';
import { readCursor, readGemini } from './editors.js';
import { readExports } from './exports.js';
import { WrappedError, type Dataset } from './model.js';
import { lines } from './streams.js';

export function locations(input: string[], env = process.env, home = homedir()): string[] {
  if (input.length) return input.map(path => resolve(path));
  if (env.CLAUDE_CONFIG_DIR) return [join(env.CLAUDE_CONFIG_DIR, 'projects')];
  return [join(env.XDG_CONFIG_HOME || join(home, '.config'), 'claude', 'projects'),
    join(home, '.claude', 'projects')];
}

export const localSources = ['claude-code', 'codex', 'gemini-cli', 'antigravity', 'cursor'] as const;
type Local = typeof localSources[number];
type File = { path: string; scope: string };
type Kind = Local | 'api' | 'exports';
type Root = { path: string; source?: Local };

export function localRoots(selected: readonly Local[], env = process.env, home = homedir()): Root[] {
  const gemini = env.GEMINI_CLI_HOME || join(home, '.gemini');
  const codex = env.CODEX_HOME || join(home, '.codex');
  const appData = process.platform === 'darwin' ? join(home, 'Library', 'Application Support') :
    process.platform === 'win32' ? env.APPDATA || join(home, 'AppData', 'Roaming') :
    env.XDG_CONFIG_HOME || join(home, '.config');
  const cursor = join(appData, 'Cursor', 'User');
  const dirs = {
    'claude-code': locations([], env, home),
    codex: [join(codex, 'sessions'), join(codex, 'archived_sessions')],
    'gemini-cli': [join(gemini, 'tmp')],
    antigravity: env.ANTIGRAVITY_APP_DATA_DIR ? [join(env.ANTIGRAVITY_APP_DATA_DIR, 'brain')] :
      ['antigravity', 'antigravity-cli'].map(dir => join(home, '.gemini', dir, 'brain')),
    cursor: [join(cursor, 'globalStorage'), join(cursor, 'workspaceStorage')],
  };
  return selected.flatMap(source => dirs[source].map(path => ({ path, source })));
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

const jsonl = /\.jsonl(?:\.zst|\.gz)?$/i;
function accepts(path: string, source?: Local) {
  const name = basename(path);
  switch (source) {
    case 'codex': return jsonl.test(name) && (name.startsWith('rollout-') ||
      path.includes(sep + 'archived_sessions' + sep));
    case 'claude-code': return name.endsWith('.jsonl');
    case 'gemini-cli': return path.includes(sep + 'chats' + sep) &&
      (jsonl.test(name) || /^session-.*\.json$/.test(name));
    case 'antigravity': return path.endsWith(join('.system_generated', 'logs', 'transcript.jsonl'));
    case 'cursor': return name === 'state.vscdb';
    default: return !/^(?:users?\.json|projects\.json|settings\.json|transcript_full\.jsonl)$/i.test(name) &&
      (jsonl.test(name) || /\.(?:vscdb|json|zip|md|txt)$/i.test(name));
  }
}

async function* logs(root: string, source: Local | undefined, issues: Kind[]): AsyncGenerator<string> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => {
    issues.push(source ?? 'exports');
    return [];
  });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if ((entry.name.startsWith('.') && entry.name !== '.system_generated') || entry.isSymbolicLink()) continue;
    const path = join(root, entry.name);
    if (entry.isDirectory()) yield* logs(path, source, issues);
    else if (entry.isFile() && accepts(path, source)) yield path;
  }
}

function account(path: string, kind: Kind, fallback: string) {
  for (let dir = dirname(path); ; dir = dirname(dir)) {
    const segment = basename(dir);
    if (kind === 'claude-code' && segment === 'projects') return dir;
    if (kind === 'codex' && ['sessions', 'archived_sessions'].includes(segment) ||
        kind === 'cursor' && ['globalStorage', 'workspaceStorage'].includes(segment)) return dirname(dir);
    if (kind === 'gemini-cli' && segment === 'chats') return dirname(dirname(dir));
    if (kind === 'antigravity' && segment === 'brain') return dir;
    if (dirname(dir) === dir) return fallback;
  }
}

// No account is inferred from user text. Inspect only a small prefix when
// importing an arbitrary JSONL rather than a known client's default tree.
async function kindOf(path: string): Promise<Kind> {
  const name = basename(path);
  if (name.endsWith('.vscdb')) return 'cursor';
  if (name === 'transcript.jsonl') return 'antigravity';
  if (name.endsWith('.json') && (/^session-/.test(name) || path.includes(sep + 'chats' + sep))) return 'gemini-cli';
  if (!jsonl.test(name)) return 'exports';
  if (name.startsWith('rollout-') || /\.(zst|gz)$/.test(name)) return 'codex';
  let candidates = 0;
  for await (const raw of lines(path)) {
    if (!raw) continue;
    if (++candidates > 12) break;
    try {
      const row = JSON.parse(raw);
      if (row.sessionId && row.projectHash && row.startTime) return 'gemini-cli';
      if (['session_meta', 'turn_context', 'event_msg', 'response_item'].includes(row.type)) return 'codex';
      if (['response', 'chat.completion'].includes(row.object) || row.usageMetadata ||
          (row.type === 'message' && row.usage)) return 'api';
      if (['assistant', 'user'].includes(row.type) && row.message) break;
    } catch { /* counted later */ }
  }
  return 'claude-code';
}

async function discover(input: string[], selected: readonly Local[], issues: Kind[], exclude: string[]) {
  const roots: Root[] = [];
  const candidates: Root[] = input.length ? locations(input).map(path => ({ path })) : localRoots(selected);
  for (const candidate of candidates) {
    try {
      roots.push({ ...candidate, path: await realpath(candidate.path) });
    } catch (e) {
      if (!input.length && (e as NodeJS.ErrnoException).code === 'ENOENT') continue;
      issues.push(candidate.source ?? 'exports');
    }
  }
  if (input.length && !roots.length) throw new WrappedError('input_unavailable');
  const scanned = new Set(await Promise.all(exclude.map(p => realpath(p).catch(() => resolve(p)))));
  const groups = new Map<Kind, File[]>();
  // Canonical parents sort before their descendants. The outermost selected
  // backup wins unless an actual client configuration root is nested inside.
  for (const { path: root, source } of roots.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)) {
    const info = await stat(root).catch(() => null);
    if (!info?.isDirectory() && !(info?.isFile() && accepts(root, source))) {
      if (input.length === 1) throw new WrappedError('input_unavailable');
      issues.push(source ?? 'exports');
      continue;
    }
    const fallback = info.isFile() ? dirname(root) : root;
    for await (const path of info.isFile() ? [root] : logs(root, source, issues)) {
      if (scanned.has(path)) continue;
      scanned.add(path);
      const kind = source ?? await kindOf(path).catch(() => null);
      if (!kind) { issues.push('exports'); continue; }
      const files = groups.get(kind) ?? [];
      files.push({ path, scope: account(path, kind, fallback) });
      groups.set(kind, files);
    }
  }
  return groups;
}

function empty(): Dataset { return { manifests: [], messages: [], usage: [], tools: [] }; }
function append(data: Dataset, batch: Dataset) {
  if (batch.failedSources) (data.failedSources ??= []).push(...batch.failedSources);
  for (const meta of batch.manifests) data.manifests.push(meta);
  for (const item of batch.messages) data.messages.push(item);
  for (const item of batch.usage) data.usage.push(item);
  for (const item of batch.tools) data.tools.push(item);
}

async function readClaude(files: File[]): Promise<Dataset> {
  const data = empty();
  let bad = 0, good = 0;
  for (const [scope, group] of Map.groupBy(files, file => file.scope)) {
    const meta = manifest(scope, await retention(scope));
    const collector = new ClaudeCollector(meta);
    for (const { path } of group) {
      meta.files++;
      const key = digest(basename(path, '.jsonl'));
      const agent = /(?:^|[\\/])(?:subagents[\\/]|agent-[^\\/]+\.jsonl$)/.test(path) ? key : undefined;
      let line = 0;
      try {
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
      } catch { bad++; meta.skipped_lines++; }
    }
    append(data, collector.finish());
  }
  if (bad && !good && !data.messages.length) throw new WrappedError('parse_failed');
  return data;
}

export async function scan(input: string[], selected: readonly Local[] = localSources, exclude: string[] = []): Promise<Dataset> {
  const data = empty();
  const issues: Kind[] = [];
  const groups = await discover(input, selected, issues, exclude);
  const readers = { 'claude-code': readClaude, codex: readCodex, api: readApi, cursor: readCursor,
    'gemini-cli': readGemini, antigravity: readExports, exports: readExports };
  for (const [kind, files] of groups) {
    try {
      append(data, await readers[kind](files));
    } catch { issues.push(kind); }
  }
  if (issues.length) {
    if (!data.manifests.length) throw new WrappedError('parse_failed');
    (data.failedSources ??= []).push(...issues);
  }
  return data;
}
