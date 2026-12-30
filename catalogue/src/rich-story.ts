// What the page of the rich transcript shows. The live parts are a pure function of the time, so a test and a person who
// holds the time see the same picture.
import type {
  BatchTriageSummary,
  CitationStrip,
  DelegationRun,
  DiffReview,
  ReleasePipeline,
  RunPlan,
  StructuredError,
  ThinkingStatus,
  ToolCall,
  ToolCallTrace,
  UsageMeter,
} from '../../src/web/index.js';

interface Step extends Omit<ToolCall, 'state' | 'durationMs'> {
  readonly takes: number;
}

const STEPS: readonly Step[] = [
  { id: 'read-queue', label: 'Read', activeLabel: 'Reading', target: 'src/upload/queue.ts', takes: 700, args: { path: 'src/upload/queue.ts', limit: 200 }, output: 'export async function sendPart(part: Part) {\n  const answer = await fetch(part.url, { method: "PUT", body: part.data });\n  return answer.ok;\n}' },
  { id: 'read-retry', label: 'Read', activeLabel: 'Reading', target: 'src/upload/retry.ts', takes: 500, args: { path: 'src/upload/retry.ts' }, output: 'export const RETRY_LIMIT = 3;' },
  { id: 'search', label: 'Searched', activeLabel: 'Searching', target: 'sendPart', takes: 1300, args: { query: 'sendPart', include: 'src/**/*.ts' }, output: 'src/upload/queue.ts:1\nsrc/upload/client.ts:18\ntest/upload.test.ts:42' },
  { id: 'edit', label: 'Edited', activeLabel: 'Editing', target: 'src/upload/queue.ts', takes: 1700, args: { path: 'src/upload/queue.ts', edits: 2 }, output: 'Applied 2 edits.' },
  { id: 'types', label: 'Checked types', activeLabel: 'Checking types', target: 'pnpm typecheck', takes: 2200, args: { command: 'pnpm typecheck' }, output: '\u001b[32mNo errors\u001b[0m in 214 files' },
  { id: 'tests', label: 'Ran tests', activeLabel: 'Running tests', target: 'pnpm test upload', takes: 2600, args: { command: 'pnpm test upload', timeout: 60_000 }, output: '\u001b[32m\u2713\u001b[0m test/upload.test.ts (12)\n\u001b[1m12 passed\u001b[0m in 1.9s' },
];

const PHASES: readonly (readonly [from: number, phase: string])[] = [
  [0, 'Reading files'],
  [2400, 'Checking types'],
  [4400, 'Planning the repair'],
];
const THOUGHTS: readonly (readonly [from: number, text: string])[] = [
  [900, 'The upload sends a file in parts, and a slow network loses some of them.'],
  [2900, 'A lost part starts the whole file again, because the queue keeps no place.'],
  [4900, 'The smallest repair keeps the number of the last good part and goes on from there.'],
];
const THINKS = 6200;

/** After this time nothing changes. */
export const STORY_END = Math.max(THINKS, STEPS.reduce((sum, { takes }) => sum + takes, 0));

const last = (list: readonly (readonly [number, string])[], at: number): string => list.filter(([from]) => from <= at).at(-1)?.[1] ?? '';

export function thinkingAt(time: number): ThinkingStatus {
  return {
    id: 'thinking',
    state: time < THINKS ? 'thinking' : 'done',
    phase: last(PHASES, time),
    elapsedMs: Math.min(time, THINKS),
    thoughts: THOUGHTS.filter(([from]) => from <= time).map(([, text]) => text),
  };
}

export function traceAt(time: number): ToolCallTrace {
  const calls: ToolCall[] = [];
  let start = 0;
  for (const { takes, output, ...call } of STEPS) {
    if (time < start) break;
    const isOver = time >= start + takes;
    calls.push({ ...call, state: isOver ? 'succeeded' : 'running', durationMs: Math.min(time - start, takes), ...(isOver && output !== undefined ? { output } : {}) });
    start += takes;
  }
  return { id: 'live', calls, live: time < start };
}

