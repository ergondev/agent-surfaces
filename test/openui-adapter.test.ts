import { describe, expect, it, vi } from 'vitest';

import {
  CHOICE_ACTION_V1_JSON_SCHEMA,
  CHOICE_SURFACE_JSON_SCHEMA,
  CHOICE_SURFACE_SCHEMA_ID,
  getChoiceSurfaceCss,
  type ChoiceActionV1,
  type ChoiceSurfaceSpecV1,
} from '../src/choice/index.js';
import {
  getBaseTokensCss,
  type SurfaceHostAdapterV1,
} from '../src/core/index.js';
import {
  TRIAGE_LIST_JSON_SCHEMA,
  TRIAGE_LIST_SCHEMA_ID,
  getTriageListCss,
  type TriageActionV1,
  type TriageItemV1,
} from '../src/triage/index.js';
import {
  OPENUI_ADAPTER_METADATA,
  OPENUI_ADAPTER_VERSION,
  OPENUI_PROTOCOL_ID,
  OPENUI_SURFACE_COMPONENTS,
  createOpenUiActionBridge,
  createOpenUiCatalog,
  getOpenUiWrapperCss,
  renderOpenUiSurfaceDocument,
  validateOpenUiCssTokenOverrides,
  type OpenUiBridgeAction,
  type OpenUiSurfaceHeaderV1,
} from '../src/adapters/openui/index.js';

function createSampleTriageItem(overrides: Partial<TriageItemV1> = {}): TriageItemV1 {
  return {
    id: 'item-1',
    title: 'Fix CSP header',
    summary: 'Enforce strict script-src policy.',
    severity: 'high',
    category: 'security',
    status: 'open',
    group: 'Security',
    issue_id: 'SEC-101',
    issue_url: 'https://example.org/issues/SEC-101',
    ...overrides,
  };
}

function createSampleChoiceSpec(
  overrides: Partial<ChoiceSurfaceSpecV1> = {},
): ChoiceSurfaceSpecV1 {
  return {
    schema: CHOICE_SURFACE_SCHEMA_ID,
    surface_id: 'choice-1',
    prompt: 'Select deployment strategy',
    description: 'Compare canary and blue-green rollouts.',
    selection_mode: 'single',
    allow_custom_note: true,
    options: [
      {
        id: 'opt-canary',
        label: 'Canary rollout',
        recommended: true,
        summary: 'Gradual traffic shift with automated rollback.',
        pros: ['Low blast radius'],
        cons: ['Longer rollout window'],
      },
      {
        id: 'opt-blue-green',
        label: 'Blue-green cutover',
        summary: 'Instant switch between full environments.',
        pros: ['Fast cutover'],
        cons: ['Higher peak capacity'],
      },
    ],
    ...overrides,
  };
}

