import { describe, expect, it } from 'vitest';
import {
  CHOICE_ACTION_V1_JSON_SCHEMA,
  CHOICE_STATE_V1_JSON_SCHEMA,
  CHOICE_SURFACE_SCHEMA_ID,
  OPENUI_PROTOCOL_ID,
  TRIAGE_LIST_JSON_SCHEMA,
  TRIAGE_LIST_SCHEMA_ID,
  createA2uiActionDispatcher,
  createAgUiActionDispatcher,
  createChoiceController,
  createMemoryStateStore,
  createOpenUiActionBridge,
  createTriageListController,
  isSafeSurfaceUrl,
  normalizeTriageItem,
  renderChoiceSurfaceHtml,
  resolveSafeImageUrl,
  toA2uiChoiceMessages,
  toA2uiTriageMessages,
  toAgUiChoiceEvents,
  toAgUiTriageEvents,
  validateAgUiStateDelta,
  validateAgUiStateUrls,
  type ChoiceActionV1,
  type ChoiceStateV1,
  type ChoiceSurfaceSpecV1,
  type SurfaceDispatchResultV1,
  type SurfaceHostAdapterV1,
  type TriageActionV1,
  type TriageItemV1,
  type TriageListStateV1,
  type TriageStatusV1,
} from '../src/index.js';

function createChoiceSpec(): ChoiceSurfaceSpecV1 {
  return {
    schema: CHOICE_SURFACE_SCHEMA_ID,
    surface_id: 'choice-reg-1',
    prompt: 'Pick a plan',
    selection_mode: 'single',
    allow_custom_note: true,
    options: [
      {
        id: 'opt-a',
        label: 'Option Alpha',
        agent: {
          name: 'Agent A',
          avatar_url: 'https://cdn.example.org/avatars/a.png',
        },
      },
      {
        id: 'opt-b',
        label: 'Option Beta',
      },
    ],
  };
}

