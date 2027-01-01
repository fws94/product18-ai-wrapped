import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { basename } from 'node:path';
import { readTranscript } from './antigravity.js';
import { digest } from './claude.js';
import { archiveInputs, conversations, expandShards, plainInput, type ImportFile, type JsonInput } from './export-files.js';
import { ImportFacts, key, modelName, obj, str, textContent, utc, type Platform, type Row } from './import-facts.js';
import { WrappedError, type Dataset, type MessageRecord, type Role } from './model.js';
import { lines } from './streams.js';

type Collect = (source: Platform, scope: string, fileId: string) => ImportFacts;

function domestic(label: unknown): Platform {
  switch (str(label).toLowerCase()) {
    case 'deepseek': case '深度求索': return 'deepseek';
    case 'kimi': case 'kimi智能助手': return 'kimi';
    case 'doubao': case '豆包': return 'doubao';
    default: return 'generic';
  }
}
function author(row: Row): Role | undefined {
  const name = str(obj(row.author).role ?? row.role ?? row.sender).toLowerCase();
  if (['user', 'human', '用户', '我'].includes(name)) return 'user_human';
  if (['assistant', 'bot', 'ai', '助手', 'deepseek', 'kimi', '豆包'].includes(name)) return 'assistant_visible';
  if (['system', 'developer'].includes(name)) return 'system_context';
  if (name === 'tool') return 'tool_result';
  return undefined;
}
const messageTime = (m: Row) => utc(m.create_time ?? m.created_at ?? m.timestamp ?? m.inserted_at ?? m.createTime);

function accountScope(row: Row, fallback: string) {
  const id = key(row.account_uuid ?? row.user_id);
  return id ? digest('user', id) : fallback;
}

function visibleRole(row: Row, role: Role) {
  const meta = obj(row.metadata);
  if (meta.is_visually_hidden_from_conversation || meta.is_user_system_message ||
      row.recipient && row.recipient !== 'all' || row.is_system || row.channel === 'analysis') return 'system_context';
  return role;
}

function tree(row: Row, input: JsonInput, get: Collect) {
  const mapping = obj(row.mapping);
  const nodes = Object.entries(mapping).map(([k, node]) => [k, obj(node)] as const);
  if (!nodes.some(([, n]) => 'message' in n && ('parent' in n || 'children' in n))) return false;
  const deepseek = nodes.some(([, n]) => Array.isArray(obj(n.message).fragments));
  if (!deepseek && !key(row.current_node) && typeof row.create_time !== 'number') return false;
  const session = digest(key(row.conversation_id ?? row.id) || digest(row));
  let cursor = key(row.current_node);
  // Missing current_node is recoverable only with one unambiguous leaf.
  if (!cursor) {
    const parents = new Set(nodes.map(([, n]) => key(n.parent)));
    const leaves = nodes.filter(([k]) => !parents.has(k));
    if (leaves.length !== 1) return false;
    cursor = leaves[0][0];
  }
  const active = new Set<string>();
  while (cursor) {
    if (active.has(cursor) || !Object.hasOwn(mapping, cursor)) return false;
    active.add(cursor);
    cursor = key(obj(mapping[cursor]).parent);
  }
  const facts = get(deepseek ? 'deepseek' : 'chatgpt', accountScope(row, input.scope), input.id);
  const current: MessageRecord[] = [];
  let latest = '';
  for (const [nodeId, node] of nodes) {
    const m = obj(node.message);
    const time = messageTime(m);
    if (time && time > latest) latest = time;
    const add = (role: Role, text: string) => {
      const record = facts.add({
        session, id: key(m.id) || nodeId, parent: key(node.parent), role: visibleRole(m, role),
        time, text, active: false, archived: row.is_archived === true, retry: m.is_retry === true,
        model: modelName(obj(m.metadata).model_slug ?? m.model),
      });
      if (active.has(nodeId)) current.push(record);
    };
    if (deepseek && Array.isArray(m.fragments)) {
      for (const type of ['REQUEST', 'RESPONSE']) {
        const text = m.fragments.map(obj).filter(f => f.type === type).map(f => str(f.content)).join('\n');
        if (text) add(type === 'REQUEST' ? 'user_human' : 'assistant_visible', text);
      }
    } else {
      const role = author(m);
      if (role) add(role, textContent(m.content));
    }
  }
  const updated = utc(row.update_time ?? row.updated_at) ?? latest;
  const previous = facts.branches.get(session);
  if (!previous || updated > previous.updated || updated === previous.updated && current.length > previous.active.length) {
    for (const item of previous?.active ?? []) item.is_active_branch = false;
    for (const item of current) item.is_active_branch = true;
    facts.branches.set(session, {updated, active: current});
  }
  return true;
}

