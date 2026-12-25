import { describe, expect, it } from 'vitest';

import {
  CHOICE_ACTION_V1_JSON_SCHEMA,
  CHOICE_STATE_V1_JSON_SCHEMA,
  CHOICE_SURFACE_JSON_SCHEMA,
  CHOICE_SURFACE_SCHEMA_ID,
  ChoiceSurface,
  createChoiceController,
  getChoiceSurfaceCss,
  isChoiceSurfaceSpecV1,
  renderChoiceSurfaceHtml,
  type ChoiceActionV1,
  type ChoiceOptionV1,
  type ChoiceStateV1,
  type ChoiceSurfaceSpecV1,
} from '../src/choice/index.js';
import {
  JSON_SCHEMA_DRAFT_2020_12,
  createMemoryStateStore,
  type SurfaceHostAdapterV1,
  type SurfaceStateStoreV1,
} from '../src/core/index.js';

function createSampleSpec(
  overrides: Partial<ChoiceSurfaceSpecV1> = {},
): ChoiceSurfaceSpecV1 {
  const options: ChoiceOptionV1[] = [
    {
      id: 'opt-alpha',
      label: 'PostgreSQL Partitioned Store',
      recommended: true,
      agent: {
        name: 'Architect Alpha',
        model: 'model-alpha-1',
        role: 'Systems Architect',
        avatar_url: 'https://example.org/avatars/alpha.png',
      },
      summary: 'Time-partitioned tables with native indexing.',
      pros: ['Simple operational footprint', 'Strong transactional guarantees'],
      cons: ['Vertical scaling ceiling on single writer'],
      metrics: [
        { label: 'Est. Cost', value: '$180/mo' },
        { label: 'P99 Latency', value: '14ms' },
      ],
      artifacts: [
        {
          label: 'Migration Plan',
          href: 'https://example.org/docs/pg-plan',
          preview_text: 'CREATE TABLE events (...) PARTITION BY RANGE (created_at);',
        },
      ],
      meta: { confidence: 0.91 },
    },
    {
      id: 'opt-beta',
      label: 'Event Log + Materialized Views',
      agent: {
        name: 'Builder Beta',
        model: 'model-beta-2',
        role: 'Data Engineer',
      },
      summary: 'Append-only log feeding independent read projections.',
      pros: ['Horizontal read scaling', 'Replayable audit trail'],
      cons: ['Eventual consistency', 'Higher operational complexity'],
      metrics: [
        { label: 'Est. Cost', value: '$420/mo' },
        { label: 'P99 Latency', value: '9ms' },
      ],
      artifacts: [
        {
          label: 'Projection Spec',
          href: 'mailto:architecture@example.org',
        },
      ],
    },
    {
      id: 'opt-gamma',
      label: 'Hybrid Cache + Relational Core',
      agent: {
        name: 'Reviewer Gamma',
        role: 'Performance Specialist',
      },
      summary: 'Read-through cache in front of relational primary.',
    },
  ];

  return {
    schema: CHOICE_SURFACE_SCHEMA_ID,
    surface_id: 'choice-arch-001',
    prompt: 'Select the persistence architecture for audit events',
    description: 'Compare proposals from three independent agents.',
    allow_custom_note: true,
    options,
    ...overrides,
  };
}