describe('@ergondev/agent-surfaces/adapters/openui catalog', () => {
  it('exports adapter metadata and declarative component specs for TriageList and ChoiceSurface', () => {
    expect(OPENUI_PROTOCOL_ID).toBe('openui');
    expect(OPENUI_ADAPTER_VERSION).toBe('0.1.0');
    expect(OPENUI_ADAPTER_METADATA).toEqual({
      id: 'adapters/openui',
      schemaVersion: OPENUI_ADAPTER_VERSION,
    });

    expect(OPENUI_SURFACE_COMPONENTS.TriageList.name).toBe('TriageList');
    expect(OPENUI_SURFACE_COMPONENTS.TriageList.schemaId).toBe(TRIAGE_LIST_SCHEMA_ID);
    expect(OPENUI_SURFACE_COMPONENTS.TriageList.jsonSchema).toBe(TRIAGE_LIST_JSON_SCHEMA);
    expect(OPENUI_SURFACE_COMPONENTS.TriageList.actionSchema).toBe(
      TRIAGE_LIST_JSON_SCHEMA.$defs.TriageActionV1,
    );
    expect(OPENUI_SURFACE_COMPONENTS.TriageList.actions).toEqual([
      'action_now',
      'set_status',
      'discuss',
    ]);

    expect(OPENUI_SURFACE_COMPONENTS.ChoiceSurface.name).toBe('ChoiceSurface');
    expect(OPENUI_SURFACE_COMPONENTS.ChoiceSurface.schemaId).toBe(CHOICE_SURFACE_SCHEMA_ID);
    expect(OPENUI_SURFACE_COMPONENTS.ChoiceSurface.jsonSchema).toBe(
      CHOICE_SURFACE_JSON_SCHEMA,
    );
    expect(OPENUI_SURFACE_COMPONENTS.ChoiceSurface.actionSchema).toBe(
      CHOICE_ACTION_V1_JSON_SCHEMA,
    );
    expect(OPENUI_SURFACE_COMPONENTS.ChoiceSurface.actions).toEqual([
      'select_option',
      'compare_toggle',
      'request_revision',
      'dismiss',
    ]);
  });

  it('resolves components and schemas by schemaId and rejects unknown or prototype keys', () => {
    const catalog = createOpenUiCatalog();

    expect(catalog.protocol).toBe('openui');
    expect(catalog.version).toBe(OPENUI_ADAPTER_VERSION);
    expect(catalog.components).toBe(OPENUI_SURFACE_COMPONENTS);
    expect(catalog.schemas[TRIAGE_LIST_SCHEMA_ID]).toBe(TRIAGE_LIST_JSON_SCHEMA);
    expect(catalog.schemas[CHOICE_SURFACE_SCHEMA_ID]).toBe(CHOICE_SURFACE_JSON_SCHEMA);

    expect(catalog.resolve(TRIAGE_LIST_SCHEMA_ID)).toBe(OPENUI_SURFACE_COMPONENTS.TriageList);
    expect(catalog.resolve(CHOICE_SURFACE_SCHEMA_ID)).toBe(
      OPENUI_SURFACE_COMPONENTS.ChoiceSurface,
    );
    expect(catalog.has(TRIAGE_LIST_SCHEMA_ID)).toBe(true);
    expect(catalog.has(CHOICE_SURFACE_SCHEMA_ID)).toBe(true);
    expect(catalog.list()).toHaveLength(2);

    expect(catalog.resolve('agent-surfaces.unknown.v1')).toBeUndefined();
    expect(catalog.resolve('toString')).toBeUndefined();
    expect(catalog.resolve('__proto__')).toBeUndefined();
    expect(catalog.has('constructor')).toBe(false);
  });
});

