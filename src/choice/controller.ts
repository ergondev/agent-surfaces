import {
  isSafeSurfaceUrl,
  type SurfaceDispatchResultV1,
  type SurfaceHostAdapterV1,
  type SurfaceStateStoreV1,
} from '../core/index.js';
import { renderChoiceSurfaceHtml } from './render.js';
import type {
  ChoiceActionV1,
  ChoiceOptionV1,
  ChoiceSelectionMode,
  ChoiceStateV1,
  ChoiceSurfaceSpecV1,
} from './types.js';

export type ChoiceStateListener = (state: ChoiceStateV1) => void;

export interface ChoiceControllerOptions {
  readonly spec: ChoiceSurfaceSpecV1;
  readonly host?: SurfaceHostAdapterV1<ChoiceActionV1, ChoiceStateV1>;
  readonly stateStore?: SurfaceStateStoreV1<ChoiceStateV1>;
  readonly initialState?: Partial<ChoiceStateV1>;
  readonly onStateChange?: ChoiceStateListener;
}

export interface ChoiceController {
  readonly spec: ChoiceSurfaceSpecV1;
  readonly selectionMode: ChoiceSelectionMode;
  getState(): ChoiceStateV1;
  hydrate(): Promise<ChoiceStateV1>;
  subscribe(listener: ChoiceStateListener): () => void;
  selectOption(optionId: string): Promise<ChoiceStateV1>;
  deselectOption(optionId: string): Promise<ChoiceStateV1>;
  toggleOption(optionId: string): Promise<ChoiceStateV1>;
  setSelectedOptionIds(optionIds: readonly string[]): Promise<ChoiceStateV1>;
  toggleCompare(optionId: string): Promise<SurfaceDispatchResultV1 | void>;
  setNote(note: string): Promise<ChoiceStateV1>;
  commitSelection(note?: string): Promise<SurfaceDispatchResultV1 | void>;
  requestRevision(optionId: string, note: string): Promise<SurfaceDispatchResultV1 | void>;
  dismiss(reason?: string): Promise<SurfaceDispatchResultV1 | void>;
  openArtifactLink(href: string): Promise<boolean>;
  renderHtml(): string;
}

function cloneState(state: ChoiceStateV1): ChoiceStateV1 {
  return {
    selectedOptionIds: [...state.selectedOptionIds],
    comparedOptionIds: [...state.comparedOptionIds],
    ...(state.note !== undefined ? { note: state.note } : {}),
    ...(state.committed !== undefined ? { committed: state.committed } : {}),
  };
}

function sanitizeOptionIds(
  ids: readonly string[] | undefined,
  validIds: ReadonlySet<string>,
  singleOnly: boolean,
): string[] {
  if (!Array.isArray(ids)) {
    return [];
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of ids) {
    if (typeof id !== 'string' || !validIds.has(id) || seen.has(id)) {
      continue;
    }
    seen.add(id);
    result.push(id);
    if (singleOnly) {
      break;
    }
  }
  return result;
}

function normalizeState(
  raw: Partial<ChoiceStateV1> | null | undefined,
  validIds: ReadonlySet<string>,
  mode: ChoiceSelectionMode,
): ChoiceStateV1 {
  const selectedOptionIds = sanitizeOptionIds(
    raw?.selectedOptionIds,
    validIds,
    mode === 'single',
  );
  const comparedOptionIds = sanitizeOptionIds(raw?.comparedOptionIds, validIds, false);

  return {
    selectedOptionIds,
    comparedOptionIds,
    ...(typeof raw?.note === 'string' ? { note: raw.note } : {}),
    ...(typeof raw?.committed === 'boolean' ? { committed: raw.committed } : {}),
  };
}

