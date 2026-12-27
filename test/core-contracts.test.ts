import { describe, expect, it } from 'vitest';

import {
  CORE_JSON_SCHEMAS,
  JSON_SCHEMA_DRAFT_2020_12,
  SURFACE_ACTION_ENVELOPE_V1_JSON_SCHEMA,
  SURFACE_DISPATCH_ERROR_V1_JSON_SCHEMA,
  SURFACE_DISPATCH_RESULT_V1_JSON_SCHEMA,
  SURFACE_DISPATCH_STATUSES,
  SURFACE_HOST_CAPABILITIES_V1_JSON_SCHEMA,
  SURFACE_THEME_MODES,
  SURFACE_THEME_MODE_JSON_SCHEMA,
  createMemoryStateStore,
  createSurfaceActionEnvelope,
  isSafeSurfaceUrl,
  resolveSafeImageUrl,
  type SurfaceActionEnvelopeV1,
  type SurfaceDispatchResultV1,
  type SurfaceHostAdapterV1,
} from '../src/core/index.js';

interface DemoSurfaceState {
  selectedId?: string;
  expandedIds?: string[];
  filter?: {
    severity?: string;
    includeClosed?: boolean;
  };
}

describe('createMemoryStateStore', () => {
  it('returns null for unknown surfaces and merges partial patches on save', () => {
    const store = createMemoryStateStore<DemoSurfaceState>();

    expect(store.loadState('surface-1')).toBeNull();
    expect(store.listSurfaceIds()).toEqual([]);

    store.saveState('surface-1', { selectedId: 'item-1' });
    expect(store.loadState('surface-1')).toEqual({ selectedId: 'item-1' });

    store.saveState('surface-1', { expandedIds: ['item-1', 'item-2'] });
    expect(store.loadState('surface-1')).toEqual({
      selectedId: 'item-1',
      expandedIds: ['item-1', 'item-2'],
    });
    expect(store.listSurfaceIds()).toEqual(['surface-1']);
  });

  it('isolates state across surface IDs and supports initial state, delete, and clear', () => {
    const seed: Record<string, DemoSurfaceState> = {
      'surface-a': { selectedId: 'a1', expandedIds: ['a1'] },
    };
    const store = createMemoryStateStore<DemoSurfaceState>(seed);

    seed['surface-a']?.expandedIds?.push('mutated');
    expect(store.loadState('surface-a')).toEqual({
      selectedId: 'a1',
      expandedIds: ['a1'],
    });

    store.saveState('surface-b', { selectedId: 'b1' });
    expect(store.listSurfaceIds()).toEqual(['surface-a', 'surface-b']);

    expect(store.deleteState('surface-a')).toBe(true);
    expect(store.deleteState('surface-a')).toBe(false);
    expect(store.loadState('surface-a')).toBeNull();
    expect(store.loadState('surface-b')).toEqual({ selectedId: 'b1' });

    store.clear();
    expect(store.listSurfaceIds()).toEqual([]);
    expect(store.loadState('surface-b')).toBeNull();
  });

  it('clones loaded and saved values to prevent external mutation leaks', () => {
    const store = createMemoryStateStore<DemoSurfaceState>();
    const patch: Partial<DemoSurfaceState> = {
      expandedIds: ['row-1'],
      filter: { severity: 'high', includeClosed: false },
    };

    store.saveState('surface-1', patch);
    patch.expandedIds?.push('row-2');
    if (patch.filter) {
      patch.filter.severity = 'low';
    }

    const loaded = store.loadState('surface-1');
    expect(loaded).toEqual({
      expandedIds: ['row-1'],
      filter: { severity: 'high', includeClosed: false },
    });

    loaded?.expandedIds?.push('row-3');
    expect(store.loadState('surface-1')?.expandedIds).toEqual(['row-1']);
  });

  it('drops unsafe prototype keys and keeps state isolated after __proto__ payloads', () => {
    const store = createMemoryStateStore<Record<string, unknown>>();
    const topLevelPayload = JSON.parse('{"x":1,"__proto__":{"isAdmin":true}}') as Record<
      string,
      unknown
    >;
    const nestedPayload = JSON.parse(
      '{"nested":{"ok":true,"__proto__":{"isAdmin":true}}}',
    ) as Record<string, unknown>;

    store.saveState('surface-proto', { ...topLevelPayload, ...nestedPayload });
    const firstLoad = store.loadState('surface-proto');

    expect(firstLoad).toEqual({ x: 1, nested: { ok: true } });
    expect((firstLoad as Record<string, unknown>)['isAdmin']).toBeUndefined();
    expect(
      ((firstLoad as Record<string, unknown>)['nested'] as Record<string, unknown>)['isAdmin'],
    ).toBeUndefined();
    expect(({} as Record<string, unknown>)['isAdmin']).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(firstLoad, '__proto__')).toBe(false);

    if (firstLoad) {
      firstLoad['x'] = 999;
      (firstLoad['nested'] as Record<string, unknown>)['ok'] = false;
    }

    const secondLoad = store.loadState('surface-proto');
    expect(secondLoad).toEqual({ x: 1, nested: { ok: true } });
  });

  it('handles cyclic objects without throwing RangeError', () => {
    const store = createMemoryStateStore<Record<string, unknown>>();
    const cyclic: Record<string, unknown> = { name: 'node' };
    cyclic['self'] = cyclic;

    expect(() => store.saveState('surface-cyclic', cyclic)).not.toThrow();
    const loaded = store.loadState('surface-cyclic');
    expect(loaded?.['name']).toBe('node');
    expect(loaded?.['self']).toBe(loaded);
  });
});

