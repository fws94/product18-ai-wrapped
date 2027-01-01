import { createReadStream } from 'node:fs';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { basename, dirname, join, posix } from 'node:path';
import type { Readable } from 'node:stream';
import { crc32 } from 'node:zlib';
import { openPromise, type Entry } from 'yauzl';
import { digest } from './claude.js';
import { key, obj, type Row } from './import-facts.js';

export interface ImportFile { path: string; scope: string }
export interface JsonInput { stream: Readable; scope: string; id: string; crc?: number }

const shard = /^conversations-\d{3}\.json$/i;
export async function expandShards(files: ImportFile[]) {
  const all = new Map(files.map(file => [file.path, file]));
  const dirs = new Set<string>();
  for (const {path, scope} of files) {
    const dir = dirname(path);
    if (!shard.test(basename(path)) || dirs.has(dir)) continue;
    dirs.add(dir);
    const entries = await readdir(dir, {withFileTypes: true}).catch(() => []);
    for (const entry of entries) {
      if (!entry.isFile() || !shard.test(entry.name)) continue;
      const sibling = join(dir, entry.name);
      if (!all.has(sibling)) all.set(sibling, {path: sibling, scope});
    }
  }
  return [...all.values()].sort((a, b) => a.path.localeCompare(b.path));
}

function userId(content: string) {
  const raw = JSON.parse(content);
  const user = obj(Array.isArray(raw) ? raw.length === 1 ? raw[0] : null : raw);
  return key(user.uuid ?? user.id ?? user.user_id);
}

export async function plainInput({path, scope}: ImportFile): Promise<JsonInput> {
  for (const name of ['users.json', 'user.json']) {
    try {
      const meta = join(dirname(path), name);
      const info = await lstat(meta);
      if (!info.isFile() || info.size > 1024 * 1024) continue;
      const id = userId(await readFile(meta, 'utf8'));
      if (id) { scope = digest('user', id); break; }
    } catch { /* Optional account metadata. */ }
  }
  return {stream: createReadStream(path), scope, id: digest(path)};
}

export async function* archiveInputs({path, scope}: ImportFile): AsyncGenerator<JsonInput | null> {
  const zip = await openPromise(path, {autoClose: false});
  try {
    // Keep a bounded list of matching members. Never materialize the archive
    // or extract any member to disk. Metadata may follow the conversation files.
    const entries: Entry[] = [];
    const accounts = new Map<string, string>();
    let bytes = 0, metadataBytes = 0;
    for await (const entry of zip.eachEntry()) {
      const name = posix.basename(entry.fileName);
      if (/^users?\.json$/i.test(name)) {
        metadataBytes += entry.uncompressedSize;
        if (metadataBytes > 4 * 1024 * 1024 || entry.uncompressedSize > 1024 * 1024) continue;
        try {
          const chunks: Buffer[] = [];
          for await (const chunk of await zip.openReadStreamPromise(entry)) chunks.push(chunk);
          const buf = Buffer.concat(chunks);
          if (crc32(buf) !== entry.crc32) continue;
          const id = userId(buf.toString('utf8'));
          if (id) accounts.set(posix.dirname(entry.fileName), digest('user', id));
        } catch { /* Optional account metadata. */ }
      } else if (shard.test(name) || /^(?:conversations|messages|chats)\.json$/i.test(name) ||
          (posix.basename(posix.dirname(entry.fileName)) === 'chat_sessions' && name.endsWith('.json'))) {
        bytes += entry.uncompressedSize;
        if (entries.length >= 4096 || bytes > 4 * 1024 ** 3) throw new Error('archive limit');
        entries.push(entry);
      }
    }
    if (!entries.length) throw new Error('no conversations');
    for (const entry of entries.sort((a, b) => a.fileName.localeCompare(b.fileName))) {
      const account = accounts.get(posix.dirname(entry.fileName)) ?? accounts.get('.') ?? scope;
      const stream = await zip.openReadStreamPromise(entry).catch(() => null);
      yield stream ? {stream, id: digest(path, entry.fileName), scope: account, crc: entry.crc32} : null;
    }
  } finally {
    zip.close();
  }
}

// Frame top-level array elements only, leaving actual JSON parsing to V8. This
// keeps a whole shard out of memory and handles quoted delimiters across chunks.
// null marks an oversized or unsupported element. Ignore exporters' null
// placeholders and empty objects, including before the first signature.
export async function* conversations({stream, crc}: JsonInput): AsyncGenerator<Row | null> {
  const decoder = new TextDecoder('utf8', {fatal: true});
  let array = false, started = false, done = false, comma = false;
  let quoted = false, escaped = false, depth = 0, checksum = 0;
  let element = '', oversized = false;
  function consume(part: string) {
    if (element.length + part.length > 16 * 1024 ** 2) {
      oversized = true;
      element = '';
    } else if (!oversized) element += part;
  }
  function parse() {
    if (oversized) return null;
    const value = JSON.parse(element);
    if (value == null) return;
    if (typeof value !== 'object' || Array.isArray(value)) return null;
    return Object.keys(value).length ? value as Row : undefined;
  }
  for await (const bytes of stream) {
    if (crc != null) checksum = crc32(bytes, checksum);
    const chunk = decoder.decode(bytes, {stream: true});
    let offset = 0;
    for (let i = 0; i < chunk.length; i++) {
      const c = chunk[i];
      if (quoted) {
        if (escaped) escaped = false;
        else if (c === '\\') escaped = true;
        else if (c === '"') quoted = false;
        continue;
      }
      if (!started || done) {
        if (/\s/.test(c)) { offset = i + 1; continue; }
        if (done || (c !== '[' && c !== '{')) throw new Error('invalid root');
        started = true;
        if (c === '[') { array = true; offset = i + 1; continue; }
      }
      if (c === '"') quoted = true;
      else if (c === '{' || c === '[') depth++;
      else if (array && depth === 0 && (c === ',' || c === ']')) {
        consume(chunk.slice(offset, i));
        if (c === ',' || comma || oversized || element.trim()) {
          const value = parse();
          if (value !== undefined) yield value;
        }
        element = '';
        oversized = false;
        done = c === ']';
        comma = !done;
        offset = i + 1;
      } else if (c === '}' || c === ']') depth--;
      if (depth < 0 || depth > 512) throw new Error('invalid nesting');
    }
    if (!done) consume(chunk.slice(offset));
  }
  decoder.decode();
  if (crc != null && checksum !== crc) throw new Error('corrupt archive member');
  if (!started || depth || quoted || (array && !done)) throw new Error('incomplete JSON');
  if (!array) {
    const value = parse();
    if (value !== undefined) yield value;
    else throw new Error('unrecognized object');
  }
}