/** A call that needs an answer. The answer stands in the pill, and never here. */
export const WAITING_TRACE: ToolCallTrace = {
  id: 'waiting',
  calls: [
    { id: 'list', label: 'Listed', target: 'storage/uploads/old', state: 'succeeded', durationMs: 400, output: '14 parts, 82 MB' },
    { id: 'remove', label: 'Remove old parts', target: 'rm storage/uploads/old/*.part', state: 'awaiting_approval', args: { command: 'rm storage/uploads/old/*.part' } },
  ],
};

export const MIXED_TRACE: ToolCallTrace = {
  id: 'mixed',
  calls: [
    { id: 'build', label: 'Built', target: 'pnpm build', state: 'succeeded', durationMs: 8400, output: 'Built in 8.4s' },
    { id: 'lint', label: 'Checked links', target: 'pnpm links', state: 'failed', durationMs: 65_200, args: { command: 'pnpm links' }, output: '\u001b[31m404\u001b[0m /help/uploads-old' },
    { id: 'deploy', label: 'Preview', target: 'pnpm preview', state: 'cancelled' },
  ],
};

export const REVIEW: DiffReview = {
  id: 'queue',
  path: 'src/upload/queue.ts',
  diff: `diff --git a/src/upload/queue.ts b/src/upload/queue.ts
--- a/src/upload/queue.ts
+++ b/src/upload/queue.ts
@@ -8,8 +8,11 @@ export async function sendFile(file: UploadFile)
   const parts = split(file);
-  for (const part of parts) {
-    const answer = await fetch(part.url, { method: 'PUT', body: part.data });
-    if (!answer.ok) return restart(file);
+  const first = await store.lastGoodPart(file.id);
+  for (const part of parts.slice(first)) {
+    const answer = await fetch(part.url, { method: 'PUT', body: part.data, signal: part.timeout });
+    if (!answer.ok) return resume(file, part.number);
+    await store.keep(file.id, part.number);
+    report(file.id, part.number / parts.length);
   }
   return finish(file);
 }
@@ -41,5 +44,5 @@ function wait(attempt: number)
   // A short wait first, and a longer one each time.
-  const delay = 200 * attempt;
+  const delay = 200 * 2 ** attempt;
   return new Promise((done) => setTimeout(done, delay));
 }
`,
  findings: [
    { id: 'zero', severity: 'critical', title: 'A new file has no last good part, so its first part is skipped', detail: 'store.lastGoodPart gives undefined for a new file. Use 0 when there is no value, or the slice starts at the wrong place.', line: 9 },
    { id: 'limit', severity: 'warning', title: 'The wait has no upper limit', detail: 'After ten attempts one wait takes more than three minutes. A limit of 30 seconds keeps the page honest.', line: 45 },
    { id: 'name', severity: 'note', title: 'report can run less often for a file with many parts' },
  ],
};

export const FAILURE: StructuredError = {
  id: 'tests-failed',
  title: 'The upload test stopped: the test storage does not answer',
  detail: 'Port 9400 refused the connection three times.',
  exitCode: 1,
  command: 'pnpm test upload --project integration',
  stack: `\u001b[31mError: connect ECONNREFUSED 127.0.0.1:9400\u001b[39m
    at connectStorage \u001b[36m(test/helpers/storage.ts:27:11)\u001b[39m
    at beforeAll \u001b[36m(test/upload.test.ts:14:3)\u001b[39m
\u001b[90m    at runHook (node_modules/runner/dist/hooks.js:211:9)
    at runSuite (node_modules/runner/dist/suite.js:88:5)\u001b[39m

\u001b[33mThe storage container is not running.\u001b[39m Start it with pnpm storage.`,
};