describe('isSafeSurfaceUrl', () => {
  it('allows https, http, and mailto URLs', () => {
    expect(isSafeSurfaceUrl('https://example.org/docs')).toBe(true);
    expect(isSafeSurfaceUrl('http://example.org/path?a=1#top')).toBe(true);
    expect(isSafeSurfaceUrl('mailto:team@example.org')).toBe(true);
    expect(isSafeSurfaceUrl('  HTTPS://example.org  ')).toBe(true);
  });

  it('rejects unsafe schemes, relative paths, empty strings, and control characters', () => {
    expect(isSafeSurfaceUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeSurfaceUrl('JAVASCRIPT:alert(1)')).toBe(false);
    expect(isSafeSurfaceUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
    expect(isSafeSurfaceUrl('vbscript:msgbox(1)')).toBe(false);
    expect(isSafeSurfaceUrl('file:///etc/passwd')).toBe(false);
    expect(isSafeSurfaceUrl('/relative/path')).toBe(false);
    expect(isSafeSurfaceUrl('')).toBe(false);
    expect(isSafeSurfaceUrl('   ')).toBe(false);
    expect(isSafeSurfaceUrl('https://example.org/\nfoo')).toBe(false);
    expect(isSafeSurfaceUrl('java\tscript:alert(1)')).toBe(false);
    expect(isSafeSurfaceUrl('https://example.org/\u0000bad')).toBe(false);
  });

  it('rejects http(s) URLs without // and a non-empty host (mo-yy5ux5)', () => {
    for (const bad of [
      'https:/settings/delete',
      'https:/settings/delete?confirm=1',
      'https:settings',
      'https:settings/delete',
      'http:/x',
      'HTTPS:/x',
      'https:///path',
      'http://',
      'https://',
      'https://?q=1',
      'https://#frag',
      'https://   /path',
      'https://ex ample.com/ok',
      'https://user@',
      'https://:8080/path',
      'https:',
      'http:',
      'mailto:',
    ]) {
      expect(isSafeSurfaceUrl(bad), bad).toBe(false);
    }
    for (const ok of [
      'https://example.com/ok',
      'http://example.com/ok',
      'https://example.com:8443/path?a=1#b',
      'https://[::1]/ok',
      'mailto:team@example.org',
    ]) {
      expect(isSafeSurfaceUrl(ok), ok).toBe(true);
    }
  });

  it('passes 100% of shared vectors in vectors/url-safety.json (mo-lwaicn)', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const vectors = JSON.parse(
      readFileSync(resolve(process.cwd(), 'vectors/url-safety.json'), 'utf8'),
    ) as Array<{ name: string; url: string; safe: boolean }>;
    expect(vectors.length).toBeGreaterThan(0);
    for (const vec of vectors) {
      expect(isSafeSurfaceUrl(vec.url), `${vec.name}: ${JSON.stringify(vec.url)}`).toBe(vec.safe);
    }
  });

  it('trims URL spaces in linear time even with 100,000 internal spaces (mo-lwaicn B1)', () => {
    const adversarial = `https://example.org/${' '.repeat(100_000)}x`;
    const started = performance.now();
    expect(isSafeSurfaceUrl(adversarial)).toBe(true);
    expect(resolveSafeImageUrl(adversarial, { allowedImageOrigins: ['https://example.org'] })).toBe(
      `https://example.org/${'%20'.repeat(100_000)}x`,
    );
    const elapsedMs = performance.now() - started;
    expect(elapsedMs).toBeLessThan(250);
  });
});

