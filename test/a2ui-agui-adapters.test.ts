import { describe, expect, it, vi } from 'vitest';
import type {
  SurfaceActionEnvelopeV1,
  SurfaceHostAdapterV1,
} from '../src/core/index.js';
import {
  CHOICE_SURFACE_SCHEMA_ID,
  type ChoiceActionV1,
  type ChoiceSurfaceSpecV1,
} from '../src/choice/index.js';
import {
  TRIAGE_LIST_SCHEMA_ID,
  type TriageActionV1,
  type TriageItemV1,
} from '../src/triage/index.js';
import {
  A2UI_CATALOG_ID,
  A2UI_CHOICE_COMPONENT,
  A2UI_PROTOCOL_ID,
  A2UI_TRIAGE_COMPONENT,
  createA2uiActionDispatcher,
  parseA2uiUserAction,
  toA2uiChoiceMessages,
  toA2uiTriageMessages,
} from '../src/adapters/a2ui/index.js';
import {
  AG_UI_PROTOCOL_ID,
  AG_UI_RENDER_EVENT_NAME,
  createAgUiActionDispatcher,
  isSafeAgUiJsonPointer,
  parseAgUiSurfaceEvent,
  toAgUiChoiceEvents,
  toAgUiTriageEvents,
  validateAgUiStateDelta,
} from '../src/adapters/ag-ui/index.js';

const SAMPLE_TRIAGE_ITEMS: readonly TriageItemV1[] = [
  {
    id: 'item-1',
    title: 'Fix OAuth callback race',
    summary: 'Concurrent refresh tokens race on first login.',
    status: 'needs_decision',
    severity: 'high',
    category: 'security',
    issue_id: 'ISS-42',
    issue_url: 'https://example.org/issues/42',
    thread_link: 'https://example.org/threads/42',
    evidence: [
      {
        label: 'Safe log',
        href: 'https://example.org/logs/42',
        image_url: 'https://example.org/screens/42.png',
      },
      {
        label: 'Unsafe link',
        href: 'javascript:alert(1)',
        image_url: 'data:text/html,<script>alert(1)</script>',
      },
    ],
  },
  {
    id: 'item-2',
    title: 'Trim unused CSS rules',
    status: 'open',
    severity: 'low',
    issue_url: 'javascript:void(0)',
    thread_link: 'file:///etc/passwd',
  },
];

const SAMPLE_CHOICE_SPEC: ChoiceSurfaceSpecV1 = {
  schema: CHOICE_SURFACE_SCHEMA_ID,
  surface_id: 'choice-1',
  prompt: 'Select deployment strategy',
  description: 'Compare rollout options before proceeding.',
  selection_mode: 'single',
  allow_custom_note: true,
  options: [
    {
      id: 'opt-canary',
      label: 'Canary rollout',
      recommended: true,
      agent: {
        name: 'Planner',
        model: 'test-model',
        avatar_url: 'https://example.org/avatars/planner.png',
      },
      pros: ['Limits blast radius'],
      cons: ['Longer rollout window'],
      metrics: [{ label: 'ETA', value: '15m' }],
      artifacts: [
        {
          label: 'Runbook',
          href: 'https://example.org/runbook',
        },
        {
          label: 'Blocked link',
          href: 'javascript:alert(1)',
        },
      ],
    },
    {
      id: 'opt-bluegreen',
      label: 'Blue/green switch',
      agent: {
        name: 'Reviewer',
        avatar_url: 'data:image/svg+xml,<svg onload=alert(1)>',
      },
      artifacts: [
        {
          label: 'Local file',
          href: 'file:///tmp/secret',
          preview_text: 'Switch load balancer',
        },
      ],
    },
  ],
};