export function createChoiceController(options: ChoiceControllerOptions): ChoiceController {
  const { spec, host } = options;
  const store = options.stateStore ?? host?.stateStore;
  const selectionMode: ChoiceSelectionMode =
    spec.selection_mode === 'multiple' ? 'multiple' : 'single';

  const optionById = new Map<string, ChoiceOptionV1>();
  for (const option of spec.options) {
    if (optionById.has(option.id)) {
      throw new Error(`Duplicate choice option id: ${option.id}`);
    }
    optionById.set(option.id, option);
  }
  const validOptionIds = new Set(optionById.keys());

  let state: ChoiceStateV1 = normalizeState(options.initialState, validOptionIds, selectionMode);

  const listeners = new Set<ChoiceStateListener>();
  if (options.onStateChange) {
    listeners.add(options.onStateChange);
  }

  function notify(): void {
    const snapshot = cloneState(state);
    for (const listener of listeners) {
      listener(snapshot);
    }
  }

  async function persistAndNotify(next: ChoiceStateV1): Promise<ChoiceStateV1> {
    state = next;
    if (store) {
      await store.saveState(spec.surface_id, cloneState(state));
    }
    notify();
    return cloneState(state);
  }

  async function hydrate(): Promise<ChoiceStateV1> {
    if (!store) {
      return cloneState(state);
    }
    const stored = await store.loadState(spec.surface_id);
    if (stored === null) {
      return cloneState(state);
    }
    state = normalizeState(stored, validOptionIds, selectionMode);
    notify();
    return cloneState(state);
  }

  async function setSelectedOptionIds(optionIds: readonly string[]): Promise<ChoiceStateV1> {
    const nextSelected = sanitizeOptionIds(optionIds, validOptionIds, selectionMode === 'single');
    const nextState: ChoiceStateV1 = {
      ...state,
      selectedOptionIds: nextSelected,
      ...(state.committed ? { committed: false } : {}),
    };
    return persistAndNotify(nextState);
  }

  async function selectOption(optionId: string): Promise<ChoiceStateV1> {
    if (!validOptionIds.has(optionId)) {
      return cloneState(state);
    }
    if (selectionMode === 'single') {
      return setSelectedOptionIds([optionId]);
    }
    if (state.selectedOptionIds.includes(optionId)) {
      return cloneState(state);
    }
    return setSelectedOptionIds([...state.selectedOptionIds, optionId]);
  }

  async function deselectOption(optionId: string): Promise<ChoiceStateV1> {
    if (!state.selectedOptionIds.includes(optionId)) {
      return cloneState(state);
    }
    return setSelectedOptionIds(state.selectedOptionIds.filter((id) => id !== optionId));
  }

  async function toggleOption(optionId: string): Promise<ChoiceStateV1> {
    if (!validOptionIds.has(optionId)) {
      return cloneState(state);
    }
    if (state.selectedOptionIds.includes(optionId)) {
      return deselectOption(optionId);
    }
    return selectOption(optionId);
  }

  async function toggleCompare(optionId: string): Promise<SurfaceDispatchResultV1 | void> {
    if (!validOptionIds.has(optionId)) {
      return {
        ok: false,
        status: 'ignored',
        error: {
          code: 'UNKNOWN_OPTION',
          message: `Unknown choice option: ${optionId}`,
          retryable: false,
        },
      };
    }

    const exists = state.comparedOptionIds.includes(optionId);
    const nextCompared = exists
      ? state.comparedOptionIds.filter((id) => id !== optionId)
      : [...state.comparedOptionIds, optionId];

    await persistAndNotify({
      ...state,
      comparedOptionIds: nextCompared,
    });

    const action: ChoiceActionV1 = {
      type: 'compare_toggle',
      surface_id: spec.surface_id,
      option_ids: [...nextCompared],
    };

    return host?.dispatch(action);
  }

  async function setNote(note: string): Promise<ChoiceStateV1> {
    return persistAndNotify({
      ...state,
      note,
    });
  }

  async function commitSelection(note?: string): Promise<SurfaceDispatchResultV1 | void> {
    const selectedOptions: ChoiceOptionV1[] = [];
    for (const id of state.selectedOptionIds) {
      const option = optionById.get(id);
      if (option) {
        selectedOptions.push(option);
      }
    }

    if (selectedOptions.length === 0) {
      return {
        ok: false,
        status: 'ignored',
        error: {
          code: 'NO_OPTION_SELECTED',
          message: 'At least one option must be selected before committing.',
          retryable: false,
        },
      };
    }

    const resolvedNote = note !== undefined ? note : state.note;
    const action: ChoiceActionV1 = {
      type: 'select_option',
      surface_id: spec.surface_id,
      option_ids: selectedOptions.map((option) => option.id),
      options: selectedOptions,
      ...(resolvedNote !== undefined ? { note: resolvedNote } : {}),
    };

    const result = host ? await host.dispatch(action) : undefined;
    if (result && !result.ok) {
      return result;
    }

    const nextState: ChoiceStateV1 = {
      ...state,
      committed: true,
      ...(resolvedNote !== undefined ? { note: resolvedNote } : {}),
    };
    await persistAndNotify(nextState);

    return result;
  }

  async function requestRevision(
    optionId: string,
    note: string,
  ): Promise<SurfaceDispatchResultV1 | void> {
    if (!validOptionIds.has(optionId)) {
      return {
        ok: false,
        status: 'ignored',
        error: {
          code: 'UNKNOWN_OPTION',
          message: `Unknown choice option: ${optionId}`,
          retryable: false,
        },
      };
    }

    const trimmedNote = note.trim();
    if (trimmedNote.length === 0) {
      return {
        ok: false,
        status: 'ignored',
        error: {
          code: 'EMPTY_REVISION_NOTE',
          message: 'Revision note must not be empty.',
          retryable: false,
        },
      };
    }

    const action: ChoiceActionV1 = {
      type: 'request_revision',
      surface_id: spec.surface_id,
      option_id: optionId,
      note: trimmedNote,
    };

    return host?.dispatch(action);
  }

  async function dismiss(reason?: string): Promise<SurfaceDispatchResultV1 | void> {
    const action: ChoiceActionV1 = {
      type: 'dismiss',
      surface_id: spec.surface_id,
      ...(reason !== undefined ? { reason } : {}),
    };

    return host?.dispatch(action);
  }

  async function openArtifactLink(href: string): Promise<boolean> {
    const trimmed = href.trim();
    if (!isSafeSurfaceUrl(trimmed) || !host?.openLink) {
      return false;
    }
    await host.openLink(trimmed);
    return true;
  }

  return {
    spec,
    selectionMode,
    getState: () => cloneState(state),
    hydrate,
    subscribe(listener: ChoiceStateListener): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    selectOption,
    deselectOption,
    toggleOption,
    setSelectedOptionIds,
    toggleCompare,
    setNote,
    commitSelection,
    requestRevision,
    dismiss,
    openArtifactLink,
    renderHtml: () => renderChoiceSurfaceHtml(spec, state),
  };
}