describe('agent-surfaces.choice.v1 contract and JSON Schema', () => {
  it('exports Draft 2020-12 JSON schemas and ChoiceSurface namespace', () => {
    expect(CHOICE_SURFACE_SCHEMA_ID).toBe('agent-surfaces.choice.v1');
    expect(ChoiceSurface.schemaId).toBe(CHOICE_SURFACE_SCHEMA_ID);
    expect(ChoiceSurface.jsonSchema).toBe(CHOICE_SURFACE_JSON_SCHEMA);
    expect(ChoiceSurface.createController).toBe(createChoiceController);
    expect(ChoiceSurface.renderHtml).toBe(renderChoiceSurfaceHtml);
    expect(ChoiceSurface.getCss).toBe(getChoiceSurfaceCss);
    expect(ChoiceSurface.isSpec).toBe(isChoiceSurfaceSpecV1);

    expect(CHOICE_SURFACE_JSON_SCHEMA.$schema).toBe(JSON_SCHEMA_DRAFT_2020_12);
    expect(CHOICE_STATE_V1_JSON_SCHEMA.$schema).toBe(JSON_SCHEMA_DRAFT_2020_12);
    expect(CHOICE_ACTION_V1_JSON_SCHEMA.$schema).toBe(JSON_SCHEMA_DRAFT_2020_12);

    expect(CHOICE_SURFACE_JSON_SCHEMA.required).toEqual([
      'schema',
      'surface_id',
      'prompt',
      'options',
    ]);
    expect(CHOICE_SURFACE_JSON_SCHEMA.properties.schema.const).toBe(
      'agent-surfaces.choice.v1',
    );
    expect(CHOICE_SURFACE_JSON_SCHEMA.properties.selection_mode.enum).toEqual([
      'single',
      'multiple',
    ]);

    // Zero arbitrary maxItems caps on options, metrics, pros, cons, or artifacts.
    expect('maxItems' in CHOICE_SURFACE_JSON_SCHEMA.properties.options).toBe(false);
    const optionProps = CHOICE_SURFACE_JSON_SCHEMA.properties.options.items.properties;
    expect('maxItems' in optionProps.metrics).toBe(false);
    expect('maxItems' in optionProps.pros).toBe(false);
    expect('maxItems' in optionProps.cons).toBe(false);
    expect('maxItems' in optionProps.artifacts).toBe(false);
  });

  it('validates ChoiceSurfaceSpecV1 payloads with isChoiceSurfaceSpecV1', () => {
    expect(isChoiceSurfaceSpecV1(createSampleSpec())).toBe(true);
    expect(isChoiceSurfaceSpecV1(null)).toBe(false);
    expect(isChoiceSurfaceSpecV1({ schema: 'wrong.v1' })).toBe(false);
    expect(
      isChoiceSurfaceSpecV1({
        ...createSampleSpec(),
        selection_mode: 'invalid',
      }),
    ).toBe(false);
    expect(
      isChoiceSurfaceSpecV1({
        ...createSampleSpec(),
        options: [{ id: '', label: 'Missing id' }],
      }),
    ).toBe(false);
    expect(
      isChoiceSurfaceSpecV1({
        ...createSampleSpec(),
        options: [
          { id: 'dup', label: 'First' },
          { id: 'dup', label: 'Second' },
        ],
      }),
    ).toBe(false);
  });
});