describe('renderOpenUiSurfaceDocument', () => {
  it('renders a self-contained TriageList OpenUI document with base + triage CSS and theme attribute', () => {
    const html = renderOpenUiSurfaceDocument(
      {
        protocol: 'openui',
        schema: TRIAGE_LIST_SCHEMA_ID,
        surfaceId: 'triage-main',
        payload: {
          title: 'Audit Findings <script>alert(1)</script>',
          items: [
            createSampleTriageItem({
              issue_url: 'javascript:alert(1)',
            }),
          ],
        },
        state: {
          selectedIds: ['item-1'],
        },
      },
      {
        theme: 'dark',
        tokenOverrides: {
          '--as-accent': '#10b981',
          '--as-radius-md': '12px',
        },
      },
    );

    expect(html).toContain('data-openui-protocol="openui"');
    expect(html).toContain(`data-openui-schema="${TRIAGE_LIST_SCHEMA_ID}"`);
    expect(html).toContain('data-as-theme="dark"');
    expect(html).toContain('data-as-surface-id="triage-main"');
    expect(html).toContain(getBaseTokensCss());
    expect(html).toContain(getTriageListCss());
    expect(html).toContain('--as-accent: #10b981;');
    expect(html).toContain('--as-radius-md: 12px;');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('javascript:alert(1)');
    expect(html).toContain('Action now (1)');
  });

  it('renders a self-contained ChoiceSurface OpenUI document with base + choice CSS and theme modes', () => {
    const spec = createSampleChoiceSpec({
      prompt: 'Choose <b>option</b>',
    });

    const autoHtml = renderOpenUiSurfaceDocument(spec);
    expect(autoHtml).toContain('data-as-theme="auto"');
    expect(autoHtml).toContain(`data-openui-schema="${CHOICE_SURFACE_SCHEMA_ID}"`);
    expect(autoHtml).toContain('data-as-surface-id="choice-1"');
    expect(autoHtml).toContain(getBaseTokensCss());
    expect(autoHtml).toContain(getChoiceSurfaceCss());
    expect(autoHtml).toContain('Choose &lt;b&gt;option&lt;/b&gt;');

    const lightHtml = renderOpenUiSurfaceDocument(
      {
        protocol: 'openui',
        schema: CHOICE_SURFACE_SCHEMA_ID,
        payload: spec,
        state: {
          selectedOptionIds: ['opt-canary'],
          comparedOptionIds: ['opt-canary', 'opt-blue-green'],
        },
      },
      { theme: 'light' },
    );

    expect(lightHtml).toContain('data-as-theme="light"');
    expect(lightHtml).toContain('Comparing 2 options');
    expect(lightHtml).toContain('as-choice-card--selected');
  });

  it('blocks CSS injection payloads and invalid token names in tokenOverrides', () => {
    expect(
      validateOpenUiCssTokenOverrides({
        '--as-accent': '#2563eb',
        '--as-font-size-sm': '0.875rem',
        '--as-bg-surface': 'rgb(15, 23, 42)',
      }),
    ).toEqual([
      ['--as-accent', '#2563eb'],
      ['--as-font-size-sm', '0.875rem'],
      ['--as-bg-surface', 'rgb(15, 23, 42)'],
    ]);

    const badNames = [
      'color',
      '--custom-accent',
      '--as_accent',
      '--AS-ACCENT',
      '--as-',
      '--as-accent;color:red',
    ];
    for (const name of badNames) {
      expect(() =>
        renderOpenUiSurfaceDocument(createSampleChoiceSpec(), {
          tokenOverrides: { [name]: '#000000' },
        }),
      ).toThrow();
    }

    const injectionValues = [
      '#000; background: red',
      'red } body { display: none',
      'red { color: blue }',
      '</style><script>alert(1)</script>',
      'url(https://evil.example/leak.png)',
      'URL("https://evil.example/leak.png")',
      'image-set("a.png" 1x, "b.png" 2x)',
      '-webkit-image-set(a.png 1x)',
      'image(a.png)',
      'src(a.png)',
      'rgb(1, 2, 3',
      'rgb(1, 2, 3))',
      '"quoted"',
      "'single-quoted'",
      '@import "https://evil.example/x.css"',
      '@charset "utf-8"',
      'expression(alert(1))',
      'javascript:alert(1)',
      '/* comment */ #000',
      '\\75 rl(https://evil.example/x)',
      '#000\nbackground: red',
      '   ',
    ];

    for (const payload of injectionValues) {
      expect(() =>
        renderOpenUiSurfaceDocument(createSampleChoiceSpec(), {
          tokenOverrides: { '--as-accent': payload },
        }),
      ).toThrow();
    }
  });

  it('rejects unsupported themes, protocols, schemas, and malformed payloads', () => {
    expect(() =>
      renderOpenUiSurfaceDocument(createSampleChoiceSpec(), {
        theme: 'sepia' as 'dark',
      }),
    ).toThrow(/theme/i);

    expect(() =>
      renderOpenUiSurfaceDocument({
        protocol: 'a2ui' as 'openui',
        schema: CHOICE_SURFACE_SCHEMA_ID,
        payload: createSampleChoiceSpec(),
      }),
    ).toThrow(/protocol/i);

    expect(() =>
      renderOpenUiSurfaceDocument({
        schema: 'agent-surfaces.unknown.v1',
        payload: {},
      } as unknown as ChoiceSurfaceSpecV1),
    ).toThrow(/Unsupported OpenUI surface schema/i);

    expect(() =>
      renderOpenUiSurfaceDocument({
        schema: TRIAGE_LIST_SCHEMA_ID,
        payload: { items: [{ id: '', title: 'Bad', status: 'open' }] },
      }),
    ).toThrow(/Invalid payload/i);

    // F4: unknown triage status must render as raw text with diagnostic instead of crashing.
    const diagnostics: unknown[] = [];
    const htmlWithUnknownStatus = renderOpenUiSurfaceDocument(
      {
        protocol: 'openui',
        schema: TRIAGE_LIST_SCHEMA_ID,
        payload: {
          items: [
            createSampleTriageItem({ id: 'known-1', status: 'open' }),
            createSampleTriageItem({
              id: 'unknown-1',
              status: 'blocked' as TriageItemV1['status'],
            }),
          ],
        },
      },
      {
        onDiagnostic: (d) => diagnostics.push(d),
      },
    );
    expect(htmlWithUnknownStatus).toContain('data-as-item-id="known-1"');
    expect(htmlWithUnknownStatus).toContain('data-as-item-id="unknown-1"');
    expect(htmlWithUnknownStatus).toContain('data-as-status="blocked"');
    expect(htmlWithUnknownStatus).toContain('as-triage-status--unknown');
    expect(diagnostics).toEqual([
      expect.objectContaining({
        code: 'UNKNOWN_STATUS',
        itemId: 'unknown-1',
        rawStatus: 'blocked',
      }),
    ]);
  });

  it('renders optional compact header fields from envelope and options with precedence', () => {
    const fromEnvelope = renderOpenUiSurfaceDocument({
      protocol: 'openui',
      schema: TRIAGE_LIST_SCHEMA_ID,
      title: 'Flat Title',
      subtitle: 'Flat Subtitle',
      scope: 'flat-scope',
      project: 'flat-project',
      header: {
        title: 'Header Title',
        scope: 'header-scope',
      },
      payload: {
        items: [createSampleTriageItem()],
      },
    });

    expect(fromEnvelope).toContain('<header class="as-openui-header">');
    expect(fromEnvelope).toContain('data-openui-header-field="title">Header Title</div>');
    expect(fromEnvelope).toContain('data-openui-header-field="subtitle">Flat Subtitle</div>');
    expect(fromEnvelope).toContain(
      'class="as-chip as-openui-header-scope" data-openui-header-field="scope">header-scope</span>',
    );
    expect(fromEnvelope).toContain(
      'class="as-chip as-openui-header-project" data-openui-header-field="project">flat-project</span>',
    );
    expect(fromEnvelope.indexOf('<header class="as-openui-header">')).toBeLessThan(
      fromEnvelope.indexOf('class="as-triage'),
    );

    const headerOverride: OpenUiSurfaceHeaderV1 = {
      title: 'Options Header Title',
      project: 'options-project',
    };
    const fromOptions = renderOpenUiSurfaceDocument(
      {
        protocol: 'openui',
        schema: CHOICE_SURFACE_SCHEMA_ID,
        title: 'Envelope Title',
        subtitle: 'Envelope Subtitle',
        scope: 'env-scope',
        payload: createSampleChoiceSpec(),
      },
      {
        header: headerOverride,
        subtitle: 'Options Flat Subtitle',
        scope: '   ',
      },
    );

    expect(fromOptions).toContain('data-openui-header-field="title">Options Header Title</div>');
    expect(fromOptions).toContain(
      'data-openui-header-field="subtitle">Options Flat Subtitle</div>',
    );
    expect(fromOptions).not.toContain('data-openui-header-field="scope"');
    expect(fromOptions).toContain('data-openui-header-field="project">options-project</span>');
  });

  it('does not duplicate title into wrapper header for bare triage documents', () => {
    const bareTriageHtml = renderOpenUiSurfaceDocument({
      schema: TRIAGE_LIST_SCHEMA_ID,
      title: 'Bare Triage Heading',
      items: [createSampleTriageItem()],
    });

    expect(bareTriageHtml).not.toContain('<header class="as-openui-header">');
    expect(bareTriageHtml.match(/Bare Triage Heading/g)).toHaveLength(1);
  });

  it('allows explicit empty or whitespace host options to suppress envelope header fields', () => {
    const suppressed = renderOpenUiSurfaceDocument(
      {
        protocol: 'openui',
        schema: TRIAGE_LIST_SCHEMA_ID,
        scope: 'env-scope',
        project: 'env-project',
        payload: { items: [createSampleTriageItem()] },
      },
      {
        scope: '   ',
        project: '',
      },
    );

    expect(suppressed).not.toContain('<header class="as-openui-header">');
    expect(suppressed).not.toContain('env-scope');
    expect(suppressed).not.toContain('env-project');
  });

  it('omits header element when header fields are absent or empty', () => {
    const html = renderOpenUiSurfaceDocument(createSampleChoiceSpec());
    expect(html).not.toContain('<header class="as-openui-header">');

    const whitespaceOnly = renderOpenUiSurfaceDocument(
      {
        protocol: 'openui',
        schema: TRIAGE_LIST_SCHEMA_ID,
        title: '   ',
        subtitle: '',
        scope: '  \t ',
        header: { project: '' },
        payload: { items: [createSampleTriageItem()] },
      },
      { title: '   ' },
    );
    expect(whitespaceOnly).not.toContain('<header class="as-openui-header">');
  });

  it('escapes HTML and XSS payloads in header fields', () => {
    const html = renderOpenUiSurfaceDocument(
      {
        protocol: 'openui',
        schema: CHOICE_SURFACE_SCHEMA_ID,
        payload: createSampleChoiceSpec(),
      },
      {
        header: {
          title: '<script>alert("xss")</script>',
          subtitle: `<img src=x onerror=alert('sub')>`,
          scope: `"scope" & <tag>`,
          project: `'project' <script>bad()</script>`,
        },
      },
    );

    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
    expect(html).toContain('&lt;img src=x onerror=alert(&#39;sub&#39;)&gt;');
    expect(html).toContain('&quot;scope&quot; &amp; &lt;tag&gt;');
    expect(html).toContain('&#39;project&#39; &lt;script&gt;bad()&lt;/script&gt;');
  });

  it('emits 360px responsive wrapper CSS without max-height scroll containers', () => {
    const css = getOpenUiWrapperCss();
    expect(css).toContain('.as-openui-surface');
    expect(css).toContain('min-width: 0;');
    expect(css).toContain('overflow-x: clip;');
    expect(css).toContain('overflow-wrap: anywhere;');
    expect(css).toContain('font-family: var(--as-font-sans);');
    expect(css).toContain('border: 1px solid var(--as-border-hairline);');
    expect(css).toContain('border-radius: var(--as-radius-sm, 6px);');
    expect(css).not.toContain('var(--as-border,');
    expect(css).not.toMatch(/max-height\s*:/i);
    expect(css).not.toMatch(/overflow-y\s*:\s*(?:auto|scroll)/i);

    const html = renderOpenUiSurfaceDocument(createSampleChoiceSpec());
    expect(html).toContain(css);
  });
});

