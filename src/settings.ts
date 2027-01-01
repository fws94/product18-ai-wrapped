import { lstat, readFile } from 'node:fs/promises';
import { AsyncLocalStorage } from 'node:async_hooks';
import { WrappedError, type Dataset, type SourceManifest } from './model.js';
import { timestamp } from './time.js';

type Dictionary = { polite: string[]; correction: string[] };
const words = new AsyncLocalStorage<Dictionary>();
export function extraSignal(key: keyof Dictionary, input: string) {
  return words.getStore()?.[key].some(word => input.includes(word)) ?? false;
}

async function readConfig(path: string) {
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.size > 256 * 1024) throw new Error();
    const value: unknown = JSON.parse(await readFile(path, 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value as Record<string, unknown>;
  } catch { throw new WrappedError('invalid_arguments'); }
}

// Scope private words to a single scan. Only the two boolean flags flow on
// to statistics, cards or model input. Dictionary entries are never regexes.
export async function withDictionary<T>(path: string | undefined, scan: () => Promise<T>) {
  if (!path) return scan();
  const config = await readConfig(path);
  if (!Object.keys(config).length || Object.keys(config).some(k => !['polite', 'correction'].includes(k))) {
    throw new WrappedError('invalid_arguments');
  }
  function list(input: unknown): string[] {
    if (input === undefined) return [];
    if (!Array.isArray(input) || input.length > 100) throw new WrappedError('invalid_arguments');
    return input.map(word => {
      if (typeof word !== 'string' || !word.trim() || word.length > 48) throw new WrappedError('invalid_arguments');
      return word.trim().normalize('NFKC').toLowerCase();
    });
  }
  return words.run({ polite: list(config.polite), correction: list(config.correction) }, scan);
}

// An explicitly supplied coverage manifest is separate from conversation
// payloads. A damaged, ambiguous or weak input cannot be upgraded by it.
export async function applyCoverage(data: Dataset, path: string) {
  const config = await readConfig(path);
  if (!Object.keys(config).length) throw new WrappedError('invalid_arguments');
  for (const [name, record] of Object.entries(config)) {
    const matches = data.manifests.filter(m => m.adapter_name === name);
    if (matches.length !== 1 || !record || typeof record !== 'object') throw new WrappedError('invalid_arguments');
    const meta = matches[0];
    const { coverage_completeness: state, coverage_intervals_json: input } = record as Partial<SourceManifest>;
    if ((state !== 'verified_complete' && state !== 'retention_truncated' && state !== 'known_gaps') ||
        !Array.isArray(input) || !input.length || input.length > 512) throw new WrappedError('invalid_arguments');
    const intervals = input.map((pair): [string, string] => {
      if (!Array.isArray(pair) || pair.length !== 2) throw new WrappedError('invalid_arguments');
      const start = timestamp(pair[0]), end = timestamp(pair[1]);
      if (!start || !end || start >= end) throw new WrappedError('invalid_arguments');
      return [start, end];
    });
    if (meta.coverage_completeness !== 'unknown' || meta.confidence || meta.skipped_lines ||
        meta.unassigned_timestamp_records || data.failedSources?.length) continue;
    meta.coverage_completeness = state;
    meta.coverage_intervals_json = intervals;
    meta.external_coverage = true;
  }
}