function linear(row: Row, input: JsonInput, get: Collect, index: number) {
  const claude = 'chat_messages' in row;
  const single = !claude && !Array.isArray(row.messages) && !!author(row);
  const messages = claude ? row.chat_messages : single ? [row] : row.messages;
  if (!Array.isArray(messages)) return false;
  if (claude && (!key(row.uuid) || !utc(row.created_at) || !messages.some(m => {
    const item = obj(m);
    return ['human', 'assistant'].includes(str(item.sender)) &&
      (typeof item.text === 'string' || Array.isArray(item.content));
  }))) return false;
  if (!claude && !messages.some(m => author(obj(m)))) return false;
  const platform = claude ? 'claude-web' : domestic(row.platform ?? row.provider);
  const facts = get(platform, accountScope(row, input.scope), input.id);
  const id = key(row.conversation_id ?? row.session_id ?? (single ? null : row.uuid ?? row.id));
  const session = digest(id || (single ? input.id : digest(row)));
  for (const [i, raw] of messages.entries()) {
    const m = obj(raw);
    const role = author(m);
    if (!role) continue;
    // A structured content block may be entirely tool output or reasoning.
    // In that case the legacy text field can repeat the hidden payload.
    const text = textContent(m.content) || (Array.isArray(m.content) && m.content.length ? '' : str(m.text));
    facts.add({
      session, id: key(m.uuid ?? m.message_id ?? m.id) || String(single ? index : i),
      parent: key(m.parent_message_uuid ?? m.parent_id), request: key(m.request_id),
      time: messageTime(m), role: visibleRole(m, role), text, model: modelName(m.model),
      active: m.is_active_branch !== false, retry: m.is_retry === true,
    });
  }
  return true;
}

const header = /^(?:#{1,6}\s*)?(?:\[?([0-9T:.+Z-]{10,35})\]?\s+)?\*{0,2}(用户|我|user|human|assistant|ai|助手|deepseek|kimi|豆包)\*{0,2}(?:\s*[:：]\*{0,2}\s*(.*)|\s*)$/i;

async function plainText(file: ImportFile, get: Collect, known: Set<string>) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file.path)) hash.update(chunk);
  const session = hash.digest('hex');
  if (known.has(session)) return true;
  let platform: Platform = 'generic', index = 0, skipped = 0, previous = '';
  let open: { time: string | null; role: Role; text: string } | undefined;
  const flush = () => {
    if (open?.text.trim()) {
      const facts = get(platform, file.scope, session);
      facts.meta.confidence = 'low';
      const id = digest(session, index++, open.time, previous, open.text);
      facts.add({...open, session, id, parent: previous});
      previous = id;
    }
    open = undefined;
  };
  let code = false;
  for await (const line of lines(file.path)) {
    if (line === null) { open = undefined; skipped++; continue; }
    if (line.startsWith('```')) code = !code;
    const match = !code && header.exec(line);
    if (match) {
      flush();
      open = {time: utc(match[1]), role: author({role: match[2]})!, text: match[3] || ''};
    } else if (open) {
      if (open.text.length + line.length > 16 * 1024 ** 2) { open = undefined; skipped++; }
      else open.text += '\n' + line;
    } else if (!index && line) {
      const label = line.replace(/^(?:#{1,6}\s*|平台\s*[:：]\s*)/, '');
      if (domestic(label) !== 'generic') platform = domestic(label);
    }
  }
  flush();
  if (!index) return false;
  known.add(session);
  get(platform, file.scope, session).meta.skipped_lines += skipped;
  return true;
}

export async function readExports(files: ImportFile[]): Promise<Dataset> {
  const data: Dataset = {manifests: [], messages: [], usage: [], tools: []};
  const accounts = new Map<string, ImportFacts>();
  const seen = new Set<string>();
  const get: Collect = (platform, scope, fileId) => {
    const account = digest(platform, scope);
    const facts = accounts.get(account) ?? new ImportFacts(platform, scope);
    facts.files.add(fileId);
    accounts.set(account, facts);
    return facts;
  };
  let failed = 0;
  const ingest = async (input: JsonInput) => {
    let index = 0;
    try {
      for await (const row of conversations(input)) {
        index++;
        if (!row || !('mapping' in row ? tree(row, input, get) : linear(row, input, get, index))) failed++;
      }
    } catch { failed++; }
  };
  for (const file of await expandShards(files)) {
    try {
      if (/\.zip$/i.test(file.path)) {
        for await (const input of archiveInputs(file)) {
          if (input) await ingest(input);
          else failed++;
        }
      } else if (basename(file.path) === 'transcript.jsonl') {
        const facts = get('antigravity', file.scope, digest(file.path));
        if (!await readTranscript(facts, file.path)) failed++;
      } else if (/\.(?:md|txt)$/i.test(file.path)) {
        if (!await plainText(file, get, seen)) failed++;
      } else if (!/^users?\.json$|^projects\.json$/i.test(basename(file.path))) {
        await ingest(await plainInput(file));
      }
    } catch { failed++; }
  }
  if (failed) {
    if (![...accounts.values()].some(facts => facts.messages.size)) throw new WrappedError('parse_failed');
    data.failedSources = [files.every(f => basename(f.path) === 'transcript.jsonl') ? 'antigravity' : 'exports'];
    for (const facts of accounts.values()) facts.meta.coverage_completeness = 'known_gaps';
  }
  for (const facts of accounts.values()) facts.appendTo(data);
  return data;
}