export const DELEGATION: DelegationRun = {
  id: 'delegation-upload',
  title: 'Parallel upload repair',
  plan: 'Four specialist agents inspect the queue, write regression tests, verify security bounds, and await rollout sign-off.',
  totalMs: 6000,
  playheadMs: 3600,
  agents: [
    {
      id: 'queue',
      name: 'Queue worker',
      role: 'Core logic',
      state: 'succeeded',
      slot: 1,
      summary: 'Tracks last good part offset.',
      durationMs: 3400,
      spans: [
        { id: 'q-t', kind: 'think', startMs: 0, durationMs: 700, label: 'Read retry queue' },
        { id: 'q-w', kind: 'work', startMs: 700, durationMs: 2700, label: 'Patch sendFile()' },
      ],
    },
    {
      id: 'tests',
      name: 'Test runner',
      role: 'Integration',
      state: 'running',
      slot: 2,
      summary: 'Running interrupted upload suite.',
      durationMs: 4200,
      spans: [
        { id: 't-wait', kind: 'wait', startMs: 1200, durationMs: 1100, label: 'Wait for patch' },
        { id: 't-w', kind: 'work', startMs: 2300, durationMs: 2600, label: 'Run integration tests' },
      ],
    },
    {
      id: 'sec',
      name: 'Security check',
      role: 'Audit',
      state: 'succeeded',
      slot: 3,
      summary: 'Validated signed part expiry.',
      durationMs: 2900,
      spans: [
        { id: 's-t', kind: 'think', startMs: 200, durationMs: 600, label: 'Inspect URL policy' },
        { id: 's-w', kind: 'work', startMs: 800, durationMs: 2100, label: 'Check bounds' },
      ],
    },
    {
      id: 'deploy',
      name: 'Rollout gate',
      role: 'Release',
      state: 'waiting',
      slot: 4,
      summary: 'Ready for preview deploy sign-off.',
      spans: [
        { id: 'd-wait', kind: 'wait', startMs: 2900, durationMs: 2400, label: 'Awaiting approval' },
      ],
    },
  ],
  handoffs: [
    { id: 'h1', fromAgentId: 'queue', toAgentId: 'tests', atMs: 2300, label: 'Queue patch ready' },
    { id: 'h2', fromAgentId: 'sec', toAgentId: 'deploy', atMs: 2900, label: 'Security audit passed' },
  ],
};

export const RUN_PLAN: RunPlan = {
  id: 'plan-rollout',
  title: 'Rollout plan',
  steps: [
    { id: 's1', label: 'Inspect queue', detail: 'Read upload and retry modules.', state: 'done', durationMs: 1400 },
    { id: 's2', label: 'Patch client', detail: 'Persist last good part number.', state: 'done', durationMs: 2800 },
    { id: 's3', label: 'Verify tests', detail: 'Running integration suite.', state: 'active', durationMs: 3600 },
    { id: 's4', label: 'Promote release', detail: 'Requires owner sign-off in pill.', state: 'needs_approval', isGate: true },
  ],
};

export const USAGE: UsageMeter = {
  id: 'usage-main',
  label: 'Context window',
  limitTokens: 128_000,
  compactAtTokens: 96_000,
  cachedTokens: 24_000,
  totalCostUsd: 0.18,
  segments: [
    { id: 'sys', label: 'System prompt', tokens: 12_400, slot: 1, costUsd: 0.02 },
    { id: 'tools', label: 'Tool schemas', tokens: 18_200, slot: 2, costUsd: 0.04 },
    { id: 'files', label: 'Attached files', tokens: 29_500, slot: 3, costUsd: 0.07 },
    { id: 'mem', label: 'Memory', tokens: 8_100, slot: 4, costUsd: 0.02 },
    { id: 'msgs', label: 'Messages', tokens: 14_600, slot: 5, costUsd: 0.03 },
  ],
};

export const CITATIONS: CitationStrip = {
  id: 'cite-upload',
  maxVisible: 3,
  sources: [
    {
      id: 'src-queue',
      index: 1,
      title: 'src/upload/queue.ts',
      domain: 'repo',
      url: 'https://github.com/ergondev/agent-surfaces',
      quote: 'A lost part starts the whole file again when the queue keeps no place between retries.',
      matchedSpan: 'keeps no place between retries',
    },
    {
      id: 'src-retry',
      index: 2,
      title: 'Exponential backoff spec',
      domain: 'docs.example.com',
      url: 'https://example.com/backoff',
      quote: 'Cap retry delay at 30 seconds so long outages do not stall the client indefinitely.',
      matchedSpan: 'Cap retry delay at 30 seconds',
    },
    {
      id: 'src-rfc',
      index: 3,
      title: 'Resumable uploads draft',
      domain: 'ietf.org',
      url: 'https://datatracker.ietf.org/',
      quote: 'Clients should persist the last acknowledged byte offset before sending the next chunk.',
      matchedSpan: 'persist the last acknowledged byte offset',
    },
    {
      id: 'src-audit',
      index: 4,
      title: 'Security review checklist',
      domain: 'repo',
      quote: 'Signed upload URLs must expire within one hour for single-part transfers.',
      matchedSpan: 'expire within one hour',
    },
  ],
  extractions: [
    { id: 'e1', field: 'Max retry delay', value: '30 seconds', sourceId: 'src-retry', confidence: 0.96 },
    { id: 'e2', field: 'Signed URL TTL', value: '1 hour', sourceId: 'src-audit', confidence: 0.91 },
    { id: 'e3', field: 'Checkpoint key', value: 'lastGoodPart', sourceId: 'src-queue', confidence: 0.88 },
  ],
};