describe('createOpenUiActionBridge', () => {
  it('dispatches validated TriageActionV1 messages and normalizes items', async () => {
    const dispatched: OpenUiBridgeAction[] = [];
    const adapter: SurfaceHostAdapterV1<OpenUiBridgeAction> = {
      dispatch: vi.fn((action: OpenUiBridgeAction) => {
        dispatched.push(action);
        return { ok: true, status: 'accepted' as const, actionId: 'act-1' };
      }),
    };

    const bridge = createOpenUiActionBridge({
      adapter,
      surfaceId: 'triage-surface-1',
    });

    const itemWithUnsafeUrl = createSampleTriageItem({
      issue_url: 'javascript:alert(1)',
    });

    const actionNowMsg = bridge.createMessage(TRIAGE_LIST_SCHEMA_ID, {
      type: 'action_now',
      item_ids: ['item-1'],
      items: [itemWithUnsafeUrl],
      note: 'Prioritize today',
    });

    const res1 = await bridge.dispatch(actionNowMsg);
    expect(res1).toEqual({ ok: true, status: 'accepted', actionId: 'act-1' });
    expect(dispatched).toHaveLength(1);
    const first = dispatched[0] as Extract<TriageActionV1, { type: 'action_now' }>;
    expect(first.type).toBe('action_now');
    expect(first.items[0]?.issue_url).toBeUndefined();

    const setStatusMsg = bridge.createMessage(TRIAGE_LIST_SCHEMA_ID, {
      type: 'set_status',
      item_id: 'item-1',
      status: 'fixed',
    });
    const res2 = await bridge.dispatch(setStatusMsg);
    expect(res2.ok).toBe(true);

    const discussMsg = bridge.createMessage(TRIAGE_LIST_SCHEMA_ID, {
      type: 'discuss',
      item_id: 'item-1',
      item: createSampleTriageItem(),
      mode: 'draft',
    });
    const res3 = await bridge.dispatch(discussMsg);
    expect(res3.ok).toBe(true);
    expect(dispatched).toHaveLength(3);
  });

  it('dispatches validated ChoiceActionV1 messages and defaults void adapter returns to ok', async () => {
    const dispatched: ChoiceActionV1[] = [];
    const adapter: SurfaceHostAdapterV1<ChoiceActionV1> = {
      dispatch: vi.fn((action) => {
        dispatched.push(action);
      }),
    };

    const bridge = createOpenUiActionBridge({
      adapter,
      surfaceId: 'choice-surface-1',
    });

    const selectMsg = bridge.createMessage(CHOICE_SURFACE_SCHEMA_ID, {
      type: 'select_option',
      surface_id: 'choice-surface-1',
      option_ids: ['opt-canary'],
      options: [{ id: 'opt-canary', label: 'Canary rollout' }],
      note: 'Looks safest',
    });
    expect(await bridge.dispatch(selectMsg)).toEqual({ ok: true, status: 'ok' });

    const compareMsg = bridge.createMessage(CHOICE_SURFACE_SCHEMA_ID, {
      type: 'compare_toggle',
      surface_id: 'choice-surface-1',
      option_ids: ['opt-canary', 'opt-blue-green'],
    });
    expect(await bridge.dispatch(compareMsg)).toEqual({ ok: true, status: 'ok' });

    const revisionMsg = bridge.createMessage(CHOICE_SURFACE_SCHEMA_ID, {
      type: 'request_revision',
      surface_id: 'choice-surface-1',
      option_id: 'opt-blue-green',
      note: 'Include rollback metrics',
    });
    expect(await bridge.dispatch(revisionMsg)).toEqual({ ok: true, status: 'ok' });

    const dismissMsg = bridge.createMessage(CHOICE_SURFACE_SCHEMA_ID, {
      type: 'dismiss',
      surface_id: 'choice-surface-1',
      reason: 'Defer to next sprint',
    });
    expect(await bridge.dispatch(dismissMsg)).toEqual({ ok: true, status: 'ok' });

    expect(dispatched.map((action) => action.type)).toEqual([
      'select_option',
      'compare_toggle',
      'request_revision',
      'dismiss',
    ]);
  });

  it('rejects malformed, mismatched, and unknown OpenUI action messages without invoking adapter', async () => {
    const dispatchSpy = vi.fn();
    const bridge = createOpenUiActionBridge({
      adapter: { dispatch: dispatchSpy },
      surfaceId: 'surface-42',
    });

    const invalidCases: Array<{ input: unknown; expectedCode: string }> = [
      { input: null, expectedCode: 'INVALID_OPENUI_MESSAGE' },
      {
        input: {
          protocol: 'a2ui',
          surfaceId: 'surface-42',
          schema: TRIAGE_LIST_SCHEMA_ID,
          action: { type: 'set_status', item_id: '1', status: 'fixed' },
        },
        expectedCode: 'INVALID_OPENUI_PROTOCOL',
      },
      {
        input: {
          protocol: 'openui',
          surfaceId: 'other-surface',
          schema: TRIAGE_LIST_SCHEMA_ID,
          action: { type: 'set_status', item_id: '1', status: 'fixed' },
        },
        expectedCode: 'SURFACE_ID_MISMATCH',
      },
      {
        input: {
          protocol: 'openui',
          surfaceId: 'surface-42',
          schema: 'agent-surfaces.unknown.v1',
          action: { type: 'noop' },
        },
        expectedCode: 'UNSUPPORTED_SCHEMA',
      },
      {
        input: {
          protocol: 'openui',
          surfaceId: 'surface-42',
          schema: TRIAGE_LIST_SCHEMA_ID,
          action: { type: 'delete_everything' },
        },
        expectedCode: 'UNKNOWN_ACTION_TYPE',
      },
      {
        input: {
          protocol: 'openui',
          surfaceId: 'surface-42',
          schema: TRIAGE_LIST_SCHEMA_ID,
          action: { type: 'set_status', item_id: 'item-1', status: 'bogus_status' },
        },
        expectedCode: 'INVALID_OPENUI_ACTION',
      },
      {
        input: {
          protocol: 'openui',
          surfaceId: 'surface-42',
          schema: CHOICE_SURFACE_SCHEMA_ID,
          action: {
            type: 'dismiss',
            surface_id: 'wrong-inner-id',
          },
        },
        expectedCode: 'SURFACE_ID_MISMATCH',
      },
      {
        input: {
          protocol: 'openui',
          surfaceId: 'surface-42',
          schema: CHOICE_SURFACE_SCHEMA_ID,
          action: {
            type: 'request_revision',
            surface_id: 'surface-42',
            option_id: 'opt-1',
            note: '   ',
          },
        },
        expectedCode: 'INVALID_OPENUI_ACTION',
      },
      {
        input: {
          protocol: 'openui',
          surfaceId: 'surface-42',
          schema: CHOICE_SURFACE_SCHEMA_ID,
          action: {
            type: 'unknown_choice_action',
            surface_id: 'surface-42',
          },
        },
        expectedCode: 'UNKNOWN_ACTION_TYPE',
      },
    ];

    for (const testCase of invalidCases) {
      const result = await bridge.dispatch(testCase.input);
      expect(result.ok).toBe(false);
      expect(result.status).toBe('error');
      expect(result.error?.code).toBe(testCase.expectedCode);
    }

    expect(dispatchSpy).not.toHaveBeenCalled();
  });

  it('sanitizes choice option URLs and recursively strips prototype-pollution keys from meta', async () => {
    const dispatched: ChoiceActionV1[] = [];
    const bridge = createOpenUiActionBridge({
      adapter: {
        dispatch: (action: ChoiceActionV1) => {
          dispatched.push(action);
        },
      },
      surfaceId: 'choice-sec-1',
    });

    const cyclic: Record<string, unknown> = { ok: true };
    cyclic['self'] = cyclic;
    const nested: Record<string, unknown> = { safe: 'yes' };
    Object.defineProperty(nested, '__proto__', { value: { polluted: true }, enumerable: true });
    nested['constructor'] = { bad: true };
    nested['prototype'] = { bad: true };

    const meta: Record<string, unknown> = { nested, cyclic };
    Object.defineProperty(meta, '__proto__', { value: { polluted: true }, enumerable: true });
    meta['constructor'] = { bad: true };
    meta['prototype'] = { bad: true };

    const res = await bridge.dispatch({
      protocol: 'openui',
      surfaceId: 'choice-sec-1',
      schema: CHOICE_SURFACE_SCHEMA_ID,
      action: {
        type: 'select_option',
        surface_id: 'choice-sec-1',
        option_ids: ['opt-1'],
        options: [
          {
            id: 'opt-1',
            label: 'Option 1',
            agent: { name: 'Bot', avatar_url: 'javascript:alert(1)' },
            artifacts: [
              { label: 'Bad', href: 'data:text/html,<script>alert(1)</script>' },
              { label: 'Good', href: 'https://example.org/doc' },
            ],
            meta,
          },
        ],
      },
    });

    expect(res).toEqual({ ok: true, status: 'ok' });
    const action = dispatched[0] as Extract<ChoiceActionV1, { type: 'select_option' }>;
    const opt = action.options[0]!;
    expect(opt.agent?.avatar_url).toBeUndefined();
    expect(opt.artifacts?.[0]?.href).toBeUndefined();
    expect(opt.artifacts?.[1]?.href).toBe('https://example.org/doc');
    expect(Object.prototype.hasOwnProperty.call(opt.meta, '__proto__')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(opt.meta, 'constructor')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(opt.meta, 'prototype')).toBe(false);
    const sanitizedNested = opt.meta?.['nested'] as Record<string, unknown>;
    expect(sanitizedNested['safe']).toBe('yes');
    expect(Object.prototype.hasOwnProperty.call(sanitizedNested, '__proto__')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(sanitizedNested, 'constructor')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(sanitizedNested, 'prototype')).toBe(false);
    const sanitizedCyclic = opt.meta?.['cyclic'] as Record<string, unknown>;
    expect(sanitizedCyclic['self']).toBe(sanitizedCyclic);
  });

  it('rejects mismatched ID/object payloads and handles malformed non-string inputs safely', async () => {
    const dispatchSpy = vi.fn();
    const bridge = createOpenUiActionBridge({
      adapter: { dispatch: dispatchSpy },
      surfaceId: 'surface-sec-2',
    });

    const cases: Array<{ input: unknown; expectedCode: string }> = [
      {
        input: {
          protocol: 'openui',
          surfaceId: 'surface-sec-2',
          schema: TRIAGE_LIST_SCHEMA_ID,
          action: {
            type: 'action_now',
            item_ids: ['item-2'],
            items: [createSampleTriageItem({ id: 'item-1' })],
          },
        },
        expectedCode: 'INVALID_OPENUI_ACTION',
      },
      {
        input: {
          protocol: 'openui',
          surfaceId: 'surface-sec-2',
          schema: TRIAGE_LIST_SCHEMA_ID,
          action: {
            type: 'discuss',
            item_id: 'item-2',
            item: createSampleTriageItem({ id: 'item-1' }),
            mode: 'draft',
          },
        },
        expectedCode: 'INVALID_OPENUI_ACTION',
      },
      {
        input: {
          protocol: 'openui',
          surfaceId: 'surface-sec-2',
          schema: CHOICE_SURFACE_SCHEMA_ID,
          action: {
            type: 'select_option',
            surface_id: 'surface-sec-2',
            option_ids: ['opt-2'],
            options: [{ id: 'opt-1', label: 'Option 1' }],
          },
        },
        expectedCode: 'INVALID_OPENUI_ACTION',
      },
      {
        input: {
          protocol: Object.create(null),
          surfaceId: 'surface-sec-2',
          schema: TRIAGE_LIST_SCHEMA_ID,
          action: { type: 'set_status', item_id: '1', status: 'fixed' },
        },
        expectedCode: 'INVALID_OPENUI_PROTOCOL',
      },
      {
        input: {
          protocol: 'openui',
          surfaceId: 'surface-sec-2',
          schema: TRIAGE_LIST_SCHEMA_ID,
          action: {
            type: 'discuss',
            item_id: 'item-1',
            item: {
              ...createSampleTriageItem({ id: 'item-1' }),
              evidence: [null],
            },
            mode: 'draft',
          },
        },
        expectedCode: 'INVALID_OPENUI_ACTION',
      },
      {
        input: {
          protocol: 'openui',
          surfaceId: 'surface-sec-2',
          schema: TRIAGE_LIST_SCHEMA_ID,
          action: {
            type: 'discuss',
            item_id: 'item-1',
            item: {
              ...createSampleTriageItem({ id: 'item-1' }),
              issue_id: 123,
            },
            mode: 'draft',
          },
        },
        expectedCode: 'INVALID_OPENUI_ACTION',
      },
    ];

    for (const testCase of cases) {
      const result = await bridge.dispatch(testCase.input);
      expect(result.ok).toBe(false);
      expect(result.status).toBe('error');
      expect(result.error?.code).toBe(testCase.expectedCode);
    }

    expect(dispatchSpy).not.toHaveBeenCalled();
  });
});