describe('createChoiceController selection, persistence, and actions', () => {
  it('enforces single-selection mode by default and dispatches select_option on commit', async () => {
    const dispatched: ChoiceActionV1[] = [];
    const stateStore = createMemoryStateStore<ChoiceStateV1>();
    const host: SurfaceHostAdapterV1<ChoiceActionV1, ChoiceStateV1> = {
      stateStore,
      dispatch(action) {
        dispatched.push(action);
        return { ok: true, status: 'ok' };
      },
    };

    const spec = createSampleSpec();
    const controller = createChoiceController({ spec, host });

    expect(controller.selectionMode).toBe('single');

    // Committing before selecting is ignored.
    const emptyCommit = await controller.commitSelection();
    expect(emptyCommit?.ok).toBe(false);
    expect(emptyCommit?.status).toBe('ignored');
    expect(dispatched).toHaveLength(0);

    await controller.selectOption('opt-alpha');
    expect(controller.getState().selectedOptionIds).toEqual(['opt-alpha']);

    // Selecting another option replaces previous selection in single mode.
    await controller.selectOption('opt-beta');
    expect(controller.getState().selectedOptionIds).toEqual(['opt-beta']);

    // Unknown option IDs are ignored.
    await controller.selectOption('opt-nonexistent');
    expect(controller.getState().selectedOptionIds).toEqual(['opt-beta']);

    const result = await controller.commitSelection('Prefer horizontal read scaling');
    expect(result?.ok).toBe(true);
    expect(controller.getState()).toEqual({
      selectedOptionIds: ['opt-beta'],
      comparedOptionIds: [],
      note: 'Prefer horizontal read scaling',
      committed: true,
      committedOptionIds: ['opt-beta'],
      committedNote: 'Prefer horizontal read scaling',
    });

    expect(dispatched).toEqual([
      {
        type: 'select_option',
        surface_id: spec.surface_id,
        option_ids: ['opt-beta'],
        options: [spec.options[1]],
        note: 'Prefer horizontal read scaling',
        actionId: expect.any(String),
      },
    ]);

    // State is persisted in SurfaceStateStoreV1.
    expect(stateStore.loadState(spec.surface_id)).toEqual({
      selectedOptionIds: ['opt-beta'],
      comparedOptionIds: [],
      note: 'Prefer horizontal read scaling',
      committed: true,
      committedOptionIds: ['opt-beta'],
      committedNote: 'Prefer horizontal read scaling',
    });
  });

  it('supports multiple-selection mode with toggleOption and deselectOption', async () => {
    const dispatched: ChoiceActionV1[] = [];
    const host: SurfaceHostAdapterV1<ChoiceActionV1, ChoiceStateV1> = {
      dispatch(action) {
        dispatched.push(action);
        return { ok: true, status: 'accepted' };
      },
    };

    const spec = createSampleSpec({ selection_mode: 'multiple' });
    const controller = createChoiceController({ spec, host });

    expect(controller.selectionMode).toBe('multiple');

    await controller.selectOption('opt-alpha');
    await controller.selectOption('opt-alpha'); // idempotent
    await controller.selectOption('opt-gamma');
    expect(controller.getState().selectedOptionIds).toEqual(['opt-alpha', 'opt-gamma']);

    await controller.toggleOption('opt-beta');
    expect(controller.getState().selectedOptionIds).toEqual([
      'opt-alpha',
      'opt-gamma',
      'opt-beta',
    ]);

    await controller.deselectOption('opt-gamma');
    expect(controller.getState().selectedOptionIds).toEqual(['opt-alpha', 'opt-beta']);

    await controller.commitSelection();
    expect(dispatched).toEqual([
      {
        type: 'select_option',
        surface_id: spec.surface_id,
        option_ids: ['opt-alpha', 'opt-beta'],
        options: [spec.options[0], spec.options[1]],
        actionId: expect.any(String),
      },
    ]);
  });

  it('hydrates and normalizes persisted state from async SurfaceStateStoreV1', async () => {
    const backing = new Map<string, ChoiceStateV1>([
      [
        'choice-arch-001',
        {
          selectedOptionIds: ['opt-stale', 'opt-alpha', 'opt-beta'],
          comparedOptionIds: ['opt-alpha', 'opt-beta', 'opt-missing'],
          note: 'Saved draft',
          committed: false,
        },
      ],
    ]);

    const asyncStore: SurfaceStateStoreV1<ChoiceStateV1> = {
      async loadState(surfaceId) {
        return backing.get(surfaceId) ?? null;
      },
      async saveState(surfaceId, patch) {
        const current = backing.get(surfaceId) ?? {
          selectedOptionIds: [],
          comparedOptionIds: [],
        };
        backing.set(surfaceId, { ...current, ...patch });
      },
    };

    const spec = createSampleSpec({ selection_mode: 'single' });
    const snapshots: ChoiceStateV1[] = [];
    const controller = createChoiceController({
      spec,
      stateStore: asyncStore,
      onStateChange: (s) => snapshots.push(s),
    });

    const hydrated = await controller.hydrate();
    // Single mode keeps only the first valid selected option; stale/missing IDs are pruned.
    expect(hydrated).toEqual({
      selectedOptionIds: ['opt-alpha'],
      comparedOptionIds: ['opt-alpha', 'opt-beta'],
      note: 'Saved draft',
      committed: false,
    });
    expect(snapshots).toHaveLength(1);

    // Mutating returned snapshot must not mutate internal controller state.
    hydrated.selectedOptionIds.push('opt-gamma');
    expect(controller.getState().selectedOptionIds).toEqual(['opt-alpha']);
  });

  it('dispatches compare_toggle, request_revision, dismiss, and validates openArtifactLink', async () => {
    const dispatched: ChoiceActionV1[] = [];
    const opened: string[] = [];
    const host: SurfaceHostAdapterV1<ChoiceActionV1, ChoiceStateV1> = {
      dispatch(action) {
        dispatched.push(action);
        return { ok: true, status: 'ok' };
      },
      openLink(url) {
        opened.push(url);
      },
    };

    const spec = createSampleSpec();
    const controller = createChoiceController({ spec, host });

    await controller.toggleCompare('opt-alpha');
    await controller.toggleCompare('opt-beta');
    await controller.toggleCompare('opt-alpha');
    expect(controller.getState().comparedOptionIds).toEqual(['opt-beta']);

    const unknownCompare = await controller.toggleCompare('opt-unknown');
    expect(unknownCompare?.ok).toBe(false);

    const emptyRevision = await controller.requestRevision('opt-beta', '   ');
    expect(emptyRevision?.ok).toBe(false);

    await controller.requestRevision('opt-beta', '  Add disaster recovery cost  ');
    await controller.dismiss('Deferring until Q2');

    expect(dispatched).toEqual([
      {
        type: 'compare_toggle',
        surface_id: spec.surface_id,
        option_ids: ['opt-alpha'],
      },
      {
        type: 'compare_toggle',
        surface_id: spec.surface_id,
        option_ids: ['opt-alpha', 'opt-beta'],
      },
      {
        type: 'compare_toggle',
        surface_id: spec.surface_id,
        option_ids: ['opt-beta'],
      },
      {
        type: 'request_revision',
        surface_id: spec.surface_id,
        option_id: 'opt-beta',
        note: 'Add disaster recovery cost',
      },
      {
        type: 'dismiss',
        surface_id: spec.surface_id,
        reason: 'Deferring until Q2',
      },
    ]);

    expect(await controller.openArtifactLink('https://example.org/docs/pg-plan')).toBe(true);
    expect(await controller.openArtifactLink('javascript:alert(1)')).toBe(false);
    expect(await controller.openArtifactLink('data:text/html,<script>alert(1)</script>')).toBe(
      false,
    );
    expect(opened).toEqual(['https://example.org/docs/pg-plan']);
  });

  it('rejects duplicate option IDs in createChoiceController', () => {
    const spec = createSampleSpec({
      options: [
        { id: 'dup-id', label: 'Option A' },
        { id: 'dup-id', label: 'Option B' },
      ],
    });
    expect(() => createChoiceController({ spec })).toThrow(/duplicate/i);
  });

  it('does not mark committed when select_option dispatch fails', async () => {
    const stateStore = createMemoryStateStore<ChoiceStateV1>();
    const host: SurfaceHostAdapterV1<ChoiceActionV1, ChoiceStateV1> = {
      stateStore,
      dispatch() {
        return {
          ok: false,
          status: 'error',
          error: {
            code: 'DISPATCH_FAILED',
            message: 'Host rejected action',
            retryable: true,
          },
        };
      },
    };

    const spec = createSampleSpec();
    const controller = createChoiceController({ spec, host });
    await controller.selectOption('opt-alpha');

    const result = await controller.commitSelection('Draft note');
    expect(result?.ok).toBe(false);
    expect(controller.getState().committed).not.toBe(true);
    expect(stateStore.loadState(spec.surface_id)?.committed).not.toBe(true);
  });

  it('snapshots submitted selection so changing selection in flight does not mark the newer choice confirmed (F3)', async () => {
    let resolveDispatch!: (value: { ok: true; status: 'ok' }) => void;
    const dispatched: ChoiceActionV1[] = [];
    const host: SurfaceHostAdapterV1<ChoiceActionV1, ChoiceStateV1> = {
      dispatch(action) {
        dispatched.push(action);
        return new Promise((resolve) => {
          resolveDispatch = resolve;
        });
      },
    };

    const spec = createSampleSpec();
    const controller = createChoiceController({ spec, host });
    await controller.selectOption('opt-alpha');

    const pendingCommit = controller.commitSelection('Confirm alpha');
    // User switches to opt-beta while opt-alpha confirmation is still in flight.
    await controller.selectOption('opt-beta');

    resolveDispatch({ ok: true, status: 'ok' });
    await pendingCommit;

    expect(dispatched).toHaveLength(1);
    const sent = dispatched[0] as Extract<ChoiceActionV1, { type: 'select_option' }>;
    expect(sent.option_ids).toEqual(['opt-alpha']);

    const finalState = controller.getState();
    expect(finalState.selectedOptionIds).toEqual(['opt-beta']);
    expect(finalState.committed).toBe(false);
    expect(finalState.committedOptionIds).toEqual(['opt-alpha']);
  });

  it('attaches unique actionIds and deduplicates rapid double-click confirmations (F5)', async () => {
    let resolveDispatch!: (value: { ok: true; status: 'ok' }) => void;
    const dispatched: ChoiceActionV1[] = [];
    const host: SurfaceHostAdapterV1<ChoiceActionV1, ChoiceStateV1> = {
      dispatch(action) {
        dispatched.push(action);
        return new Promise((resolve) => {
          resolveDispatch = resolve;
        });
      },
    };

    const spec = createSampleSpec();
    const controller = createChoiceController({ spec, host });
    await controller.selectOption('opt-alpha');

    const first = controller.commitSelection();
    const second = controller.commitSelection();

    resolveDispatch({ ok: true, status: 'ok' });
    const [res1, res2] = await Promise.all([first, second]);

    expect(dispatched).toHaveLength(1);
    expect(res1?.ok).toBe(true);
    expect(res2?.ok).toBe(true);
    const firstAction = dispatched[0] as Extract<ChoiceActionV1, { type: 'select_option' }>;
    expect(typeof firstAction.actionId).toBe('string');
    expect(firstAction.actionId!.length).toBeGreaterThan(0);

    // A repeat press for the exact same already-confirmed selection is an idempotent no-op.
    const repeatResult = await controller.commitSelection();
    expect(repeatResult?.ok).toBe(true);
    expect(dispatched).toHaveLength(1);

    // Changing the selection dispatches a new action with a new unique actionId.
    await controller.selectOption('opt-beta');
    const thirdPromise = controller.commitSelection();
    resolveDispatch({ ok: true, status: 'ok' });
    await thirdPromise;

    expect(dispatched).toHaveLength(2);
    const secondAction = dispatched[1] as Extract<ChoiceActionV1, { type: 'select_option' }>;
    expect(secondAction.actionId).not.toBe(firstAction.actionId);
  });
});