export const RELEASE_PIPELINE: ReleasePipeline = {
  id: 'pipeline-upload',
  title: 'Release pipeline',
  sha: '940c2ae',
  gates: [
    { id: 'g-tokens', name: 'Design tokens check', state: 'passed', durationMs: 6_200, sha: '940c2ae' },
    { id: 'g-types', name: 'Typecheck', state: 'passed', durationMs: 11_400, sha: '940c2ae' },
    { id: 'g-build', name: 'Package build', state: 'passed', durationMs: 18_300, sha: '940c2ae' },
    { id: 'g-unit', name: 'Unit & DOM tests', state: 'running', startedAt: Date.now() - 8_400, sha: '940c2ae', href: 'https://github.com/ergondev/agent-surfaces/actions', hrefLabel: 'View run' },
    { id: 'g-prod', name: 'Production rollout gate', state: 'waiting', sha: '940c2ae', note: 'Owner sign-off required in the host pill.' },
  ],
};

export const BATCH_TRIAGE: BatchTriageSummary = {
  id: 'batch-inbox',
  title: 'Batch triage results',
  tiles: [
    { id: 't-total', label: 'Items scanned', value: '240', tone: 'neutral', hint: 'Across 4 sources' },
    { id: 't-passed', label: 'Sorted cleanly', value: '236', tone: 'positive', hint: '98.3% resolved' },
    { id: 't-crit', label: 'Critical failures', value: '1', tone: 'danger', hint: 'Needs owner review' },
    { id: 't-warn', label: 'Warnings', value: '3', tone: 'warning', hint: '2 auto-retriable' },
  ],
  findings: [
    {
      id: 'bf-timeout',
      severity: 'critical',
      title: 'Signed upload URL expired before retry',
      source: 'upload-worker',
      status: 'Needs decision',
      count: 4,
      detail: 'Four multipart chunks received 403 after backoff exceeded the 1h token TTL. Extend token refresh or lower max backoff.',
      href: 'https://example.com/logs/upload-worker',
      hrefLabel: 'Open log',
      needsDecision: true,
    },
    {
      id: 'bf-rate',
      severity: 'warning',
      title: 'Upstream rate limit hit during batch sync',
      source: 'sync-job',
      status: 'Retrying',
      count: 12,
      detail: 'Requests were throttled at 60 req/min and queued for exponential retry.',
    },
    {
      id: 'bf-empty',
      severity: 'warning',
      title: 'Optional metadata header missing',
      source: 'ingest-api',
      status: 'Open',
      count: 7,
      detail: 'Payloads omitted X-Client-Version; fallback parser accepted all records.',
    },
    {
      id: 'bf-cache',
      severity: 'note',
      title: 'Prompt cache hit ratio below baseline',
      source: 'telemetry',
      status: 'Observed',
      count: 2,
      detail: 'Warm cache dropped from 78% to 64% after schema reorder.',
    },
  ],
};

// ---------------------------------------------------------------- pure fixture builders for individual component pages

export type ThinkingMode = 'live' | 'done';
export function thinkingFixture(time: number, mode: ThinkingMode, showThoughts: boolean): ThinkingStatus {
  const base = thinkingAt(mode === 'done' ? THINKS : time);
  if (showThoughts) return base;
  const { thoughts: _thoughts, ...plain } = base;
  return plain;
}

