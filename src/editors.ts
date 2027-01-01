import { stat, readFile } from 'node:fs/promises';
import { basename, dirname, sep } from 'node:path';
import { digest } from './claude.js';
import { ImportFacts, key, modelName, obj, str, utc, type Row } from './import-facts.js';
import { normalizeUsage } from './meter.js';
import { WrappedError, type Category, type Dataset, type MessageRecord } from './model.js';
import { lines } from './streams.js';

type Input = { path: string; scope: string };
const empty = (): Dataset => ({ manifests: [], messages: [], tools: [], usage: [] });

function visible(value: unknown) {
  if (typeof value === 'string') return value.trim();
  const parts = Array.isArray(value) ? value : obj(value).parts;
  if (!Array.isArray(parts)) return '';
  return parts.map(part => typeof part === 'string' ? part :
    obj(part).thought === true || obj(part).functionResponse ? '' : str(obj(part).text)).join('\n').trim();
}

function category(name: string): Category {
  if (/^mcp[_-]/i.test(name)) return 'mcp_call';
  if (/search|fetch/i.test(name)) return 'web_search';
  if (/read|list|glob|grep/i.test(name)) return 'file_read';
  if (/write|replace|edit/i.test(name)) return 'file_edit';
  if (/shell|command|terminal/i.test(name)) return 'shell_exec';
  return /agent/i.test(name) ? 'subagent_spawn' : 'other';
}

function calls(batch: ImportFacts, message: MessageRecord, raw: unknown, child: boolean) {
  if (!Array.isArray(raw)) return;
  for (const [i, value] of raw.entries()) {
    const call = obj(value);
    if (!str(call.name)) continue;
    const uid = digest(batch.meta.source_id, message.session_id, key(call.id) || [message.message_id, i]);
    batch.tools.set(uid, { source: batch.source, account_scope: batch.meta.account_scope, tool_uid: uid,
      session_id: message.session_id, request_id: null, parent_message_id: message.message_id,
      subagent_id: child ? message.session_id : null, tool_category: category(str(call.name)),
      language_detected: null, status: call.status === 'error' ? 'error' : call.status === 'success' ? 'success' : 'called',
      timestamp_utc: utc(call.timestamp) ?? message.timestamp_utc });
  }
}

// Replay an append-only session. A row that backfills tokens may omit type,
// content and timestamp. Only the normalized record survives each line.
class Session {
  private readonly active = new Set<string>();
  private readonly records = new Map<string, MessageRecord>();
  private readonly session: string;
  private readonly child: boolean;
  readonly aggregated = new Set<string>();
  count = 0;
  constructor(private batch: ImportFacts, head: Row, path: string) {
    if (!str(head.sessionId) || !str(head.projectHash) || !utc(head.startTime)) throw new Error();
    this.session = digest(head.sessionId);
    this.child = head.kind === 'subagent' || (path.includes(sep + 'chats' + sep) && basename(dirname(path)) !== 'chats');
  }

  private remove(id: string) {
    if (this.active.delete(id)) this.records.get(id)!.is_active_branch = false;
  }

  private patch(patch: Row) {
    // Patches update existing visible messages. They cannot create another
    // turn, resurrect a removed message or modify historical usage.
    const apply = (update: Row) => {
      const id = key(update.id);
      if (this.active.has(id) && update.content != null) this.message({ id, content: update.content });
    };
    apply(patch);
    if (Array.isArray(patch.updates)) for (const update of patch.updates) apply(obj(update));
    if (Array.isArray(patch.removeIds)) for (const id of patch.removeIds) this.remove(key(id));
    // Listed messages move to the tail in the given order. A later rewind
    // truncates this logical sequence, not the order of the original rows.
    if (Array.isArray(patch.orderIds)) {
      for (const id of patch.orderIds.map(key)) if (this.active.delete(id)) this.active.add(id);
    }
  }

  replay(row: Row) {
    this.count++;
    if (typeof row.$rewindTo === 'string') {
      const target = row.$rewindTo;
      // Gemini clears the branch if the target is absent, including when
      // the local log has lost the row for the original rewind target.
      let remove = !this.active.has(target);
      for (const id of this.active) {
        if (id === target) remove = true;
        if (remove) this.remove(id);
      }
    } else if (row.$patch != null) this.patch(obj(row.$patch));
    else this.message(row);
  }

