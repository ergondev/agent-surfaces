// Pure transcript normalizer and fixture validator for the catalogue live-loader.
// Parses Claude Code JSONL, Antigravity/generic JSONL, and structured TranscriptFixture JSON.
// Zero DOM access, zero network access, strict size bounds, and secret/URL sanitization.
import { isSafeSurfaceUrl } from '../../src/core/index.js';
import {
  SURFACE_DOCUMENT_SCHEMA_V1,
  type Json,
  type Node as DocNode,
  type SurfaceDoc,
} from '../../src/runtime/index.js';
import type { DeliveryEvent } from './delivery.js';
import { resolveDocument } from './preview/live.js';

export const MAX_TRANSCRIPT_BYTES = 2 * 1024 * 1024;
export const MAX_JSONL_LINES = 2_000;
export const MAX_EVENTS = 500;
export const MAX_PARTS = 100;
export const MAX_TEXT_LENGTH = 50_000;
export const MAX_DOC_NODES = 2_000;

export type TranscriptFormat = 'claude-jsonl' | 'generic-jsonl' | 'fixture-json';

export interface TranscriptStats {
  readonly messages: number;
  readonly parts: number;
  readonly format: TranscriptFormat;
}

export interface TranscriptFixture {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly source: string;
  readonly format: TranscriptFormat;
  readonly events: readonly DeliveryEvent[];
  readonly parts: Readonly<Record<string, SurfaceDoc>>;
  readonly stats: TranscriptStats;
}

export interface FixtureIndexEntry {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly file: string;
  readonly pattern?: string;
}

export type TranscriptParseResult =
  | { readonly ok: true; readonly fixture: TranscriptFixture }
  | { readonly ok: false; readonly error: string };

const encoder = new TextEncoder();

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const asString = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;

const asNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

const clampText = (text: string, max = MAX_TEXT_LENGTH): string =>
  text.length > max ? `${text.slice(0, max)}\n… (truncated)` : text;

