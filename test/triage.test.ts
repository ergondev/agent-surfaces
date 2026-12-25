import { describe, expect, it, vi } from 'vitest';

import {
  createMemoryStateStore,
  JSON_SCHEMA_DRAFT_2020_12,
  type SurfaceHostAdapterV1,
  type SurfaceStateStoreV1,
} from '../src/core/index.js';
import {
  createTriageListController,
  getTriageListCss,
  normalizeTriageItem,
  renderTriageListHtml,
  TRIAGE_LIST_JSON_SCHEMA,
  TRIAGE_LIST_SCHEMA_ID,
  TRIAGE_SEVERITIES,
  TRIAGE_STATUSES,
  TriageList,
  type TriageActionV1,
  type TriageItemV1,
  type TriageListStateV1,
} from '../src/triage/index.js';

describe('@ergondev/agent-surfaces/triage schema & namespace', () => {
  it('exports TRIAGE_LIST_SCHEMA_ID and Draft 2020-12 JSON Schema', () => {
    expect(TRIAGE_LIST_SCHEMA_ID).toBe('agent-surfaces.triage-list.v1');
    expect(TRIAGE_LIST_JSON_SCHEMA.$schema).toBe(JSON_SCHEMA_DRAFT_2020_12);
    expect(TRIAGE_LIST_JSON_SCHEMA.$id).toBe(TRIAGE_LIST_SCHEMA_ID);
    expect(TRIAGE_LIST_JSON_SCHEMA.properties.schema.const).toBe(
      TRIAGE_LIST_SCHEMA_ID,
    );
    expect(TRIAGE_LIST_JSON_SCHEMA.required).toEqual(['items']);
    expect(TRIAGE_LIST_JSON_SCHEMA.$defs.TriageStatusV1.enum).toEqual([
      ...TRIAGE_STATUSES,
    ]);
    expect(TRIAGE_LIST_JSON_SCHEMA.$defs.TriageSeverityV1.enum).toEqual([
      ...TRIAGE_SEVERITIES,
    ]);

    const actionVariants = TRIAGE_LIST_JSON_SCHEMA.$defs.TriageActionV1.oneOf;
    expect(actionVariants.map((variant) => variant.properties.type.const)).toEqual([
      'action_now',
      'set_status',
      'discuss',
    ]);
  });

  it('exports the TriageList namespace combining schema, normalizer, controller, HTML, and CSS', () => {
    expect(TriageList.schemaId).toBe(TRIAGE_LIST_SCHEMA_ID);
    expect(TriageList.schema).toBe(TRIAGE_LIST_JSON_SCHEMA);
    expect(TriageList.normalizeItem).toBe(normalizeTriageItem);
    expect(TriageList.createController).toBe(createTriageListController);
    expect(TriageList.renderHtml).toBe(renderTriageListHtml);
    expect(TriageList.getCss).toBe(getTriageListCss);
  });
});