  private message(row: Row) {
    const facts = this.batch;
    const id = key(row.id);
    if (!id) return;
    const old = this.records.get(id);
    const time = utc(row.timestamp) ?? old?.timestamp_utc ?? null;
    const role = this.child ? 'subagent_internal' : row.type === 'user' ? 'user_human' :
      row.type === 'gemini' ? 'assistant_visible' : old?.actor_role ?? 'system_context';
    const model = modelName(row.model) ?? old?.model_canonical;
    let message = old;
    if (!old || row.content != null || (row.type && old.actor_role !== role)) {
      const text = visible(row.content);
      if (old) facts.messages.delete(old.record_uid);
      const restored = (row.type === 'user' || row.type === 'gemini') && row.content != null;
      message = facts.add({ id, session: this.session, time, role, model, text,
        active: !old || old.is_active_branch || restored, retry: row.isRetry === true || old?.is_retry });
      if (message.is_active_branch) this.active.add(id);
      this.records.set(id, message);
    }
    if (!message) return;
    message.timestamp_utc = time;
    message.model_canonical = model;
    calls(facts, message, row.toolCalls, this.child);
    const uid = digest(facts.meta.source_id, this.session, id);
    const prior = facts.usage.get(uid);
    if (prior) {
      prior.timestamp_utc = time;
      prior.timestamp_source = time ? 'event_native' : 'missing';
      prior.model_canonical = model ?? 'unknown';
    }
    if (row.tokens == null && row.usageMetadata == null) return;
    if (row.type === 'user' || role === 'user_human') return;
    const usage = normalizeUsage('gemini_generate_content', row.tokens ?? row.usageMetadata);
    if (!usage) { facts.meta.skipped_lines++; return; }
    const includes = row.includedSubagentSessionIds ?? obj(row.tokens).includedSubagentSessionIds;
    if (Array.isArray(includes)) for (const sub of includes) if (str(sub)) this.aggregated.add(digest(sub));
    facts.usage.set(uid, { ...usage, usage_uid: uid, source: facts.source, account_scope: facts.meta.account_scope,
      session_id: this.session, request_id: null, message_id: message.message_id, timestamp_utc: time,
      timestamp_source: time ? 'event_native' : 'missing', subagent_session_id: this.child ? this.session : null,
      provider: 'google', api_protocol: 'gemini_generate_content', model_canonical: model ?? 'unknown',
      metric_kind: 'incremental_delta', billing_semantics: 'inclusive', measurement_tier: 'exact_telemetry',
      estimation_method: null, dedup_status: prior ? 'merged' : 'unique' });
  }
}

async function geminiFile(file: Input) {
  const { path, scope } = file;
  const batch = new ImportFacts('gemini-cli', scope);
  let replay: Session | undefined;
  let session = '';
  const begin = (head: Row) => {
    replay = new Session(batch, head, path);
    session = digest(head.sessionId);
    return replay;
  };
  if (path.endsWith('.json')) {
    if ((await stat(path)).size > 32 * 1024 * 1024) throw new Error();
    const head = obj(JSON.parse(await readFile(path, 'utf8')));
    if (!Array.isArray(head.messages)) throw new Error();
    const reader = begin(head);
    for (const row of head.messages) reader.replay(obj(row));
  } else {
    for await (const raw of lines(path)) {
      if (raw === '') continue;
      let row: Row;
      try { row = obj(JSON.parse(raw ?? '')); }
      catch { batch.meta.skipped_lines++; continue; }
      if (!replay) begin(row);
      else replay.replay(row);
    }
  }
  if (!replay) throw new Error();
  return { batch, session, replay };
}

