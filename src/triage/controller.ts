import type {
  SurfaceDispatchResultV1,
  SurfaceHostAdapterV1,
  SurfaceStateStoreV1,
} from '../core/index.js';
import {
  isTriageStatus,
  normalizeTriageItem,
  type TriageActionV1,
  type TriageDiagnosticV1,
  type TriageDiscussModeV1,
  type TriageItemV1,
  type TriageListStateV1,
  type TriageStatusV1,
} from './types.js';

export interface TriageStatusRejectionNotice {
  readonly itemId: string;
  readonly attemptedStatus: TriageStatusV1;
  readonly revertedStatus: TriageStatusV1;
  readonly message: string;
  readonly result?: SurfaceDispatchResultV1;
  readonly error?: unknown;
}

export const DEFAULT_TRIAGE_GROUP = 'Ungrouped' as const;

export interface TriageGroupV1 {
  readonly name: string;
  readonly collapsed: boolean;
  readonly items: readonly TriageItemV1[];
}

export interface TriageActionNowOptions {
  readonly itemIds?: readonly string[];
  readonly note?: string;
}

export interface TriageListControllerOptions {
  readonly surfaceId: string;
  readonly items: readonly TriageItemV1[];
  readonly adapter?: SurfaceHostAdapterV1<TriageActionV1, TriageListStateV1>;
  readonly stateStore?: SurfaceStateStoreV1<TriageListStateV1>;
  readonly defaultGroup?: string;
  readonly onPersistenceError?: (error: unknown) => void;
  readonly onStatusRejection?: (notice: TriageStatusRejectionNotice) => void;
  readonly onDiagnostic?: (diagnostic: TriageDiagnosticV1) => void;
}

export interface TriageListController {
  readonly surfaceId: string;
  hydrate(): Promise<TriageListStateV1>;
  getState(): TriageListStateV1;
  getItems(): TriageItemV1[];
  getItem(itemId: string): TriageItemV1 | undefined;
  getGroups(): TriageGroupV1[];
  setItems(items: readonly TriageItemV1[]): void;
  toggleSelect(itemId: string): TriageListStateV1;
  selectAll(groupName?: string): TriageListStateV1;
  clearSelection(): TriageListStateV1;
  toggleGroup(groupName: string): TriageListStateV1;
  setStatus(
    itemId: string,
    status: TriageStatusV1,
    note?: string,
  ): Promise<SurfaceDispatchResultV1 | void>;
  actionNow(
    itemIdsOrOptions?: readonly string[] | TriageActionNowOptions,
    note?: string,
  ): Promise<SurfaceDispatchResultV1 | void>;
  discuss(
    itemId: string,
    mode?: TriageDiscussModeV1,
  ): Promise<SurfaceDispatchResultV1 | void>;
  subscribe(listener: (state: TriageListStateV1) => void): () => void;
}

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isPromiseLike<T>(value: unknown): value is PromiseLike<T> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

function dedupeStrings(values: readonly string[] | undefined): string[] {
  if (!Array.isArray(values)) {
    return [];
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (typeof value === 'string' && !seen.has(value)) {
      seen.add(value);
      result.push(value);
    }
  }
  return result;
}

function sanitizeStatusOverrides(
  overrides: Readonly<Record<string, unknown>> | undefined,
): Map<string, TriageStatusV1> {
  const clean = new Map<string, TriageStatusV1>();
  if (!overrides || typeof overrides !== 'object') {
    return clean;
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (UNSAFE_KEYS.has(key)) {
      continue;
    }
    if (isTriageStatus(value)) {
      clean.set(key, value);
    }
  }
  return clean;
}

function statusOverridesToRecord(
  overrides: ReadonlyMap<string, TriageStatusV1>,
): Record<string, TriageStatusV1> {
  const record: Record<string, TriageStatusV1> = {};
  for (const [key, value] of overrides.entries()) {
    if (UNSAFE_KEYS.has(key)) {
      continue;
    }
    record[key] = value;
  }
  return record;
}