describe('normalizeTriageItem', () => {
  it('normalizes flat aliases into external_ref while preserving existing fields', () => {
    const item: TriageItemV1 = {
      id: 'finding-1',
      issue_id: 'ISS-42',
      issue_url: 'https://example.org/issues/ISS-42',
      project: 'core-app',
      group: 'Security',
      title: 'Missing CSP header',
      summary: 'Add strict Content-Security-Policy.',
      severity: 'high',
      category: 'security',
      status: 'open',
      evidence: [
        {
          label: 'Response headers',
          href: 'https://example.org/runs/1',
          path: 'src/server/headers.ts',
          line: 18,
          image_url: 'https://example.org/img/csp.png',
        },
      ],
      thread_link: 'https://example.org/threads/9',
      meta: { source: 'scanner' },
    };

    const normalized = normalizeTriageItem(item);

    expect(normalized.external_ref).toEqual({
      system: 'issue',
      id: 'ISS-42',
      url: 'https://example.org/issues/ISS-42',
      project: 'core-app',
    });
    expect(normalized.issue_id).toBe('ISS-42');
    expect(normalized.issue_url).toBe('https://example.org/issues/ISS-42');
    expect(normalized.project).toBe('core-app');
    expect(normalized.group).toBe('Security');
    expect(normalized.severity).toBe('high');
    expect(normalized.category).toBe('security');
    expect(normalized.evidence).toEqual(item.evidence);
    expect(normalized.thread_link).toBe('https://example.org/threads/9');
    expect(normalized.meta).toEqual({ source: 'scanner' });
  });

  it('merges flat aliases into existing external_ref without overwriting explicit values', () => {
    const normalized = normalizeTriageItem({
      id: 'finding-2',
      external_ref: {
        system: 'github',
        id: 'org/repo#12',
      },
      issue_id: 'FALLBACK-99',
      issue_url: 'https://github.com/org/repo/issues/12',
      project: 'repo',
      title: 'Flaky integration test',
      status: 'needs_decision',
    });

    expect(normalized.external_ref).toEqual({
      system: 'github',
      id: 'org/repo#12',
      url: 'https://github.com/org/repo/issues/12',
      project: 'repo',
    });
  });

  it('strips unsafe URLs and prototype-pollution keys during normalization', () => {
    const rawMeta = JSON.parse(
      '{"safe":true,"__proto__":{"polluted":true},"constructor":"bad"}',
    ) as Record<string, unknown>;

    const normalized = normalizeTriageItem({
      id: 'finding-3',
      issue_id: 'ISS-99',
      issue_url: 'javascript:alert(1)',
      external_ref: {
        system: 'tracker',
        id: 'ISS-99',
        url: 'data:text/html,<script>alert(1)</script>',
      },
      title: 'Unsafe links test',
      status: 'open',
      thread_link: 'vbscript:msgbox(1)',
      evidence: [
        {
          label: 'Bad evidence',
          href: 'javascript:void(0)',
          image_url: 'data:image/svg+xml,<svg onload=alert(1)>',
          path: 'src/index.ts',
          line: 10,
        },
      ],
      meta: rawMeta,
    });

    expect(normalized.issue_url).toBeUndefined();
    expect(normalized.external_ref?.url).toBeUndefined();
    expect(normalized.thread_link).toBeUndefined();
    expect(normalized.evidence?.[0]?.href).toBeUndefined();
    expect(normalized.evidence?.[0]?.image_url).toBeUndefined();
    expect(normalized.evidence?.[0]?.path).toBe('src/index.ts');
    expect(normalized.meta).toEqual({ safe: true });
    expect(Object.prototype.hasOwnProperty.call(normalized.meta ?? {}, '__proto__')).toBe(
      false,
    );
  });
});