describe('renderChoiceSurfaceHtml and getChoiceSurfaceCss', () => {
  it('escapes all HTML and attribute payloads to prevent XSS', () => {
    const xssPayload = '<img src=x onerror="alert(\'xss\')">&<script>evil()</script>';
    const spec: ChoiceSurfaceSpecV1 = {
      schema: CHOICE_SURFACE_SCHEMA_ID,
      surface_id: 'surf-" onclick="alert(1)',
      prompt: `Choose: ${xssPayload}`,
      description: `Desc: ${xssPayload}`,
      allow_custom_note: true,
      options: [
        {
          id: 'opt-" onmouseover="alert(1)',
          label: `Label ${xssPayload}`,
          agent: {
            name: `Agent ${xssPayload}`,
            model: `Model ${xssPayload}`,
            role: `Role ${xssPayload}`,
          },
          summary: `Summary ${xssPayload}`,
          pros: [`Pro ${xssPayload}`],
          cons: [`Con ${xssPayload}`],
          metrics: [{ label: `Metric ${xssPayload}`, value: `Val ${xssPayload}` }],
          artifacts: [
            {
              label: `Artifact ${xssPayload}`,
              preview_text: `Preview ${xssPayload}`,
            },
          ],
        },
      ],
    };

    const html = renderChoiceSurfaceHtml(spec, {
      selectedOptionIds: [],
      comparedOptionIds: [],
      note: `</textarea><script>alert('note')</script>`,
    });

    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('onclick="alert(1)"');
    expect(html).not.toContain('onmouseover="alert(1)"');
    expect(html).toContain('&lt;script&gt;evil()&lt;/script&gt;');
    expect(html).toContain('&lt;/textarea&gt;&lt;script&gt;alert(&#39;note&#39;)&lt;/script&gt;');
  });

  it('normalizes malicious selection_mode to single and prevents attribute injection', () => {
    const maliciousMode = '"><img src=x onerror=alert(1)>' as unknown as 'single';
    const spec = createSampleSpec({ selection_mode: maliciousMode });

    const rendered = renderChoiceSurfaceHtml(spec);
    expect(rendered).toContain('data-selection-mode="single"');
    expect(rendered).not.toContain('<img src=x');
    expect(rendered).not.toContain('onerror=alert(1)');

    const controller = createChoiceController({ spec });
    expect(controller.selectionMode).toBe('single');
    const controllerHtml = controller.renderHtml();
    expect(controllerHtml).toContain('data-selection-mode="single"');
    expect(controllerHtml).not.toContain('<img src=x');
    expect(controllerHtml).not.toContain('onerror=alert(1)');
  });

  it('filters unsafe javascript:, data:, and file: URLs from avatar_url and artifact hrefs', () => {
    const spec = createSampleSpec({
      options: [
        {
          id: 'opt-unsafe',
          label: 'Unsafe URLs Option',
          agent: {
            name: 'Unsafe Agent',
            avatar_url: 'javascript:alert(1)',
          },
          artifacts: [
            { label: 'JS Link', href: 'javascript:alert(2)' },
            { label: 'Data Link', href: 'data:text/html,<script>alert(3)</script>' },
            { label: 'File Link', href: 'file:///etc/passwd' },
            { label: 'Safe Link', href: 'https://example.org/safe-report' },
          ],
        },
        {
          id: 'opt-safe',
          label: 'Safe URLs Option',
          agent: {
            name: 'Safe Agent',
            avatar_url: 'https://example.org/avatar.png',
          },
        },
      ],
    });

    // S3: external agent avatar URLs are blocked by default without host allowlist.
    const htmlDefault = renderChoiceSurfaceHtml(spec);

    expect(htmlDefault).not.toContain('javascript:');
    expect(htmlDefault).not.toContain('data:text/html');
    expect(htmlDefault).not.toContain('file:///etc/passwd');
    expect(htmlDefault).not.toContain('src="https://example.org/avatar.png"');
    expect(htmlDefault).toContain('as-choice-avatar-fallback');
    expect(htmlDefault).toContain(
      'href="https://example.org/safe-report" target="_blank" rel="noopener noreferrer"',
    );
    // Unsafe artifact labels still appear safely as non-link spans.
    expect(htmlDefault).toContain('<span class="as-choice-artifact-label">JS Link</span>');
    expect(htmlDefault).toContain('<span class="as-choice-artifact-label">Data Link</span>');

    // When host explicitly allowlists the origin, the safe avatar renders.
    const htmlAllowlisted = renderChoiceSurfaceHtml(spec, undefined, {
      allowedImageOrigins: ['https://example.org'],
    });
    expect(htmlAllowlisted).toContain('src="https://example.org/avatar.png"');
    expect(htmlAllowlisted).not.toContain('javascript:');

    // Host resolver can reject or rewrite URLs but cannot bypass safe protocol validation.
    const htmlResolvedUnsafe = renderChoiceSurfaceHtml(spec, undefined, {
      resolveImageUrl: () => 'javascript:alert(9)',
    });
    expect(htmlResolvedUnsafe).not.toContain('javascript:');
    expect(htmlResolvedUnsafe).not.toContain('<img ');
  });

  it('renders side-by-side comparison panel when 2+ options are compared and supports unbounded option/metric counts', () => {
    const manyOptions: ChoiceOptionV1[] = Array.from({ length: 12 }, (_, idx) => ({
      id: `opt-${idx + 1}`,
      label: `Proposal ${idx + 1}`,
      metrics: Array.from({ length: 8 }, (_, mIdx) => ({
        label: `M${mIdx + 1}`,
        value: `${idx + mIdx}`,
      })),
    }));

    const spec = createSampleSpec({
      options: manyOptions,
      selection_mode: 'multiple',
    });

    const html = renderChoiceSurfaceHtml(spec, {
      selectedOptionIds: ['opt-1', 'opt-12'],
      comparedOptionIds: ['opt-1', 'opt-2', 'opt-12'],
    });

    expect(html).toContain('Proposal 1');
    expect(html).toContain('Proposal 12');
    expect(html).toContain('M8');
    expect(html).toContain('Comparing 3 options');
    expect(html).toContain('data-compare-option-id="opt-12"');
  });

  it('emits responsive, overflow-safe, token-driven, host-agnostic CSS', () => {
    const css = getChoiceSurfaceCss();

    // Responsive 1-column mobile base and >= 720px side-by-side desktop grid.
    expect(css).toContain('grid-template-columns: minmax(0, 1fr);');
    expect(css).toContain('@media (min-width: 720px)');
    expect(css).toContain('repeat(auto-fit, minmax(min(100%, 300px), 1fr))');

    // Zero horizontal overflow protections.
    expect(css).toContain('min-width: 0;');
    expect(css).toContain('overflow-x: clip;');
    expect(css).toContain('overflow-wrap: anywhere;');
    expect(css).toContain('max-width: 100%;');

    // Uses --as-* semantic tokens.
    expect(css).toContain('var(--as-bg-elevated)');
    expect(css).toContain('var(--as-accent)');
    expect(css).toContain('var(--as-border-hairline)');
    expect(css).toContain('var(--as-text-primary)');

    // Strictly host-agnostic and Ergon-agnostic.
    expect(css).not.toMatch(/dynacom\.dev/i);
    expect(css).not.toMatch(/momento/i);
    expect(css).not.toMatch(/t3\.widget\.v1/i);
  });
});