export type ToolCallScenario = 'live' | 'awaiting_approval' | 'mixed_history' | 'all_passed';
export function toolCallFixture(time: number, scenario: ToolCallScenario): ToolCallTrace {
  switch (scenario) {
    case 'awaiting_approval':
      return { ...WAITING_TRACE, calls: WAITING_TRACE.calls.map((call) => ({ ...call })) };
    case 'mixed_history':
      return { ...MIXED_TRACE, calls: MIXED_TRACE.calls.map((call) => ({ ...call })) };
    case 'all_passed':
      return {
        id: 'all-passed',
        live: false,
        calls: STEPS.map(({ takes, ...call }) => ({ ...call, state: 'succeeded', durationMs: takes })),
      };
    case 'live':
      return traceAt(time);
  }
}

export function delegationFixture(showHandoffs: boolean, includeWaiting: boolean): DelegationRun {
  const agents = includeWaiting
    ? DELEGATION.agents.map((agent) => ({ ...agent, spans: agent.spans.map((span) => ({ ...span })) }))
    : DELEGATION.agents
        .filter((agent) => agent.state !== 'waiting')
        .map((agent) => ({ ...agent, spans: agent.spans.map((span) => ({ ...span })) }));
  const ids = new Set(agents.map((agent) => agent.id));
  const handoffs = showHandoffs
    ? (DELEGATION.handoffs ?? []).filter((h) => ids.has(h.fromAgentId) && ids.has(h.toAgentId)).map((h) => ({ ...h }))
    : [];
  return {
    id: DELEGATION.id,
    title: DELEGATION.title,
    ...(DELEGATION.plan ? { plan: DELEGATION.plan } : {}),
    ...(DELEGATION.totalMs !== undefined ? { totalMs: DELEGATION.totalMs } : {}),
    ...(DELEGATION.playheadMs !== undefined ? { playheadMs: DELEGATION.playheadMs } : {}),
    agents,
    handoffs,
  };
}

export type RunPlanScenario = 'in_progress' | 'gate_waiting' | 'all_done' | 'failed_step';
export function runPlanFixture(scenario: RunPlanScenario): RunPlan {
  switch (scenario) {
    case 'in_progress':
      return {
        id: 'plan-in-progress',
        title: 'Rollout plan',
        steps: [
          { id: 's1', label: 'Inspect queue', detail: 'Read upload and retry modules.', state: 'done', durationMs: 1400 },
          { id: 's2', label: 'Patch client', detail: 'Persist last good part number.', state: 'done', durationMs: 2800 },
          { id: 's3', label: 'Verify tests', detail: 'Running integration suite.', state: 'active', durationMs: 3600 },
          { id: 's4', label: 'Publish summary', detail: 'Waiting for test completion.', state: 'pending' },
        ],
      };
    case 'all_done':
      return {
        id: 'plan-all-done',
        title: 'Rollout plan',
        steps: [
          { id: 's1', label: 'Inspect queue', detail: 'Read upload and retry modules.', state: 'done', durationMs: 1400 },
          { id: 's2', label: 'Patch client', detail: 'Persist last good part number.', state: 'done', durationMs: 2800 },
          { id: 's3', label: 'Verify tests', detail: 'All 12 integration checks passed.', state: 'done', durationMs: 4100 },
          { id: 's4', label: 'Publish summary', detail: 'Release notes updated.', state: 'done', durationMs: 900 },
        ],
      };
    case 'failed_step':
      return {
        id: 'plan-failed',
        title: 'Rollout plan',
        steps: [
          { id: 's1', label: 'Inspect queue', detail: 'Read upload and retry modules.', state: 'done', durationMs: 1400 },
          { id: 's2', label: 'Patch client', detail: 'Persist last good part number.', state: 'done', durationMs: 2800 },
          { id: 's3', label: 'Verify tests', detail: 'Integration storage refused port 9400.', state: 'failed', durationMs: 2100 },
          { id: 's4', label: 'Promote release', detail: 'Skipped after test failure.', state: 'skipped', isGate: true },
        ],
      };
    case 'gate_waiting':
      return { ...RUN_PLAN, steps: RUN_PLAN.steps.map((step) => ({ ...step })) };
  }
}