describe('SurfaceHostAdapterV1 contract integration', () => {
  it('supports synchronous and asynchronous dispatch, openLink, capabilities, and stateStore', async () => {
    const stateStore = createMemoryStateStore<DemoSurfaceState>();
    const openedUrls: string[] = [];
    const dispatchedActions: SurfaceActionEnvelopeV1[] = [];

    const adapter: SurfaceHostAdapterV1<SurfaceActionEnvelopeV1, DemoSurfaceState> = {
      stateStore,
      capabilities: {
        supportsStateStore: true,
        supportsOpenLink: true,
        supportsStreaming: false,
        supportsThemeSync: true,
        themeMode: 'auto',
        protocols: ['openui', 'a2ui'],
        features: { inlineConfirm: true },
      },
      async dispatch(action): Promise<SurfaceDispatchResultV1> {
        dispatchedActions.push(action);
        if (action.type === 'select_item') {
          const itemId = String(action.payload?.['itemId'] ?? '');
          await stateStore.saveState(action.surfaceId, { selectedId: itemId });
          return {
            ok: true,
            status: 'ok',
            ...(action.actionId ? { actionId: action.actionId } : {}),
            data: { selectedId: itemId },
          };
        }
        return {
          ok: false,
          status: 'error',
          error: {
            code: 'UNSUPPORTED_ACTION',
            message: `Unsupported action: ${action.type}`,
            retryable: false,
          },
        };
      },
      openLink(url: string): void {
        openedUrls.push(url);
      },
    };

    const selectAction = createSurfaceActionEnvelope({
      surfaceId: 'triage-1',
      type: 'select_item',
      actionId: 'act-1',
      payload: { itemId: 'finding-42' },
    });

    const result = await adapter.dispatch(selectAction);
    expect(result).toEqual({
      ok: true,
      status: 'ok',
      actionId: 'act-1',
      data: { selectedId: 'finding-42' },
    });
    expect(await adapter.stateStore?.loadState('triage-1')).toEqual({
      selectedId: 'finding-42',
    });

    const errorResult = await adapter.dispatch(
      createSurfaceActionEnvelope({
        surfaceId: 'triage-1',
        type: 'unknown_action',
      }),
    );
    expect(errorResult?.ok).toBe(false);
    expect(errorResult?.error?.code).toBe('UNSUPPORTED_ACTION');

    await adapter.openLink?.('https://example.org/docs');
    expect(openedUrls).toEqual(['https://example.org/docs']);
    expect(dispatchedActions).toHaveLength(2);
    expect(adapter.capabilities?.themeMode).toBe('auto');
  });

  it('supports minimal void-returning synchronous adapters', () => {
    const seen: string[] = [];
    const minimalAdapter: SurfaceHostAdapterV1 = {
      dispatch(action) {
        seen.push(`${action.surfaceId}:${action.type}`);
      },
    };

    const result = minimalAdapter.dispatch({
      surfaceId: 'choice-1',
      type: 'submit',
    });
    expect(result).toBeUndefined();
    expect(seen).toEqual(['choice-1:submit']);
  });
});

describe('Core JSON Schemas', () => {
  it('exports Draft 2020-12 schemas for core envelope and capability contracts', () => {
    expect(SURFACE_THEME_MODES).toEqual(['dark', 'light', 'auto']);
    expect(SURFACE_DISPATCH_STATUSES).toEqual(['ok', 'accepted', 'ignored', 'error']);

    expect(CORE_JSON_SCHEMAS).toEqual({
      themeMode: SURFACE_THEME_MODE_JSON_SCHEMA,
      actionEnvelopeV1: SURFACE_ACTION_ENVELOPE_V1_JSON_SCHEMA,
      dispatchErrorV1: SURFACE_DISPATCH_ERROR_V1_JSON_SCHEMA,
      dispatchResultV1: SURFACE_DISPATCH_RESULT_V1_JSON_SCHEMA,
      hostCapabilitiesV1: SURFACE_HOST_CAPABILITIES_V1_JSON_SCHEMA,
    });

    for (const schema of Object.values(CORE_JSON_SCHEMAS)) {
      expect(schema.$schema).toBe(JSON_SCHEMA_DRAFT_2020_12);
      expect(schema.$id.startsWith('urn:ergondev:agent-surfaces:core:')).toBe(true);
    }

    expect(SURFACE_ACTION_ENVELOPE_V1_JSON_SCHEMA.required).toEqual(['surfaceId', 'type']);
    expect(SURFACE_DISPATCH_RESULT_V1_JSON_SCHEMA.required).toEqual(['ok']);
    expect(SURFACE_THEME_MODE_JSON_SCHEMA.enum).toEqual(['dark', 'light', 'auto']);
  });
});