function cloneState(state: {
  selectedIds: string[];
  statusOverrides: Map<string, TriageStatusV1>;
  collapsedGroups: string[];
}): TriageListStateV1 {
  return {
    selectedIds: [...state.selectedIds],
    statusOverrides: statusOverridesToRecord(state.statusOverrides),
    collapsedGroups: [...state.collapsedGroups],
  };
}

export function createTriageListController(
  options: TriageListControllerOptions,
): TriageListController {
  const { surfaceId, adapter, onPersistenceError, onStatusRejection, onDiagnostic } = options;
  const store = options.stateStore ?? adapter?.stateStore;
  const defaultGroup = options.defaultGroup?.trim() || DEFAULT_TRIAGE_GROUP;
  const normalizeOptions = onDiagnostic ? { onDiagnostic } : undefined;

  let normalizedItems: TriageItemV1[] = options.items.map((item) =>
    normalizeTriageItem(item, normalizeOptions),
  );
  let itemIdSet = new Set(normalizedItems.map((item) => item.id));
  let serverStatusById = new Map<string, TriageStatusV1>(
    normalizedItems.map((item) => [item.id, item.status]),
  );

  const state: {
    selectedIds: string[];
    statusOverrides: Map<string, TriageStatusV1>;
    collapsedGroups: string[];
  } = {
    selectedIds: [],
    statusOverrides: new Map(),
    collapsedGroups: [],
  };

  const listeners = new Set<(nextState: TriageListStateV1) => void>();

  function notify(): void {
    const snapshot = cloneState(state);
    for (const listener of listeners) {
      listener(snapshot);
    }
  }

  function applyHydratedState(
    loaded: Partial<TriageListStateV1> | null | undefined,
  ): TriageListStateV1 {
    if (!loaded || typeof loaded !== 'object') {
      return cloneState(state);
    }

    if (Array.isArray(loaded.selectedIds)) {
      state.selectedIds = dedupeStrings(loaded.selectedIds).filter((id) =>
        itemIdSet.has(id),
      );
    }

    if (loaded.statusOverrides && typeof loaded.statusOverrides === 'object') {
      state.statusOverrides = sanitizeStatusOverrides(loaded.statusOverrides);
    }

    if (Array.isArray(loaded.collapsedGroups)) {
      state.collapsedGroups = dedupeStrings(loaded.collapsedGroups);
    }

    notify();
    return cloneState(state);
  }

  function persistState(): Promise<void> | void {
    if (!store) {
      return;
    }
    return store.saveState(surfaceId, cloneState(state));
  }

  function persistStateFireAndForget(): void {
    try {
      const result = persistState();
      if (isPromiseLike<void>(result)) {
        void Promise.resolve(result).catch((error) => {
          onPersistenceError?.(error);
        });
      }
    } catch (error) {
      onPersistenceError?.(error);
    }
  }

  function toEffectiveItem(item: TriageItemV1): TriageItemV1 {
    const override = state.statusOverrides.get(item.id);
    if (override === undefined || override === item.status) {
      return item;
    }
    return {
      ...item,
      status: override,
    };
  }

  function resolveGroupName(item: TriageItemV1): string {
    const trimmed = item.group?.trim();
    return trimmed ? trimmed : defaultGroup;
  }

  // Kick off initial hydration synchronously when supported by the store.
  let pendingHydration: Promise<TriageListStateV1> | null = null;
  if (store) {
    const initial = store.loadState(surfaceId);
    if (isPromiseLike<TriageListStateV1 | null>(initial)) {
      pendingHydration = Promise.resolve(initial).then((loaded) =>
        applyHydratedState(loaded),
      );
    } else {
      applyHydratedState(initial);
    }
  }

  return {
    surfaceId,

    async hydrate(): Promise<TriageListStateV1> {
      if (pendingHydration) {
        const result = await pendingHydration;
        pendingHydration = null;
        return result;
      }
      if (!store) {
        return cloneState(state);
      }
      const loaded = await store.loadState(surfaceId);
      return applyHydratedState(loaded);
    },

    getState(): TriageListStateV1 {
      return cloneState(state);
    },

    getItems(): TriageItemV1[] {
      return normalizedItems.map(toEffectiveItem);
    },

    getItem(itemId: string): TriageItemV1 | undefined {
      const found = normalizedItems.find((item) => item.id === itemId);
      return found ? toEffectiveItem(found) : undefined;
    },

    getGroups(): TriageGroupV1[] {
      const collapsedSet = new Set(state.collapsedGroups);
      const groupMap = new Map<string, TriageItemV1[]>();

      for (const item of normalizedItems) {
        const groupName = resolveGroupName(item);
        let bucket = groupMap.get(groupName);
        if (!bucket) {
          bucket = [];
          groupMap.set(groupName, bucket);
        }
        bucket.push(toEffectiveItem(item));
      }

      const groups: TriageGroupV1[] = [];
      for (const [name, items] of groupMap.entries()) {
        groups.push({
          name,
          collapsed: collapsedSet.has(name),
          items,
        });
      }
      return groups;
    },

    setItems(items: readonly TriageItemV1[]): void {
      const previousServerStatuses = serverStatusById;
      normalizedItems = items.map((item) => normalizeTriageItem(item, normalizeOptions));
      itemIdSet = new Set(normalizedItems.map((item) => item.id));
      serverStatusById = new Map(normalizedItems.map((item) => [item.id, item.status]));
      state.selectedIds = state.selectedIds.filter((id) => itemIdSet.has(id));

      let overridesChanged = false;
      for (const overrideItemId of Array.from(state.statusOverrides.keys())) {
        if (!itemIdSet.has(overrideItemId)) {
          state.statusOverrides.delete(overrideItemId);
          overridesChanged = true;
          continue;
        }
        const overrideStatus = state.statusOverrides.get(overrideItemId);
        const nextServerStatus = serverStatusById.get(overrideItemId);
        const prevServerStatus = previousServerStatuses.get(overrideItemId);
        if (
          nextServerStatus === overrideStatus ||
          (prevServerStatus !== undefined && nextServerStatus !== prevServerStatus)
        ) {
          state.statusOverrides.delete(overrideItemId);
          overridesChanged = true;
        }
      }

      if (overridesChanged) {
        persistStateFireAndForget();
      }
      notify();
    },

    toggleSelect(itemId: string): TriageListStateV1 {
      if (!itemIdSet.has(itemId)) {
        return cloneState(state);
      }

      const index = state.selectedIds.indexOf(itemId);
      if (index >= 0) {
        state.selectedIds = state.selectedIds.filter((id) => id !== itemId);
      } else {
        state.selectedIds = [...state.selectedIds, itemId];
      }

      persistStateFireAndForget();
      notify();
      return cloneState(state);
    },

    selectAll(groupName?: string): TriageListStateV1 {
      if (groupName === undefined) {
        state.selectedIds = normalizedItems.map((item) => item.id);
      } else {
        const selected = new Set(state.selectedIds);
        for (const item of normalizedItems) {
          if (resolveGroupName(item) === groupName) {
            selected.add(item.id);
          }
        }
        state.selectedIds = Array.from(selected);
      }

      persistStateFireAndForget();
      notify();
      return cloneState(state);
    },

    clearSelection(): TriageListStateV1 {
      if (state.selectedIds.length === 0) {
        return cloneState(state);
      }
      state.selectedIds = [];
      persistStateFireAndForget();
      notify();
      return cloneState(state);
    },

    toggleGroup(groupName: string): TriageListStateV1 {
      const index = state.collapsedGroups.indexOf(groupName);
      if (index >= 0) {
        state.collapsedGroups = state.collapsedGroups.filter(
          (name) => name !== groupName,
        );
      } else {
        state.collapsedGroups = [...state.collapsedGroups, groupName];
      }

      persistStateFireAndForget();
      notify();
      return cloneState(state);
    },

    async setStatus(
      itemId: string,
      status: TriageStatusV1,
      note?: string,
    ): Promise<SurfaceDispatchResultV1 | void> {
      if (!itemIdSet.has(itemId) || !isTriageStatus(status)) {
        return {
          ok: false,
          status: 'ignored',
          error: {
            code: 'INVALID_SET_STATUS',
            message: `Cannot update status for triage item "${itemId}".`,
          },
        };
      }

      const targetItem = normalizedItems.find((item) => item.id === itemId)!;
      const hadPreviousOverride = state.statusOverrides.has(itemId);
      const previousOverride = state.statusOverrides.get(itemId);
      const revertedStatus = previousOverride ?? targetItem.status;

      const rollback = (): void => {
        if (hadPreviousOverride && previousOverride !== undefined) {
          state.statusOverrides.set(itemId, previousOverride);
        } else {
          state.statusOverrides.delete(itemId);
        }
        notify();
      };

      state.statusOverrides.set(itemId, status);
      notify();

      if (!adapter) {
        await persistState();
        return;
      }

      const action: TriageActionV1 =
        note !== undefined
          ? { type: 'set_status', item_id: itemId, status, note }
          : { type: 'set_status', item_id: itemId, status };

      let result: SurfaceDispatchResultV1 | void;
      try {
        result = await adapter.dispatch(action);
      } catch (error) {
        rollback();
        const message =
          error instanceof Error
            ? error.message
            : `Host rejected status change for triage item "${itemId}".`;
        onStatusRejection?.({
          itemId,
          attemptedStatus: status,
          revertedStatus,
          message,
          error,
        });
        throw error;
      }

      if (result && !result.ok) {
        rollback();
        onStatusRejection?.({
          itemId,
          attemptedStatus: status,
          revertedStatus,
          message:
            result.error?.message ??
            `Host rejected status change for triage item "${itemId}".`,
          result,
        });
        return result;
      }

      await persistState();
      return result;
    },

    async actionNow(
      itemIdsOrOptions?: readonly string[] | TriageActionNowOptions,
      note?: string,
    ): Promise<SurfaceDispatchResultV1 | void> {
      let requestedIds: readonly string[];
      let resolvedNote: string | undefined;

      if (Array.isArray(itemIdsOrOptions)) {
        requestedIds = itemIdsOrOptions;
        resolvedNote = note;
      } else if (itemIdsOrOptions && typeof itemIdsOrOptions === 'object') {
        const opts = itemIdsOrOptions as TriageActionNowOptions;
        requestedIds = opts.itemIds ?? state.selectedIds;
        resolvedNote = opts.note ?? note;
      } else {
        requestedIds = state.selectedIds;
        resolvedNote = note;
      }

      const uniqueIds = dedupeStrings(requestedIds);
      const effectiveItems: TriageItemV1[] = [];
      const resolvedIds: string[] = [];

      for (const id of uniqueIds) {
        const found = normalizedItems.find((item) => item.id === id);
        if (found) {
          resolvedIds.push(found.id);
          effectiveItems.push(toEffectiveItem(found));
        }
      }

      if (resolvedIds.length === 0) {
        return {
          ok: false,
          status: 'ignored',
          error: {
            code: 'NO_ITEMS_SELECTED',
            message: 'No triage items available for action_now.',
          },
        };
      }

      if (!adapter) {
        return;
      }

      const action: TriageActionV1 =
        resolvedNote !== undefined
          ? {
              type: 'action_now',
              item_ids: resolvedIds,
              items: effectiveItems,
              note: resolvedNote,
            }
          : {
              type: 'action_now',
              item_ids: resolvedIds,
              items: effectiveItems,
            };

      return await adapter.dispatch(action);
    },

    async discuss(
      itemId: string,
      mode: TriageDiscussModeV1 = 'draft',
    ): Promise<SurfaceDispatchResultV1 | void> {
      const found = normalizedItems.find((item) => item.id === itemId);
      if (!found) {
        return {
          ok: false,
          status: 'ignored',
          error: {
            code: 'ITEM_NOT_FOUND',
            message: `Triage item "${itemId}" was not found.`,
          },
        };
      }

      if (!adapter) {
        return;
      }

      const action: TriageActionV1 = {
        type: 'discuss',
        item_id: found.id,
        item: toEffectiveItem(found),
        mode,
      };

      return await adapter.dispatch(action);
    },

    subscribe(listener: (nextState: TriageListStateV1) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