const SECRET_PATTERNS: readonly (readonly [RegExp, string])[] = [
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, 'Bearer [REDACTED]'],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, 'sk-[REDACTED]'],
  [/\bgh[pousr]_[A-Za-z0-9]{16,}/g, 'gh_[REDACTED]'],
  [/\bxox[baprs]-[A-Za-z0-9-]{16,}/g, 'xox-[REDACTED]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, 'AKIA[REDACTED]'],
  [/([?&](?:token|key|api_key|apikey|secret|sig|signature|auth)=)[^&\s"'<>]+/gi, '$1[REDACTED]'],
];

/** Redacts common accidental credential patterns from user-selected local transcripts. */
export function sanitizeTranscriptText(text: string): string {
  let clean = clampText(text);
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    clean = clean.replace(pattern, replacement);
  }
  return clean;
}

/** Allowlists only safe https URLs without embedded credentials. */
export function sanitizeTranscriptUrl(href: string): string | null {
  if (!href || !isSafeSurfaceUrl(href)) return null;
  try {
    const parsed = new URL(href);
    if (parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/** Validates a SurfaceDoc payload before accepting it into the catalogue. */
export function isValidSurfaceDoc(value: unknown): value is SurfaceDoc {
  if (!isRecord(value)) return false;
  if (value['schema'] !== SURFACE_DOCUMENT_SCHEMA_V1) return false;
  if (typeof value['id'] !== 'string' || value['id'].length === 0 || value['id'].length > 160) return false;
  if (typeof value['root'] !== 'string' || value['root'].length === 0) return false;
  const nodes = value['nodes'];
  if (!isRecord(nodes)) return false;
  const keys = Object.keys(nodes);
  if (keys.length === 0 || keys.length > MAX_DOC_NODES) return false;
  if (!Object.hasOwn(nodes, value['root'])) return false;
  for (const key of keys) {
    const node = nodes[key];
    if (!isRecord(node) || typeof node['type'] !== 'string') return false;
    if (!isRecord(node['props'])) return false;
  }
  try {
    const resolved = resolveDocument(value as unknown as SurfaceDoc, {});
    return resolved.tree !== null && resolved.diagnostics.length === 0;
  } catch {
    return false;
  }
}

function makeDoc(id: string, rootNode: DocNode, extraNodes: Record<string, DocNode> = {}): SurfaceDoc {
  return {
    schema: SURFACE_DOCUMENT_SCHEMA_V1,
    id,
    root: 'root',
    nodes: { root: rootNode, ...extraNodes },
  };
}

function makeToolCardDoc(id: string, calls: readonly { readonly name: string; readonly summary: string; readonly status: string }[]): SurfaceDoc {
  const nodes: Record<string, DocNode> = {};
  nodes['header'] = {
    type: 'stack',
    props: { direction: 'row', gap: 'small', align: 'center' },
    children: ['icon', 'title', 'badge'],
  };
  nodes['icon'] = { type: 'icon', props: { icon: 'terminal', tone: 'neutral' } };
  nodes['title'] = { type: 'text', props: { text: 'Tool trace', role: 'heading' } };
  nodes['badge'] = { type: 'badge', props: { value: `${calls.length} ${calls.length === 1 ? 'call' : 'calls'}`, tone: 'neutral' } };
  nodes['table'] = {
    type: 'table',
    props: {
      columns: [
        { id: 'tool', label: 'Tool' },
        { id: 'detail', label: 'Input / result' },
        { id: 'state', label: 'State' },
      ],
      rows: calls.slice(0, 40).map((call, idx) => ({
        id: `t-${idx}`,
        cells: {
          tool: call.name,
          detail: sanitizeTranscriptText(call.summary).slice(0, 240),
          state: call.status,
        },
      })),
    },
  };
  return makeDoc(
    id,
    {
      type: 'card',
      props: { tone: 'neutral' },
      children: ['stack'],
    },
    {
      stack: {
        type: 'stack',
        props: { direction: 'column', gap: 'small' },
        children: ['header', 'table'],
      },
      ...nodes,
    },
  );
}

function makeCostCardDoc(
  id: string,
  info: {
    readonly costUsd?: number;
    readonly apiMs?: number;
    readonly toolMs?: number;
    readonly inputTokens?: number;
    readonly cacheReadTokens?: number;
    readonly outputTokens?: number;
  },
): SurfaceDoc {
  const rows: { id: string; cells: Record<string, Json> }[] = [];
  if (info.costUsd !== undefined) rows.push({ id: 'cost', cells: { metric: 'Session cost', value: `$${info.costUsd.toFixed(4)}` } });
  if (info.apiMs !== undefined) rows.push({ id: 'api', cells: { metric: 'API duration', value: `${(info.apiMs / 1000).toFixed(1)} s` } });
  if (info.toolMs !== undefined) rows.push({ id: 'tool', cells: { metric: 'Tool duration', value: `${(info.toolMs / 1000).toFixed(1)} s` } });
  if (info.inputTokens !== undefined) rows.push({ id: 'in', cells: { metric: 'Input tokens', value: info.inputTokens.toLocaleString('en-GB') } });
  if (info.cacheReadTokens !== undefined) rows.push({ id: 'cache', cells: { metric: 'Cache read tokens', value: info.cacheReadTokens.toLocaleString('en-GB') } });
  if (info.outputTokens !== undefined) rows.push({ id: 'out', cells: { metric: 'Output tokens', value: info.outputTokens.toLocaleString('en-GB') } });
  const totalIn = (info.inputTokens ?? 0) + (info.cacheReadTokens ?? 0);
  const children = ['title', 'table'];
  const extra: Record<string, DocNode> = {
    stack: { type: 'stack', props: { direction: 'column', gap: 'small' }, children },
    title: { type: 'text', props: { text: 'Cost & usage breakdown', role: 'heading' } },
    table: {
      type: 'table',
      props: {
        columns: [
          { id: 'metric', label: 'Metric' },
          { id: 'value', label: 'Value', align: 'end' },
        ],
        rows: rows.length > 0 ? rows : [{ id: 'empty', cells: { metric: 'Usage', value: 'Recorded' } }],
      },
    },
  };
  if (totalIn > 0 && info.cacheReadTokens !== undefined) {
    children.push('cacheBar');
    extra['cacheBar'] = {
      type: 'progress',
      props: {
        done: info.cacheReadTokens,
        total: totalIn,
        unit: 'cache hit tokens',
      },
    };
  }
  return makeDoc(id, { type: 'card', props: { tone: 'info' }, children: ['stack'] }, extra);
}

const VALID_STATES = new Set(['sending', 'queued', 'steering_waiting', 'steering', 'committed', 'failed']);

function validateDeliveryEvent(raw: unknown, parts: Readonly<Record<string, SurfaceDoc>>): DeliveryEvent | null {
  if (!isRecord(raw) || typeof raw['type'] !== 'string') return null;
  const type = raw['type'];
  if (type === 'place') {
    const id = asString(raw['id']);
    const text = asString(raw['text']);
    const state = asString(raw['state']);
    if (!id || text === undefined || !state || !VALID_STATES.has(state)) return null;
    const way = raw['way'] === 'steer' || raw['way'] === 'queue' ? raw['way'] : undefined;
    const error = asString(raw['error']);
    return {
      type: 'place',
      id: id.slice(0, 80),
      text: sanitizeTranscriptText(text),
      state: state as DeliveryEvent & { type: 'place' } extends { state: infer S } ? S : never,
      ...(way ? { way } : {}),
      ...(error ? { error: sanitizeTranscriptText(error) } : {}),
    };
  }
  if (type === 'say') {
    const text = asString(raw['text']);
    if (text === undefined) return null;
    const rawText = asString(raw['raw']);
    return {
      type: 'say',
      text: sanitizeTranscriptText(text),
      ...(rawText !== undefined ? { raw: sanitizeTranscriptText(rawText) } : {}),
    };
  }
  if (type === 'stream') {
    const text = asString(raw['text']);
    if (text === undefined) return null;
    return { type: 'stream', text: sanitizeTranscriptText(text) };
  }
  if (type === 'part') {
    const part = asString(raw['part']);
    if (!part || part.length > 120) return null;
    // Allow dynamic fixture parts or known built-in PartName values.
    const builtin = ['tools', 'choice', 'results', 'draft', 'picture', 'triage'];
    if (!Object.hasOwn(parts, part) && !builtin.includes(part)) return null;
    const rawText = asString(raw['raw']);
    return {
      type: 'part',
      part,
      ...(rawText !== undefined ? { raw: sanitizeTranscriptText(rawText) } : {}),
    };
  }
  if (type === 'accept' || type === 'retry' || type === 'steer' || type === 'discard' || type === 'promote') {
    const id = asString(raw['id']);
    if (!id) return null;
    return { type, id: id.slice(0, 80) } as DeliveryEvent;
  }
  if (type === 'send') {
    const id = asString(raw['id']);
    const text = asString(raw['text']);
    const way = raw['way'] === 'steer' || raw['way'] === 'queue' ? raw['way'] : undefined;
    if (!id || text === undefined || !way) return null;
    return { type: 'send', id: id.slice(0, 80), text: sanitizeTranscriptText(text), way };
  }
  if (type === 'refuse') {
    const id = asString(raw['id']);
    const error = asString(raw['error']);
    if (!id || error === undefined) return null;
    return { type: 'refuse', id: id.slice(0, 80), error: sanitizeTranscriptText(error) };
  }
  if (type === 'begin' || type === 'take' || type === 'step' || type === 'finish' || type === 'clear') {
    return { type };
  }
  return null;
}

function parseFixtureObject(data: Record<string, unknown>, fallbackId: string, fallbackTitle: string): TranscriptParseResult {
  const rawEvents = data['events'];
  if (!Array.isArray(rawEvents)) {
    return { ok: false, error: 'Fixture JSON must contain an "events" array.' };
  }
  if (rawEvents.length > MAX_EVENTS) {
    return { ok: false, error: `Fixture exceeds the ${MAX_EVENTS} event limit.` };
  }
  const parts: Record<string, SurfaceDoc> = {};
  const rawParts = data['parts'];
  if (rawParts !== undefined) {
    if (!isRecord(rawParts)) {
      return { ok: false, error: 'Fixture "parts" must be an object mapping part IDs to SurfaceDoc payloads.' };
    }
    const keys = Object.keys(rawParts);
    if (keys.length > MAX_PARTS) {
      return { ok: false, error: `Fixture exceeds the ${MAX_PARTS} part limit.` };
    }
    for (const key of keys) {
      const candidate = rawParts[key];
      if (!isValidSurfaceDoc(candidate)) {
        return { ok: false, error: `Part "${key}" is not a valid SurfaceDoc (schema ${SURFACE_DOCUMENT_SCHEMA_V1}).` };
      }
      parts[key] = candidate;
    }
  }
  const events: DeliveryEvent[] = [];
  let messages = 0;
  for (let i = 0; i < rawEvents.length; i++) {
    const event = validateDeliveryEvent(rawEvents[i], parts);
    if (!event) {
      return { ok: false, error: `Event at index ${i} is malformed or references an unknown part.` };
    }
    if (event.type === 'place' || event.type === 'say' || event.type === 'stream') messages++;
    events.push(event);
  }
  if (events.length === 0) {
    return { ok: false, error: 'Fixture contains no displayable events.' };
  }
  const id = (asString(data['id']) ?? fallbackId).slice(0, 80);
  const title = sanitizeTranscriptText(asString(data['title']) ?? fallbackTitle).slice(0, 140);
  const summary = sanitizeTranscriptText(asString(data['summary']) ?? 'Loaded structured transcript fixture.').slice(0, 320);
  const source = sanitizeTranscriptText(asString(data['source']) ?? 'fixture').slice(0, 80);
  return {
    ok: true,
    fixture: {
      id,
      title,
      summary,
      source,
      format: 'fixture-json',
      events,
      parts,
      stats: { messages, parts: Object.keys(parts).length, format: 'fixture-json' },
    },
  };
}

function summarizeInput(input: unknown): string {
  if (typeof input === 'string') return input;
  if (!isRecord(input)) return '';
  for (const key of ['command', 'CommandLine', 'path', 'Path', 'file_path', 'query', 'url', 'pattern']) {
    const v = asString(input[key]);
    if (v) return v;
  }
  const json = JSON.stringify(input);
  return json.length > 160 ? `${json.slice(0, 157)}...` : json;
}

function extractTextFromContent(content: unknown): { text: string; tools: { name: string; summary: string; status: string }[] } {
  if (typeof content === 'string') return { text: content, tools: [] };
  if (!Array.isArray(content)) return { text: '', tools: [] };
  const textParts: string[] = [];
  const tools: { name: string; summary: string; status: string }[] = [];
  for (const block of content) {
    if (!isRecord(block)) continue;
    if (block['type'] === 'text' && typeof block['text'] === 'string') {
      textParts.push(block['text']);
    } else if (block['type'] === 'tool_use') {
      tools.push({
        name: asString(block['name']) ?? 'tool',
        summary: summarizeInput(block['input']),
        status: 'called',
      });
    } else if (block['type'] === 'tool_result') {
      const isError = block['is_error'] === true;
      const body = typeof block['content'] === 'string'
        ? block['content']
        : Array.isArray(block['content'])
          ? block['content'].map((c) => (isRecord(c) && typeof c['text'] === 'string' ? c['text'] : '')).join(' ')
          : '';
      if (body.trim()) {
        tools.push({ name: 'result', summary: body.trim(), status: isError ? 'error' : 'ok' });
      }
    }
  }
  return { text: textParts.join('\n\n').trim(), tools };
}

function isClaudeRecord(record: Record<string, unknown>): boolean {
  const type = record['type'];
  return (
    type === 'user' ||
    type === 'assistant' ||
    type === 'cost-state' ||
    type === 'queue-operation' ||
    type === 'attachment' ||
    type === 'api-request-start' ||
    type === 'api-request-end' ||
    type === 'last-prompt' ||
    type === 'summary'
  );
}

/** Parses a JSONL transcript or structured fixture JSON into a normalised TranscriptFixture. */
export function parseTranscript(raw: string, meta?: { readonly id?: string; readonly title?: string }): TranscriptParseResult {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return { ok: false, error: 'Transcript input is empty.' };
  }
  const bytes = encoder.encode(raw).byteLength;
  if (bytes > MAX_TRANSCRIPT_BYTES) {
    return { ok: false, error: `Transcript exceeds the ${Math.round(MAX_TRANSCRIPT_BYTES / (1024 * 1024))} MB limit (${Math.ceil(bytes / 1024)} KB).` };
  }
  const fallbackId = meta?.id ?? 'loaded-transcript';
  const fallbackTitle = meta?.title ?? 'Loaded transcript';
  const trimmed = raw.trim();

  // Attempt structured fixture JSON first when the input is a single JSON object.
  if (trimmed.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isRecord(parsed) && Array.isArray(parsed['events'])) {
        return parseFixtureObject(parsed, fallbackId, fallbackTitle);
      }
    } catch {
      // Fall through to line-by-line JSONL parsing.
    }
  }

  const lines = trimmed.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length === 0) {
    return { ok: false, error: 'Transcript contains no records.' };
  }
  if (lines.length > MAX_JSONL_LINES) {
    return { ok: false, error: `Transcript has ${lines.length} lines (limit ${MAX_JSONL_LINES}).` };
  }

  const records: Record<string, unknown>[] = [];
  for (let i = 0; i < lines.length; i++) {
    try {
      const parsed: unknown = JSON.parse(lines[i] ?? '');
      if (!isRecord(parsed)) {
        return { ok: false, error: `Line ${i + 1} must be a JSON object.` };
      }
      records.push(parsed);
    } catch {
      return { ok: false, error: `Line ${i + 1} is not valid JSON.` };
    }
  }

  const format: TranscriptFormat = records.some(isClaudeRecord) ? 'claude-jsonl' : 'generic-jsonl';
  const events: DeliveryEvent[] = [];
  const parts: Record<string, SurfaceDoc> = {};
  let msgCount = 0;
  let partSeq = 0;
  let pendingAcp: { name: string; summary: string; status: string }[] = [];

  const pushPart = (doc: SurfaceDoc, rawText: string): void => {
    if (Object.keys(parts).length >= MAX_PARTS || events.length >= MAX_EVENTS) return;
    parts[doc.id] = doc;
    events.push({ type: 'part', part: doc.id, raw: sanitizeTranscriptText(rawText) });
  };

  const flushAcp = (): void => {
    if (pendingAcp.length === 0) return;
    const batch = pendingAcp;
    pendingAcp = [];
    const rawBatch = batch.map((item) => `[${item.status}] ${item.name}: ${item.summary}`).join('\n');
    pushPart(makeToolCardDoc(`acp-${++partSeq}`, batch), rawBatch);
  };

  for (const record of records) {
    if (events.length >= MAX_EVENTS) break;
    const type = asString(record['type']);
    const role = asString(record['role']);

    if (format === 'claude-jsonl') {
      if (type === 'user' || type === 'assistant') {
        const msg = isRecord(record['message']) ? record['message'] : record;
        const { text, tools } = extractTextFromContent(msg['content']);
        if (type === 'user' && text) {
          const id = `u-${++msgCount}`;
          events.push({ type: 'place', id, text: sanitizeTranscriptText(text), state: 'committed' });
        } else if (type === 'assistant') {
          if (text) {
            const clean = sanitizeTranscriptText(text);
            events.push({ type: 'say', text: clean, raw: clean });
            msgCount++;
          }
          if (tools.length > 0) {
            const rawTools = tools.map((t) => `${t.name}(${t.summary}) [${t.status}]`).join('\n');
            pushPart(makeToolCardDoc(`tools-${++partSeq}`, tools), rawTools);
          }
        }
      } else if (type === 'cost-state') {
        const costUsd = asNumber(record['totalCostUSD']);
        const apiMs = asNumber(record['totalAPIDuration']);
        const toolMs = asNumber(record['totalToolDuration']);
        const usage = isRecord(record['modelUsage']) ? record['modelUsage'] : undefined;
        let inputTokens: number | undefined;
        let cacheReadTokens: number | undefined;
        let outputTokens: number | undefined;
        if (usage) {
          for (const val of Object.values(usage)) {
            if (!isRecord(val)) continue;
            inputTokens = (inputTokens ?? 0) + (asNumber(val['inputTokens']) ?? asNumber(val['input_tokens']) ?? 0);
            cacheReadTokens = (cacheReadTokens ?? 0) + (asNumber(val['cacheReadInputTokens']) ?? asNumber(val['cache_read_input_tokens']) ?? 0);
            outputTokens = (outputTokens ?? 0) + (asNumber(val['outputTokens']) ?? asNumber(val['output_tokens']) ?? 0);
          }
        }
        const rawCost = `Cost: $${(costUsd ?? 0).toFixed(4)} | API: ${Math.round(apiMs ?? 0)}ms | Tool: ${Math.round(toolMs ?? 0)}ms`;
        pushPart(
          makeCostCardDoc(`cost-${++partSeq}`, {
            ...(costUsd !== undefined ? { costUsd } : {}),
            ...(apiMs !== undefined ? { apiMs } : {}),
            ...(toolMs !== undefined ? { toolMs } : {}),
            ...(inputTokens !== undefined ? { inputTokens } : {}),
            ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
            ...(outputTokens !== undefined ? { outputTokens } : {}),
          }),
          rawCost,
        );
      }
      continue;
    }

    // Generic / Antigravity JSONL
    if (role === 'user' || role === 'assistant') {
      flushAcp();
      const rawContent = record['text'] ?? record['content'];
      const { text, tools } = extractTextFromContent(rawContent);
      const explicitTools = Array.isArray(record['tool_calls'])
        ? record['tool_calls']
            .filter(isRecord)
            .map((tc) => ({
              name: asString(tc['name']) ?? 'tool',
              summary: summarizeInput(tc['input'] ?? tc['args'] ?? tc['arguments']),
              status: asString(tc['status']) ?? 'called',
            }))
        : [];
      const allTools = [...tools, ...explicitTools];
      if (role === 'user' && text) {
        events.push({ type: 'place', id: `u-${++msgCount}`, text: sanitizeTranscriptText(text), state: 'committed' });
      } else if (role === 'assistant') {
        if (text) {
          const clean = sanitizeTranscriptText(text);
          events.push({ type: 'say', text: clean, raw: clean });
          msgCount++;
        }
        if (allTools.length > 0) {
          const rawTools = allTools.map((t) => `${t.name}(${t.summary}) [${t.status}]`).join('\n');
          pushPart(makeToolCardDoc(`tools-${++partSeq}`, allTools), rawTools);
        }
      }
    } else if (typeof record['kind'] === 'string') {
      // Antigravity ACP event log line
      const kind = record['kind'];
      const ms = asNumber(record['ms']);
      const seq = asNumber(record['seq']);
      const summary = [seq !== undefined ? `seq ${seq}` : '', ms !== undefined ? `${ms} ms` : '', asString(record['t']) ?? ''].filter(Boolean).join(' · ') || kind;
      pendingAcp.push({ name: kind, summary, status: 'event' });
    }
  }
  flushAcp();

  if (events.length === 0) {
    return { ok: false, error: 'No recognised user, assistant, cost, or ACP event records found in transcript.' };
  }

  return {
    ok: true,
    fixture: {
      id: fallbackId,
      title: fallbackTitle,
      summary: `Parsed ${msgCount} messages and ${Object.keys(parts).length} rich surface(s) from ${format}.`,
      source: format,
      format,
      events,
      parts,
      stats: { messages: msgCount, parts: Object.keys(parts).length, format },
    },
  };
}

/** Validates the bundled fixtures/index.json manifest. */
export function validateFixtureIndex(raw: unknown): readonly FixtureIndexEntry[] {
  if (!isRecord(raw) || !Array.isArray(raw['fixtures'])) return [];
  const out: FixtureIndexEntry[] = [];
  for (const item of raw['fixtures']) {
    if (!isRecord(item)) continue;
    const id = asString(item['id']);
    const title = asString(item['title']);
    const summary = asString(item['summary']);
    const file = asString(item['file']);
    if (!id || !title || !summary || !file) continue;
    // Allow only simple relative JSON filenames under fixtures/.
    if (!/^[a-z0-9._-]+\.json$/i.test(file)) continue;
    const pattern = asString(item['pattern']);
    out.push({ id, title, summary, file, ...(pattern ? { pattern } : {}) });
  }
  return out;
}
