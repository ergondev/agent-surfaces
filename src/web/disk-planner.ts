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

export interface DiskPlannerOptions {
  readonly doc?: Document;
  readonly showUsedOverlay?: boolean;
  readonly allowCrossNode?: boolean;
  readonly readOnly?: boolean;
  readonly alignBytes?: number;
  readonly minPartitionBytes?: number;
  readonly className?: string;
  readonly heading?: string;
  readonly onChange?: (state: DiskPlannerState) => void;
  readonly onExportPlan?: (plan: DiskPlanExport) => void;
}

export interface DiskPlannerHandle {
  readonly element: HTMLElement;
  update(snapshot: DiskLayoutSnapshot, nextOptions?: Partial<DiskPlannerOptions>): void;
  getState(): DiskPlannerState;
  resizePartition(request: ResizeRequest): OperationResult;
  movePartition(request: MoveRequest): OperationResult;
  reorderPartitions(request: ReorderRequest): OperationResult;
  selectPartition(partitionId: string | null): void;
  undo(): boolean;
  redo(): boolean;
  reset(): void;
  exportPlan(): DiskPlanExport;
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

function makeButton(
  doc: Document,
  label: string,
  className: string,
  opts: {
    icon?: string;
    disabled?: boolean;
    ariaLabel?: string;
    onClick?: () => void;
  } = {},
): HTMLButtonElement {
  const btn = el(doc, 'button', className);
  btn.type = 'button';
  if (opts.disabled) {
    btn.disabled = true;
  }
  if (opts.ariaLabel) {
    btn.setAttribute('aria-label', opts.ariaLabel);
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

  let showUsedOverlay = options.showUsedOverlay ?? true;
  let allowCrossNode = options.allowCrossNode ?? true;
  let readOnly = options.readOnly ?? false;
  let alignBytes = options.alignBytes ?? DEFAULT_ALIGN_BYTES;
  let minPartitionBytes = options.minPartitionBytes ?? DEFAULT_MIN_PARTITION_BYTES;
  let heading = options.heading ?? 'Disk & Partition Planner';
  let onChange = options.onChange;
  let onExportPlan = options.onExportPlan;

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
  let activeDragCleanup: (() => void) | null = null;
  let suppressNextClick = false;
  let destroyed = false;

  const root = el(doc, 'section', 'as-root as-dp');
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

  function exportPlan(): DiskPlanExport {
    const plan = buildDiskPlanExport(initialSnapshot, currentSnapshot, operations);
    onExportPlan?.(plan);
    const json = JSON.stringify(plan, null, 2);
    if (doc.defaultView?.navigator?.clipboard?.writeText) {
      void doc.defaultView.navigator.clipboard.writeText(json).catch(() => {});
    }
    exportFeedbackText = `Copied (${plan.operationCount} ops)`;
    if (exportFeedbackTimer) {
      clearTimeout(exportFeedbackTimer);
    }
    exportFeedbackTimer = setTimeout(() => {
      exportFeedbackText = '';
      if (!destroyed) {
        renderFooter();
      }
    }, 2000);
    renderFooter();
    announce(`Exported plan JSON with ${plan.operationCount} pending operations.`);
    return plan;
  }

  function positionOverlay(overlay: HTMLElement, clientX: number, clientY: number, offsetX: number, offsetY: number): void {
    const rootRect = root.getBoundingClientRect();
    overlay.style.left = `${Math.round(clientX - rootRect.left + offsetX)}px`;
    overlay.style.top = `${Math.round(clientY - rootRect.top + offsetY)}px`;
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
    gapSizeBytes: number,
  ): { canFit: boolean; reason?: string } {
    const isCrossNode = loc.node.id !== targetNodeId;
    if (isCrossNode && !allowCrossNode) {
      return { canFit: false, reason: 'Cross-node migration disabled' };
    }
    if (gapSizeBytes < loc.partition.sizeBytes) {
      return { canFit: false, reason: 'Gap too small' };
    }
    return { canFit: true };
  }

  function clearDropHighlights(): void {
    for (const g of root.querySelectorAll('.as-dp-drop-valid, .as-dp-drop-invalid, .is-drop-hover')) {
      g.classList.remove('as-dp-drop-valid', 'as-dp-drop-invalid', 'is-drop-hover');
    }
  }

  function highlightAllGaps(loc: PartitionLocation): void {
    const gaps = root.querySelectorAll<HTMLElement>('.as-dp-gap[data-gap-id]');
    for (const gapEl of gaps) {
      const targetNodeId = gapEl.dataset['nodeId'] ?? '';
      const gapSizeBytes = Number(gapEl.dataset['sizeBytes'] ?? '0');
      const verdict = evaluateGapDrop(loc, targetNodeId, gapSizeBytes);
      gapEl.classList.toggle('as-dp-drop-valid', verdict.canFit);
      gapEl.classList.toggle('as-dp-drop-invalid', !verdict.canFit);
    }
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
      onClick: () => {
        lastValidation = null;
        renderValidation();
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
    capGroup.append(
      el(doc, 'span', 'as-dp-num', `${formatBytes(totals.totalBytes)} total`),
      el(doc, 'span', 'as-dp-num as-dp-num-muted', `${formatBytes(totals.allocatedBytes)} alloc`),
      el(doc, 'span', 'as-dp-num as-dp-num-free', `${formatBytes(totals.freeBytes)} free`),
    );
    meta.append(idGroup, capGroup);

    const bar = el(doc, 'div', 'as-dp-bar');
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', `${node.name} ${disk.device} partition layout, ${formatBytes(totals.totalBytes)}`);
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

    row.append(meta, bar);
    return row;
  }

  function renderGapSegment(
    node: StorageNode,
    disk: DiskDevice,
    gap: UnallocatedGap,
  ): HTMLElement {
    const pct = disk.sizeBytes > 0 ? (gap.sizeBytes / disk.sizeBytes) * 100 : 0;
    const gapEl = el(doc, 'div', 'as-dp-seg as-dp-gap');
    gapEl.dataset['gapId'] = gap.id;
    gapEl.dataset['diskId'] = disk.id;
    gapEl.dataset['nodeId'] = node.id;
    gapEl.dataset['startBytes'] = String(gap.startBytes);
    gapEl.dataset['sizeBytes'] = String(gap.sizeBytes);
    gapEl.style.flexGrow = String(Math.max(gap.sizeBytes, 1));
    gapEl.style.flexBasis = '0px';
    gapEl.setAttribute('aria-label', `Unallocated space on ${disk.device}, ${formatBytes(gap.sizeBytes)}`);

    const titleText = pct >= 9 ? 'Unallocated' : 'Free';
    const content = el(doc, 'div', 'as-dp-gap-content');
    if (pct >= 5) {
      content.append(
        el(doc, 'span', 'as-dp-gap-title', titleText),
        el(doc, 'span', 'as-dp-gap-size', formatBytes(gap.sizeBytes)),
      );
    } else {
      content.append(el(doc, 'span', 'as-sr', `Unallocated ${formatBytes(gap.sizeBytes)}`));
    }
    gapEl.appendChild(content);

    return gapEl;
  }

  function startBodyDrag(
    downEvent: PointerEvent,
    node: StorageNode,
    disk: DiskDevice,
    part: DiskPartition,
    partEl: HTMLElement,
  ): void {
    const loc = findPartitionLocation(currentSnapshot, part.id);
    if (!loc) {
      return;
    }

    activeDragCleanup?.();

    const startX = downEvent.clientX;
    const startY = downEvent.clientY;
    const pointerId = downEvent.pointerId;
    let dragging = false;
    let hoveredGap: HTMLElement | null = null;

    const cleanup = (): void => {
      win.removeEventListener('pointermove', onMove as EventListener);
      win.removeEventListener('pointerup', onUp as EventListener);
      win.removeEventListener('pointercancel', onCancel as EventListener);
      partEl.classList.remove('is-dragging');
      clearDropHighlights();
      dragGhost.hidden = true;
      dragTooltip.hidden = true;
      if (activeDragCleanup === cleanup) {
        activeDragCleanup = null;
      }
    };

    const updateHover = (clientX: number, clientY: number): void => {
      const nextGap = findGapAtPoint(clientX, clientY);
      if (hoveredGap && hoveredGap !== nextGap) {
        hoveredGap.classList.remove('is-drop-hover');
      }
      hoveredGap = nextGap;
      if (hoveredGap) {
        hoveredGap.classList.add('is-drop-hover');
        const tNodeId = hoveredGap.dataset['nodeId'] ?? '';
        const tDiskId = hoveredGap.dataset['diskId'] ?? '';
        const gapSize = Number(hoveredGap.dataset['sizeBytes'] ?? '0');
        const verdict = evaluateGapDrop(loc, tNodeId, gapSize);
        if (!verdict.canFit) {
          dragTooltip.textContent = `${part.label} -> ${verdict.reason ?? 'Cannot drop here'}`;
        } else if (tNodeId !== node.id) {
          dragTooltip.textContent = `Migrate node: ${part.label} -> ${tNodeId} / ${tDiskId}`;
        } else if (tDiskId !== disk.id) {
          dragTooltip.textContent = `Migrate disk: ${part.label} -> ${tDiskId}`;
        } else {
          dragTooltip.textContent = `Move ${part.label} within ${disk.device}`;
        }
      } else {
        dragTooltip.textContent = `Drop ${part.label} (${formatBytes(part.sizeBytes)}) on an unallocated gap`;
      }
      positionOverlay(dragGhost, clientX, clientY, 12, 12);
      positionOverlay(dragTooltip, clientX, clientY, 12, -28);
    };

    const onMove = (moveEvent: PointerEvent): void => {
      if (moveEvent.pointerId !== pointerId) {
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
        partEl.classList.add('is-dragging');
        highlightAllGaps(loc);
        dragGhost.textContent = `${part.label} · ${part.fsType} · ${formatBytes(part.sizeBytes)}`;
        dragGhost.hidden = false;
        dragTooltip.hidden = false;
      }
      updateHover(moveEvent.clientX, moveEvent.clientY);
    };

    const onUp = (upEvent: PointerEvent): void => {
      if (upEvent.pointerId !== pointerId) {
        return;
      }
      const wasDragging = dragging;
      const targetGap = wasDragging ? (findGapAtPoint(upEvent.clientX, upEvent.clientY) ?? hoveredGap) : null;
      cleanup();

      if (!wasDragging) {
        return;
      }

      suppressNextClick = true;
      setTimeout(() => {
        suppressNextClick = false;
      }, 0);

      if (!targetGap) {
        return;
      }

      const targetNodeId = targetGap.dataset['nodeId'] ?? '';
      const targetDiskId = targetGap.dataset['diskId'] ?? '';
      const targetGapId = targetGap.dataset['gapId'];
      const gapStartBytes = Number(targetGap.dataset['startBytes'] ?? '0');
      const gapSizeBytes = Number(targetGap.dataset['sizeBytes'] ?? '0');

      const isSameDisk = targetNodeId === node.id && targetDiskId === disk.id;
      let targetStartBytes: number | undefined;
      if (isSameDisk && gapSizeBytes >= part.sizeBytes) {
        const gapRect = targetGap.getBoundingClientRect();
        if (gapRect.width > 0) {
          const ratio = Math.max(0, Math.min(1, (upEvent.clientX - gapRect.left) / gapRect.width));
          const maxOffset = Math.max(0, gapSizeBytes - part.sizeBytes);
          targetStartBytes = gapStartBytes + ratio * maxOffset;
        } else {
          targetStartBytes = gapStartBytes;
        }
      }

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
    };

    activeDragCleanup = cleanup;
    win.addEventListener('pointermove', onMove as EventListener);
    win.addEventListener('pointerup', onUp as EventListener);
    win.addEventListener('pointercancel', onCancel as EventListener);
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

    const fsClass = FS_TONE_CLASS[part.fsType] ?? 'as-dp-fs-ext4';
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

    partEl.dataset['partitionId'] = part.id;
    partEl.dataset['diskId'] = disk.id;
    partEl.dataset['nodeId'] = node.id;
    partEl.style.flexGrow = String(Math.max(part.sizeBytes, 1));
    partEl.style.flexBasis = '0px';
    partEl.setAttribute('role', 'button');
    partEl.setAttribute('tabindex', '0');
    partEl.setAttribute('aria-pressed', String(isSelected));
    partEl.setAttribute(
      'aria-label',
      `${part.label}, ${part.fsType}, ${formatBytes(part.sizeBytes)} allocated, ${formatBytes(part.usedBytes)} used${part.locked ? ', locked' : ''}`,
    );

    if (showUsedOverlay) {
      const usedFill = el(doc, 'div', 'as-dp-used-fill');
      usedFill.style.width = `${usedPct.toFixed(2)}%`;
      usedFill.setAttribute('aria-hidden', 'true');
      partEl.appendChild(usedFill);
    }

    const content = el(doc, 'div', 'as-dp-part-content');
    const topLine = el(doc, 'div', 'as-dp-part-top');
    topLine.appendChild(el(doc, 'span', 'as-dp-part-label', part.label));
    if (part.locked) {
      const lockWrap = el(doc, 'span', 'as-dp-part-lock');
      lockWrap.setAttribute('title', part.lockReason ?? 'Locked partition');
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
    partEl.appendChild(content);

    // Selection & keyboard navigation
    partEl.addEventListener('click', (event) => {
      if (suppressNextClick) {
        return;
      }
      if ((event.target as Element | null)?.closest('.as-dp-handle')) {
        return;
      }
      selectPartition(part.id);
    });

    partEl.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        selectPartition(part.id);
        return;
      }
      if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        const sorted = disk.partitions.slice().sort((a, b) => a.startBytes - b.startBytes);
        const idx = sorted.findIndex((p) => p.id === part.id);
        const nextIdx = event.key === 'ArrowRight' ? idx + 1 : idx - 1;
        const target = sorted[nextIdx];
        if (target) {
          event.preventDefault();
          selectPartition(target.id);
          const targetEl = root.querySelector<HTMLElement>(`[data-partition-id="${target.id}"]`);
          targetEl?.focus();
        }
      }
    });

    // Pure Pointer Events body drag-move / slide (no HTML5 draggable).
    if (!readOnly && !part.locked) {
      partEl.addEventListener('pointerdown', (downEvent) => {
        if (downEvent.button !== 0 && downEvent.pointerType === 'mouse') {
          return;
        }
        if ((downEvent.target as Element | null)?.closest('.as-dp-handle')) {
          return;
        }
        startBodyDrag(downEvent, node, disk, part, partEl);
      });
    }

    // Left and right pointer drag-resize handles (delegated to window).
    if (!readOnly && !part.locked) {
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
    handle.setAttribute('aria-label', `Resize ${edge} edge of ${part.label}`);

    const boundsForAria = computeResizeBounds(disk, part.id, edge, minPartitionBytes);
    if (boundsForAria) {
      handle.setAttribute('aria-valuemin', String(boundsForAria.minSizeBytes));
      handle.setAttribute('aria-valuemax', String(boundsForAria.maxSizeBytes));
      handle.setAttribute('aria-valuenow', String(part.sizeBytes));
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
        `.as-dp-handle[data-partition-id="${part.id}"][data-edge="${edge}"]`,
      );
      refocused?.focus();
    });

