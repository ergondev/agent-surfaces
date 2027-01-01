import {
  DEFAULT_ALIGN_BYTES,
  DEFAULT_MIN_PARTITION_BYTES,
  MIB,
  GIB,
  applyMove,
  applyReorder,
  applyResize,
  buildDiskPlanExport,
  clampResizeSize,
  cloneSnapshot,
  computeDiskSegments,
  computeDiskTotals,
  computeResizeBounds,
  findPartitionLocation,
  formatByteDelta,
  formatBytes,
  type DiskDevice,
  type DiskLayoutSnapshot,
  type DiskPartition,
  type DiskPlanDiffEntry,
  type DiskPlanEndpoint,
  type DiskPlanExport,
  type DiskPlanOperation,
  type DiskPlanOperationType,
  type DiskPlanValidation,
  type DiskPlanValidationCode,
  type DiskPlannerState,
  type DiskSegment,
  type DiskTotals,
  type DiskFilesystemType,
  type MoveRequest,
  type OperationResult,
  type PartitionLocation,
  type PartitionSegment,
  type ReorderRequest,
  type ResizeBounds,
  type ResizeRequest,
  type StorageNode,
  type UnallocatedGap,
} from './disk-planner-model.js';
import { isRightToLeft } from './dom.js';
import { createSvgIcon } from './icons.js';
import { revealBidiControls } from './security.js';

export {
  DEFAULT_ALIGN_BYTES,
  DEFAULT_MIN_PARTITION_BYTES,
  MIB,
  GIB,
  applyMove,
  applyReorder,
  applyResize,
  buildDiskPlanExport,
  clampResizeSize,
  cloneSnapshot,
  computeDiskSegments,
  computeDiskTotals,
  computeResizeBounds,
  findPartitionLocation,
  formatByteDelta,
  formatBytes,
};

export type {
  DiskDevice,
  DiskFilesystemType,
  DiskLayoutSnapshot,
  DiskPartition,
  DiskPlanDiffEntry,
  DiskPlanEndpoint,
  DiskPlanExport,
  DiskPlanOperation,
  DiskPlanOperationType,
  DiskPlanValidation,
  DiskPlanValidationCode,
  DiskPlannerState,
  DiskSegment,
  DiskTotals,
  MoveRequest,
  OperationResult,
  PartitionLocation,
  PartitionSegment,
  ReorderRequest,
  ResizeBounds,
  ResizeRequest,
  StorageNode,
  UnallocatedGap,
};

export type DiskPlannerSurface = 'card' | 'plain';

export interface DiskPlannerOptions {
  readonly doc?: Document;
  readonly surface?: DiskPlannerSurface;
  readonly showUsedOverlay?: boolean;
  readonly allowCrossNode?: boolean;
  readonly readOnly?: boolean;
  readonly alignBytes?: number;
  readonly minPartitionBytes?: number;
  readonly className?: string;
  readonly heading?: string;
  readonly onChange?: (state: DiskPlannerState) => void;
  readonly onExportPlan?: (plan: DiskPlanExport) => void;
  readonly onApply?: (plan: DiskPlanExport) => void | Promise<void>;
}

export interface DiskPlannerHandle {
  readonly element: HTMLElement;
  update(snapshot?: DiskLayoutSnapshot, nextOptions?: Partial<DiskPlannerOptions>): void;
  getState(): DiskPlannerState;
  resizePartition(request: ResizeRequest): OperationResult;
  movePartition(request: MoveRequest): OperationResult;
  reorderPartitions(request: ReorderRequest): OperationResult;
  selectPartition(partitionId: string | null): void;
  undo(): boolean;
  redo(): boolean;
  reset(): void;
  exportPlan(): DiskPlanExport;
  applyPlan(): Promise<DiskPlanExport | null>;
  destroy(): void;
}

const OP_TYPE_LABELS: Readonly<Record<DiskPlanOperationType, string>> = {
  resize: 'Resize',
  move: 'Move',
  migrate_disk: 'Migrate Disk',
  migrate_node: 'Migrate Node',
  reorder: 'Reorder',
};

const FS_TONE_CLASS: Readonly<Record<string, string>> = {
  ext4: 'as-dp-fs-ext4',
  btrfs: 'as-dp-fs-btrfs',
  xfs: 'as-dp-fs-xfs',
  zfs: 'as-dp-fs-zfs',
  vfat: 'as-dp-fs-vfat',
  swap: 'as-dp-fs-swap',
  ntfs: 'as-dp-fs-ext4',
  apfs: 'as-dp-fs-btrfs',
};

const DRAG_THRESHOLD_PX = 4;
const SAME_DISK_DRAG_MARGIN_PX = 12;

let diskPlannerInstanceSeq = 0;

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (text !== undefined) {
    node.textContent = revealBidiControls(text);
  }
  return node;
}

function cssEscape(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replace(/[^a-zA-Z0-9_-]/g, '\\$&');
}

function makeButton(
  doc: Document,
  label: string,
  className: string,
  opts: {
    icon?: string;
    disabled?: boolean;
    ariaLabel?: string;
    action?: string;
    onClick?: () => void;
  } = {},
): HTMLButtonElement {
  const btn = el(doc, 'button', className);
  btn.type = 'button';
  if (opts.action) {
    btn.dataset['dpAction'] = opts.action;
  }
  if (opts.disabled) {
    btn.disabled = true;
  }
  if (opts.ariaLabel) {
    btn.setAttribute('aria-label', revealBidiControls(opts.ariaLabel));
  }
  if (opts.icon) {
    const { svg } = createSvgIcon(doc, opts.icon);
    svg.classList.add('as-dp-btn-icon');
    btn.appendChild(svg);
  }
  const span = el(doc, 'span', 'as-dp-btn-label', label);
  btn.appendChild(span);
  if (opts.onClick) {
    btn.addEventListener('click', opts.onClick);
  }
  return btn;
}

function findFirstPartitionId(snapshot: DiskLayoutSnapshot): string | null {
  for (const node of snapshot.nodes) {
    for (const disk of node.disks) {
      if (disk.partitions.length > 0) {
        return disk.partitions[0]!.id;
      }
    }
  }
  return null;
}

/**
 * Render an interactive, non-destructive Disk & Partition Planner component.
 * All resize and move operations happen directly inline on the disk bars via
 * delegated window Pointer Events (zero HTML5 draggable, zero inspector panel).
 */