describe('createTriageListController', () => {
  const sampleItems: TriageItemV1[] = [
    {
      id: 'item-1',
      group: 'UI',
      title: 'Fix horizontal overflow on 360px viewport',
      severity: 'high',
      status: 'open',
    },
    {
      id: 'item-2',
      group: 'UI',
      title: 'Align status chips to right edge',
      severity: 'medium',
      status: 'needs_decision',
    },
    {
      id: 'item-3',
      title: 'Rotate stale webhook secret',
      severity: 'critical',
      status: 'in_progress',
    },
  ];

  it('hydrates persisted state from adapter.stateStore and groups items cleanly', () => {
    const stateStore = createMemoryStateStore<TriageListStateV1>({
      'triage-1': {
        selectedIds: ['item-1', 'non-existent'],
        statusOverrides: { 'item-2': 'fixed' },
        collapsedGroups: ['Ungrouped'],
      },
    });

    const adapter: SurfaceHostAdapterV1<TriageActionV1, TriageListStateV1> = {
      dispatch: vi.fn(),
      stateStore,
    };

    const controller = createTriageListController({
      surfaceId: 'triage-1',
      items: sampleItems,
      adapter,
    });

    expect(controller.getState()).toEqual({
      selectedIds: ['item-1'],
      statusOverrides: { 'item-2': 'fixed' },
      collapsedGroups: ['Ungrouped'],
    });

    const groups = controller.getGroups();
    expect(groups).toHaveLength(2);
    expect(groups[0]?.name).toBe('UI');
    expect(groups[0]?.collapsed).toBe(false);
    expect(groups[0]?.items.map((i) => i.id)).toEqual(['item-1', 'item-2']);
    expect(groups[0]?.items[1]?.status).toBe('fixed');

    expect(groups[1]?.name).toBe('Ungrouped');
    expect(groups[1]?.collapsed).toBe(true);
    expect(groups[1]?.items.map((i) => i.id)).toEqual(['item-3']);
  });

  it('supports async stateStore hydration via hydrate()', async () => {
    const asyncStore: SurfaceStateStoreV1<TriageListStateV1> = {
      async loadState() {
        return {
          selectedIds: ['item-3'],
          statusOverrides: { 'item-1': 'auto_fixed' },
          collapsedGroups: [],
        };
      },
      async saveState() {
        // no-op
      },
    };

    const controller = createTriageListController({
      surfaceId: 'triage-async',
      items: sampleItems,
      stateStore: asyncStore,
    });

    const hydrated = await controller.hydrate();
    expect(hydrated.selectedIds).toEqual(['item-3']);
    expect(controller.getItem('item-1')?.status).toBe('auto_fixed');
  });

  it('persists selection changes and dispatches set_status, action_now, and discuss actions', async () => {
    const stateStore = createMemoryStateStore<TriageListStateV1>();
    const dispatched: TriageActionV1[] = [];
    const adapter: SurfaceHostAdapterV1<TriageActionV1, TriageListStateV1> = {
      dispatch: vi.fn((action: TriageActionV1) => {
        dispatched.push(action);
        return { ok: true, status: 'accepted' as const };
      }),
    };

    const controller = createTriageListController({
      surfaceId: 'triage-2',
      items: sampleItems,
      adapter,
      stateStore,
    });

    const listener = vi.fn();
    const unsubscribe = controller.subscribe(listener);

    controller.toggleSelect('item-1');
    expect(controller.getState().selectedIds).toEqual(['item-1']);
    expect(stateStore.loadState('triage-2')?.selectedIds).toEqual(['item-1']);

    controller.selectAll('UI');
    expect(controller.getState().selectedIds).toEqual(['item-1', 'item-2']);

    const statusResult = await controller.setStatus(
      'item-1',
      'in_progress',
      'Starting fix now',
    );
    expect(statusResult).toEqual({ ok: true, status: 'accepted' });
    expect(controller.getItem('item-1')?.status).toBe('in_progress');
    expect(stateStore.loadState('triage-2')?.statusOverrides).toEqual({
      'item-1': 'in_progress',
    });

    const actionNowResult = await controller.actionNow(undefined, 'Batch fix');
    expect(actionNowResult).toEqual({ ok: true, status: 'accepted' });

    const explicitActionNow = await controller.actionNow(['item-3']);
    expect(explicitActionNow).toEqual({ ok: true, status: 'accepted' });

    const discussDraft = await controller.discuss('item-2', 'draft');
    expect(discussDraft).toEqual({ ok: true, status: 'accepted' });

    const discussSend = await controller.discuss('item-2', 'send');
    expect(discussSend).toEqual({ ok: true, status: 'accepted' });

    controller.clearSelection();
    expect(controller.getState().selectedIds).toEqual([]);

    const emptyActionNow = await controller.actionNow();
    expect(emptyActionNow).toMatchObject({ ok: false, status: 'ignored' });

    unsubscribe();
    expect(listener).toHaveBeenCalled();

    expect(dispatched).toEqual([
      {
        type: 'set_status',
        item_id: 'item-1',
        status: 'in_progress',
        note: 'Starting fix now',
      },
      {
        type: 'action_now',
        item_ids: ['item-1', 'item-2'],
        items: [
          expect.objectContaining({ id: 'item-1', status: 'in_progress' }),
          expect.objectContaining({ id: 'item-2', status: 'needs_decision' }),
        ],
        note: 'Batch fix',
      },
      {
        type: 'action_now',
        item_ids: ['item-3'],
        items: [expect.objectContaining({ id: 'item-3', status: 'in_progress' })],
      },
      {
        type: 'discuss',
        item_id: 'item-2',
        item: expect.objectContaining({ id: 'item-2', status: 'needs_decision' }),
        mode: 'draft',
      },
      {
        type: 'discuss',
        item_id: 'item-2',
        item: expect.objectContaining({ id: 'item-2', status: 'needs_decision' }),
        mode: 'send',
      },
    ]);
  });

  it('rolls back optimistic status and emits rejection notice when host rejects setStatus (F1)', async () => {
    const stateStore = createMemoryStateStore<TriageListStateV1>();
    const notices: unknown[] = [];
    const adapter: SurfaceHostAdapterV1<TriageActionV1, TriageListStateV1> = {
      dispatch: vi.fn(() => ({
        ok: false,
        status: 'error' as const,
        error: { code: 'FORBIDDEN', message: 'Not permitted' },
      })),
    };

    const controller = createTriageListController({
      surfaceId: 'triage-f1',
      items: sampleItems,
      adapter,
      stateStore,
      onStatusRejection: (notice) => notices.push(notice),
    });

    const result = await controller.setStatus('item-1', 'fixed');
    expect(result?.ok).toBe(false);
    expect(controller.getItem('item-1')?.status).toBe('open');
    expect(controller.getState().statusOverrides).toEqual({});
    expect(stateStore.loadState('triage-f1')?.statusOverrides).toBeUndefined();
    expect(notices).toEqual([
      expect.objectContaining({
        itemId: 'item-1',
        attemptedStatus: 'fixed',
        revertedStatus: 'open',
        message: 'Not permitted',
      }),
    ]);

    // Thrown error also rolls back and emits notice.
    const throwingController = createTriageListController({
      surfaceId: 'triage-f1-throw',
      items: sampleItems,
      adapter: {
        dispatch: async () => {
          throw new Error('Network down');
        },
      },
      stateStore,
      onStatusRejection: (notice) => notices.push(notice),
    });

    await expect(throwingController.setStatus('item-2', 'parked')).rejects.toThrow(
      'Network down',
    );
    expect(throwingController.getItem('item-2')?.status).toBe('needs_decision');
    expect(throwingController.getState().statusOverrides).toEqual({});
    expect(stateStore.loadState('triage-f1-throw')?.statusOverrides).toBeUndefined();
  });

  it('clears optimistic status overrides when server data confirms or supersedes state (F2)', async () => {
    const stateStore = createMemoryStateStore<TriageListStateV1>();
    const controller = createTriageListController({
      surfaceId: 'triage-f2',
      items: sampleItems,
      adapter: { dispatch: () => ({ ok: true, status: 'accepted' }) },
      stateStore,
    });

    await controller.setStatus('item-1', 'in_progress');
    await controller.setStatus('item-2', 'fixed');
    expect(controller.getState().statusOverrides).toEqual({
      'item-1': 'in_progress',
      'item-2': 'fixed',
    });

    // Server sends unchanged statuses: overrides remain pending.
    controller.setItems(sampleItems);
    expect(controller.getState().statusOverrides).toEqual({
      'item-1': 'in_progress',
      'item-2': 'fixed',
    });

    // Server confirms item-1 as in_progress and supersedes item-2 with parked.
    controller.setItems([
      { ...sampleItems[0]!, status: 'in_progress' },
      { ...sampleItems[1]!, status: 'parked' },
      sampleItems[2]!,
    ]);
    expect(controller.getState().statusOverrides).toEqual({});
    expect(controller.getItem('item-1')?.status).toBe('in_progress');
    expect(controller.getItem('item-2')?.status).toBe('parked');
    expect(stateStore.loadState('triage-f2')?.statusOverrides).toEqual({});
  });
});