describe('A2UI protocol adapter', () => {
  it('emits surfaceUpdate, dataModelUpdate, and beginRendering for TriageList and filters unsafe URLs', () => {
    const messages = toA2uiTriageMessages('triage-main', SAMPLE_TRIAGE_ITEMS, {
      title: 'Release Triage',
      summary: '2 items require review',
      state: {
        selectedIds: ['item-1'],
        statusOverrides: { 'item-2': 'in_progress' },
      },
      allowedImageOrigins: ['https://example.org'],
    });

    expect(messages).toHaveLength(3);
    const [surfaceMsg, dataMsg, beginMsg] = messages;

    expect(surfaceMsg && 'surfaceUpdate' in surfaceMsg).toBe(true);
    expect(dataMsg && 'dataModelUpdate' in dataMsg).toBe(true);
    expect(beginMsg && 'beginRendering' in beginMsg).toBe(true);

    if (!surfaceMsg || !('surfaceUpdate' in surfaceMsg)) {
      throw new Error('Expected surfaceUpdate');
    }
    expect(surfaceMsg.surfaceUpdate.surfaceId).toBe('triage-main');
    expect(surfaceMsg.surfaceUpdate.components[0]?.id).toBe('root');
    expect(surfaceMsg.surfaceUpdate.components[0]?.component[A2UI_TRIAGE_COMPONENT]).toMatchObject({
      schema: TRIAGE_LIST_SCHEMA_ID,
      surfaceId: 'triage-main',
      title: 'Release Triage',
      children: ['triage-item-0-item-1', 'triage-item-1-item-2'],
    });

    if (!dataMsg || !('dataModelUpdate' in dataMsg)) {
      throw new Error('Expected dataModelUpdate');
    }
    expect(dataMsg.dataModelUpdate.path).toBe('/triage');
    const items = dataMsg.dataModelUpdate.contents['items'] as TriageItemV1[];
    expect(items).toHaveLength(2);
    expect(items[0]?.evidence?.[0]?.href).toBe('https://example.org/logs/42');
    expect(items[0]?.evidence?.[0]?.image_url).toBe('https://example.org/screens/42.png');
    expect(items[0]?.evidence?.[1]?.href).toBeUndefined();
    expect(items[0]?.evidence?.[1]?.image_url).toBeUndefined();
    expect(items[1]?.issue_url).toBeUndefined();
    expect(items[1]?.thread_link).toBeUndefined();

    if (!beginMsg || !('beginRendering' in beginMsg)) {
      throw new Error('Expected beginRendering');
    }
    expect(beginMsg.beginRendering).toEqual({
      surfaceId: 'triage-main',
      root: 'root',
      catalogId: A2UI_CATALOG_ID,
    });
  });

  it('emits A2UI messages for ChoiceSurface and strips unsafe URLs', () => {
    const messages = toA2uiChoiceMessages(SAMPLE_CHOICE_SPEC, {
      allowedImageOrigins: ['https://example.org'],
    });
    expect(messages).toHaveLength(3);

    const [surfaceMsg, dataMsg, beginMsg] = messages;
    if (!surfaceMsg || !('surfaceUpdate' in surfaceMsg)) {
      throw new Error('Expected surfaceUpdate');
    }
    expect(surfaceMsg.surfaceUpdate.surfaceId).toBe('choice-1');
    expect(surfaceMsg.surfaceUpdate.components[0]?.component[A2UI_CHOICE_COMPONENT]).toMatchObject({
      schema: CHOICE_SURFACE_SCHEMA_ID,
      surfaceId: 'choice-1',
      prompt: 'Select deployment strategy',
      selectionMode: 'single',
      allowCustomNote: true,
    });

    if (!dataMsg || !('dataModelUpdate' in dataMsg)) {
      throw new Error('Expected dataModelUpdate');
    }
    const options = dataMsg.dataModelUpdate.contents['options'] as ChoiceSurfaceSpecV1['options'];
    expect(options[0]?.agent?.avatar_url).toBe('https://example.org/avatars/planner.png');
    expect(options[0]?.artifacts?.[0]?.href).toBe('https://example.org/runbook');
    expect(options[0]?.artifacts?.[1]?.href).toBeUndefined();
    expect(options[1]?.agent?.avatar_url).toBeUndefined();
    expect(options[1]?.artifacts?.[0]?.href).toBeUndefined();

    if (!beginMsg || !('beginRendering' in beginMsg)) {
      throw new Error('Expected beginRendering');
    }
    expect(beginMsg.beginRendering.surfaceId).toBe('choice-1');
  });

  it('rejects unsafe surfaceIds and invalid ChoiceSurface specs when rendering A2UI', () => {
    expect(() => toA2uiTriageMessages('__proto__', SAMPLE_TRIAGE_ITEMS)).toThrow();
    expect(() => toA2uiTriageMessages('   ', SAMPLE_TRIAGE_ITEMS)).toThrow();
    expect(() =>
      toA2uiChoiceMessages({
        ...SAMPLE_CHOICE_SPEC,
        surface_id: '',
      }),
    ).toThrow();
  });

  it('parses and dispatches valid A2UI userAction payloads for triage and choice', async () => {
    const received: SurfaceActionEnvelopeV1<string, TriageActionV1 | ChoiceActionV1>[] = [];
    const hostAdapter: SurfaceHostAdapterV1<
      SurfaceActionEnvelopeV1<string, TriageActionV1 | ChoiceActionV1>
    > = {
      dispatch: vi.fn((action) => {
        received.push(action);
        return { ok: true, status: 'accepted' as const };
      }),
    };

    const dispatcher = createA2uiActionDispatcher(hostAdapter);

    const triageResult = await dispatcher.dispatch({
      userAction: {
        name: 'triage.set_status',
        surfaceId: 'triage-main',
        sourceComponentId: 'triage-item-0-item-1',
        timestamp: '2026-12-23T00:00:00.000Z',
        context: {
          item_id: 'item-1',
          status: 'fixed',
          note: 'Verified in staging',
        },
      },
    });

    expect(triageResult).toEqual({ ok: true, status: 'accepted' });
    expect(received[0]).toEqual({
      surfaceId: 'triage-main',
      type: 'triage.set_status',
      source: A2UI_PROTOCOL_ID,
      timestamp: '2026-12-23T00:00:00.000Z',
      metadata: { sourceComponentId: 'triage-item-0-item-1' },
      payload: {
        type: 'set_status',
        item_id: 'item-1',
        status: 'fixed',
        note: 'Verified in staging',
      },
    });

    const choiceResult = await dispatcher.dispatch({
      userAction: {
        name: 'choice.select_option',
        surfaceId: 'choice-1',
        context: {
          option_ids: ['opt-canary'],
          options: [SAMPLE_CHOICE_SPEC.options[0]],
          note: 'Proceed with canary',
        },
      },
    });

    expect(choiceResult.ok).toBe(true);
    expect(received[1]?.type).toBe('choice.select_option');
    const choicePayload = received[1]?.payload as Extract<
      ChoiceActionV1,
      { type: 'select_option' }
    >;
    expect(choicePayload.options[0]?.artifacts?.[1]?.href).toBeUndefined();
  });

  it('rejects malformed, unknown, and prototype-polluting A2UI userAction payloads', async () => {
    const dispatchSpy = vi.fn();
    const dispatcher = createA2uiActionDispatcher({ dispatch: dispatchSpy });

    const unknown = parseA2uiUserAction({
      userAction: { name: 'exec.shell', surfaceId: 's1', context: {} },
    });
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) {
      expect(unknown.error.code).toBe('UNKNOWN_ACTION');
    }

    const polluted = JSON.parse(
      '{"userAction":{"name":"triage.set_status","surfaceId":"s1","context":{"__proto__":{"polluted":true},"item_id":"i1","status":"fixed"}}}',
    ) as unknown;
    const pollutedResult = await dispatcher.dispatch(polluted);
    expect(pollutedResult.ok).toBe(false);
    expect(pollutedResult.error?.code).toBe('UNSAFE_PAYLOAD');
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();

    const badChoiceSurfaceMismatch = parseA2uiUserAction({
      userAction: {
        name: 'choice.dismiss',
        surfaceId: 'choice-1',
        context: { surface_id: 'choice-other' },
      },
    });
    expect(badChoiceSurfaceMismatch.ok).toBe(false);
    expect(dispatchSpy).not.toHaveBeenCalled();
  });
});

