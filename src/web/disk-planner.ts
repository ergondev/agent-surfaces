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

/**
 * Render an interactive, non-destructive Disk & Partition Layout / Reorderer component.
 */
export function renderDiskPartitionPlanner(
  initialInput: DiskLayoutSnapshot,
  options: DiskPlannerOptions = {},
): DiskPlannerHandle {
  const doc = options.doc ?? globalThis.document;
  if (!doc) {
    throw new Error('renderDiskPartitionPlanner requires a DOM Document.');
  }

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
  let inspectorEdge: 'left' | 'right' = 'right';
  let lastValidation: DiskPlanValidation | null = null;
  let draggedPartitionId: string | null = null;
  let exportFeedbackTimer: ReturnType<typeof setTimeout> | null = null;
  let exportFeedbackText = '';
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

  const headerEl = el(doc, 'header', 'as-dp-header');
  const bodyEl = el(doc, 'div', 'as-dp-body');
  const nodesEl = el(doc, 'div', 'as-dp-nodes');
  const sidebarEl = el(doc, 'div', 'as-dp-side');
  const validationEl = el(doc, 'div', 'as-dp-validation');
  validationEl.setAttribute('role', 'alert');
  validationEl.hidden = true;
  const inspectorEl = el(doc, 'div', 'as-dp-inspector');
  const queueEl = el(doc, 'div', 'as-dp-queue');
  const dragTooltip = el(doc, 'div', 'as-dp-drag-tooltip');
  dragTooltip.hidden = true;

  sidebarEl.append(validationEl, inspectorEl, queueEl);
  bodyEl.append(nodesEl, sidebarEl);
  root.append(headerEl, bodyEl, dragTooltip, liveAnnouncer);

  function announce(msg: string): void {
    liveAnnouncer.textContent = msg;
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
        renderHeader();
      }
    }, 2000);
    renderHeader();
    announce(`Exported plan JSON with ${plan.operationCount} pending operations.`);
    return plan;
  }

  function clearChildren(node: HTMLElement): void {
    while (node.firstChild) {
      node.removeChild(node.firstChild);
    }
  }

  function renderHeader(): void {
    clearChildren(headerEl);
    const titleWrap = el(doc, 'div', 'as-dp-title-wrap');
    const title = el(doc, 'h2', 'as-dp-title', heading);
    const badge = el(doc, 'span', 'as-dp-mode-badge', readOnly ? 'Read-only view' : 'Non-destructive plan');
    titleWrap.append(title, badge);

    const actions = el(doc, 'div', 'as-dp-actions');
    const pendingBadge = el(
      doc,
      'span',
      'as-dp-pending-pill',
      `${operations.length} pending`,
    );
    pendingBadge.dataset['count'] = String(operations.length);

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
    const exportBtn = makeButton(
      doc,
      exportFeedbackText || 'Export JSON',
      'as-dp-btn as-dp-btn-accent',
      {
        icon: 'copy',
        ariaLabel: 'Export non-destructive JSON plan',
        onClick: () => exportPlan(),
      },
    );

    actions.append(pendingBadge, undoBtn, redoBtn, resetBtn, exportBtn);
    headerEl.append(titleWrap, actions);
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
      const nodeEl = el(doc, 'article', 'as-dp-node');
      nodeEl.dataset['nodeId'] = node.id;

      const nodeHead = el(doc, 'div', 'as-dp-node-head');
      const nodeTitleWrap = el(doc, 'div', 'as-dp-node-title-wrap');
      const nodeName = el(doc, 'h3', 'as-dp-node-name', node.name);
      nodeTitleWrap.appendChild(nodeName);
      if (node.role) {
        nodeTitleWrap.appendChild(el(doc, 'span', 'as-dp-chip', node.role));
      }
      const nodeSummary = el(
        doc,
        'span',
        'as-dp-node-summary',
        `${node.disks.length} ${node.disks.length === 1 ? 'disk' : 'disks'}`,
      );
      nodeHead.append(nodeTitleWrap, nodeSummary);
      nodeEl.appendChild(nodeHead);

      const disksWrap = el(doc, 'div', 'as-dp-disks');
      for (const disk of node.disks) {
        disksWrap.appendChild(renderDiskRow(node, disk));
      }
      nodeEl.appendChild(disksWrap);
      nodesEl.appendChild(nodeEl);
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

    const segments = computeDiskSegments(disk, node.id);
    for (const seg of segments) {
      if (seg.kind === 'unallocated') {
        bar.appendChild(renderGapSegment(node, disk, seg, bar));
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
    _bar: HTMLElement,
  ): HTMLElement {
    const pct = disk.sizeBytes > 0 ? (gap.sizeBytes / disk.sizeBytes) * 100 : 0;
    const gapEl = el(doc, 'div', 'as-dp-seg as-dp-gap');
    gapEl.dataset['gapId'] = gap.id;
    gapEl.dataset['diskId'] = disk.id;
    gapEl.dataset['nodeId'] = node.id;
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

    if (!readOnly) {
      gapEl.addEventListener('dragover', (event) => {
        if (!draggedPartitionId) {
          return;
        }
        const loc = findPartitionLocation(currentSnapshot, draggedPartitionId);
        if (!loc) {
          return;
        }
        const isCrossNode = loc.node.id !== node.id;
        const canFit = gap.sizeBytes >= loc.partition.sizeBytes && (!isCrossNode || allowCrossNode);
        event.preventDefault();
        if (event.dataTransfer) {
          event.dataTransfer.dropEffect = canFit ? 'move' : 'none';
        }
        gapEl.classList.toggle('as-dp-drop-valid', canFit);
        gapEl.classList.toggle('as-dp-drop-invalid', !canFit);
      });

      gapEl.addEventListener('dragleave', () => {
        gapEl.classList.remove('as-dp-drop-valid', 'as-dp-drop-invalid');
      });

      gapEl.addEventListener('drop', (event) => {
        event.preventDefault();
        gapEl.classList.remove('as-dp-drop-valid', 'as-dp-drop-invalid');
        const pid = draggedPartitionId || event.dataTransfer?.getData('text/plain') || '';
        draggedPartitionId = null;
        if (!pid) {
          return;
        }
        movePartition({
          partitionId: pid,
          targetNodeId: node.id,
          targetDiskId: disk.id,
          targetGapId: gap.id,
          allowCrossNode,
        });
      });
    }

    return gapEl;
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

    // Drag-and-drop move
    if (!readOnly && !part.locked) {
      partEl.setAttribute('draggable', 'true');
      partEl.addEventListener('dragstart', (event) => {
        draggedPartitionId = part.id;
        partEl.classList.add('is-dragging');
        if (event.dataTransfer) {
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('text/plain', part.id);
        }
      });
      partEl.addEventListener('dragend', () => {
        draggedPartitionId = null;
        partEl.classList.remove('is-dragging');
        for (const g of root.querySelectorAll('.as-dp-drop-valid, .as-dp-drop-invalid')) {
          g.classList.remove('as-dp-drop-valid', 'as-dp-drop-invalid');
        }
      });
    }

    // Left and right pointer drag-resize handles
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
    handle.setAttribute('aria-orientation', 'vertical');
    handle.setAttribute('aria-label', `Resize ${edge} edge of ${part.label}`);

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

      const barRect = bar.getBoundingClientRect();
      const barWidth = Math.max(barRect.width, 1);
      const startX = downEvent.clientX;
      const startSize = part.sizeBytes;
      let latestSize = startSize;

      handle.setPointerCapture?.(downEvent.pointerId);
      partEl.classList.add('is-resizing');
      dragTooltip.hidden = false;

      const updateTooltip = (clientX: number, clientY: number, size: number): void => {
        const delta = size - startSize;
        const clampedFloor = size === bounds.minSizeBytes && size === part.usedBytes;
        const floorNote = clampedFloor ? ' (min: used)' : '';
        dragTooltip.textContent = `${part.label}: ${formatBytes(size)} (${formatByteDelta(delta)})${floorNote}`;
        const rootRect = root.getBoundingClientRect();
        dragTooltip.style.left = `${Math.round(clientX - rootRect.left + 12)}px`;
        dragTooltip.style.top = `${Math.round(clientY - rootRect.top - 28)}px`;
      };

      updateTooltip(downEvent.clientX, downEvent.clientY, startSize);

      const onMove = (moveEvent: PointerEvent): void => {
        const dx = moveEvent.clientX - startX;
        const bytesPerPx = disk.sizeBytes / barWidth;
        const deltaBytes = edge === 'right' ? dx * bytesPerPx : -dx * bytesPerPx;
        latestSize = clampResizeSize(bounds, startSize + deltaBytes, alignBytes);
        partEl.style.flexGrow = String(Math.max(latestSize, 1));
        updateTooltip(moveEvent.clientX, moveEvent.clientY, latestSize);
      };

      const finish = (upEvent: PointerEvent): void => {
        handle.removeEventListener('pointermove', onMove);
        handle.removeEventListener('pointerup', finish);
        handle.removeEventListener('pointercancel', finish);
        handle.releasePointerCapture?.(upEvent.pointerId);
        partEl.classList.remove('is-resizing');
        dragTooltip.hidden = true;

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

      handle.addEventListener('pointermove', onMove);
      handle.addEventListener('pointerup', finish);
      handle.addEventListener('pointercancel', finish);
    });

    return handle;
  }

  function renderInspector(): void {
    clearChildren(inspectorEl);
    const title = el(doc, 'h3', 'as-dp-panel-title', 'Inspector');
    inspectorEl.appendChild(title);

    const loc = selectedPartitionId ? findPartitionLocation(currentSnapshot, selectedPartitionId) : null;
    if (!loc) {
      inspectorEl.appendChild(
        el(doc, 'p', 'as-dp-empty-note', 'Select a partition to inspect details, resize, or move it.'),
      );
      return;
    }

    const { node, disk, partition } = loc;
    const freeInPart = Math.max(0, partition.sizeBytes - partition.usedBytes);

    const head = el(doc, 'div', 'as-dp-insp-head');
    head.append(
      el(doc, 'span', 'as-dp-insp-name', partition.label),
      el(doc, 'span', 'as-dp-chip', partition.fsType),
    );
    if (partition.locked) {
      head.appendChild(el(doc, 'span', 'as-dp-chip as-dp-chip-locked', 'Locked'));
    }
    inspectorEl.appendChild(head);

    const grid = el(doc, 'dl', 'as-dp-kv');
    const pairs: Array<[string, string]> = [
      ['Node', node.name],
      ['Disk', `${disk.device} (${disk.bus})`],
      ['Device', partition.device ?? `${disk.device}p${loc.partitionIndex + 1}`],
      ['Mount', partition.mountPoint ?? 'None'],
      ['Offset', `${formatBytes(partition.startBytes)} - ${formatBytes(partition.startBytes + partition.sizeBytes)}`],
      ['Allocated', formatBytes(partition.sizeBytes)],
      ['Used (floor)', formatBytes(partition.usedBytes)],
      ['Unused inside', formatBytes(freeInPart)],
    ];
    for (const [k, v] of pairs) {
      grid.append(
        el(doc, 'dt', 'as-dp-kv-k', k),
        el(doc, 'dd', 'as-dp-kv-v', v),
      );
    }
    inspectorEl.appendChild(grid);

    if (partition.locked) {
      const note = el(
        doc,
        'p',
        'as-dp-lock-note',
        partition.lockReason ?? 'This partition is locked and cannot be resized or moved.',
      );
      inspectorEl.appendChild(note);
      return;
    }

    // Resize controls (100% keyboard & screen-reader accessible)
    const bounds = computeResizeBounds(disk, partition.id, inspectorEdge, minPartitionBytes);
    if (bounds) {
      const resizeSection = el(doc, 'div', 'as-dp-control-block');
      const rHead = el(doc, 'div', 'as-dp-control-head');
      rHead.appendChild(el(doc, 'span', 'as-dp-control-label', 'Resize partition'));

      const edgeSelect = el(doc, 'select', 'as-dp-select as-dp-select-compact');
      edgeSelect.setAttribute('aria-label', 'Resize edge');
      const optRight = el(doc, 'option', undefined, 'Right edge');
      optRight.value = 'right';
      const optLeft = el(doc, 'option', undefined, 'Left edge');
      optLeft.value = 'left';
      edgeSelect.append(optRight, optLeft);
      edgeSelect.value = inspectorEdge;
      edgeSelect.disabled = readOnly;
      edgeSelect.addEventListener('change', () => {
        inspectorEdge = edgeSelect.value === 'left' ? 'left' : 'right';
        renderInspector();
      });
      rHead.appendChild(edgeSelect);
      resizeSection.appendChild(rHead);

      const minMiB = Math.ceil(bounds.minSizeBytes / MIB);
      const maxMiB = Math.floor(bounds.maxSizeBytes / MIB);
      const curMiB = Math.round(partition.sizeBytes / MIB);

      const slider = el(doc, 'input', 'as-dp-slider');
      slider.type = 'range';
      slider.min = String(minMiB);
      slider.max = String(Math.max(minMiB, maxMiB));
      slider.step = '1';
      slider.value = String(curMiB);
      slider.disabled = readOnly || maxMiB <= minMiB;
      slider.setAttribute('aria-label', `Target size for ${partition.label} in MiB`);

      const numRow = el(doc, 'div', 'as-dp-num-row');
      const numInput = el(doc, 'input', 'as-dp-input');
      numInput.type = 'number';
      numInput.min = String(minMiB);
      numInput.max = String(Math.max(minMiB, maxMiB));
      numInput.step = '1';
      numInput.value = String(curMiB);
      numInput.disabled = readOnly;
      numInput.setAttribute('aria-label', 'Size in MiB');

      const unitLabel = el(doc, 'span', 'as-dp-unit', 'MiB');
      const applyBtn = makeButton(doc, 'Apply', 'as-dp-btn as-dp-btn-small', {
        disabled: readOnly,
        onClick: () => {
          const mib = Number.parseFloat(numInput.value);
          if (!Number.isFinite(mib)) {
            return;
          }
          resizePartition({
            partitionId: partition.id,
            edge: inspectorEdge,
            newSizeBytes: Math.round(mib * MIB),
            clamp: false,
          });
        },
      });

      slider.addEventListener('input', () => {
        numInput.value = slider.value;
      });
      numInput.addEventListener('input', () => {
        const val = Number.parseFloat(numInput.value);
        if (Number.isFinite(val)) {
          slider.value = String(Math.max(minMiB, Math.min(maxMiB, Math.round(val))));
        }
      });

      numRow.append(numInput, unitLabel, applyBtn);
      const hint = el(
        doc,
        'div',
        'as-dp-hint',
        `Min ${formatBytes(bounds.minSizeBytes)} · Max ${formatBytes(bounds.maxSizeBytes)}`,
      );
      resizeSection.append(slider, numRow, hint);
      inspectorEl.appendChild(resizeSection);
    }

    // Move / Migrate target selector
    const moveSection = el(doc, 'div', 'as-dp-control-block');
    moveSection.appendChild(el(doc, 'span', 'as-dp-control-label', 'Move or migrate'));

    const targetSelect = el(doc, 'select', 'as-dp-select');
    targetSelect.setAttribute('aria-label', `Move target for ${partition.label}`);
    targetSelect.disabled = readOnly;

    let optionCount = 0;
    for (const targetNode of currentSnapshot.nodes) {
      if (!allowCrossNode && targetNode.id !== node.id) {
        continue;
      }
      for (const targetDisk of targetNode.disks) {
        const isSameDisk = targetNode.id === node.id && targetDisk.id === disk.id;
        const segments = computeDiskSegments(
          targetDisk,
          targetNode.id,
          isSameDisk ? partition.id : undefined,
        );
        const gaps = segments.filter((s): s is UnallocatedGap => s.kind === 'unallocated');
        for (const gap of gaps) {
          const fits = gap.sizeBytes >= partition.sizeBytes;
          const label = `${targetNode.name} / ${targetDisk.device} · ${formatBytes(gap.sizeBytes)} free @ ${formatBytes(gap.startBytes)}${fits ? '' : ' (too small)'}`;
          const opt = el(doc, 'option', undefined, label);
          opt.value = `${targetNode.id}||${targetDisk.id}||${gap.id}`;
          targetSelect.appendChild(opt);
          optionCount += 1;
        }
      }
    }

    if (optionCount > 0) {
      const moveRow = el(doc, 'div', 'as-dp-move-row');
      const moveBtn = makeButton(doc, 'Move', 'as-dp-btn as-dp-btn-small', {
        icon: 'move',
        disabled: readOnly,
        onClick: () => {
          const [tNode, tDisk, tGap] = targetSelect.value.split('||');
          if (!tNode || !tDisk) {
            return;
          }
          movePartition({
            partitionId: partition.id,
            targetNodeId: tNode,
            targetDiskId: tDisk,
            ...(tGap !== undefined ? { targetGapId: tGap } : {}),
            allowCrossNode,
          });
        },
      });
      moveRow.append(targetSelect, moveBtn);
      moveSection.appendChild(moveRow);
    } else {
      moveSection.appendChild(
        el(doc, 'div', 'as-dp-hint', 'No unallocated target gaps available.'),
      );
    }
    inspectorEl.appendChild(moveSection);

    // Same-disk reorder buttons
    if (disk.partitions.length > 1) {
      const sortedIds = disk.partitions
        .slice()
        .sort((a, b) => a.startBytes - b.startBytes)
        .map((p) => p.id);
      const idx = sortedIds.indexOf(partition.id);
      const reorderRow = el(doc, 'div', 'as-dp-reorder-row');
      const earlierBtn = makeButton(doc, 'Move earlier', 'as-dp-btn as-dp-btn-small', {
        icon: 'arrow-up',
        disabled: readOnly || idx <= 0,
        onClick: () => {
          const next = sortedIds.slice();
          const tmp = next[idx - 1]!;
          next[idx - 1] = next[idx]!;
          next[idx] = tmp;
          reorderPartitions({ diskId: disk.id, orderedPartitionIds: next });
        },
      });
      const laterBtn = makeButton(doc, 'Move later', 'as-dp-btn as-dp-btn-small', {
        icon: 'arrow-down',
        disabled: readOnly || idx === -1 || idx >= sortedIds.length - 1,
        onClick: () => {
          const next = sortedIds.slice();
          const tmp = next[idx + 1]!;
          next[idx + 1] = next[idx]!;
          next[idx] = tmp;
          reorderPartitions({ diskId: disk.id, orderedPartitionIds: next });
        },
      });
      reorderRow.append(earlierBtn, laterBtn);
      inspectorEl.appendChild(reorderRow);
    }
  }

  function renderQueue(): void {
    clearChildren(queueEl);
    const qHead = el(doc, 'div', 'as-dp-queue-head');
    qHead.append(
      el(doc, 'h3', 'as-dp-panel-title', 'Pending operations'),
      el(doc, 'span', 'as-dp-num as-dp-num-muted', `${operations.length}`),
    );
    queueEl.appendChild(qHead);

    if (operations.length === 0) {
      queueEl.appendChild(
        el(doc, 'p', 'as-dp-empty-note', 'No pending changes. Drag a partition edge or move a partition to stage an operation.'),
      );
      return;
    }

    const list = el(doc, 'ol', 'as-dp-op-list');
    for (const op of operations) {
      const li = el(doc, 'li', 'as-dp-op-row');
      li.dataset['opType'] = op.type;
      const top = el(doc, 'div', 'as-dp-op-top');
      top.append(
        el(doc, 'span', `as-dp-op-pill as-dp-op-${op.type}`, OP_TYPE_LABELS[op.type]),
      );
      if (op.sizeDeltaBytes !== 0) {
        top.appendChild(
          el(
            doc,
            'span',
            `as-dp-op-delta ${op.sizeDeltaBytes > 0 ? 'is-grow' : 'is-shrink'}`,
            formatByteDelta(op.sizeDeltaBytes),
          ),
        );
      }
      const summary = el(doc, 'div', 'as-dp-op-summary', op.summary);
      li.append(top, summary);
      list.appendChild(li);
    }
    queueEl.appendChild(list);
  }

  function render(): void {
    if (destroyed) {
      return;
    }
    renderHeader();
    renderValidation();
    renderNodes();
    renderInspector();
    renderQueue();
  }

  render();

  return {
    element: root,
    update(nextSnapshot: DiskLayoutSnapshot, nextOptions?: Partial<DiskPlannerOptions>): void {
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
      if (exportFeedbackTimer) {
        clearTimeout(exportFeedbackTimer);
        exportFeedbackTimer = null;
      }
      root.remove();
    },
  };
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