    // Delegated window Pointer Events resize.
    handle.addEventListener('pointerdown', (downEvent) => {
      if (downEvent.button !== 0 && downEvent.pointerType === 'mouse') {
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

      partEl.classList.add('is-resizing');
      dragTooltip.hidden = false;

      const updateTooltip = (clientX: number, clientY: number, size: number, rawSize: number): void => {
        const delta = size - startSize;
        const atContentFloor =
          (rawSize <= bounds.minSizeBytes || size === bounds.minSizeBytes) &&
          size === Math.max(part.usedBytes, minPartitionBytes);
        const atBound = rawSize > bounds.maxSizeBytes && size === bounds.maxSizeBytes;
        const note = atContentFloor ? ' — at content floor' : atBound ? ' — at bound' : '';
        dragTooltip.textContent = `${part.label}: ${formatBytes(size)} (${formatByteDelta(delta)})${note}`;
        positionOverlay(dragTooltip, clientX, clientY, 12, -28);
      };

      updateTooltip(downEvent.clientX, downEvent.clientY, startSize, startSize);

      const cleanup = (): void => {
        win.removeEventListener('pointermove', onMove as EventListener);
        win.removeEventListener('pointerup', onUp as EventListener);
        win.removeEventListener('pointercancel', onCancel as EventListener);
        partEl.classList.remove('is-resizing');
        dragTooltip.hidden = true;
        if (activeDragCleanup === cleanup) {
          activeDragCleanup = null;
        }
      };

      const onMove = (moveEvent: PointerEvent): void => {
        if (moveEvent.pointerId !== pointerId) {
          return;
        }
        const dx = moveEvent.clientX - startX;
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

      activeDragCleanup = cleanup;
      win.addEventListener('pointermove', onMove as EventListener);
      win.addEventListener('pointerup', onUp as EventListener);
      win.addEventListener('pointercancel', onCancel as EventListener);
    });

    return handle;
  }

  function renderFooter(): void {
    clearChildren(footerEl);

    const bar = el(doc, 'div', 'as-dp-footer-bar');
    const status = el(
      doc,
      'span',
      'as-dp-pending-label',
      `${operations.length} pending ${operations.length === 1 ? 'operation' : 'operations'}`,
    );
    status.dataset['count'] = String(operations.length);

    const actions = el(doc, 'div', 'as-dp-actions');
    const undoBtn = makeButton(doc, 'Undo', 'as-dp-btn', {
      icon: 'undo',
      disabled: readOnly || undoStack.length === 0,
      ariaLabel: 'Undo last operation',
      onClick: () => undo(),
    });
    const redoBtn = makeButton(doc, 'Redo', 'as-dp-btn', {
      icon: 'repeat',
      disabled: readOnly || redoStack.length === 0,
      ariaLabel: 'Redo operation',
      onClick: () => redo(),
    });
    const resetBtn = makeButton(doc, 'Reset', 'as-dp-btn', {
      icon: 'refresh',
      disabled: readOnly || (operations.length === 0 && undoStack.length === 0),
      ariaLabel: 'Reset all planned changes',
      onClick: () => reset(),
    });
    const copyBtn = makeButton(
      doc,
      exportFeedbackText || 'Copy JSON',
      'as-dp-btn as-dp-btn-accent',
      {
        icon: 'copy',
        ariaLabel: 'Copy non-destructive JSON plan',
        onClick: () => exportPlan(),
      },
    );

    actions.append(undoBtn, redoBtn, resetBtn, copyBtn);
    bar.append(status, actions);
    footerEl.appendChild(bar);

    if (operations.length === 0) {
      footerEl.appendChild(
        el(
          doc,
          'p',
          'as-dp-empty-note',
          'Drag partition edges to resize or drag partition bodies onto unallocated gaps to move.',
        ),
      );
      return;
    }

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
    footerEl.appendChild(list);
  }

  function render(): void {
    if (destroyed) {
      return;
    }
    renderNodes();
    renderValidation();
    renderFooter();
  }

  render();

  return {
    element: root,
    update(nextSnapshot: DiskLayoutSnapshot, nextOptions?: Partial<DiskPlannerOptions>): void {
      activeDragCleanup?.();
      if (nextOptions) {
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
    destroy(): void {
      destroyed = true;
      activeDragCleanup?.();
      if (exportFeedbackTimer) {
        clearTimeout(exportFeedbackTimer);
        exportFeedbackTimer = null;
      }
      root.remove();
    },
  };
}