export type UsageLevel = 'normal' | 'near_compaction' | 'over_limit';
export function usageFixture(level: UsageLevel, showCost: boolean, showBreakdown: boolean): UsageMeter {
  const factor = level === 'near_compaction' ? 1.24 : level === 'over_limit' ? 1.65 : 1;
  const baseSegments = USAGE.segments.map((seg) => {
    const tokens = Math.round(seg.tokens * factor);
    const costUsd = showCost && seg.costUsd !== undefined ? Number((seg.costUsd * factor).toFixed(2)) : undefined;
    return {
      id: seg.id,
      label: seg.label,
      tokens,
      ...(seg.slot !== undefined ? { slot: seg.slot } : {}),
      ...(costUsd !== undefined ? { costUsd } : {}),
    };
  });
  const totalUsed = baseSegments.reduce((sum, s) => sum + s.tokens, 0);
  const segments = showBreakdown
    ? baseSegments
    : [{ id: 'total', label: 'Combined context', tokens: totalUsed, slot: 1, ...(showCost ? { costUsd: Number(((USAGE.totalCostUsd ?? 0) * factor).toFixed(2)) } : {}) }];
  return {
    id: `usage-${level}-${showBreakdown ? 'parts' : 'single'}`,
    label: USAGE.label ?? 'Context window',
    limitTokens: USAGE.limitTokens,
    ...(USAGE.compactAtTokens !== undefined ? { compactAtTokens: USAGE.compactAtTokens } : {}),
    ...(USAGE.cachedTokens !== undefined ? { cachedTokens: USAGE.cachedTokens } : {}),
    ...(showCost ? { totalCostUsd: Number(((USAGE.totalCostUsd ?? 0) * factor).toFixed(2)) } : {}),
    segments,
  };
}

export type CitationVariant = 'full' | 'minimal' | 'blocked_url';
export function citationsFixture(variant: CitationVariant, showExtracted: boolean): CitationStrip {
  const sources =
    variant === 'minimal'
      ? CITATIONS.sources.slice(0, 2).map(({ id, index, title, domain }) => ({ id, ...(index !== undefined ? { index } : {}), title, ...(domain ? { domain } : {}) }))
      : variant === 'blocked_url'
        ? CITATIONS.sources.map((src, i) => (i === 1 ? { ...src, url: 'javascript:alert(1)' } : { ...src }))
        : CITATIONS.sources.map((src) => ({ ...src }));
  return {
    id: `cite-${variant}`,
    maxVisible: variant === 'minimal' ? 2 : 3,
    sources,
    ...(showExtracted && CITATIONS.extractions ? { extractions: CITATIONS.extractions.map((e) => ({ ...e })) } : {}),
  };
}

export type PipelineScenario = 'waiting_signoff' | 'all_passed' | 'failed_gate' | 'running';
export function pipelineFixture(scenario: PipelineScenario, anchorMs = Date.now()): ReleasePipeline {
  switch (scenario) {
    case 'all_passed':
      return {
        id: 'pipeline-passed',
        title: 'Release pipeline',
        sha: '940c2ae',
        gates: [
          { id: 'g-tokens', name: 'Design tokens check', state: 'passed', durationMs: 6_200, sha: '940c2ae' },
          { id: 'g-types', name: 'Typecheck', state: 'passed', durationMs: 11_400, sha: '940c2ae' },
          { id: 'g-build', name: 'Package build', state: 'passed', durationMs: 18_300, sha: '940c2ae' },
          { id: 'g-unit', name: 'Unit & DOM tests', state: 'passed', durationMs: 22_100, sha: '940c2ae' },
          { id: 'g-prod', name: 'Production rollout gate', state: 'passed', durationMs: 9_800, sha: '940c2ae' },
        ],
      };
    case 'failed_gate':
      return {
        id: 'pipeline-failed',
        title: 'Release pipeline',
        sha: '940c2ae',
        gates: [
          { id: 'g-tokens', name: 'Design tokens check', state: 'passed', durationMs: 6_200, sha: '940c2ae' },
          { id: 'g-types', name: 'Typecheck', state: 'passed', durationMs: 11_400, sha: '940c2ae' },
          { id: 'g-build', name: 'Package build', state: 'passed', durationMs: 18_300, sha: '940c2ae' },
          { id: 'g-unit', name: 'Unit & DOM tests', state: 'failed', durationMs: 14_700, sha: '940c2ae', note: '2 assertions failed in upload integration suite.' },
          { id: 'g-prod', name: 'Production rollout gate', state: 'skipped', sha: '940c2ae' },
        ],
      };
    case 'running':
      return {
        id: 'pipeline-running',
        title: 'Release pipeline',
        sha: '940c2ae',
        gates: [
          { id: 'g-tokens', name: 'Design tokens check', state: 'passed', durationMs: 6_200, sha: '940c2ae' },
          { id: 'g-types', name: 'Typecheck', state: 'passed', durationMs: 11_400, sha: '940c2ae' },
          { id: 'g-build', name: 'Package build', state: 'running', startedAt: anchorMs - 5_200, sha: '940c2ae' },
          { id: 'g-unit', name: 'Unit & DOM tests', state: 'running', startedAt: anchorMs - 2_800, sha: '940c2ae' },
        ],
      };
    case 'waiting_signoff':
      return { ...RELEASE_PIPELINE, gates: RELEASE_PIPELINE.gates.map((gate) => ({ ...gate })) };
  }
}