describe('renderTriageListHtml & getTriageListCss', () => {
  it('strictly escapes untrusted HTML and blocks javascript: and data: URLs', () => {
    const html = renderTriageListHtml({
      surfaceId: 'surf" onclick="alert(1)',
      title: '<script>alert("xss")</script>',
      summary: 'Check <img src=x onerror=alert(1)>',
      items: [
        {
          id: 'xss-1',
          group: '<b>Group</b>',
          title: '<svg onload=alert(1)>Title</svg>',
          summary: 'Summary & "quotes" <script>',
          status: 'open',
          severity: 'critical',
          category: 'security"><script>',
          issue_id: 'ISS-1<script>',
          issue_url: 'javascript:alert(1)',
          thread_link: 'data:text/html,<script>alert(1)</script>',
          evidence: [
            {
              label: 'Malicious link',
              href: 'javascript:alert(2)',
              image_url: 'data:image/png;base64,AAAA',
              path: 'src/<bad>.ts',
              line: 7,
            },
            {
              label: 'Safe link',
              href: 'https://example.org/evidence/1',
              image_url: 'https://example.org/evidence/1.png',
            },
          ],
        },
      ],
      state: {
        selectedIds: ['xss-1'],
        statusOverrides: { 'xss-1': 'needs_decision' },
      },
    });

    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<svg');
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('data:text/html');
    expect(html).not.toContain('data:image/png');

    expect(html).toContain('data-as-surface-id="surf&quot; onclick=&quot;alert(1)"');
    expect(html).toContain('Check &lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
    expect(html).toContain('&lt;svg onload=alert(1)&gt;Title&lt;/svg&gt;');
    expect(html).toContain('href="https://example.org/evidence/1"');
    // S3: external agent images are blocked by default until host allowlists the origin.
    expect(html).not.toContain('src="https://example.org/evidence/1.png"');
    expect(html).toContain('data-as-image-blocked="true"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('as-triage-status--needs-decision');
    expect(html).toContain('Action now (1)');

    const htmlAllowlisted = renderTriageListHtml({
      items: [
        {
          id: 'img-1',
          title: 'Image test',
          status: 'open',
          evidence: [
            {
              label: 'Allowed shot',
              image_url: 'https://example.org/evidence/1.png',
            },
            {
              label: 'Other host shot',
              image_url: 'https://other.example/leak.png',
            },
          ],
        },
      ],
      allowedImageOrigins: ['https://example.org'],
    });
    expect(htmlAllowlisted).toContain('src="https://example.org/evidence/1.png"');
    expect(htmlAllowlisted).not.toContain('https://other.example/leak.png');
    expect(htmlAllowlisted).toContain('Image blocked: Other host shot');
  });

  it('renders hairline dividers between groups and omits collapsed group rows', () => {
    const html = renderTriageListHtml({
      items: [
        { id: 'a', group: 'Alpha', title: 'First', status: 'open' },
        { id: 'b', group: 'Beta', title: 'Second', status: 'fixed' },
      ],
      state: {
        collapsedGroups: ['Beta'],
      },
    });

    expect(html).toContain('<hr class="as-divider as-triage-divider" />');
    expect(html).toContain('First');
    expect(html).not.toContain('Second');
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('aria-expanded="false"');
  });

  it('provides --as-* tokenized CSS with mobile overflow protection and zero internal references', () => {
    const css = getTriageListCss();

    expect(css).toContain('var(--as-bg-surface)');
    expect(css).toContain('var(--as-border-hairline)');
    expect(css).toContain('var(--as-status-auto-fixed)');
    expect(css).toContain('var(--as-status-needs-decision)');
    expect(css).toContain('var(--as-severity-critical)');
    expect(css).toContain('min-width: 0;');
    expect(css).toContain('overflow-x: clip;');
    expect(css).toContain('overflow-wrap: anywhere;');
    expect(css).toContain('margin-inline-start: auto;');
    expect(css).toContain('@media (max-width: 480px)');
    expect(css).not.toContain('dynacom.dev');
    expect(css).not.toContain('t3.widget.v1');
  });

  it('preserves unknown status as raw escaped text with diagnostic and sanitizes invalid severity (F4)', () => {
    const payload = '"><img src=x onerror=alert(1)>';
    const diagnostics: unknown[] = [];
    const normalized = normalizeTriageItem(
      {
        id: 'xss-enum',
        title: 'Enum XSS',
        status: payload as TriageItemV1['status'],
        severity: payload as NonNullable<TriageItemV1['severity']>,
      },
      { onDiagnostic: (d) => diagnostics.push(d) },
    );

    expect(normalized.status).toBe(payload);
    expect(normalized.raw_status).toBe(payload);
    expect(normalized.severity).toBeUndefined();
    expect(diagnostics).toEqual([
      expect.objectContaining({
        code: 'UNKNOWN_STATUS',
        itemId: 'xss-enum',
        rawStatus: payload,
      }),
    ]);

    const html = renderTriageListHtml({
      items: [
        {
          id: 'xss-enum',
          title: 'Enum XSS',
          status: payload as TriageItemV1['status'],
          severity: payload as NonNullable<TriageItemV1['severity']>,
          evidence: [
            {
              label: 'Shot',
              image_url: 'https://example.org/shot.png',
            },
          ],
        },
      ],
      allowedImageOrigins: ['https://example.org'],
    });

    expect(html).not.toContain('<img src=x');
    expect(html).toContain('as-triage-status--unknown');
    expect(html).toContain('data-as-status="&quot;&gt;&lt;img src=x onerror=alert(1)&gt;"');
    expect(html).toContain('>&quot;&gt;&lt;img src=x onerror=alert(1)&gt;</span>');
    expect(html).toContain('referrerpolicy="no-referrer"');
  });

  it('ignores inherited Object.prototype keys as statusOverrides', () => {
    const controller = createTriageListController({
      surfaceId: 'proto-check',
      items: [
        { id: 'constructor', title: 'Ctor', status: 'open' },
        { id: '__proto__', title: 'Proto', status: 'open' },
        { id: 'toString', title: 'ToStr', status: 'open' },
      ],
    });

    expect(controller.getItem('constructor')?.status).toBe('open');
    expect(controller.getItem('__proto__')?.status).toBe('open');
    expect(controller.getItem('toString')?.status).toBe('open');
  });

  it('catches rejected saveState promises on fire-and-forget updates', async () => {
    const errors: unknown[] = [];
    const controller = createTriageListController({
      surfaceId: 'persist-err',
      items: [{ id: 'a', title: 'Item A', status: 'open' }],
      stateStore: {
        loadState: () => null,
        saveState: () => Promise.reject(new Error('disk full')),
      },
      onPersistenceError: (error) => {
        errors.push(error);
      },
    });

    controller.toggleSelect('a');
    await Promise.resolve();
    await Promise.resolve();

    expect(errors).toHaveLength(1);
    expect((errors[0] as Error).message).toBe('disk full');
  });

  it('recursively strips unsafe keys from meta and guards against cycles', () => {
    const nested: Record<string, unknown> = { ok: true };
    Object.defineProperty(nested, '__proto__', {
      value: { polluted: true },
      enumerable: true,
    });
    nested['constructor'] = { bad: true };
    nested['prototype'] = { bad: true };
    nested['self'] = nested;

    const normalized = normalizeTriageItem({
      id: 'meta-1',
      title: 'Meta test',
      status: 'open',
      meta: {
        nested,
        list: [nested, 'value'],
      },
    });

    const outNested = normalized.meta?.['nested'] as Record<string, unknown>;
    expect(outNested['ok']).toBe(true);
    expect(Object.hasOwn(outNested, '__proto__')).toBe(false);
    expect(Object.hasOwn(outNested, 'constructor')).toBe(false);
    expect(Object.hasOwn(outNested, 'prototype')).toBe(false);
    expect(outNested['self']).toBe(outNested);

    const outList = normalized.meta?.['list'] as unknown[];
    expect(outList[0]).toBe(outNested);
    expect(outList[1]).toBe('value');
  });
});