describe('PR #9 security and state-machine regressions', () => {
  describe('H1 & L2: URL parsing, backslash/userinfo rejection, and adapter image policy', () => {
    it('rejects backslash, userinfo, and origin-bypass URLs in resolveSafeImageUrl and isSafeSurfaceUrl', () => {
      const policy = { allowedImageOrigins: ['https://cdn.example.org'] };

      expect(resolveSafeImageUrl('https://evil.test\\@cdn.example.org/x.png', policy)).toBeNull();
      expect(resolveSafeImageUrl('https://evil.test\\\\@cdn.example.org/x.png', policy)).toBeNull();
      expect(resolveSafeImageUrl('https://cdn.example.org@evil.test/x.png', policy)).toBeNull();
      expect(resolveSafeImageUrl('https://cdn.example.org.evil.test/x.png', policy)).toBeNull();
      expect(resolveSafeImageUrl('https://user:pass@cdn.example.org/x.png', policy)).toBeNull();
      expect(resolveSafeImageUrl('https://cdn.example.org/x.png', policy)).toBe(
        'https://cdn.example.org/x.png',
      );

      expect(isSafeSurfaceUrl('https://evil.test\\@cdn.example.org/x.png')).toBe(false);
      expect(isSafeSurfaceUrl('https://cdn.example.org/safe\\path')).toBe(false);
    });

    it('enforces path-prefix allowlist entries without widening to the full origin', () => {
      const policy = { allowedImageOrigins: ['https://cdn.example.org/allowed/'] };

      expect(resolveSafeImageUrl('https://cdn.example.org/allowed/pic.png', policy)).toBe(
        'https://cdn.example.org/allowed/pic.png',
      );
      expect(resolveSafeImageUrl('https://cdn.example.org/other/pic.png', policy)).toBeNull();
      expect(resolveSafeImageUrl('https://cdn.example.org/allowed-evil/pic.png', policy)).toBeNull();
    });

    it('blocks external images by default in A2UI and AG-UI adapters unless allowlisted', () => {
      const triageItems: TriageItemV1[] = [
        {
          id: 'i1',
          title: 'Image item',
          status: 'open',
          evidence: [{ label: 'shot', image_url: 'https://cdn.example.org/shot.png' }],
        },
      ];
      const choiceSpec = createChoiceSpec();

      const a2uiTriageDefault = toA2uiTriageMessages('t1', triageItems);
      const a2uiTriageAllowed = toA2uiTriageMessages('t1', triageItems, {
        allowedImageOrigins: ['https://cdn.example.org'],
      });
      expect(JSON.stringify(a2uiTriageDefault)).not.toContain('cdn.example.org/shot.png');
      expect(JSON.stringify(a2uiTriageAllowed)).toContain('cdn.example.org/shot.png');

      const a2uiChoiceDefault = toA2uiChoiceMessages(choiceSpec);
      const a2uiChoiceAllowed = toA2uiChoiceMessages(choiceSpec, {
        allowedImageOrigins: ['https://cdn.example.org'],
      });
      expect(JSON.stringify(a2uiChoiceDefault)).not.toContain('cdn.example.org/avatars/a.png');
      expect(JSON.stringify(a2uiChoiceAllowed)).toContain('cdn.example.org/avatars/a.png');

      const aguiTriageDefault = toAgUiTriageEvents('t1', triageItems);
      const aguiTriageAllowed = toAgUiTriageEvents('t1', triageItems, undefined, {
        allowedImageOrigins: ['https://cdn.example.org'],
      });
      expect(JSON.stringify(aguiTriageDefault)).not.toContain('cdn.example.org/shot.png');
      expect(JSON.stringify(aguiTriageAllowed)).toContain('cdn.example.org/shot.png');

      const aguiChoiceDefault = toAgUiChoiceEvents(choiceSpec);
      const aguiChoiceAllowed = toAgUiChoiceEvents(choiceSpec, undefined, {
        allowedImageOrigins: ['https://cdn.example.org'],
      });
      expect(JSON.stringify(aguiChoiceDefault)).not.toContain('cdn.example.org/avatars/a.png');
      expect(JSON.stringify(aguiChoiceAllowed)).toContain('cdn.example.org/avatars/a.png');
    });
  });

  describe('H2, M2, L1: AG-UI patch security, deep nesting, camelCase/null/relative URLs', () => {
    it('rejects move and copy targeting URL fields or URL-containing parent containers', () => {
      const moveUrl = validateAgUiStateDelta([
        { op: 'move', from: '/stash', path: '/items/0/issue_url' },
      ]);
      expect(moveUrl.ok).toBe(false);
      if (!moveUrl.ok) expect(moveUrl.error.code).toBe('UNSAFE_URL');

      const copyUrl = validateAgUiStateDelta([
        { op: 'copy', from: '/stash', path: '/items/0/href' },
      ]);
      expect(copyUrl.ok).toBe(false);
      if (!copyUrl.ok) expect(copyUrl.error.code).toBe('UNSAFE_URL');

      const moveParent = validateAgUiStateDelta([
        { op: 'move', from: '/stash', path: '/items/0' },
      ]);
      expect(moveParent.ok).toBe(false);
      if (!moveParent.ok) expect(moveParent.error.code).toBe('UNSAFE_URL');
    });

    it('validates post-patch state URLs with validateAgUiStateUrls', () => {
      const safe = validateAgUiStateUrls({
        items: [{ id: 'i1', issue_url: 'https://example.org/1', threadLink: null }],
      });
      expect(safe.ok).toBe(true);

      const unsafe = validateAgUiStateUrls({
        items: [{ id: 'i1', threadLink: 'javascript:alert(1)' }],
      });
      expect(unsafe.ok).toBe(false);
      if (!unsafe.ok) expect(unsafe.error.code).toBe('UNSAFE_URL');
    });

    it('checks camelCase threadLink/avatarUrl, allows null and safe relative URLs, and handles deep nesting iteratively', () => {
      const badThreadLink = validateAgUiStateDelta([
        { op: 'replace', path: '/items/0/threadLink', value: 'javascript:alert(1)' },
      ]);
      expect(badThreadLink.ok).toBe(false);

      const badAvatarUrl = validateAgUiStateDelta([
        { op: 'replace', path: '/options/0/agent/avatarUrl', value: 'data:text/html,hi' },
      ]);
      expect(badAvatarUrl.ok).toBe(false);

      const nullableLink = validateAgUiStateDelta([
        { op: 'replace', path: '/items/0/thread_link', value: null },
      ]);
      expect(nullableLink.ok).toBe(true);

      const safeRelative = validateAgUiStateDelta([
        { op: 'replace', path: '/items/0/href', value: '/issues/123' },
      ]);
      expect(safeRelative.ok).toBe(true);

      let deep: Record<string, unknown> = { href: 'https://example.org/ok' };
      for (let i = 0; i < 20_000; i += 1) {
        deep = { next: deep };
      }
      const deepResult = validateAgUiStateDelta([
        { op: 'replace', path: '/meta', value: deep },
      ]);
      expect(deepResult.ok).toBe(false);
      if (!deepResult.ok) {
        expect(deepResult.error.code).toBe('UNSAFE_PAYLOAD');
      }
    });
  });

  describe('M1 & M4: AG-UI single-use surface-bound TOOL_CALL_RESULT and actionId propagation', () => {
    it('consumes allowlisted toolCallId on first dispatch and enforces surfaceId binding', async () => {
      const received: unknown[] = [];
      const dispatcher = createAgUiActionDispatcher(
        {
          dispatch(envelope) {
            received.push(envelope);
            return { ok: true, status: 'ok' };
          },
        },
        {
          allowedToolCallIds: new Map([['tc-once', 'choice-reg-1']]),
        },
      );

      const makeEvent = (surfaceId: string) => ({
        type: 'TOOL_CALL_RESULT',
        toolCallId: 'tc-once',
        content: JSON.stringify({
          type: 'choice.select_option',
          surfaceId,
          option_ids: ['opt-a'],
          options: [{ id: 'opt-a', label: 'Option Alpha' }],
          actionId: 'act-123',
        }),
      });

      // Wrong surfaceId is rejected and does not consume the token.
      const wrongSurface = await dispatcher.dispatch(makeEvent('other-surface'));
      expect(wrongSurface.ok).toBe(false);
      expect(received).toHaveLength(0);

      // Matching surfaceId succeeds and propagates actionId.
      const first = await dispatcher.dispatch(makeEvent('choice-reg-1'));
      expect(first.ok).toBe(true);
      expect(received).toHaveLength(1);
      expect(received[0]).toMatchObject({
        actionId: 'act-123',
        payload: { actionId: 'act-123' },
      });

      // Replay with the same toolCallId is rejected.
      const replay = await dispatcher.dispatch(makeEvent('choice-reg-1'));
      expect(replay.ok).toBe(false);
      expect(replay.error?.code).toBe('UNTRUSTED_TOOL_CALL_RESULT');
      expect(received).toHaveLength(1);
    });
  });

  describe('H3, H4, H5, L3: Triage state-machine overlap, persistence, baseStatus, and raw_status', () => {
    it('isolates overlapping status changes, persists only confirmed overrides, and drops stale overrides on reload', async () => {
      const resolvers: Array<(res: SurfaceDispatchResultV1) => void> = [];
      const store = createMemoryStateStore<TriageListStateV1>();
      const adapter: SurfaceHostAdapterV1<TriageActionV1, TriageListStateV1> = {
        dispatch() {
          return new Promise((resolve) => {
            resolvers.push(resolve);
          });
        },
      };

      const controller = createTriageListController({
        surfaceId: 'triage-reg-1',
        items: [{ id: 'i1', title: 'Item 1', status: 'open' }],
        adapter,
        stateStore: store,
      });

      const p1 = controller.setStatus('i1', 'in_progress');
      // Concurrent selection save while p1 is pending must NOT persist unconfirmed override.
      await controller.toggleSelect('i1');
      expect(store.loadState('triage-reg-1')?.statusOverrides).toEqual({});

      const p2 = controller.setStatus('i1', 'fixed');

      // First request rejected, second accepted.
      resolvers[0]!({ ok: false, status: 'error', error: { code: 'ERR', message: 'fail' } });
      resolvers[1]!({ ok: true, status: 'ok' });
      await Promise.all([p1, p2]);

      expect(controller.getItems()[0]?.status).toBe('fixed');
      expect(store.loadState('triage-reg-1')?.statusOverrides).toEqual({ i1: 'fixed' });
      expect(store.loadState('triage-reg-1')?.overrideBases).toEqual({ i1: 'open' });

      // Reload against newer server status ('parked') drops the stale override.
      const reloaded = createTriageListController({
        surfaceId: 'triage-reg-1',
        items: [{ id: 'i1', title: 'Item 1', status: 'parked' }],
        adapter,
        stateStore: store,
      });
      await reloaded.hydrate();
      expect(reloaded.getItems()[0]?.status).toBe('parked');
    });

    it('emits diagnostics for blank/non-string status and clears raw_status on transition to known status', async () => {
      const diagnostics: unknown[] = [];
      for (const badStatus of ['', '   ', null, 42]) {
        const normalized = normalizeTriageItem(
          { id: 'i1', title: 'T', status: badStatus as unknown as TriageStatusV1 },
          { onDiagnostic: (d) => diagnostics.push(d) },
        );
        expect(normalized.status).toBe('open');
      }
      expect(diagnostics).toHaveLength(4);

      const controller = createTriageListController({
        surfaceId: 'triage-raw-1',
        items: [{ id: 'i1', title: 'Unknown', status: 'vendor_triaged' as TriageStatusV1 }],
      });
      expect(controller.getItems()[0]?.raw_status).toBe('vendor_triaged');

      await controller.setStatus('i1', 'fixed');
      expect(controller.getItems()[0]?.status).toBe('fixed');
      expect(controller.getItems()[0]?.raw_status).toBeUndefined();
    });
  });

  describe('H6, M3, M4, L4: Choice controller conflict, draft note preservation, idempotency, timeout', () => {
    it('rejects a different in-flight confirmation with CONFIRMATION_IN_FLIGHT and preserves draft notes typed in flight', async () => {
      let resolveDispatch!: (res: SurfaceDispatchResultV1) => void;
      const dispatched: ChoiceActionV1[] = [];
      const host: SurfaceHostAdapterV1<ChoiceActionV1, ChoiceStateV1> = {
        dispatch(action) {
          dispatched.push(action);
          return new Promise((resolve) => {
            resolveDispatch = resolve;
          });
        },
      };

      const store = createMemoryStateStore<ChoiceStateV1>();
      const controller = createChoiceController({
        spec: createChoiceSpec(),
        host,
        stateStore: store,
      });

      await controller.selectOption('opt-a');
      await controller.setNote('sent note');
      const inFlight = controller.commitSelection();

      // User changes selection and types a newer note while request is in flight.
      await controller.selectOption('opt-b');
      await controller.setNote('newer draft note');
      const conflict = await controller.commitSelection();
      expect(conflict?.ok).toBe(false);
      expect(conflict?.error?.code).toBe('CONFIRMATION_IN_FLIGHT');

      resolveDispatch({ ok: true, status: 'ok' });
      await inFlight;

      const state = controller.getState();
      expect(state.selectedOptionIds).toEqual(['opt-b']);
      expect(state.note).toBe('newer draft note');
      expect(state.committed).toBe(false);
      expect(state.committedOptionIds).toEqual(['opt-a']);
      expect(state.committedNote).toBe('sent note');

      // Rendered HTML names the actually confirmed option.
      const html = renderChoiceSurfaceHtml(createChoiceSpec(), state);
      expect(html).toContain('data-confirmed="true"');
      expect(html).toContain('Option Alpha');

      // Hydrating in a new controller preserves committedOptionIds and committedNote.
      const reloaded = createChoiceController({
        spec: createChoiceSpec(),
        host,
        stateStore: store,
      });
      await reloaded.hydrate();
      expect(reloaded.getState().committedOptionIds).toEqual(['opt-a']);
      expect(reloaded.getState().committedNote).toBe('sent note');
    });

    it('recovers from a never-settling host promise when commitTimeoutMs is configured (L4)', async () => {
      const host: SurfaceHostAdapterV1<ChoiceActionV1, ChoiceStateV1> = {
        dispatch() {
          return new Promise(() => {
            // intentionally never resolves
          });
        },
      };

      const controller = createChoiceController({
        spec: createChoiceSpec(),
        host,
        commitTimeoutMs: 20,
      });

      await controller.selectOption('opt-a');
      const timedOut = await controller.commitSelection();
      expect(timedOut?.ok).toBe(false);
      expect(timedOut?.error?.code).toBe('CONFIRMATION_TIMEOUT');

      // Controller is not permanently deadlocked; another selection can be attempted.
      await controller.selectOption('opt-b');
      const retry = await controller.commitSelection();
      expect(retry?.error?.code).toBe('CONFIRMATION_TIMEOUT');
    });
  });

  describe('H7 & M4: Unknown-status items and actionId through OpenUI and A2UI bridges', () => {
    it('accepts unknown-status items on discuss/action_now and propagates actionId on select_option', async () => {
      const openUiActions: Array<TriageActionV1 | ChoiceActionV1> = [];
      const openUiTriageBridge = createOpenUiActionBridge({
        surfaceId: 't1',
        adapter: {
          dispatch(action) {
            openUiActions.push(action);
            return { ok: true, status: 'ok' };
          },
        },
      });

      const unknownItem: TriageItemV1 = {
        id: 'i1',
        title: 'Custom status',
        status: 'vendor_custom' as TriageStatusV1,
        raw_status: 'vendor_custom',
      };

      const openUiDiscuss = await openUiTriageBridge.dispatch({
        protocol: OPENUI_PROTOCOL_ID,
        surfaceId: 't1',
        schema: TRIAGE_LIST_SCHEMA_ID,
        action: { type: 'discuss', item_id: 'i1', item: unknownItem, mode: 'draft' },
      });
      expect(openUiDiscuss.ok).toBe(true);

      const openUiChoiceBridge = createOpenUiActionBridge({
        surfaceId: 'c1',
        adapter: {
          dispatch(action) {
            openUiActions.push(action);
            return { ok: true, status: 'ok' };
          },
        },
      });
      const openUiChoice = await openUiChoiceBridge.dispatch({
        protocol: OPENUI_PROTOCOL_ID,
        surfaceId: 'c1',
        schema: CHOICE_SURFACE_SCHEMA_ID,
        action: {
          type: 'select_option',
          surface_id: 'c1',
          option_ids: ['opt-a'],
          options: [{ id: 'opt-a', label: 'Alpha' }],
          actionId: 'openui-act-1',
        },
      });
      expect(openUiChoice.ok).toBe(true);
      expect(openUiActions.at(-1)).toMatchObject({ actionId: 'openui-act-1' });

      const a2uiEnvelopes: unknown[] = [];
      const a2uiDispatcher = createA2uiActionDispatcher({
        dispatch(envelope) {
          a2uiEnvelopes.push(envelope);
          return { ok: true, status: 'ok' };
        },
      });

      const a2uiDiscuss = await a2uiDispatcher.dispatch({
        userAction: {
          name: 'triage.discuss',
          surfaceId: 't1',
          context: { item_id: 'i1', item: unknownItem, mode: 'draft' },
        },
      });
      expect(a2uiDiscuss.ok).toBe(true);

      const a2uiSelect = await a2uiDispatcher.dispatch({
        userAction: {
          name: 'choice.select_option',
          surfaceId: 'c1',
          context: {
            option_ids: ['opt-a'],
            options: [{ id: 'opt-a', label: 'Alpha' }],
            actionId: 'a2ui-act-1',
          },
        },
      });
      expect(a2uiSelect.ok).toBe(true);
      expect(a2uiEnvelopes.at(-1)).toMatchObject({
        actionId: 'a2ui-act-1',
        payload: { actionId: 'a2ui-act-1' },
      });
    });
  });

  describe('M5: Published JSON schemas match real serialized outputs', () => {
    it('documents actionId, committedOptionIds, committedNote, raw_status, and overrideBases in schemas', async () => {
      const choiceActions: ChoiceActionV1[] = [];
      const choiceController = createChoiceController({
        spec: createChoiceSpec(),
        host: {
          dispatch(action) {
            choiceActions.push(action);
            return { ok: true, status: 'ok' };
          },
        },
      });
      await choiceController.selectOption('opt-a');
      await choiceController.commitSelection('ship it');

      const serializedChoiceState = JSON.parse(
        JSON.stringify(choiceController.getState()),
      ) as Record<string, unknown>;
      const choiceStateAllowedKeys = new Set(Object.keys(CHOICE_STATE_V1_JSON_SCHEMA.properties));
      for (const key of Object.keys(serializedChoiceState)) {
        expect(choiceStateAllowedKeys.has(key)).toBe(true);
      }

      const serializedChoiceAction = JSON.parse(JSON.stringify(choiceActions[0])) as Record<
        string,
        unknown
      >;
      const selectActionAllowedKeys = new Set(
        Object.keys(CHOICE_ACTION_V1_JSON_SCHEMA.oneOf[0].properties),
      );
      for (const key of Object.keys(serializedChoiceAction)) {
        expect(selectActionAllowedKeys.has(key)).toBe(true);
      }

      const triageStore = createMemoryStateStore<TriageListStateV1>();
      const triageController = createTriageListController({
        surfaceId: 't-schema',
        items: [{ id: 'i1', title: 'Item', status: 'vendor_custom' as TriageStatusV1 }],
        stateStore: triageStore,
      });
      const serializedItem = JSON.parse(JSON.stringify(triageController.getItems()[0])) as Record<
        string,
        unknown
      >;
      const triageItemAllowedKeys = new Set(
        Object.keys(TRIAGE_LIST_JSON_SCHEMA.$defs.TriageItemV1.properties),
      );
      for (const key of Object.keys(serializedItem)) {
        expect(triageItemAllowedKeys.has(key)).toBe(true);
      }

      await triageController.setStatus('i1', 'fixed');
      const serializedTriageState = JSON.parse(
        JSON.stringify(triageStore.loadState('t-schema')),
      ) as Record<string, unknown>;
      const triageStateAllowedKeys = new Set(
        Object.keys(TRIAGE_LIST_JSON_SCHEMA.$defs.TriageListStateV1.properties),
      );
      for (const key of Object.keys(serializedTriageState)) {
        expect(triageStateAllowedKeys.has(key)).toBe(true);
      }
    });
  });

  describe('H3 & M1 re-check regressions', () => {
    it('H3: ignores older out-of-order status acceptance after a newer change succeeds', async () => {
      const store = createMemoryStateStore<TriageListStateV1>();
      const resolvers: Array<(res: SurfaceDispatchResultV1) => void> = [];
      const controller = createTriageListController({
        surfaceId: 't-ooo',
        items: [{ id: 'i1', title: 'Item 1', status: 'open' }],
        stateStore: store,
        adapter: {
          dispatch: () =>
            new Promise<SurfaceDispatchResultV1>((resolve) => {
              resolvers.push(resolve);
            }),
        },
      });

      const p1 = controller.setStatus('i1', 'in_progress');
      const p2 = controller.setStatus('i1', 'fixed');
      expect(resolvers.length).toBe(2);

      // Newer change ('fixed') resolves first, older ('in_progress') resolves second.
      resolvers[1]!({ ok: true, status: 'ok' });
      await p2;
      resolvers[0]!({ ok: true, status: 'ok' });
      await p1;

      expect(controller.getItem('i1')?.status).toBe('fixed');
      expect(store.loadState('t-ooo')?.statusOverrides['i1']).toBe('fixed');
    });

    it('H3: keeps newer accepted status when server echoes earlier accepted status mid-flight', async () => {
      const store = createMemoryStateStore<TriageListStateV1>();
      const resolvers: Array<(res: SurfaceDispatchResultV1) => void> = [];
      const controller = createTriageListController({
        surfaceId: 't-echo',
        items: [{ id: 'i1', title: 'Item 1', status: 'open' }],
        stateStore: store,
        adapter: {
          dispatch: () =>
            new Promise<SurfaceDispatchResultV1>((resolve) => {
              resolvers.push(resolve);
            }),
        },
      });

      const p1 = controller.setStatus('i1', 'in_progress');
      const p2 = controller.setStatus('i1', 'fixed');

      // Host accepts 'in_progress' and server echoes 'in_progress' while 'fixed' is in flight.
      resolvers[0]!({ ok: true, status: 'ok' });
      await p1;
      controller.setItems([{ id: 'i1', title: 'Item 1', status: 'in_progress' }]);

      // Host then accepts 'fixed'.
      resolvers[1]!({ ok: true, status: 'ok' });
      await p2;

      expect(controller.getItem('i1')?.status).toBe('fixed');
      expect(store.loadState('t-echo')?.statusOverrides['i1']).toBe('fixed');
      expect(store.loadState('t-echo')?.overrideBases?.['i1']).toBe('in_progress');
    });

    it('M1: allowedToolCallIds predicate receives parsed surfaceId', async () => {
      const dispatched: unknown[] = [];
      const dispatcher = createAgUiActionDispatcher(
        {
          dispatch: async (env) => {
            dispatched.push(env);
            return { ok: true, status: 'ok' };
          },
        },
        {
          allowedToolCallIds: (toolCallId, surfaceId) =>
            toolCallId === 'tc-pred-1' && surfaceId === 'choice-pred',
        },
      );

      const goodEvent = {
        type: 'TOOL_CALL_RESULT',
        toolCallId: 'tc-pred-1',
        content: JSON.stringify({
          type: 'choice.select_option',
          surfaceId: 'choice-pred',
          option_ids: ['opt-a'],
          options: [{ id: 'opt-a', label: 'Option Alpha' }],
        }),
      };
      const badSurfaceEvent = {
        type: 'TOOL_CALL_RESULT',
        toolCallId: 'tc-pred-1',
        content: JSON.stringify({
          type: 'choice.select_option',
          surfaceId: 'other-surface',
          option_ids: ['opt-a'],
          options: [{ id: 'opt-a', label: 'Option Alpha' }],
        }),
      };

      const badRes = await dispatcher.dispatch(badSurfaceEvent);
      expect(badRes.ok).toBe(false);
      expect(badRes.error?.code).toBe('UNTRUSTED_TOOL_CALL_RESULT');

      const goodRes = await dispatcher.dispatch(goodEvent);
      expect(goodRes.ok).toBe(true);
      expect(dispatched.length).toBe(1);
    });
  });
});