export function renderDiskPartitionPlanner(
  initialInput: DiskLayoutSnapshot,
  options: DiskPlannerOptions = {},
): DiskPlannerHandle {
  const doc = options.doc ?? globalThis.document;
  if (!doc) {
    throw new Error('renderDiskPartitionPlanner requires a DOM Document.');
  }
  const win = doc.defaultView ?? globalThis;

  const instanceId = ++diskPlannerInstanceSeq;
  const pendingOpsPanelId = `as-dp-pending-ops-panel-${instanceId}`;
  let surface: DiskPlannerSurface = options.surface === 'plain' ? 'plain' : 'card';
  let showUsedOverlay = options.showUsedOverlay ?? true;
  let allowCrossNode = options.allowCrossNode ?? true;
  let readOnly = options.readOnly ?? false;
  let alignBytes = options.alignBytes ?? DEFAULT_ALIGN_BYTES;
  let minPartitionBytes = options.minPartitionBytes ?? DEFAULT_MIN_PARTITION_BYTES;
  let heading = options.heading ?? 'Disk & Partition Planner';
  let onChange = options.onChange;
  let onExportPlan = options.onExportPlan;
  let onApply = options.onApply;

  let initialSnapshot = cloneSnapshot(initialInput);
  let currentSnapshot = cloneSnapshot(initialInput);
  let operations: DiskPlanOperation[] = [];
  let undoStack: DiskLayoutSnapshot[] = [];
  let redoStack: DiskLayoutSnapshot[] = [];
  let undoOpsStack: DiskPlanOperation[][] = [];
  let redoOpsStack: DiskPlanOperation[][] = [];
  let opSeq = 1;
  let selectedPartitionId: string | null = findFirstPartitionId(currentSnapshot);
  let lastValidation: DiskPlanValidation | null = null;
  let exportFeedbackTimer: ReturnType<typeof setTimeout> | null = null;
  let exportFeedbackText = '';
  let applyFeedbackTimer: ReturnType<typeof setTimeout> | null = null;
  let applyFeedbackText = '';
  let isApplying = false;
  let applyEpoch = 0;
  let opsExpanded = false;
  let activeDragCleanup: (() => void) | null = null;
  let activeDragPointerId: number | null = null;
  let suppressNextClick = false;
  let destroyed = false;

  type FocusKey =
    | { kind: 'part-body'; id: string }
    | { kind: 'handle'; id: string; edge: string }
    | { kind: 'action'; action: string }
    | { kind: 'pending-toggle' };

  function getDeepActiveElement(): HTMLElement | null {
    const rootNode = root.getRootNode();
    let active: Element | null =
      rootNode instanceof ShadowRoot ? rootNode.activeElement : doc.activeElement;
    while (active && 'shadowRoot' in active && active.shadowRoot?.activeElement) {
      active = active.shadowRoot.activeElement;
    }
    return active as HTMLElement | null;
  }

  function captureFocusKey(): FocusKey | null {
    const active = getDeepActiveElement();
    if (!active || !root.contains(active)) {
      return null;
    }
    if (active.classList.contains('as-dp-part-body')) {
      const id = active.dataset['partitionId'];
      return id ? { kind: 'part-body', id } : null;
    }
    if (active.classList.contains('as-dp-handle')) {
      const id = active.dataset['partitionId'];
      const edge = active.dataset['edge'];
      return id && edge ? { kind: 'handle', id, edge } : null;
    }
    if (active.classList.contains('as-dp-pending-toggle')) {
      return { kind: 'pending-toggle' };
    }
    const action = active.dataset['dpAction'];
    if (action) {
      return { kind: 'action', action };
    }
    return null;
  }

  function restoreFocusKey(key: FocusKey | null): void {
    if (!key) {
      return;
    }
    let target: HTMLElement | null = null;
    if (key.kind === 'part-body') {
      target = root.querySelector<HTMLElement>(
        `.as-dp-part-body[data-partition-id="${cssEscape(key.id)}"]`,
      );
    } else if (key.kind === 'handle') {
      target = root.querySelector<HTMLElement>(
        `.as-dp-handle[data-partition-id="${cssEscape(key.id)}"][data-edge="${cssEscape(key.edge)}"]`,
      );
    } else if (key.kind === 'action') {
      target = root.querySelector<HTMLElement>(
        `[data-dp-action="${cssEscape(key.action)}"]`,
      );
      if (!target || (target as HTMLButtonElement).disabled) {
        // When a button becomes disabled or removed (e.g. Undo exhausted, Apply committed,
        // or update({ readOnly: true })), fall back cleanly to a remaining focusable control.
        const fallbacks = key.action === 'apply'
          ? ['copy', 'reset', 'undo', 'redo']
          : ['copy', 'redo', 'undo', 'reset', 'apply'];
        target = null;
        for (const name of fallbacks) {
          const candidate = root.querySelector<HTMLButtonElement>(
            `[data-dp-action="${cssEscape(name)}"]`,
          );
          if (candidate && !candidate.disabled) {
            target = candidate;
            break;
          }
        }
        if (!target) {
          target =
            root.querySelector<HTMLElement>('.as-dp-pending-toggle') ??
            root.querySelector<HTMLElement>('.as-dp-part-body:not([disabled])');
        }
      }
    } else if (key.kind === 'pending-toggle') {
      target =
        root.querySelector<HTMLElement>('.as-dp-pending-toggle') ??
        root.querySelector<HTMLButtonElement>('[data-dp-action="copy"]:not([disabled])') ??
        root.querySelector<HTMLElement>('.as-dp-part-body:not([disabled])') ??
        root.querySelector<HTMLElement>('button:not([disabled])');
    }
    target?.focus();
  }

  const root = el(doc, 'section', 'as-root as-dp');
  root.dataset['surface'] = surface;
  if (options.className) {
    for (const cls of options.className.split(/\s+/).filter(Boolean)) {
      root.classList.add(cls);
    }
  }
  root.setAttribute('aria-label', heading);

  const liveAnnouncer = el(doc, 'div', 'as-sr');
  liveAnnouncer.setAttribute('aria-live', 'polite');
  liveAnnouncer.setAttribute('role', 'status');

  const nodesEl = el(doc, 'div', 'as-dp-nodes');
  const validationEl = el(doc, 'div', 'as-dp-validation');
  validationEl.setAttribute('role', 'alert');
  validationEl.hidden = true;
  const footerEl = el(doc, 'footer', 'as-dp-footer');
  const dragGhost = el(doc, 'div', 'as-dp-drag-ghost');
  dragGhost.hidden = true;
  dragGhost.setAttribute('aria-hidden', 'true');
  const dragTooltip = el(doc, 'div', 'as-dp-drag-tooltip');
  dragTooltip.hidden = true;
  dragTooltip.setAttribute('aria-hidden', 'true');

  root.append(nodesEl, validationEl, footerEl, dragGhost, dragTooltip, liveAnnouncer);

  function announce(msg: string): void {
    liveAnnouncer.textContent = msg;
  }

  function clearChildren(node: HTMLElement): void {
    while (node.firstChild) {
      node.removeChild(node.firstChild);
    }
  }

  function getState(): DiskPlannerState {
    return {
      initialSnapshot: cloneSnapshot(initialSnapshot),
      currentSnapshot: cloneSnapshot(currentSnapshot),
      operations: operations.map((op) => ({ ...op })),
      undoStack: undoStack.map(cloneSnapshot),
      redoStack: redoStack.map(cloneSnapshot),
      canUndo: undoStack.length > 0,
      canRedo: redoStack.length > 0,
      selectedPartitionId,
      lastValidation: lastValidation ? { ...lastValidation } : null,
    };
  }

  function emitChange(): void {
    onChange?.(getState());
  }

  function pushSnapshot(nextSnapshot: DiskLayoutSnapshot, operation: DiskPlanOperation): void {
    undoStack.push(currentSnapshot);
    undoOpsStack.push(operations.slice());
    redoStack = [];
    redoOpsStack = [];
    currentSnapshot = nextSnapshot;
    operations = [...operations, operation];
    opSeq += 1;
    lastValidation = { ok: true, code: 'ok' };
    announce(operation.summary);
  }

  function reject(validation: DiskPlanValidation): void {
    lastValidation = validation;
    if (validation.reason) {
      announce(validation.reason);
    }
    render();
    emitChange();
  }

  function isInteractionLocked(): boolean {
    return readOnly || isApplying;
  }

  function resizePartition(request: ResizeRequest): OperationResult {
    if (readOnly) {
      const validation: DiskPlanValidation = {
        ok: false,
        code: 'read_only',
        reason: 'Planner is in read-only mode.',
      };
      reject(validation);
      return { ok: false, snapshot: currentSnapshot, validation };
    }
    if (isApplying) {
      const validation: DiskPlanValidation = {
        ok: false,
        code: 'applying',
        reason: 'Cannot edit while apply is in progress.',
      };
      reject(validation);
      return { ok: false, snapshot: currentSnapshot, validation };
    }
    const result = applyResize(
      currentSnapshot,
      {
        ...request,
        alignBytes: request.alignBytes ?? alignBytes,
        minPartitionBytes: request.minPartitionBytes ?? minPartitionBytes,
      },
      opSeq,
    );
    if (!result.ok || !result.operation) {
      reject(result.validation);
      return result;
    }
    pushSnapshot(result.snapshot, result.operation);
    selectedPartitionId = request.partitionId;
    render();
    emitChange();
    return result;
  }

  function movePartition(request: MoveRequest): OperationResult {
    if (readOnly) {
      const validation: DiskPlanValidation = {
        ok: false,
        code: 'read_only',
        reason: 'Planner is in read-only mode.',
      };
      reject(validation);
      return { ok: false, snapshot: currentSnapshot, validation };
    }
    if (isApplying) {
      const validation: DiskPlanValidation = {
        ok: false,
        code: 'applying',
        reason: 'Cannot edit while apply is in progress.',
      };
      reject(validation);
      return { ok: false, snapshot: currentSnapshot, validation };
    }
    const result = applyMove(
      currentSnapshot,
      {
        ...request,
        alignBytes: request.alignBytes ?? alignBytes,
        allowCrossNode: request.allowCrossNode ?? allowCrossNode,
      },
      opSeq,
    );
    if (!result.ok || !result.operation) {
      reject(result.validation);
      return result;
    }
    pushSnapshot(result.snapshot, result.operation);
    selectedPartitionId = request.partitionId;
    render();
    emitChange();
    return result;
  }

  function reorderPartitions(request: ReorderRequest): OperationResult {
    if (readOnly) {
      const validation: DiskPlanValidation = {
        ok: false,
        code: 'read_only',
        reason: 'Planner is in read-only mode.',
      };
      reject(validation);
      return { ok: false, snapshot: currentSnapshot, validation };
    }
    if (isApplying) {
      const validation: DiskPlanValidation = {
        ok: false,
        code: 'applying',
        reason: 'Cannot edit while apply is in progress.',
      };
      reject(validation);
      return { ok: false, snapshot: currentSnapshot, validation };
    }
    const result = applyReorder(currentSnapshot, request, opSeq);
    if (!result.ok || !result.operation) {
      reject(result.validation);
      return result;
    }
    pushSnapshot(result.snapshot, result.operation);
    render();
    emitChange();
    return result;
  }

  function selectPartition(partitionId: string | null): void {
    if (selectedPartitionId === partitionId) {
      return;
    }
    selectedPartitionId = partitionId;
    lastValidation = null;
    render();
    emitChange();
  }

  function undo(): boolean {
    if (isApplying) {
      return false;
    }
    activeDragCleanup?.();
    if (undoStack.length === 0) {
      return false;
    }
    const prev = undoStack.pop()!;
    const prevOps = undoOpsStack.pop()!;
    redoStack.push(currentSnapshot);
    redoOpsStack.push(operations.slice());
    currentSnapshot = prev;
    operations = prevOps;
    lastValidation = null;
    announce('Undid last planned operation.');
    render();
    emitChange();
    return true;
  }

  function redo(): boolean {
    if (isApplying) {
      return false;
    }
    activeDragCleanup?.();
    if (redoStack.length === 0) {
      return false;
    }
    const next = redoStack.pop()!;
    const nextOps = redoOpsStack.pop()!;
    undoStack.push(currentSnapshot);
    undoOpsStack.push(operations.slice());
    currentSnapshot = next;
    operations = nextOps;
    lastValidation = null;
    announce('Redid planned operation.');
    render();
    emitChange();
    return true;
  }

  function reset(): void {
    applyEpoch += 1;
    isApplying = false;
    applyFeedbackText = '';
    if (applyFeedbackTimer) {
      clearTimeout(applyFeedbackTimer);
      applyFeedbackTimer = null;
    }
    activeDragCleanup?.();
    currentSnapshot = cloneSnapshot(initialSnapshot);
    operations = [];
    undoStack = [];
    redoStack = [];
    undoOpsStack = [];
    redoOpsStack = [];
    lastValidation = null;
    selectedPartitionId = findFirstPartitionId(currentSnapshot);
    announce('Reset planned layout to initial snapshot.');
    render();
    emitChange();
  }

  function setExportFeedback(text: string): void {
    exportFeedbackText = text;
    if (exportFeedbackTimer) {
      clearTimeout(exportFeedbackTimer);
    }
    exportFeedbackTimer = setTimeout(() => {
      exportFeedbackText = '';
      if (!destroyed) {
        const focusKey = captureFocusKey();
        renderFooter();
        restoreFocusKey(focusKey);
      }
    }, 2000);
    if (!destroyed) {
      const focusKey = captureFocusKey();
      renderFooter();
      restoreFocusKey(focusKey);
    }
  }

  function setApplyFeedback(text: string): void {
    applyFeedbackText = text;
    if (applyFeedbackTimer) {
      clearTimeout(applyFeedbackTimer);
    }
    applyFeedbackTimer = setTimeout(() => {
      applyFeedbackText = '';
      if (!destroyed) {
        const focusKey = captureFocusKey();
        renderFooter();
        restoreFocusKey(focusKey);
      }
    }, 2500);
    if (!destroyed) {
      const focusKey = captureFocusKey();
      renderFooter();
      restoreFocusKey(focusKey);
    }
  }

  async function applyPlan(): Promise<DiskPlanExport | null> {
    if (readOnly || isApplying || !onApply || operations.length === 0) {
      return null;
    }
    activeDragCleanup?.();
    const epoch = ++applyEpoch;
    const snapshotAtStart = cloneSnapshot(currentSnapshot);
    const plan = buildDiskPlanExport(initialSnapshot, snapshotAtStart, operations);
    const appliedOpsCount = plan.operationCount;
    const label = `${appliedOpsCount} ${appliedOpsCount === 1 ? 'op' : 'ops'}`;
    isApplying = true;
    applyFeedbackText = '';
    if (applyFeedbackTimer) {
      clearTimeout(applyFeedbackTimer);
      applyFeedbackTimer = null;
    }
    render();
    try {
      await onApply(plan);
      if (destroyed || epoch !== applyEpoch) {
        return null;
      }
      isApplying = false;
      initialSnapshot = cloneSnapshot(snapshotAtStart);
      currentSnapshot = cloneSnapshot(snapshotAtStart);
      operations = [];
      undoStack = [];
      redoStack = [];
      undoOpsStack = [];
      redoOpsStack = [];
      lastValidation = null;
      render();
      setApplyFeedback(`Applied (${label})`);
      announce(`Applied plan with ${appliedOpsCount} ${appliedOpsCount === 1 ? 'operation' : 'operations'}.`);
      emitChange();
      return plan;
    } catch {
      if (destroyed || epoch !== applyEpoch) {
        return null;
      }
      isApplying = false;
      render();
      setApplyFeedback('Apply failed');
      announce('Failed to apply planned operations.');
      return null;
    }
  }

  function exportPlan(): DiskPlanExport {
    const plan = buildDiskPlanExport(initialSnapshot, currentSnapshot, operations);
    onExportPlan?.(plan);
    const json = JSON.stringify(plan, null, 2);
    const writeText = doc.defaultView?.navigator?.clipboard?.writeText;
    if (typeof writeText === 'function') {
      void writeText.call(doc.defaultView!.navigator.clipboard, json).then(
        () => {
          setExportFeedback(`Copied (${plan.operationCount} ops)`);
          announce(`Exported plan JSON with ${plan.operationCount} pending operations.`);
        },
        () => {
          setExportFeedback('Copy failed');
          announce('Failed to copy plan JSON to clipboard.');
        },
      );
    } else {
      setExportFeedback('Exported');
      announce(`Clipboard unavailable; exported plan JSON with ${plan.operationCount} pending operations.`);
    }
    return plan;
  }

  function positionOverlay(overlay: HTMLElement, clientX: number, clientY: number, offsetX: number, offsetY: number): void {
    const rootRect = root.getBoundingClientRect();
    const rawScaleX = root.offsetWidth > 0 ? rootRect.width / root.offsetWidth : 1;
    const rawScaleY = root.offsetHeight > 0 ? rootRect.height / root.offsetHeight : 1;
    const scaleX = Number.isFinite(rawScaleX) && rawScaleX > 0 ? rawScaleX : 1;
    const scaleY = Number.isFinite(rawScaleY) && rawScaleY > 0 ? rawScaleY : 1;
    overlay.style.left = `${Math.round((clientX - rootRect.left) / scaleX + offsetX)}px`;
    overlay.style.top = `${Math.round((clientY - rootRect.top) / scaleY + offsetY)}px`;
  }

  function findGapAtPoint(clientX: number, clientY: number): HTMLElement | null {
    if (typeof doc.elementsFromPoint === 'function') {
      const hits = doc.elementsFromPoint(clientX, clientY);
      for (const hit of hits) {
        const gap = hit.closest?.('.as-dp-gap[data-gap-id]') as HTMLElement | null;
        if (gap && root.contains(gap)) {
          return gap;
        }
      }
    }

    // Fallback for test environments (e.g., happy-dom) without full hit-testing.
    const gaps = root.querySelectorAll<HTMLElement>('.as-dp-gap[data-gap-id]');
    for (const gap of gaps) {
      const rect = gap.getBoundingClientRect();
      if (
        (rect.width > 0 || rect.height > 0) &&
        clientX >= rect.left &&
        clientX <= rect.right &&
        clientY >= rect.top &&
        clientY <= rect.bottom
      ) {
        return gap;
      }
    }
    return null;
  }

  function evaluateGapDrop(
    loc: PartitionLocation,
    targetNodeId: string,
    targetDiskId: string,
    gapStartBytes: number,
    gapSizeBytes: number,
  ): { canFit: boolean; reason?: string } {
    const isCrossNode = loc.node.id !== targetNodeId;
    if (isCrossNode && !allowCrossNode) {
      return { canFit: false, reason: 'Cross-node migration disabled' };
    }
    const isSameDisk = !isCrossNode && loc.disk.id === targetDiskId;
    if (isSameDisk) {
      const partStart = loc.partition.startBytes;
      const partEnd = partStart + loc.partition.sizeBytes;
      const isAdjacent = gapStartBytes + gapSizeBytes === partStart || gapStartBytes === partEnd;
      if (isAdjacent) {
        // Vacating the partition merges it with this adjacent gap, so it always fits.
        return { canFit: true };
      }
    }
    if (gapSizeBytes < loc.partition.sizeBytes) {
      return { canFit: false, reason: 'Gap too small' };
    }
    return { canFit: true };
  }

  function clearGapFootprints(): void {
    for (const fp of root.querySelectorAll('.as-dp-gap-footprint')) {
      fp.remove();
    }
  }

  function clearDropHighlights(): void {
    for (const g of root.querySelectorAll('.as-dp-drop-valid, .as-dp-drop-invalid, .is-drop-hover')) {
      g.classList.remove('as-dp-drop-valid', 'as-dp-drop-invalid', 'is-drop-hover');
    }
    clearGapFootprints();
  }

  function highlightGapsForScope(loc: PartitionLocation, scope: 'same-disk' | 'all'): void {
    const partStart = loc.partition.startBytes;
    const partEnd = partStart + loc.partition.sizeBytes;
    const gaps = root.querySelectorAll<HTMLElement>('.as-dp-gap[data-gap-id]');
    for (const gapEl of gaps) {
      const targetNodeId = gapEl.dataset['nodeId'] ?? '';
      const targetDiskId = gapEl.dataset['diskId'] ?? '';
      const isSameDisk = targetNodeId === loc.node.id && targetDiskId === loc.disk.id;
      const gapStartBytes = Number(gapEl.dataset['startBytes'] ?? '0');
      const gapSizeBytes = Number(gapEl.dataset['sizeBytes'] ?? '0');
      const isAdjacentSameDisk =
        isSameDisk && (gapStartBytes + gapSizeBytes === partStart || gapStartBytes === partEnd);
      if (scope === 'same-disk' && (!isSameDisk || isAdjacentSameDisk)) {
        gapEl.classList.remove('as-dp-drop-valid', 'as-dp-drop-invalid', 'is-drop-hover');
        continue;
      }
      const verdict = evaluateGapDrop(loc, targetNodeId, targetDiskId, gapStartBytes, gapSizeBytes);
      gapEl.classList.toggle('as-dp-drop-valid', verdict.canFit);
      gapEl.classList.toggle('as-dp-drop-invalid', !verdict.canFit);
    }
  }

  function findMergedSelfGap(disk: DiskDevice, nodeId: string, part: DiskPartition): UnallocatedGap | null {
    const segs = computeDiskSegments(disk, nodeId, part.id);
    const partEnd = part.startBytes + part.sizeBytes;
    return (
      segs.find(
        (s): s is UnallocatedGap =>
          s.kind === 'unallocated' && s.startBytes <= part.startBytes && s.endBytes >= partEnd,
      ) ?? null
    );
  }

  function renderValidation(): void {
    if (!lastValidation || lastValidation.ok || !lastValidation.reason) {
      validationEl.hidden = true;
      clearChildren(validationEl);
      return;
    }
    validationEl.hidden = false;
    clearChildren(validationEl);
    const { svg } = createSvgIcon(doc, 'warning');
    svg.classList.add('as-dp-val-icon');
    const msg = el(doc, 'span', 'as-dp-val-text', lastValidation.reason);
    const dismiss = makeButton(doc, 'Dismiss', 'as-dp-val-dismiss', {
      action: 'dismiss',
      onClick: () => {
        const hadFocus = getDeepActiveElement() === dismiss;
        lastValidation = null;
        renderValidation();
        if (hadFocus && selectedPartitionId) {
          root
            .querySelector<HTMLElement>(
              `.as-dp-part-body[data-partition-id="${cssEscape(selectedPartitionId)}"]`,
            )
            ?.focus();
        }
      },
    });
    validationEl.append(svg, msg, dismiss);
  }

  function renderNodes(): void {
    clearChildren(nodesEl);

    if (currentSnapshot.nodes.length === 0) {
      const empty = el(doc, 'div', 'as-dp-empty', 'No storage nodes in snapshot.');
      nodesEl.appendChild(empty);
      return;
    }

    for (const node of currentSnapshot.nodes) {
      const fieldset = el(doc, 'fieldset', 'as-dp-node');
      fieldset.dataset['nodeId'] = node.id;

      const legend = el(doc, 'legend', 'as-dp-node-legend');
      legend.appendChild(el(doc, 'span', 'as-dp-node-name', node.name));
      if (node.role) {
        legend.appendChild(el(doc, 'span', 'as-dp-node-role', node.role));
      }
      legend.appendChild(
        el(
          doc,
          'span',
          'as-dp-node-summary',
          `${node.disks.length} ${node.disks.length === 1 ? 'disk' : 'disks'}`,
        ),
      );
      fieldset.appendChild(legend);

      const disksWrap = el(doc, 'div', 'as-dp-disks');
      for (const disk of node.disks) {
        disksWrap.appendChild(renderDiskRow(node, disk));
      }
      fieldset.appendChild(disksWrap);
      nodesEl.appendChild(fieldset);
    }
  }

  function renderDiskRow(node: StorageNode, disk: DiskDevice): HTMLElement {
    const totals = computeDiskTotals(disk);
    const row = el(doc, 'div', 'as-dp-disk');
    row.dataset['diskId'] = disk.id;
    row.dataset['nodeId'] = node.id;

    const meta = el(doc, 'div', 'as-dp-disk-meta');
    const idGroup = el(doc, 'div', 'as-dp-disk-id-group');
    idGroup.append(
      el(doc, 'span', 'as-dp-disk-device', disk.device),
      el(doc, 'span', 'as-dp-chip as-dp-chip-bus', disk.bus),
      el(doc, 'span', 'as-dp-chip', disk.tableType),
      el(doc, 'span', 'as-dp-disk-model', disk.model),
    );
    const capGroup = el(doc, 'div', 'as-dp-disk-cap');
    const capSpan = el(doc, 'span', 'as-dp-num as-dp-num-free');
    const freeBdi = el(doc, 'bdi', undefined, formatBytes(totals.freeBytes));
    const totalBdi = el(doc, 'bdi', undefined, formatBytes(totals.totalBytes));
    capSpan.append(freeBdi, doc.createTextNode(' / '), totalBdi, doc.createTextNode(' free'));
    capGroup.append(capSpan);
    meta.append(idGroup, capGroup);

    const ruler = el(doc, 'div', 'as-dp-ruler');
    ruler.setAttribute('aria-hidden', 'true');
    const safeTotalBytes = Math.max(0, disk.sizeBytes);
    const tickCount = safeTotalBytes > 0 ? 4 : 1;
    for (let i = 0; i <= tickCount; i += 1) {
      const pct = (i / tickCount) * 100;
      const tickLabel = i === 0 ? '0' : formatBytes((safeTotalBytes * i) / tickCount);
      const tickClass =
        i === 0
          ? 'as-dp-ruler-tick as-dp-ruler-tick-start'
          : i === tickCount
            ? 'as-dp-ruler-tick as-dp-ruler-tick-end'
            : i === 2
              ? 'as-dp-ruler-tick as-dp-ruler-tick-mid'
              : 'as-dp-ruler-tick as-dp-ruler-tick-quarter';
      const tick = el(doc, 'span', tickClass, tickLabel);
      tick.style.insetInlineStart = `${pct}%`;
      ruler.appendChild(tick);
    }

    const bar = el(doc, 'div', 'as-dp-bar');
    bar.setAttribute('role', 'group');
    bar.setAttribute(
      'aria-label',
      revealBidiControls(`${node.name} ${disk.device} partition layout, ${formatBytes(totals.totalBytes)}`),
    );
    bar.dataset['diskId'] = disk.id;
    bar.dataset['nodeId'] = node.id;

    const segments = computeDiskSegments(disk, node.id);
    for (const seg of segments) {
      if (seg.kind === 'unallocated') {
        bar.appendChild(renderGapSegment(node, disk, seg));
      } else {
        bar.appendChild(renderPartitionSegment(node, disk, seg, bar));
      }
    }

    row.append(meta, ruler, bar);
    return row;
  }

  function updateGapSegmentVisual(
    disk: DiskDevice,
    gapEl: HTMLElement,
    startBytes: number,
    sizeBytes: number,
  ): void {
    gapEl.dataset['startBytes'] = String(startBytes);
    gapEl.dataset['sizeBytes'] = String(sizeBytes);
    gapEl.hidden = sizeBytes <= 0;
    if (sizeBytes <= 0) {
      return;
    }
    const pct = disk.sizeBytes > 0 ? (sizeBytes / disk.sizeBytes) * 100 : 0;
    gapEl.style.flexGrow = String(Math.max(sizeBytes, 1));
    gapEl.style.flexBasis = '0px';
    gapEl.setAttribute(
      'aria-label',
      revealBidiControls(`Unallocated space on ${disk.device}, ${formatBytes(sizeBytes)}`),
    );

    const titleText = pct >= 9 ? 'Unallocated' : 'Free';
    let content = gapEl.querySelector<HTMLElement>('.as-dp-gap-content');
    if (!content) {
      content = el(doc, 'div', 'as-dp-gap-content');
      gapEl.appendChild(content);
    }
    clearChildren(content);
    if (pct >= 5) {
      content.append(
        el(doc, 'span', 'as-dp-gap-title', titleText),
        el(doc, 'span', 'as-dp-gap-size', formatBytes(sizeBytes)),
      );
    } else {
      content.append(el(doc, 'span', 'as-sr', `Unallocated ${formatBytes(sizeBytes)}`));
    }
  }

  function renderGapSegment(
    node: StorageNode,
    disk: DiskDevice,
    gap: UnallocatedGap,
  ): HTMLElement {
    const gapEl = el(doc, 'div', 'as-dp-seg as-dp-gap');
    gapEl.dataset['gapId'] = gap.id;
    gapEl.dataset['diskId'] = disk.id;
    gapEl.dataset['nodeId'] = node.id;
    updateGapSegmentVisual(disk, gapEl, gap.startBytes, gap.sizeBytes);
    return gapEl;
  }

  function startBodyDrag(
    downEvent: PointerEvent,
    node: StorageNode,
    disk: DiskDevice,
    part: DiskPartition,
    partEl: HTMLElement,
    bar: HTMLElement,
  ): void {
    if (activeDragCleanup !== null && activeDragPointerId !== downEvent.pointerId) {
      return;
    }
    const loc = findPartitionLocation(currentSnapshot, part.id);
    if (!loc) {
      return;
    }

    activeDragCleanup?.();

    const startX = downEvent.clientX;
    const startY = downEvent.clientY;
    const pointerId = downEvent.pointerId;
    let dragging = false;
    let isOffDisk = false;
    let hoveredGap: HTMLElement | null = null;
    let isSliding = false;
    let slideTargetStartBytes: number | null = null;
    const isRtl = isRightToLeft(bar);
    const dirSign = isRtl ? -1 : 1;

    const mergedSelfGap = findMergedSelfGap(disk, node.id, part);
    const prevSibling = partEl.previousElementSibling;
    const nextSibling = partEl.nextElementSibling;
    const initialBeforeGapEl =
      prevSibling && prevSibling.classList.contains('as-dp-gap') ? (prevSibling as HTMLElement) : null;
    const initialAfterGapEl =
      nextSibling && nextSibling.classList.contains('as-dp-gap') ? (nextSibling as HTMLElement) : null;
    const initialBeforeStart = initialBeforeGapEl
      ? Number(initialBeforeGapEl.dataset['startBytes'] ?? '0')
      : part.startBytes;
    const initialBeforeSize = initialBeforeGapEl
      ? Number(initialBeforeGapEl.dataset['sizeBytes'] ?? '0')
      : 0;
    const initialAfterStart = initialAfterGapEl
      ? Number(initialAfterGapEl.dataset['startBytes'] ?? '0')
      : part.startBytes + part.sizeBytes;
    const initialAfterSize = initialAfterGapEl
      ? Number(initialAfterGapEl.dataset['sizeBytes'] ?? '0')
      : 0;
    let tempBeforeGapEl: HTMLElement | null = null;
    let tempAfterGapEl: HTMLElement | null = null;

    const isGapAdjacentToPart = (gapEl: HTMLElement): boolean => {
      if (gapEl.classList.contains('as-dp-gap-slide-temp')) {
        return true;
      }
      const gapStartBytes = Number(gapEl.dataset['startBytes'] ?? '0');
      const gapSizeBytes = Number(gapEl.dataset['sizeBytes'] ?? '0');
      const partEnd = part.startBytes + part.sizeBytes;
      return gapStartBytes + gapSizeBytes === part.startBytes || gapStartBytes === partEnd;
    };

    const isPointerWithinSameDisk = (clientY: number): boolean => {
      const barRect = bar.getBoundingClientRect();
      if (barRect.width === 0 && barRect.height === 0) {
        return false;
      }
      return (
        clientY >= barRect.top - SAME_DISK_DRAG_MARGIN_PX &&
        clientY <= barRect.bottom + SAME_DISK_DRAG_MARGIN_PX
      );
    };

    const clearSlideTransform = (): void => {
      partEl.style.transform = '';
      partEl.classList.remove('is-sliding');
      if (initialBeforeGapEl) {
        updateGapSegmentVisual(disk, initialBeforeGapEl, initialBeforeStart, initialBeforeSize);
        initialBeforeGapEl.classList.remove('as-dp-drop-valid', 'as-dp-drop-invalid', 'is-drop-hover');
      }
      if (initialAfterGapEl) {
        updateGapSegmentVisual(disk, initialAfterGapEl, initialAfterStart, initialAfterSize);
        initialAfterGapEl.classList.remove('as-dp-drop-valid', 'as-dp-drop-invalid', 'is-drop-hover');
      }
      if (tempBeforeGapEl) {
        tempBeforeGapEl.remove();
        tempBeforeGapEl = null;
      }
      if (tempAfterGapEl) {
        tempAfterGapEl.remove();
        tempAfterGapEl = null;
      }
    };

    const applySlideGapPreview = (targetStart: number): void => {
      if (!mergedSelfGap) {
        return;
      }
      const nextBeforeSize = Math.max(0, targetStart - mergedSelfGap.startBytes);
      const nextAfterStart = targetStart + part.sizeBytes;
      const nextAfterSize = Math.max(0, mergedSelfGap.endBytes - nextAfterStart);

      if (initialBeforeGapEl) {
        updateGapSegmentVisual(disk, initialBeforeGapEl, mergedSelfGap.startBytes, nextBeforeSize);
      } else if (nextBeforeSize > 0) {
        if (!tempBeforeGapEl) {
          tempBeforeGapEl = el(doc, 'div', 'as-dp-seg as-dp-gap as-dp-gap-slide-temp');
          tempBeforeGapEl.dataset['diskId'] = disk.id;
          tempBeforeGapEl.dataset['nodeId'] = node.id;
          partEl.parentElement?.insertBefore(tempBeforeGapEl, partEl);
        }
        updateGapSegmentVisual(disk, tempBeforeGapEl, mergedSelfGap.startBytes, nextBeforeSize);
      } else if (tempBeforeGapEl) {
        tempBeforeGapEl.remove();
        tempBeforeGapEl = null;
      }

      if (initialAfterGapEl) {
        updateGapSegmentVisual(disk, initialAfterGapEl, nextAfterStart, nextAfterSize);
      } else if (nextAfterSize > 0) {
        if (!tempAfterGapEl) {
          tempAfterGapEl = el(doc, 'div', 'as-dp-seg as-dp-gap as-dp-gap-slide-temp');
          tempAfterGapEl.dataset['diskId'] = disk.id;
          tempAfterGapEl.dataset['nodeId'] = node.id;
          partEl.parentElement?.insertBefore(tempAfterGapEl, partEl.nextSibling);
        }
        updateGapSegmentVisual(disk, tempAfterGapEl, nextAfterStart, nextAfterSize);
      } else if (tempAfterGapEl) {
        tempAfterGapEl.remove();
        tempAfterGapEl = null;
      }
    };

    const cleanup = (): void => {
      win.removeEventListener('pointermove', onMove as EventListener);
      win.removeEventListener('pointerup', onUp as EventListener);
      win.removeEventListener('pointercancel', onCancel as EventListener);
      win.removeEventListener('keydown', onKeyDown as EventListener);
      win.removeEventListener('blur', onBlur);
      partEl.classList.remove('is-dragging');
      clearSlideTransform();
      clearDropHighlights();
      dragGhost.hidden = true;
      dragTooltip.hidden = true;
      if (activeDragCleanup === cleanup) {
        activeDragCleanup = null;
        activeDragPointerId = null;
      }
    };

    const computeGapDropStartBytes = (
      gapEl: HTMLElement,
      clientX: number,
    ): { targetStartBytes: number | undefined; isAdjacentSameDisk: boolean } => {
      const targetNodeId = gapEl.dataset['nodeId'] ?? '';
      const targetDiskId = gapEl.dataset['diskId'] ?? '';
      const gapStartBytes = Number(gapEl.dataset['startBytes'] ?? '0');
      const gapSizeBytes = Number(gapEl.dataset['sizeBytes'] ?? '0');
      const isSameDisk = targetNodeId === node.id && targetDiskId === disk.id;
      if (!isSameDisk) {
        return { targetStartBytes: undefined, isAdjacentSameDisk: false };
      }
      const partEnd = part.startBytes + part.sizeBytes;
      const isAdjacent = gapStartBytes + gapSizeBytes === part.startBytes || gapStartBytes === partEnd;
      if (isAdjacent) {
        const merged = findMergedSelfGap(disk, node.id, part);
        const barRect = bar.getBoundingClientRect();
        if (merged && barRect.width > 0) {
          const dx = (clientX - startX) * dirSign;
          const bytesPerPx = disk.sizeBytes / barRect.width;
          return {
            targetStartBytes: Math.max(
              merged.startBytes,
              Math.min(part.startBytes + dx * bytesPerPx, merged.endBytes - part.sizeBytes),
            ),
            isAdjacentSameDisk: true,
          };
        }
        if (merged) {
          return {
            targetStartBytes:
              gapStartBytes < part.startBytes ? merged.startBytes : merged.endBytes - part.sizeBytes,
            isAdjacentSameDisk: true,
          };
        }
        return { targetStartBytes: undefined, isAdjacentSameDisk: true };
      }
      if (gapSizeBytes >= part.sizeBytes) {
        const gapRect = gapEl.getBoundingClientRect();
        if (gapRect.width > 0) {
          const rawRatio = isRtl
            ? (gapRect.right - clientX) / gapRect.width
            : (clientX - gapRect.left) / gapRect.width;
          const ratio = Math.max(0, Math.min(1, rawRatio));
          const maxOffset = Math.max(0, gapSizeBytes - part.sizeBytes);
          return {
            targetStartBytes: gapStartBytes + ratio * maxOffset,
            isAdjacentSameDisk: false,
          };
        }
        return { targetStartBytes: gapStartBytes, isAdjacentSameDisk: false };
      }
      return { targetStartBytes: undefined, isAdjacentSameDisk: false };
    };

    const updateHover = (clientX: number, clientY: number): void => {
      const barRect = bar.getBoundingClientRect();
      const nextOffDisk = !isPointerWithinSameDisk(clientY);
      if (nextOffDisk !== isOffDisk) {
        isOffDisk = nextOffDisk;
        if (hoveredGap) {
          hoveredGap.classList.remove('is-drop-hover');
          hoveredGap = null;
        }
        clearGapFootprints();
        highlightGapsForScope(loc, isOffDisk ? 'all' : 'same-disk');
        if (isOffDisk) {
          clearSlideTransform();
          partEl.classList.add('is-dragging');
          dragGhost.hidden = false;
        } else {
          partEl.classList.remove('is-dragging');
          dragGhost.hidden = true;
        }
      }

      if (!isOffDisk) {
        const rawGap = findGapAtPoint(clientX, clientY);
        const sameDiskGap =
          rawGap &&
          rawGap.dataset['nodeId'] === node.id &&
          rawGap.dataset['diskId'] === disk.id
            ? rawGap
            : null;
        if (hoveredGap && hoveredGap !== sameDiskGap) {
          hoveredGap.classList.remove('is-drop-hover');
        }
        clearGapFootprints();
        hoveredGap = sameDiskGap;

        const isNonAdjacentSameDiskGap = sameDiskGap !== null && !isGapAdjacentToPart(sameDiskGap);
        isSliding = false;
        slideTargetStartBytes = null;

        if (isNonAdjacentSameDiskGap && sameDiskGap) {
          // Pointer is over a non-adjacent gap on the same drive: use footprint + move preview.
          clearSlideTransform();
          sameDiskGap.classList.add('is-drop-hover');
          const gapStart = Number(sameDiskGap.dataset['startBytes'] ?? '0');
          const gapSize = Number(sameDiskGap.dataset['sizeBytes'] ?? '0');
          const verdict = evaluateGapDrop(loc, node.id, disk.id, gapStart, gapSize);
          if (verdict.canFit) {
            const footprint = el(doc, 'div', 'as-dp-gap-footprint');
            footprint.setAttribute('aria-hidden', 'true');
            const { targetStartBytes } = computeGapDropStartBytes(sameDiskGap, clientX);
            let leftPct = 0;
            const footprintPct = gapSize > 0 ? Math.min(100, (part.sizeBytes / gapSize) * 100) : 100;
            if (gapSize > 0 && targetStartBytes !== undefined) {
              leftPct = Math.max(0, Math.min(100, ((targetStartBytes - gapStart) / gapSize) * 100));
            }
            footprint.style.insetInlineStart = `${leftPct.toFixed(2)}%`;
            footprint.style.width = `${Math.min(100 - leftPct, footprintPct).toFixed(2)}%`;
            sameDiskGap.appendChild(footprint);
            dragTooltip.textContent = revealBidiControls(`Move ${part.label} within ${disk.device}`);
          } else {
            dragTooltip.textContent = revealBidiControls(
              `${part.label} -> ${verdict.reason ?? 'Cannot drop here'}`,
            );
          }
        } else if (mergedSelfGap && mergedSelfGap.sizeBytes > part.sizeBytes && barRect.width > 0) {
          // In-drive slide-drag mode: live-resize adjacent unallocated spaces in exact lockstep
          // with the dragged partition, keeping the exact dropped style (no green highlight).
          const dx = (clientX - startX) * dirSign;
          const bytesPerPx = disk.sizeBytes / barRect.width;
          const targetStart = Math.max(
            mergedSelfGap.startBytes,
            Math.min(part.startBytes + dx * bytesPerPx, mergedSelfGap.endBytes - part.sizeBytes),
          );
          isSliding = true;
          slideTargetStartBytes = targetStart;
          partEl.classList.add('is-sliding');
          partEl.style.transform = '';
          applySlideGapPreview(targetStart);
          dragTooltip.textContent = revealBidiControls(
            `Slide ${part.label} within ${disk.device} (${formatBytes(targetStart)})`,
          );
        } else if (sameDiskGap) {
          sameDiskGap.classList.add('is-drop-hover');
          const gapStart = Number(sameDiskGap.dataset['startBytes'] ?? '0');
          const gapSize = Number(sameDiskGap.dataset['sizeBytes'] ?? '0');
          const verdict = evaluateGapDrop(loc, node.id, disk.id, gapStart, gapSize);
          if (verdict.canFit) {
            const footprint = el(doc, 'div', 'as-dp-gap-footprint');
            footprint.setAttribute('aria-hidden', 'true');
            const { targetStartBytes } = computeGapDropStartBytes(sameDiskGap, clientX);
            let leftPct = 0;
            const footprintPct = gapSize > 0 ? Math.min(100, (part.sizeBytes / gapSize) * 100) : 100;
            if (gapSize > 0 && targetStartBytes !== undefined) {
              leftPct = Math.max(0, Math.min(100, ((targetStartBytes - gapStart) / gapSize) * 100));
            }
            footprint.style.insetInlineStart = `${leftPct.toFixed(2)}%`;
            footprint.style.width = `${Math.min(100 - leftPct, footprintPct).toFixed(2)}%`;
            sameDiskGap.appendChild(footprint);
            dragTooltip.textContent = revealBidiControls(`Move ${part.label} within ${disk.device}`);
          } else {
            dragTooltip.textContent = revealBidiControls(
              `${part.label} -> ${verdict.reason ?? 'Cannot drop here'}`,
            );
          }
        } else {
          clearSlideTransform();
          dragTooltip.textContent = revealBidiControls(
            `Drag off ${disk.device} to move to another drive`,
          );
        }
        positionOverlay(dragTooltip, clientX, clientY, 12, -28);
        return;
      }

      // Cross-drive / cross-node drag mode (pointer dragged off the current drive track).
      const nextGap = findGapAtPoint(clientX, clientY);
      if (hoveredGap && hoveredGap !== nextGap) {
        hoveredGap.classList.remove('is-drop-hover');
      }
      clearGapFootprints();
      hoveredGap = nextGap;
      if (hoveredGap) {
        hoveredGap.classList.add('is-drop-hover');
        const tNodeId = hoveredGap.dataset['nodeId'] ?? '';
        const tDiskId = hoveredGap.dataset['diskId'] ?? '';
        const gapStart = Number(hoveredGap.dataset['startBytes'] ?? '0');
        const gapSize = Number(hoveredGap.dataset['sizeBytes'] ?? '0');
        const verdict = evaluateGapDrop(loc, tNodeId, tDiskId, gapStart, gapSize);
        if (!verdict.canFit) {
          dragTooltip.textContent = revealBidiControls(
            `${part.label} -> ${verdict.reason ?? 'Cannot drop here'}`,
          );
        } else {
          const footprint = el(doc, 'div', 'as-dp-gap-footprint');
          footprint.setAttribute('aria-hidden', 'true');
          const { targetStartBytes, isAdjacentSameDisk } = computeGapDropStartBytes(hoveredGap, clientX);
          let leftPct = 0;
          let footprintPct = gapSize > 0 ? Math.min(100, (part.sizeBytes / gapSize) * 100) : 100;
          if (gapSize > 0 && targetStartBytes !== undefined) {
            if (isAdjacentSameDisk) {
              const visStart = Math.max(gapStart, targetStartBytes);
              const visEnd = Math.min(gapStart + gapSize, targetStartBytes + part.sizeBytes);
              leftPct = Math.max(0, Math.min(100, ((visStart - gapStart) / gapSize) * 100));
              footprintPct = Math.max(0, Math.min(100 - leftPct, ((visEnd - visStart) / gapSize) * 100));
            } else {
              leftPct = Math.max(0, Math.min(100, ((targetStartBytes - gapStart) / gapSize) * 100));
              footprintPct = Math.min(100 - leftPct, (part.sizeBytes / gapSize) * 100);
            }
          }
          footprint.style.insetInlineStart = `${leftPct.toFixed(2)}%`;
          footprint.style.width = `${footprintPct.toFixed(2)}%`;
          hoveredGap.appendChild(footprint);
          if (tNodeId !== node.id) {
            dragTooltip.textContent = revealBidiControls(
              `Migrate node: ${part.label} -> ${tNodeId} / ${tDiskId}`,
            );
          } else if (tDiskId !== disk.id) {
            dragTooltip.textContent = revealBidiControls(
              `Migrate disk: ${part.label} -> ${tDiskId}`,
            );
          } else {
            dragTooltip.textContent = revealBidiControls(`Move ${part.label} within ${disk.device}`);
          }
        }
      } else {
        dragTooltip.textContent = revealBidiControls(
          `Drop ${part.label} (${formatBytes(part.sizeBytes)}) on an unallocated gap`,
        );
      }
      positionOverlay(dragGhost, clientX, clientY, 12, 12);
      positionOverlay(dragTooltip, clientX, clientY, 12, -28);
    };

    const onMove = (moveEvent: PointerEvent): void => {
      if (moveEvent.pointerId !== pointerId) {
        return;
      }
      if (moveEvent.pointerType === 'mouse' && moveEvent.buttons === 0) {
        cleanup();
        render();
        return;
      }
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;
      if (!dragging) {
        if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) {
          return;
        }
        dragging = true;
        selectedPartitionId = part.id;
        isOffDisk = !isPointerWithinSameDisk(moveEvent.clientY);
        dragGhost.textContent = revealBidiControls(
          `${part.label} · ${part.fsType} · ${formatBytes(part.sizeBytes)}`,
        );
        if (isOffDisk) {
          partEl.classList.add('is-dragging');
          highlightGapsForScope(loc, 'all');
          dragGhost.hidden = false;
        } else {
          highlightGapsForScope(loc, 'same-disk');
          dragGhost.hidden = true;
        }
        dragTooltip.hidden = false;
      }
      updateHover(moveEvent.clientX, moveEvent.clientY);
    };

    const onUp = (upEvent: PointerEvent): void => {
      if (upEvent.pointerId !== pointerId) {
        return;
      }
      const wasDragging = dragging;
      const endedOffDisk = isOffDisk;
      const wasSliding = isSliding;
      const finalSlideStart = slideTargetStartBytes;
      const rawTargetGap = wasDragging
        ? (findGapAtPoint(upEvent.clientX, upEvent.clientY) ?? hoveredGap)
        : null;
      const targetGap =
        rawTargetGap &&
        (endedOffDisk ||
          (rawTargetGap.dataset['nodeId'] === node.id &&
            rawTargetGap.dataset['diskId'] === disk.id))
          ? rawTargetGap
          : null;
      cleanup();

      if (!wasDragging) {
        return;
      }

      suppressNextClick = true;
      setTimeout(() => {
        suppressNextClick = false;
      }, 0);

      if (!endedOffDisk && wasSliding) {
        // Commit only what slide preview showed; if clamped at unchanged start, commit nothing.
        if (finalSlideStart !== null && Math.round(finalSlideStart) !== part.startBytes) {
          movePartition({
            partitionId: part.id,
            targetNodeId: node.id,
            targetDiskId: disk.id,
            targetStartBytes: finalSlideStart,
            allowCrossNode,
          });
          return;
        }
        render();
        return;
      }

      if (!targetGap) {
        // Allow short horizontal slides over the partition's own body/bar within merged adjacent free space.
        const barRect = bar.getBoundingClientRect();
        const overOwnBar =
          barRect.width > 0 &&
          upEvent.clientY >= barRect.top - SAME_DISK_DRAG_MARGIN_PX &&
          upEvent.clientY <= barRect.bottom + SAME_DISK_DRAG_MARGIN_PX &&
          upEvent.clientX >= barRect.left &&
          upEvent.clientX <= barRect.right;
        const merged = overOwnBar ? findMergedSelfGap(disk, node.id, part) : null;
        if (merged && merged.sizeBytes > part.sizeBytes) {
          const dx = (upEvent.clientX - startX) * dirSign;
          const bytesPerPx = disk.sizeBytes / barRect.width;
          const targetStartBytes = Math.max(
            merged.startBytes,
            Math.min(part.startBytes + dx * bytesPerPx, merged.endBytes - part.sizeBytes),
          );
          if (Math.round(targetStartBytes) !== part.startBytes) {
            movePartition({
              partitionId: part.id,
              targetNodeId: node.id,
              targetDiskId: disk.id,
              targetStartBytes,
              allowCrossNode,
            });
            return;
          }
        }
        render();
        return;
      }

      const targetNodeId = targetGap.dataset['nodeId'] ?? '';
      const targetDiskId = targetGap.dataset['diskId'] ?? '';
      const targetGapId = targetGap.dataset['gapId'];
      const { targetStartBytes } = computeGapDropStartBytes(targetGap, upEvent.clientX);

      movePartition({
        partitionId: part.id,
        targetNodeId,
        targetDiskId,
        ...(targetGapId !== undefined ? { targetGapId } : {}),
        ...(targetStartBytes !== undefined ? { targetStartBytes } : {}),
        allowCrossNode,
      });
    };

    const onCancel = (cancelEvent: PointerEvent): void => {
      if (cancelEvent.pointerId !== pointerId) {
        return;
      }
      cleanup();
      render();
    };

    const onBlur = (): void => {
      cleanup();
      render();
    };

    const onKeyDown = (keyEvent: KeyboardEvent): void => {
      if (keyEvent.key !== 'Escape') {
        return;
      }
      keyEvent.preventDefault();
      cleanup();
      render();
    };

    activeDragCleanup = cleanup;
    activeDragPointerId = pointerId;
    win.addEventListener('pointermove', onMove as EventListener);
    win.addEventListener('pointerup', onUp as EventListener);
    win.addEventListener('pointercancel', onCancel as EventListener);
    win.addEventListener('keydown', onKeyDown as EventListener);
    win.addEventListener('blur', onBlur);
  }

  function movePartitionToAdjacentGap(
    node: StorageNode,
    disk: DiskDevice,
    part: DiskPartition,
    direction: 1 | -1,
  ): void {
    interface CandidatePosition {
      nodeId: string;
      nodeIndex: number;
      diskId: string;
      diskIndex: number;
      startBytes: number;
      isCurrent: boolean;
    }

    const positions: CandidatePosition[] = [];
    const seen = new Map<string, CandidatePosition>();
    const landInGap = (gapStart: number, gapEnd: number, rawStart: number): number => {
      const maxStart = gapEnd - part.sizeBytes;
      const snapped = alignBytes > 1 ? Math.round(rawStart / alignBytes) * alignBytes : rawStart;
      return Math.max(gapStart, Math.min(snapped, maxStart));
    };
    const addPosition = (pos: CandidatePosition): void => {
      const key = `${pos.nodeId}\0${pos.diskId}\0${pos.startBytes}`;
      const existing = seen.get(key);
      if (existing) {
        if (pos.isCurrent) {
          existing.isCurrent = true;
        }
        return;
      }
      seen.set(key, pos);
      positions.push(pos);
    };

    for (let nodeIndex = 0; nodeIndex < currentSnapshot.nodes.length; nodeIndex += 1) {
      const n = currentSnapshot.nodes[nodeIndex]!;
      if (!allowCrossNode && n.id !== node.id) {
        continue;
      }
      for (let diskIndex = 0; diskIndex < n.disks.length; diskIndex += 1) {
        const d = n.disks[diskIndex]!;
        const isCurrentDisk = n.id === node.id && d.id === disk.id;
        if (isCurrentDisk) {
          addPosition({
            nodeId: n.id,
            nodeIndex,
            diskId: d.id,
            diskIndex,
            startBytes: part.startBytes,
            isCurrent: true,
          });
        }
        const segs = computeDiskSegments(d, n.id, isCurrentDisk ? part.id : undefined);
        for (const seg of segs) {
          if (seg.kind !== 'unallocated' || seg.sizeBytes < part.sizeBytes) {
            continue;
          }
          if (isCurrentDisk) {
            if (seg.startBytes === part.startBytes && seg.endBytes === part.startBytes + part.sizeBytes) {
              continue;
            }
            const leftAligned = landInGap(seg.startBytes, seg.endBytes, seg.startBytes);
            if (leftAligned < part.startBytes) {
              addPosition({
                nodeId: n.id,
                nodeIndex,
                diskId: d.id,
                diskIndex,
                startBytes: leftAligned,
                isCurrent: false,
              });
            }
            const rightAligned = landInGap(seg.startBytes, seg.endBytes, seg.endBytes - part.sizeBytes);
            if (rightAligned > part.startBytes) {
              addPosition({
                nodeId: n.id,
                nodeIndex,
                diskId: d.id,
                diskIndex,
                startBytes: rightAligned,
                isCurrent: false,
              });
            }
          } else {
            addPosition({
              nodeId: n.id,
              nodeIndex,
              diskId: d.id,
              diskIndex,
              startBytes: landInGap(seg.startBytes, seg.endBytes, seg.startBytes),
              isCurrent: false,
            });
          }
        }
      }
    }

    positions.sort(
      (a, b) => a.nodeIndex - b.nodeIndex || a.diskIndex - b.diskIndex || a.startBytes - b.startBytes,
    );

    const currentIdx = positions.findIndex((p) => p.isCurrent);
    if (positions.length <= 1 || currentIdx < 0) {
      announce(`No other free gap available for ${part.label}.`);
      return;
    }

    const targetIdx = (currentIdx + direction + positions.length) % positions.length;
    const target = positions[targetIdx]!;
    movePartition({
      partitionId: part.id,
      targetNodeId: target.nodeId,
      targetDiskId: target.diskId,
      targetStartBytes: target.startBytes,
      allowCrossNode,
    });
  }

  function renderPartitionSegment(
    node: StorageNode,
    disk: DiskDevice,
    seg: PartitionSegment,
    bar: HTMLElement,
  ): HTMLElement {
    const part = seg.partition;
    const isSelected = selectedPartitionId === part.id;
    const pct = disk.sizeBytes > 0 ? (part.sizeBytes / disk.sizeBytes) * 100 : 0;
    const usedPct = part.sizeBytes > 0 ? Math.min(100, (part.usedBytes / part.sizeBytes) * 100) : 0;

    const fsClass = Object.hasOwn(FS_TONE_CLASS, part.fsType)
      ? FS_TONE_CLASS[part.fsType]!
      : 'as-dp-fs-ext4';
    const partEl = el(doc, 'div', `as-dp-seg as-dp-part ${fsClass}`);
    if (isSelected) {
      partEl.classList.add('is-selected');
    }
    if (part.locked) {
      partEl.classList.add('is-locked');
    }
    if (pct < 8) {
      partEl.classList.add('is-compact');
    }
    if (pct < 3) {
      partEl.classList.add('is-tiny');
    }

    const partAriaLabel = revealBidiControls(
      `${part.label}, ${part.fsType}, ${formatBytes(part.sizeBytes)} allocated, ${formatBytes(part.usedBytes)} used${part.locked ? ', locked' : ''}`,
    );

    partEl.dataset['partitionId'] = part.id;
    partEl.dataset['diskId'] = disk.id;
    partEl.dataset['nodeId'] = node.id;
    partEl.style.flexGrow = String(Math.max(part.sizeBytes, 1));
    partEl.style.flexBasis = '0px';
    partEl.setAttribute('role', 'group');
    partEl.setAttribute('aria-label', partAriaLabel);

    const bodyBtn = el(doc, 'button', 'as-dp-part-body');
    bodyBtn.type = 'button';
    bodyBtn.dataset['partitionId'] = part.id;
    bodyBtn.setAttribute('aria-pressed', String(isSelected));
    bodyBtn.setAttribute('aria-label', partAriaLabel);

    if (showUsedOverlay) {
      const usedFill = el(doc, 'div', 'as-dp-used-fill');
      usedFill.style.width = `${usedPct.toFixed(2)}%`;
      usedFill.setAttribute('aria-hidden', 'true');
      bodyBtn.appendChild(usedFill);

      const floorLine = el(doc, 'div', 'as-dp-used-floor-line');
      floorLine.style.insetInlineStart = `${usedPct.toFixed(2)}%`;
      floorLine.setAttribute('aria-hidden', 'true');
      floorLine.hidden = !(part.usedBytes > 0 && part.usedBytes < part.sizeBytes);
      bodyBtn.appendChild(floorLine);
    }

    const content = el(doc, 'div', 'as-dp-part-content');
    const topLine = el(doc, 'div', 'as-dp-part-top');
    topLine.appendChild(el(doc, 'span', 'as-dp-part-label', part.label));
    if (part.locked) {
      const lockWrap = el(doc, 'span', 'as-dp-part-lock');
      lockWrap.setAttribute('title', revealBidiControls(part.lockReason ?? 'Locked partition'));
      const { svg } = createSvgIcon(doc, 'lock');
      lockWrap.appendChild(svg);
      topLine.appendChild(lockWrap);
    }
    const bottomLine = el(doc, 'div', 'as-dp-part-meta');
    bottomLine.append(
      el(doc, 'span', 'as-dp-part-fs', part.fsType),
      el(doc, 'span', 'as-dp-part-size', formatBytes(part.sizeBytes)),
    );
    content.append(topLine, bottomLine);
    bodyBtn.appendChild(content);
    partEl.appendChild(bodyBtn);

    // Selection & keyboard navigation / slide / move
    bodyBtn.addEventListener('click', (event) => {
      if (suppressNextClick) {
        return;
      }
      if ((event.target as Element | null)?.closest('.as-dp-handle')) {
        return;
      }
      selectPartition(part.id);
    });

    bodyBtn.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        selectPartition(part.id);
        return;
      }

      const isGapJump =
        event.key === '[' ||
        event.key === ']' ||
        event.key === 'PageUp' ||
        event.key === 'PageDown' ||
        (event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight'));

      if (isGapJump) {
        event.preventDefault();
        if (isInteractionLocked() || part.locked) {
          announce(readOnly ? 'Planner is in read-only mode.' : isApplying ? 'Cannot edit while apply is in progress.' : `${part.label} is locked and cannot be moved.`);
          return;
        }
        const dir: 1 | -1 =
          event.key === ']' || event.key === 'PageDown' || event.key === 'ArrowRight' ? 1 : -1;
        movePartitionToAdjacentGap(node, disk, part, dir);
        return;
      }

      if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        if (!isInteractionLocked() && !part.locked) {
          const merged = findMergedSelfGap(disk, node.id, part);
          const dir = event.key === 'ArrowRight' ? 1 : -1;
          const baseStep = disk.sizeBytes >= 10 * GIB
            ? 1 * GIB
            : Math.max(alignBytes, Math.round(disk.sizeBytes / 100 / alignBytes) * alignBytes);
          const step = event.shiftKey ? baseStep * 5 : baseStep;
          if (merged && merged.sizeBytes > part.sizeBytes) {
            const targetStart = Math.max(
              merged.startBytes,
              Math.min(part.startBytes + dir * step, merged.endBytes - part.sizeBytes),
            );
            event.preventDefault();
            if (targetStart === part.startBytes) {
              announce(`${part.label} is at the edge of available free space.`);
            } else {
              movePartition({
                partitionId: part.id,
                targetNodeId: node.id,
                targetDiskId: disk.id,
                targetStartBytes: targetStart,
                allowCrossNode,
              });
            }
            return;
          }
        }
        // Fallback focus traversal across partitions on the same disk when locked, read-only, or no adjacent space.
        const sorted = disk.partitions.slice().sort((a, b) => a.startBytes - b.startBytes);
        const idx = sorted.findIndex((p) => p.id === part.id);
        const nextIdx = event.key === 'ArrowRight' ? idx + 1 : idx - 1;
        const target = sorted[nextIdx];
        if (target) {
          event.preventDefault();
          selectPartition(target.id);
          const targetEl = root.querySelector<HTMLElement>(
            `.as-dp-part-body[data-partition-id="${cssEscape(target.id)}"]`,
          );
          targetEl?.focus();
        }
      }
    });

    // Pure Pointer Events body drag-move / slide (no HTML5 draggable).
    if (!isInteractionLocked() && !part.locked) {
      partEl.addEventListener('pointerdown', (downEvent) => {
        if (downEvent.button !== 0 && downEvent.pointerType === 'mouse') {
          return;
        }
        if ((downEvent.target as Element | null)?.closest('.as-dp-handle')) {
          return;
        }
        startBodyDrag(downEvent, node, disk, part, partEl, bar);
      });
    }

    // Left and right pointer drag-resize handles (siblings of bodyBtn inside role="group").
    if (!isInteractionLocked() && !part.locked) {
      partEl.appendChild(createResizeHandle(disk, part, 'left', partEl, bar));
      partEl.appendChild(createResizeHandle(disk, part, 'right', partEl, bar));
    }

    return partEl;
  }

  function createResizeHandle(
    disk: DiskDevice,
    part: DiskPartition,
    edge: 'left' | 'right',
    partEl: HTMLElement,
    bar: HTMLElement,
  ): HTMLElement {
    const handle = el(doc, 'div', `as-dp-handle as-dp-handle-${edge}`);
    handle.dataset['edge'] = edge;
    handle.dataset['partitionId'] = part.id;
    handle.setAttribute('role', 'separator');
    handle.setAttribute('tabindex', '0');
    handle.setAttribute('aria-orientation', 'vertical');
    handle.setAttribute('aria-label', revealBidiControls(`Resize ${edge} edge of ${part.label}`));

    const boundsForAria = computeResizeBounds(disk, part.id, edge, minPartitionBytes);
    if (boundsForAria) {
      handle.setAttribute('aria-valuemin', String(boundsForAria.minSizeBytes));
      handle.setAttribute('aria-valuemax', String(boundsForAria.maxSizeBytes));
      handle.setAttribute('aria-valuenow', String(part.sizeBytes));
      handle.setAttribute('aria-valuetext', formatBytes(part.sizeBytes));
    }

    // Inline keyboard resize on focused handle.
    handle.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') {
        return;
      }
      event.preventDefault();
      event.stopPropagation();

      const bounds = computeResizeBounds(disk, part.id, edge, minPartitionBytes);
      if (!bounds) {
        return;
      }
      const baseStep = disk.sizeBytes >= 10 * GIB
        ? 1 * GIB
        : Math.max(alignBytes, Math.round(disk.sizeBytes / 100 / alignBytes) * alignBytes);
      const step = event.shiftKey ? baseStep * 5 : baseStep;
      const direction = event.key === 'ArrowRight' ? 1 : -1;
      const delta = edge === 'right' ? direction * step : -direction * step;
      const rawTarget = part.sizeBytes + delta;
      const nextSize = clampResizeSize(bounds, rawTarget, alignBytes);

      if (nextSize === part.sizeBytes) {
        if (rawTarget < bounds.minSizeBytes && bounds.minSizeBytes === part.usedBytes) {
          announce(`${part.label} is at content floor (${formatBytes(part.usedBytes)}).`);
        } else {
          announce(`${part.label} cannot resize further on ${edge} edge.`);
        }
        return;
      }

      resizePartition({
        partitionId: part.id,
        edge,
        newSizeBytes: nextSize,
        clamp: true,
      });

      const refocused = root.querySelector<HTMLElement>(
        `.as-dp-handle[data-partition-id="${cssEscape(part.id)}"][data-edge="${cssEscape(edge)}"]`,
      );
      refocused?.focus();
    });

    // Delegated window Pointer Events resize.
    handle.addEventListener('pointerdown', (downEvent) => {
      if (downEvent.button !== 0 && downEvent.pointerType === 'mouse') {
        return;
      }
      if (activeDragCleanup !== null && activeDragPointerId !== downEvent.pointerId) {
        return;
      }
      downEvent.preventDefault();
      downEvent.stopPropagation();

      const bounds = computeResizeBounds(disk, part.id, edge, minPartitionBytes);
      if (!bounds) {
        return;
      }

      activeDragCleanup?.();

      const barRect = bar.getBoundingClientRect();
      const barWidth = Math.max(barRect.width, 1);
      const startX = downEvent.clientX;
      const startSize = part.sizeBytes;
      const pointerId = downEvent.pointerId;
      let latestSize = startSize;

      const sibling = edge === 'right' ? partEl.nextElementSibling : partEl.previousElementSibling;
      const adjGapEl = sibling && sibling.classList.contains('as-dp-gap') ? (sibling as HTMLElement) : null;
      const adjGapStartSize = adjGapEl ? Number(adjGapEl.dataset['sizeBytes'] ?? '0') : 0;
      const usedFillEl = partEl.querySelector<HTMLElement>('.as-dp-used-fill');
      const usedFloorLineEl = partEl.querySelector<HTMLElement>('.as-dp-used-floor-line');

      partEl.classList.add('is-resizing');
      dragTooltip.hidden = false;

      const updateTooltip = (clientX: number, clientY: number, size: number, rawSize: number): void => {
        const delta = size - startSize;
        const atContentFloor =
          (rawSize <= bounds.minSizeBytes || size === bounds.minSizeBytes) &&
          size === Math.max(part.usedBytes, minPartitionBytes);
        const atBound = rawSize > bounds.maxSizeBytes && size === bounds.maxSizeBytes;
        const note = atContentFloor ? ' — at content floor' : atBound ? ' — at bound' : '';
        dragTooltip.textContent = revealBidiControls(
          `${part.label}: ${formatBytes(size)} (${formatByteDelta(delta)})${note}`,
        );
        positionOverlay(dragTooltip, clientX, clientY, 12, -28);
      };

      updateTooltip(downEvent.clientX, downEvent.clientY, startSize, startSize);

      const cleanup = (): void => {
        win.removeEventListener('pointermove', onMove as EventListener);
        win.removeEventListener('pointerup', onUp as EventListener);
        win.removeEventListener('pointercancel', onCancel as EventListener);
        win.removeEventListener('keydown', onKeyDown as EventListener);
        win.removeEventListener('blur', onBlur);
        partEl.classList.remove('is-resizing');
        dragTooltip.hidden = true;
        if (activeDragCleanup === cleanup) {
          activeDragCleanup = null;
          activeDragPointerId = null;
        }
      };

      const onMove = (moveEvent: PointerEvent): void => {
        if (moveEvent.pointerId !== pointerId) {
          return;
        }
        if (moveEvent.pointerType === 'mouse' && moveEvent.buttons === 0) {
          cleanup();
          render();
          return;
        }
        const dx = moveEvent.clientX - startX;
        if (dx === 0) {
          latestSize = startSize;
          partEl.style.flexGrow = String(Math.max(startSize, 1));
          if (adjGapEl && adjGapStartSize > 0) {
            adjGapEl.style.flexGrow = String(Math.max(adjGapStartSize, 1));
          }
          if (usedFillEl && startSize > 0) {
            const usedPct = Math.min(100, (part.usedBytes / startSize) * 100);
            usedFillEl.style.width = `${usedPct.toFixed(2)}%`;
            if (usedFloorLineEl) {
              usedFloorLineEl.style.insetInlineStart = `${usedPct.toFixed(2)}%`;
              usedFloorLineEl.hidden = !(part.usedBytes > 0 && part.usedBytes < startSize);
            }
          }
          updateTooltip(moveEvent.clientX, moveEvent.clientY, startSize, startSize);
          return;
        }
        const bytesPerPx = disk.sizeBytes / barWidth;
        const deltaBytes = edge === 'right' ? dx * bytesPerPx : -dx * bytesPerPx;
        const rawSize = startSize + deltaBytes;
        latestSize = clampResizeSize(bounds, rawSize, alignBytes);

        partEl.style.flexGrow = String(Math.max(latestSize, 1));
        if (adjGapEl && adjGapStartSize > 0) {
          const nextGapSize = Math.max(adjGapStartSize - (latestSize - startSize), 1);
          adjGapEl.style.flexGrow = String(nextGapSize);
        }
        if (usedFillEl && latestSize > 0) {
          const usedPct = Math.min(100, (part.usedBytes / latestSize) * 100);
          usedFillEl.style.width = `${usedPct.toFixed(2)}%`;
          if (usedFloorLineEl) {
            usedFloorLineEl.style.insetInlineStart = `${usedPct.toFixed(2)}%`;
            usedFloorLineEl.hidden = !(part.usedBytes > 0 && part.usedBytes < latestSize);
          }
        }
        updateTooltip(moveEvent.clientX, moveEvent.clientY, latestSize, rawSize);
      };

      const onUp = (upEvent: PointerEvent): void => {
        if (upEvent.pointerId !== pointerId) {
          return;
        }
        cleanup();
        if (latestSize !== startSize) {
          resizePartition({
            partitionId: part.id,
            edge,
            newSizeBytes: latestSize,
            clamp: true,
          });
        } else {
          render();
        }
      };

      const onCancel = (cancelEvent: PointerEvent): void => {
        if (cancelEvent.pointerId !== pointerId) {
          return;
        }
        cleanup();
        render();
      };

      const onBlur = (): void => {
        cleanup();
        render();
      };

      const onKeyDown = (keyEvent: KeyboardEvent): void => {
        if (keyEvent.key !== 'Escape') {
          return;
        }
        keyEvent.preventDefault();
        cleanup();
        render();
      };

      activeDragCleanup = cleanup;
      activeDragPointerId = pointerId;
      win.addEventListener('pointermove', onMove as EventListener);
      win.addEventListener('pointerup', onUp as EventListener);
      win.addEventListener('pointercancel', onCancel as EventListener);
      win.addEventListener('keydown', onKeyDown as EventListener);
      win.addEventListener('blur', onBlur);
    });

    return handle;
  }

  function renderFooter(): void {
    clearChildren(footerEl);

    const bar = el(doc, 'div', 'as-dp-footer-bar');

    const actions = el(doc, 'div', 'as-dp-actions');
    const copyBtn = makeButton(
      doc,
      exportFeedbackText || 'Copy JSON',
      'as-dp-btn as-dp-btn-accent',
      {
        icon: 'copy',
        action: 'copy',
        ariaLabel: 'Copy non-destructive JSON plan',
        onClick: () => exportPlan(),
      },
    );

    if (readOnly) {
      // Read-only mode omits mutating controls completely rather than disabling them.
      actions.append(copyBtn);
    } else {
      const undoBtn = makeButton(doc, 'Undo', 'as-dp-btn', {
        icon: 'undo',
        action: 'undo',
        disabled: isApplying || undoStack.length === 0,
        ariaLabel: 'Undo last operation',
        onClick: () => undo(),
      });
      const redoBtn = makeButton(doc, 'Redo', 'as-dp-btn', {
        icon: 'repeat',
        action: 'redo',
        disabled: isApplying || redoStack.length === 0,
        ariaLabel: 'Redo operation',
        onClick: () => redo(),
      });
      const resetBtn = makeButton(doc, 'Reset', 'as-dp-btn', {
        icon: 'refresh',
        action: 'reset',
        disabled: isApplying || (operations.length === 0 && undoStack.length === 0),
        ariaLabel: 'Reset all planned changes',
        onClick: () => reset(),
      });
      const applyLabel = isApplying ? 'Applying…' : (applyFeedbackText || 'Apply');
      const applyBtn = makeButton(
        doc,
        applyLabel,
        'as-dp-btn as-dp-btn-primary',
        {
          icon: 'check',
          action: 'apply',
          disabled: isApplying || !onApply || operations.length === 0,
          ariaLabel: isApplying
            ? 'Applying…'
            : applyFeedbackText
              ? applyFeedbackText
              : !onApply
                ? 'Apply unavailable (no apply handler configured)'
                : operations.length === 0
                  ? 'Apply planned operations (no pending operations)'
                  : `Apply ${operations.length} pending ${operations.length === 1 ? 'operation' : 'operations'}`,
          onClick: () => {
            void applyPlan();
          },
        },
      );
      actions.append(undoBtn, redoBtn, resetBtn, copyBtn, applyBtn);
    }

    if (operations.length > 0) {
      const toggleBtn = el(doc, 'button', 'as-dp-pending-toggle');
      toggleBtn.type = 'button';
      toggleBtn.setAttribute('aria-expanded', String(opsExpanded));
      const listId = pendingOpsPanelId;
      toggleBtn.setAttribute('aria-controls', listId);
      const chevronWrap = el(doc, 'span', 'as-dp-pending-chevron');
      chevronWrap.setAttribute('aria-hidden', 'true');
      const { svg } = createSvgIcon(doc, 'chevron-right');
      chevronWrap.appendChild(svg);
      const labelEl = el(
        doc,
        'span',
        'as-dp-pending-label',
        `${operations.length} pending ${operations.length === 1 ? 'operation' : 'operations'}`,
      );
      labelEl.dataset['count'] = String(operations.length);
      toggleBtn.append(chevronWrap, labelEl);
      toggleBtn.addEventListener('click', () => {
        opsExpanded = !opsExpanded;
        toggleBtn.setAttribute('aria-expanded', String(opsExpanded));
        const foldEl = footerEl.querySelector<HTMLElement>('.as-dp-pending-fold');
        if (foldEl) {
          foldEl.dataset['asOpen'] = String(opsExpanded);
          foldEl.hidden = !opsExpanded;
        }
      });

      bar.append(toggleBtn, actions);
      footerEl.appendChild(bar);

      const fold = el(doc, 'div', 'as-fold as-dp-pending-fold');
      fold.id = listId;
      fold.dataset['asOpen'] = String(opsExpanded);
      fold.hidden = !opsExpanded;
      const foldBody = el(doc, 'div', 'as-fold-body as-dp-pending-body');

      const list = el(doc, 'ol', 'as-dp-op-list');
      for (const op of operations) {
        const li = el(doc, 'li', 'as-dp-op-row');
        li.dataset['opType'] = op.type;
        li.appendChild(el(doc, 'span', `as-dp-op-pill as-dp-op-${op.type}`, OP_TYPE_LABELS[op.type]));
        li.appendChild(el(doc, 'span', 'as-dp-op-summary', op.summary));
        if (op.sizeDeltaBytes !== 0) {
          li.appendChild(
            el(
              doc,
              'span',
              `as-dp-op-delta ${op.sizeDeltaBytes > 0 ? 'is-grow' : 'is-shrink'}`,
              formatByteDelta(op.sizeDeltaBytes),
            ),
          );
        }
        list.appendChild(li);
      }
      foldBody.appendChild(list);
      fold.appendChild(foldBody);
      footerEl.appendChild(fold);
      return;
    }

    // Zero pending operations: hide pending disclosure cleanly.
    bar.append(el(doc, 'span', 'as-dp-footer-spacer'), actions);
    footerEl.appendChild(bar);
  }

  function render(): void {
    if (destroyed) {
      return;
    }
    const focusKey = captureFocusKey();
    renderNodes();
    renderValidation();
    renderFooter();
    restoreFocusKey(focusKey);
  }

  render();

  return {
    element: root,
    update(nextSnapshot?: DiskLayoutSnapshot, nextOptions?: Partial<DiskPlannerOptions>): void {
      activeDragCleanup?.();
      if (nextOptions) {
        if (nextOptions.surface !== undefined) {
          surface = nextOptions.surface === 'plain' ? 'plain' : 'card';
          root.dataset['surface'] = surface;
        }
        if (nextOptions.showUsedOverlay !== undefined) showUsedOverlay = nextOptions.showUsedOverlay;
        if (nextOptions.allowCrossNode !== undefined) allowCrossNode = nextOptions.allowCrossNode;
        if (nextOptions.readOnly !== undefined) readOnly = nextOptions.readOnly;
        if (nextOptions.alignBytes !== undefined) alignBytes = nextOptions.alignBytes;
        if (nextOptions.minPartitionBytes !== undefined) minPartitionBytes = nextOptions.minPartitionBytes;
        if (nextOptions.heading !== undefined) {
          heading = nextOptions.heading;
          root.setAttribute('aria-label', heading);
        }
        if (nextOptions.onChange !== undefined) onChange = nextOptions.onChange;
        if (nextOptions.onExportPlan !== undefined) onExportPlan = nextOptions.onExportPlan;
        if ('onApply' in nextOptions) onApply = nextOptions.onApply;
      }
      if (nextSnapshot !== undefined) {
        applyEpoch += 1;
        isApplying = false;
        applyFeedbackText = '';
        if (applyFeedbackTimer) {
          clearTimeout(applyFeedbackTimer);
          applyFeedbackTimer = null;
        }
        initialSnapshot = cloneSnapshot(nextSnapshot);
        currentSnapshot = cloneSnapshot(nextSnapshot);
        operations = [];
        undoStack = [];
        redoStack = [];
        undoOpsStack = [];
        redoOpsStack = [];
        lastValidation = null;
        selectedPartitionId = findFirstPartitionId(currentSnapshot);
        render();
        emitChange();
        return;
      }
      render();
    },
    getState,
    resizePartition,
    movePartition,
    reorderPartitions,
    selectPartition,
    undo,
    redo,
    reset,
    exportPlan,
    applyPlan,
    destroy(): void {
      destroyed = true;
      applyEpoch += 1;
      isApplying = false;
      activeDragCleanup?.();
      if (exportFeedbackTimer) {
        clearTimeout(exportFeedbackTimer);
        exportFeedbackTimer = null;
      }
      if (applyFeedbackTimer) {
        clearTimeout(applyFeedbackTimer);
        applyFeedbackTimer = null;
      }
      root.remove();
    },
  };
}