describe('AG-UI protocol adapter', () => {
  it('emits STATE_SNAPSHOT, STATE_DELTA, and CUSTOM events for TriageList and ChoiceSurface', () => {
    const triageEvents = toAgUiTriageEvents('team/triage~1', SAMPLE_TRIAGE_ITEMS, {
      selectedIds: ['item-1'],
      statusOverrides: { 'item-1': 'fixed' },
    });

    expect(triageEvents.map((e) => e.type)).toEqual([
      'STATE_SNAPSHOT',
      'STATE_DELTA',
      'CUSTOM',
    ]);

    const deltaEvent = triageEvents[1];
    if (!deltaEvent || deltaEvent.type !== 'STATE_DELTA') {
      throw new Error('Expected STATE_DELTA');
    }
    expect(deltaEvent.delta[0]?.path).toBe('/surfaces/team~1triage~01/state');
    expect(validateAgUiStateDelta(deltaEvent).ok).toBe(true);

    const customEvent = triageEvents[2];
    if (!customEvent || customEvent.type !== 'CUSTOM') {
      throw new Error('Expected CUSTOM');
    }
    expect(customEvent.name).toBe(AG_UI_RENDER_EVENT_NAME);
    const items = customEvent.value['items'] as TriageItemV1[];
    expect(items[0]?.evidence?.[1]?.href).toBeUndefined();
    expect(items[1]?.issue_url).toBeUndefined();

    const choiceEvents = toAgUiChoiceEvents(SAMPLE_CHOICE_SPEC, {
      selectedOptionIds: ['opt-canary'],
      comparedOptionIds: ['opt-canary', 'opt-bluegreen'],
    });
    expect(choiceEvents.map((e) => e.type)).toEqual([
      'STATE_SNAPSHOT',
      'STATE_DELTA',
      'CUSTOM',
    ]);

    const choiceCustom = choiceEvents[2];
    if (!choiceCustom || choiceCustom.type !== 'CUSTOM') {
      throw new Error('Expected CUSTOM');
    }
    const spec = choiceCustom.value['spec'] as ChoiceSurfaceSpecV1;
    expect(spec.options[0]?.artifacts?.[1]?.href).toBeUndefined();
    expect(spec.options[1]?.agent?.avatar_url).toBeUndefined();
  });

  it('blocks AG-UI CUSTOM events from invoking user actions and dispatches allowlisted TOOL_CALL_RESULT events', async () => {
    const envelopes: SurfaceActionEnvelopeV1<string, TriageActionV1 | ChoiceActionV1>[] = [];
    const customEvents: unknown[] = [];
    const dispatcher = createAgUiActionDispatcher(
      {
        dispatch(action) {
          envelopes.push(action);
        },
      },
      {
        allowedToolCallIds: new Set(['tc-99']),
        onCustomEvent(event) {
          customEvents.push(event);
        },
      },
    );

    const customDispatch = await dispatcher.dispatch({
      type: 'CUSTOM',
      name: 'agent-surfaces.action',
      timestamp: 1735000000000,
      value: {
        surfaceId: 'triage-1',
        action: {
          type: 'discuss',
          item_id: 'item-1',
          item: SAMPLE_TRIAGE_ITEMS[0],
          mode: 'send',
        },
      },
    });

    // S1: CUSTOM event from the agent stream must NEVER invoke adapter.dispatch.
    expect(customDispatch.ok).toBe(false);
    expect(customDispatch.status).toBe('ignored');
    expect(customDispatch.error?.code).toBe('UNTRUSTED_CUSTOM_EVENT');
    expect(envelopes).toHaveLength(0);
    expect(customEvents).toHaveLength(1);

    const toolCallDispatch = await dispatcher.dispatch({
      type: 'TOOL_CALL_RESULT',
      toolCallId: 'tc-99',
      content: JSON.stringify({
        surface_id: 'choice-1',
        type: 'request_revision',
        option_id: 'opt-canary',
        note: 'Add rollback metrics',
      }),
    });

    expect(toolCallDispatch.ok).toBe(true);
    expect(envelopes).toHaveLength(1);
    expect(envelopes[0]?.source).toBe(AG_UI_PROTOCOL_ID);
    expect(envelopes[0]?.type).toBe('choice.request_revision');
    expect(envelopes[0]?.metadata).toEqual({
      eventType: 'TOOL_CALL_RESULT',
      toolCallId: 'tc-99',
    });
  });

  it('rejects AG-UI CUSTOM action events with UNTRUSTED_CUSTOM_EVENT when no custom handler is set', async () => {
    const dispatchSpy = vi.fn();
    const dispatcher = createAgUiActionDispatcher({ dispatch: dispatchSpy });

    const event = {
      type: 'CUSTOM',
      name: 'agent-surfaces.action',
      value: {
        surfaceId: 'choice-1',
        action: {
          type: 'select_option',
          option_ids: ['opt-canary'],
          options: [SAMPLE_CHOICE_SPEC.options[0]],
        },
      },
    };

    const parsed = parseAgUiSurfaceEvent(event);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.error.code).toBe('UNTRUSTED_CUSTOM_EVENT');
    }

    const res = await dispatcher.dispatch(event);
    expect(res.ok).toBe(false);
    expect(res.status).toBe('error');
    expect(res.error?.code).toBe('UNTRUSTED_CUSTOM_EVENT');
    expect(dispatchSpy).not.toHaveBeenCalled();
  });

  it('blocks prototype pollution in JSON Patch paths, CUSTOM payloads, and TOOL_CALL_RESULT JSON', async () => {
    expect(isSafeAgUiJsonPointer('/surfaces/s1/state')).toBe(true);
    expect(isSafeAgUiJsonPointer('/__proto__/polluted')).toBe(false);
    expect(isSafeAgUiJsonPointer('/surfaces/s1/constructor/prototype')).toBe(false);
    expect(isSafeAgUiJsonPointer('/surfaces/prototype/x')).toBe(false);
    expect(isSafeAgUiJsonPointer('relative/path')).toBe(false);

    const unsafeDelta = validateAgUiStateDelta({
      type: 'STATE_DELTA',
      delta: [{ op: 'add', path: '/__proto__/polluted', value: true }],
    });
    expect(unsafeDelta.ok).toBe(false);
    if (!unsafeDelta.ok) {
      expect(unsafeDelta.error.code).toBe('UNSAFE_PATCH_PATH');
    }

    const unsafeFromDelta = validateAgUiStateDelta([
      { op: 'copy', from: '/surfaces/constructor/x', path: '/surfaces/s1/state' },
    ]);
    expect(unsafeFromDelta.ok).toBe(false);

    const parsedUnsafeDelta = parseAgUiSurfaceEvent({
      type: 'STATE_DELTA',
      delta: [{ op: 'replace', path: '/surfaces/s1/prototype/admin', value: true }],
    });
    expect(parsedUnsafeDelta.ok).toBe(false);
    if (!parsedUnsafeDelta.ok) {
      expect(parsedUnsafeDelta.error.code).toBe('UNSAFE_PATCH_PATH');
    }

    const dispatchSpy = vi.fn();
    const dispatcher = createAgUiActionDispatcher(
      { dispatch: dispatchSpy },
      { allowedToolCallIds: new Set(['tc-allowed']) },
    );

    const pollutedCustom = JSON.parse(
      '{"type":"CUSTOM","name":"agent-surfaces.action","value":{"surfaceId":"t1","__proto__":{"pwn":true},"action":{"type":"set_status","item_id":"i1","status":"fixed"}}}',
    ) as unknown;
    const customRes = await dispatcher.dispatch(pollutedCustom);
    expect(customRes.ok).toBe(false);
    expect(customRes.error?.code).toBe('UNSAFE_PAYLOAD');

    const pollutedToolResult = await dispatcher.dispatch({
      type: 'TOOL_CALL_RESULT',
      toolCallId: 'tc-allowed',
      content: '{"surface_id":"c1","type":"dismiss","constructor":{"prototype":{"pwn":true}}}',
    });
    expect(pollutedToolResult.ok).toBe(false);
    expect(pollutedToolResult.error?.code).toBe('UNSAFE_PAYLOAD');

    const invalidJsonToolResult = await dispatcher.dispatch({
      type: 'TOOL_CALL_RESULT',
      toolCallId: 'tc-allowed',
      content: '{not-valid-json',
    });
    expect(invalidJsonToolResult.ok).toBe(false);
    expect(invalidJsonToolResult.error?.code).toBe('MALFORMED_EVENT');

    expect(dispatchSpy).not.toHaveBeenCalled();
    expect(({} as Record<string, unknown>)['pwn']).toBeUndefined();
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });

  it('rejects forged AG-UI CUSTOM names and untrusted TOOL_CALL_RESULT events', async () => {
    const dispatchSpy = vi.fn();
    const dispatcherNoAllowlist = createAgUiActionDispatcher({ dispatch: dispatchSpy });

    const wrongCustomName = parseAgUiSurfaceEvent({
      type: 'CUSTOM',
      name: AG_UI_RENDER_EVENT_NAME,
      value: {
        surfaceId: 't1',
        action: { type: 'set_status', item_id: 'i1', status: 'fixed' },
      },
    });
    expect(wrongCustomName.ok).toBe(false);
    if (!wrongCustomName.ok) {
      expect(wrongCustomName.error.code).toBe('UNKNOWN_ACTION');
    }

    const noAllowlistRes = await dispatcherNoAllowlist.dispatch({
      type: 'TOOL_CALL_RESULT',
      toolCallId: 'tc-1',
      content: JSON.stringify({ surface_id: 'c1', type: 'dismiss' }),
    });
    expect(noAllowlistRes.ok).toBe(false);
    expect(noAllowlistRes.error?.code).toBe('UNTRUSTED_TOOL_CALL_RESULT');

    const missingToolCallId = parseAgUiSurfaceEvent(
      {
        type: 'TOOL_CALL_RESULT',
        content: JSON.stringify({ surface_id: 'c1', type: 'dismiss' }),
      },
      { allowedToolCallIds: new Set(['tc-1']) },
    );
    expect(missingToolCallId.ok).toBe(false);
    if (!missingToolCallId.ok) {
      expect(missingToolCallId.error.code).toBe('MALFORMED_EVENT');
    }

    const unregisteredToolCallId = parseAgUiSurfaceEvent(
      {
        type: 'TOOL_CALL_RESULT',
        toolCallId: 'tc-forged',
        content: JSON.stringify({ surface_id: 'c1', type: 'dismiss' }),
      },
      { allowedToolCallIds: (id) => id === 'tc-1' },
    );
    expect(unregisteredToolCallId.ok).toBe(false);
    if (!unregisteredToolCallId.ok) {
      expect(unregisteredToolCallId.error.code).toBe('UNTRUSTED_TOOL_CALL_RESULT');
    }

    expect(dispatchSpy).not.toHaveBeenCalled();
  });

  it('rejects ID mismatches and surface ID conflicts in A2UI and AG-UI actions', () => {
    const a2uiActionNowMismatch = parseA2uiUserAction({
      userAction: {
        name: 'triage.action_now',
        surfaceId: 's1',
        context: { item_ids: ['other'], items: [SAMPLE_TRIAGE_ITEMS[0]] },
      },
    });
    expect(a2uiActionNowMismatch.ok).toBe(false);

    const a2uiDiscussMismatch = parseA2uiUserAction({
      userAction: {
        name: 'triage.discuss',
        surfaceId: 's1',
        context: { item_id: 'other', item: SAMPLE_TRIAGE_ITEMS[0], mode: 'send' },
      },
    });
    expect(a2uiDiscussMismatch.ok).toBe(false);

    const a2uiSelectMismatch = parseA2uiUserAction({
      userAction: {
        name: 'choice.select_option',
        surfaceId: 'c1',
        context: { option_ids: ['other'], options: [SAMPLE_CHOICE_SPEC.options[0]] },
      },
    });
    expect(a2uiSelectMismatch.ok).toBe(false);

    const a2uiOuterConflict = parseA2uiUserAction({
      surfaceId: 'outer-s',
      userAction: {
        name: 'triage.set_status',
        surfaceId: 'inner-s',
        context: { item_id: 'i1', status: 'fixed' },
      },
    });
    expect(a2uiOuterConflict.ok).toBe(false);

    const agUiActionNowMismatch = parseAgUiSurfaceEvent({
      type: 'CUSTOM',
      name: 'agent-surfaces.action',
      value: {
        surfaceId: 's1',
        action: { type: 'action_now', item_ids: ['other'], items: [SAMPLE_TRIAGE_ITEMS[0]] },
      },
    });
    expect(agUiActionNowMismatch.ok).toBe(false);

    const agUiDiscussMismatch = parseAgUiSurfaceEvent({
      type: 'CUSTOM',
      name: 'agent-surfaces.action',
      value: {
        surfaceId: 's1',
        action: { type: 'discuss', item_id: 'other', item: SAMPLE_TRIAGE_ITEMS[0], mode: 'send' },
      },
    });
    expect(agUiDiscussMismatch.ok).toBe(false);

    const agUiSelectMismatch = parseAgUiSurfaceEvent({
      type: 'CUSTOM',
      name: 'agent-surfaces.action',
      value: {
        surfaceId: 'c1',
        action: {
          type: 'select_option',
          option_ids: ['other'],
          options: [SAMPLE_CHOICE_SPEC.options[0]],
        },
      },
    });
    expect(agUiSelectMismatch.ok).toBe(false);

    const agUiSurfaceConflict = parseAgUiSurfaceEvent({
      type: 'CUSTOM',
      name: 'agent-surfaces.action',
      value: {
        surfaceId: 's1',
        action: { type: 'dismiss', surface_id: 's2' },
      },
    });
    expect(agUiSurfaceConflict.ok).toBe(false);
  });

  it('rejects invalid timestamps, missing move/copy from paths, and unsafe URL patch values', () => {
    for (const badTimestamp of [1e20, -1e20, Number.NaN, Number.POSITIVE_INFINITY]) {
      const res = parseAgUiSurfaceEvent({
        type: 'CUSTOM',
        name: 'agent-surfaces.action',
        timestamp: badTimestamp,
        value: {
          surfaceId: 's1',
          action: { type: 'set_status', item_id: 'i1', status: 'fixed' },
        },
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe('MALFORMED_EVENT');
      }
    }

    const moveMissingFrom = validateAgUiStateDelta([
      { op: 'move', path: '/surfaces/s1/state' },
    ]);
    expect(moveMissingFrom.ok).toBe(false);

    const copyMissingFrom = validateAgUiStateDelta([
      { op: 'copy', path: '/surfaces/s1/state' },
    ]);
    expect(copyMissingFrom.ok).toBe(false);

    for (const field of ['href', 'url', 'issue_url', 'image_url', 'avatar_url', 'thread_link']) {
      const unsafeAdd = validateAgUiStateDelta([
        { op: 'add', path: `/surfaces/s1/${field}`, value: 'javascript:alert(1)' },
      ]);
      expect(unsafeAdd.ok).toBe(false);
      if (!unsafeAdd.ok) {
        expect(unsafeAdd.error.code).toBe('UNSAFE_URL');
      }

      const unsafeReplace = validateAgUiStateDelta([
        { op: 'replace', path: `/surfaces/s1/${field}`, value: 'data:text/html,<h1>xss</h1>' },
      ]);
      expect(unsafeReplace.ok).toBe(false);
    }

    const safeAdd = validateAgUiStateDelta([
      { op: 'add', path: '/surfaces/s1/href', value: 'https://example.org/safe' },
    ]);
    expect(safeAdd.ok).toBe(true);

    // S2: whole-object/array add/replace containing nested unsafe URLs must be rejected.
    const nestedUnsafePayloads = [
      {
        op: 'add',
        path: '/surfaces/s1/item',
        value: { id: 'i1', title: 'Evil', href: 'javascript:alert(1)' },
      },
      {
        op: 'add',
        path: '/surfaces/s1/item',
        value: {
          id: 'i2',
          title: 'Evil evidence',
          evidence: [{ label: 'Shot', image_url: 'data:text/html,<script>alert(1)</script>' }],
        },
      },
      {
        op: 'replace',
        path: '/surfaces/s1/state',
        value: {
          external_ref: { system: 'issue', id: '1', url: 'blob:https://example.org/1234' },
        },
      },
    ];
    for (const op of nestedUnsafePayloads) {
      const res = validateAgUiStateDelta([op]);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe('UNSAFE_URL');
      }
    }

    const nestedSafeObject = validateAgUiStateDelta([
      {
        op: 'add',
        path: '/surfaces/s1/item',
        value: {
          id: 'i3',
          title: 'Safe',
          href: 'https://example.org/doc',
          evidence: [{ label: 'Shot', image_url: 'https://example.org/shot.png' }],
        },
      },
    ]);
    expect(nestedSafeObject.ok).toBe(true);
  });
});