export type BatchTriageScenario = 'mixed' | 'critical_only' | 'empty_clean';
export function batchTriageFixture(scenario: BatchTriageScenario): BatchTriageSummary {
  switch (scenario) {
    case 'critical_only': {
      const findings = BATCH_TRIAGE.findings.filter((row) => row.severity === 'critical').map((row) => ({ ...row }));
      return {
        id: 'batch-critical',
        title: 'Batch triage results',
        tiles: [
          { id: 't-total', label: 'Items scanned', value: '240', tone: 'neutral', hint: 'Across 4 sources' },
          { id: 't-passed', label: 'Sorted cleanly', value: '239', tone: 'positive', hint: '99.6% resolved' },
          { id: 't-crit', label: 'Critical failures', value: String(findings.length), tone: 'danger', hint: 'Needs owner review' },
          { id: 't-warn', label: 'Warnings', value: '0', tone: 'neutral', hint: 'None active' },
        ],
        findings,
      };
    }
    case 'empty_clean':
      return {
        id: 'batch-empty',
        title: 'Batch triage results',
        tiles: [
          { id: 't-total', label: 'Items scanned', value: '240', tone: 'neutral', hint: 'Across 4 sources' },
          { id: 't-passed', label: 'Sorted cleanly', value: '240', tone: 'positive', hint: '100% resolved' },
          { id: 't-crit', label: 'Critical failures', value: '0', tone: 'neutral', hint: 'All clear' },
          { id: 't-warn', label: 'Warnings', value: '0', tone: 'neutral', hint: 'All clear' },
        ],
        findings: [],
      };
    case 'mixed':
      return {
        ...BATCH_TRIAGE,
        tiles: BATCH_TRIAGE.tiles.map((tile) => ({ ...tile })),
        findings: BATCH_TRIAGE.findings.map((row) => ({ ...row })),
      };
  }
}

export type DiffFindingsFilter = 'all' | 'critical_only' | 'none';
export function diffReviewFixture(filter: DiffFindingsFilter): DiffReview {
  const { findings = [], ...plain } = REVIEW;
  if (filter === 'none') return plain;
  const selected = filter === 'critical_only' ? findings.filter((f) => f.severity === 'critical') : findings;
  return { ...plain, findings: selected.map((f) => ({ ...f })) };
}

export type ErrorScenario = 'command_failed' | 'timeout' | 'no_stack';
export function structuredErrorFixture(scenario: ErrorScenario): StructuredError {
  switch (scenario) {
    case 'timeout':
      return {
        id: 'tests-timeout',
        title: 'The upload integration check timed out after 60 seconds',
        detail: 'No response arrived from the storage endpoint before the deadline.',
        exitCode: 124,
        command: 'pnpm test upload --project integration --timeout 60000',
        stack: 'TimeoutError: operation exceeded 60000ms\n    at waitForUpload (test/upload.test.ts:52:13)',
      };
    case 'no_stack':
      return {
        id: 'tests-no-stack',
        title: 'The upload test stopped: configuration file missing',
        detail: 'Expected upload.config.json in the workspace root.',
        exitCode: 2,
        command: 'pnpm test upload',
      };
    case 'command_failed':
      return { ...FAILURE };
  }
}