export async function readGemini(files: Input[]): Promise<Dataset> {
  const data = empty();
  for (const [scope, group] of Map.groupBy(files, item => item.scope)) {
    const sessions = new Map<string, Awaited<ReturnType<typeof geminiFile>>>();
    const facts = new ImportFacts('gemini-cli', scope);
    for (const file of group) {
      try {
        const current = await geminiFile(file);
        const prior = sessions.get(current.session);
        if (!prior || current.replay.count > prior.replay.count) sessions.set(current.session, current);
        facts.files.add(file.path);
      } catch { facts.meta.skipped_lines++; }
    }
    const included = new Set<string>();
    for (const { replay } of sessions.values()) for (const child of replay.aggregated) included.add(child);
    for (const { batch } of sessions.values()) {
      facts.meta.skipped_lines += batch.meta.skipped_lines;
      for (const [id, m] of batch.messages) facts.messages.set(id, m);
      for (const [id, t] of batch.tools) facts.tools.set(id, t);
      for (const [id, u] of batch.usage) {
        if (!u.subagent_session_id || !included.has(u.subagent_session_id)) facts.usage.set(id, u);
      }
    }
    if (facts.files.size) facts.appendTo(data);
    else (data.failedSources ??= []).push('gemini-cli');
  }
  if (!data.manifests.length) throw new WrappedError('parse_failed');
  return data;
}

function bubble(facts: ImportFacts, row: Row, sessionId: string, id: string) {
  const role = row.type === 1 || row.role === 'user' ? 'user_human' :
    row.type === 2 || row.role === 'assistant' ? 'assistant_visible' : null;
  const text = visible(row.text ?? row.content);
  if (!role || !sessionId || !id || !text || row.isContext || row.isToolResult) return;
  const message = facts.add({ id, session: digest(sessionId), text, role,
    parent: key(row.parentBubbleId), time: utc(row.createdAt ?? row.timestamp),
    model: modelName(row.model ?? obj(row.modelInfo).modelName), active: row.isActive !== false,
    retry: row.isRetry === true });
  calls(facts, message, row.toolCalls, false);
}

// Use SQLite's own WAL reader and one transaction per DB. Bound each blob in
// SQL, before materializing JS strings. Never return a half-read database.
async function cursorFile({ path, scope }: Input) {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path, { readOnly: true, allowExtension: false });
  const facts = new ImportFacts('cursor', scope);
  try {
    db.exec('PRAGMA busy_timeout=1500; PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN');
    const schema = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name='cursorDiskKV'").get();
    if (!schema) throw new Error();
    const query = db.prepare(`SELECT key, CASE WHEN octet_length(value) <= 4194304
      THEN value END AS payload FROM cursorDiskKV WHERE key GLOB 'bubbleId:*'
      OR key GLOB 'composerData:*' OR key GLOB 'agentKv:*'`);
    for (const { key: name, payload } of query.iterate()) {
      if (payload == null) { facts.meta.skipped_lines++; continue; }
      try {
        const row = obj(JSON.parse(payload instanceof Uint8Array ? Buffer.from(payload).toString() : str(payload)));
        const [kind, cid, bid] = str(name).split(':');
        const session = key(row.composerId) || cid;
        if (kind === 'composerData') {
          if (Array.isArray(row.conversation)) {
            for (const entry of row.conversation) bubble(facts, obj(entry), session, key(obj(entry).bubbleId));
          }
        } else bubble(facts, row, session, key(row.bubbleId ?? row.id) || bid);
      } catch { facts.meta.skipped_lines++; }
    }
    db.exec('COMMIT');
    return facts;
  } finally { db.close(); }
}

export async function readCursor(files: Input[]): Promise<Dataset> {
  const data = empty();
  for (const [scope, group] of Map.groupBy(files, f => f.scope)) {
    const facts = new ImportFacts('cursor', scope);
    for (const file of group) {
      try {
        const batch = await cursorFile(file);
        facts.files.add(file.path);
        facts.meta.skipped_lines += batch.meta.skipped_lines;
        for (const [id, m] of batch.messages) facts.messages.set(id, m);
        for (const [id, t] of batch.tools) facts.tools.set(id, t);
      } catch { (data.failedSources ??= []).push('cursor'); }
    }
    if (facts.files.size) facts.appendTo(data);
  }
  if (!data.manifests.length) throw new WrappedError('parse_failed');
  return data;
}
