/**
 * Pure, deterministic layout and operation engine for the Disk & Partition Planner.
 * Zero DOM dependencies so it can be tested, serialized, and reused in any host.
 */

export type DiskFilesystemType =
  | 'ext4'
  | 'btrfs'
  | 'xfs'
  | 'zfs'
  | 'vfat'
  | 'ntfs'
  | 'apfs'
  | 'swap'
  | 'raw'
  | (string & {});

export interface DiskPartition {
  readonly id: string;
  readonly label: string;
  readonly device?: string;
  readonly fsType: DiskFilesystemType;
  readonly mountPoint?: string;
  readonly startBytes: number;
  readonly sizeBytes: number;
  readonly usedBytes: number;
  readonly locked?: boolean;
  readonly lockReason?: string;
  readonly flags?: readonly string[];
  readonly tone?: 'neutral' | 'info' | 'progress' | 'success' | 'warning' | 'danger';
}

export interface UnallocatedGap {
  readonly kind: 'unallocated';
  readonly id: string;
  readonly nodeId: string;
  readonly diskId: string;
  readonly startBytes: number;
  readonly sizeBytes: number;
  readonly endBytes: number;
}

export interface PartitionSegment {
  readonly kind: 'partition';
  readonly id: string;
  readonly nodeId: string;
  readonly diskId: string;
  readonly startBytes: number;
  readonly sizeBytes: number;
  readonly endBytes: number;
  readonly partition: DiskPartition;
}

export type DiskSegment = PartitionSegment | UnallocatedGap;

export interface DiskDevice {
  readonly id: string;
  readonly device: string;
  readonly model: string;
  readonly bus: 'NVMe' | 'SATA' | 'SAS' | 'USB' | 'VirtIO' | (string & {});
  readonly tableType: 'GPT' | 'MBR' | (string & {});
  readonly sizeBytes: number;
  readonly partitions: readonly DiskPartition[];
}

export interface StorageNode {
  readonly id: string;
  readonly name: string;
  readonly role?: string;
  readonly disks: readonly DiskDevice[];
}

export interface DiskLayoutSnapshot {
  readonly id?: string;
  readonly nodes: readonly StorageNode[];
}

export type DiskPlanOperationType =
  | 'resize'
  | 'move'
  | 'migrate_disk'
  | 'migrate_node'
  | 'reorder';

export interface DiskPlanEndpoint {
  readonly nodeId: string;
  readonly diskId: string;
  readonly startBytes: number;
  readonly sizeBytes: number;
  readonly usedBytes: number;
}

export interface DiskPlanOperation {
  readonly id: string;
  readonly type: DiskPlanOperationType;
  readonly partitionId: string;
  readonly partitionLabel: string;
  readonly before: DiskPlanEndpoint;
  readonly after: DiskPlanEndpoint;
  readonly sizeDeltaBytes: number;
  readonly summary: string;
  readonly timestamp: number;
  readonly orderedPartitionIds?: readonly string[];
}

export type DiskPlanValidationCode =
  | 'ok'
  | 'read_only'
  | 'applying'
  | 'not_found'
  | 'locked'
  | 'below_used'
  | 'below_min_size'
  | 'exceeds_bounds'
  | 'insufficient_space'
  | 'cross_node_disabled'
  | 'no_change'
  | 'invalid_order';

export interface DiskPlanValidation {
  readonly ok: boolean;
  readonly code: DiskPlanValidationCode;
  readonly reason?: string;
}

export interface DiskPlannerState {
  readonly initialSnapshot: DiskLayoutSnapshot;
  readonly currentSnapshot: DiskLayoutSnapshot;
  readonly operations: readonly DiskPlanOperation[];
  readonly undoStack: readonly DiskLayoutSnapshot[];
  readonly redoStack: readonly DiskLayoutSnapshot[];
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly selectedPartitionId: string | null;
  readonly lastValidation: DiskPlanValidation | null;
}

export interface PartitionLocation {
  readonly node: StorageNode;
  readonly disk: DiskDevice;
  readonly partition: DiskPartition;
  readonly nodeIndex: number;
  readonly diskIndex: number;
  readonly partitionIndex: number;
}

export interface DiskTotals {
  readonly totalBytes: number;
  readonly allocatedBytes: number;
  readonly usedBytes: number;
  readonly freeBytes: number;
  readonly unallocatedGapCount: number;
}

export interface ResizeBounds {
  readonly edge: 'left' | 'right';
  readonly minSizeBytes: number;
  readonly maxSizeBytes: number;
  readonly minStartBytes: number;
  readonly maxStartBytes: number;
  readonly minEndBytes: number;
  readonly maxEndBytes: number;
}

export interface ResizeRequest {
  readonly partitionId: string;
  readonly edge: 'left' | 'right';
  readonly newSizeBytes: number;
  readonly minPartitionBytes?: number;
  readonly alignBytes?: number;
  readonly clamp?: boolean;
}

export interface MoveRequest {
  readonly partitionId: string;
  readonly targetNodeId: string;
  readonly targetDiskId: string;
  readonly targetGapId?: string;
  readonly targetStartBytes?: number;
  readonly repack?: boolean;
  readonly alignBytes?: number;
  readonly allowCrossNode?: boolean;
}

export interface ReorderRequest {
  readonly diskId: string;
  readonly orderedPartitionIds: readonly string[];
}

export interface OperationResult {
  readonly ok: boolean;
  readonly snapshot: DiskLayoutSnapshot;
  readonly operation?: DiskPlanOperation;
  readonly validation: DiskPlanValidation;
}

export interface DiskPlanDiffEntry {
  readonly partitionId: string;
  readonly label: string;
  readonly before: DiskPlanEndpoint;
  readonly after: DiskPlanEndpoint;
  readonly moved: boolean;
  readonly resized: boolean;
  readonly sizeDeltaBytes: number;
}

export interface DiskPlanExport {
  readonly version: 1;
  readonly generatedAt: string;
  readonly nonDestructive: true;
  readonly operationCount: number;
  readonly operations: readonly DiskPlanOperation[];
  readonly diff: readonly DiskPlanDiffEntry[];
}

export const MIB = 1024 * 1024;
export const GIB = 1024 * 1024 * 1024;
export const TIB = 1024 * 1024 * 1024 * 1024;
export const DEFAULT_MIN_PARTITION_BYTES = 64 * MIB;
export const DEFAULT_ALIGN_BYTES = 1 * MIB;

/** Format byte counts with tabular-friendly binary units. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes)) {
    return '0 B';
  }
  const sign = bytes < 0 ? '-' : '';
  const abs = Math.abs(bytes);
  if (abs >= TIB) {
    return `${sign}${(abs / TIB).toFixed(abs >= 10 * TIB ? 1 : 2)} TiB`;
  }
  if (abs >= GIB) {
    return `${sign}${(abs / GIB).toFixed(abs >= 100 * GIB ? 0 : 1)} GiB`;
  }
  if (abs >= MIB) {
    return `${sign}${Math.round(abs / MIB)} MiB`;
  }
  if (abs >= 1024) {
    return `${sign}${Math.round(abs / 1024)} KiB`;
  }
  return `${sign}${Math.round(abs)} B`;
}

/** Format a signed byte delta such as "+20.0 GiB" or "-512 MiB". */
export function formatByteDelta(deltaBytes: number): string {
  if (deltaBytes === 0) {
    return '0 B';
  }
  return deltaBytes > 0 ? `+${formatBytes(deltaBytes)}` : formatBytes(deltaBytes);
}

/** Deep-clone a snapshot so operations never mutate caller data or undo history. */
export function cloneSnapshot(snapshot: DiskLayoutSnapshot): DiskLayoutSnapshot {
  return {
    ...(snapshot.id !== undefined ? { id: snapshot.id } : {}),
    nodes: snapshot.nodes.map((node) => ({
      ...node,
      disks: node.disks.map((disk) => ({
        ...disk,
        partitions: disk.partitions
          .map((part) => ({
            ...part,
            ...(part.flags ? { flags: [...part.flags] } : {}),
          }))
          .sort((a, b) => a.startBytes - b.startBytes),
      })),
    })),
  };
}

/** Snap a byte offset or size to the nearest alignment boundary. */
export function snapBytes(value: number, alignBytes: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  if (!Number.isFinite(alignBytes) || alignBytes <= 1) {
    return Math.round(value);
  }
  return Math.round(value / alignBytes) * alignBytes;
}

/** Locate a partition by ID across all nodes and disks. */
export function findPartitionLocation(
  snapshot: DiskLayoutSnapshot,
  partitionId: string,
): PartitionLocation | null {
  for (let n = 0; n < snapshot.nodes.length; n++) {
    const node = snapshot.nodes[n]!;
    for (let d = 0; d < node.disks.length; d++) {
      const disk = node.disks[d]!;
      for (let p = 0; p < disk.partitions.length; p++) {
        const partition = disk.partitions[p]!;
        if (partition.id === partitionId) {
          return {
            node,
            disk,
            partition,
            nodeIndex: n,
            diskIndex: d,
            partitionIndex: p,
          };
        }
      }
    }
  }
  return null;
}

/** Locate a disk by ID (and optional node ID). */
export function findDiskLocation(
  snapshot: DiskLayoutSnapshot,
  diskId: string,
  nodeId?: string,
): { node: StorageNode; disk: DiskDevice; nodeIndex: number; diskIndex: number } | null {
  for (let n = 0; n < snapshot.nodes.length; n++) {
    const node = snapshot.nodes[n]!;
    if (nodeId !== undefined && node.id !== nodeId) {
      continue;
    }
    for (let d = 0; d < node.disks.length; d++) {
      const disk = node.disks[d]!;
      if (disk.id === diskId) {
        return { node, disk, nodeIndex: n, diskIndex: d };
      }
    }
  }
  return null;
}

/**
 * Compute exact contiguous segments (partitions + unallocated gaps) covering `[0, disk.sizeBytes]`.
 * Partitions are sorted by `startBytes` without mutating the input.
 */
export function computeDiskSegments(
  disk: DiskDevice,
  nodeId = '',
  excludePartitionId?: string,
): DiskSegment[] {
  const sorted = disk.partitions
    .filter((part) => part.id !== excludePartitionId)
    .slice()
    .sort((a, b) => a.startBytes - b.startBytes);

  const segments: DiskSegment[] = [];
  let cursor = 0;

  for (const part of sorted) {
    const start = Math.max(0, part.startBytes);
    const end = Math.min(disk.sizeBytes, start + Math.max(0, part.sizeBytes));
    if (start > cursor) {
      segments.push({
        kind: 'unallocated',
        id: `${disk.id}:gap:${cursor}-${start}`,
        nodeId,
        diskId: disk.id,
        startBytes: cursor,
        sizeBytes: start - cursor,
        endBytes: start,
      });
    }
    segments.push({
      kind: 'partition',
      id: part.id,
      nodeId,
      diskId: disk.id,
      startBytes: start,
      sizeBytes: Math.max(0, end - start),
      endBytes: end,
      partition: part,
    });
    if (end > cursor) {
      cursor = end;
    }
  }

  if (cursor < disk.sizeBytes) {
    segments.push({
      kind: 'unallocated',
      id: `${disk.id}:gap:${cursor}-${disk.sizeBytes}`,
      nodeId,
      diskId: disk.id,
      startBytes: cursor,
      sizeBytes: disk.sizeBytes - cursor,
      endBytes: disk.sizeBytes,
    });
  }

  return segments;
}

/** Summarize allocated, used, and free bytes for a disk. */
export function computeDiskTotals(disk: DiskDevice): DiskTotals {
  let allocatedBytes = 0;
  let usedBytes = 0;
  for (const part of disk.partitions) {
    allocatedBytes += Math.max(0, part.sizeBytes);
    usedBytes += Math.max(0, Math.min(part.usedBytes, part.sizeBytes));
  }
  const freeBytes = Math.max(0, disk.sizeBytes - allocatedBytes);
  const segments = computeDiskSegments(disk);
  let unallocatedGapCount = 0;
  for (const seg of segments) {
    if (seg.kind === 'unallocated') {
      unallocatedGapCount += 1;
    }
  }
  return {
    totalBytes: disk.sizeBytes,
    allocatedBytes,
    usedBytes,
    freeBytes,
    unallocatedGapCount,
  };
}

/**
 * Compute exact minimum and maximum resize bounds for a partition edge.
 * Strictly enforces `minSizeBytes >= Math.max(partition.usedBytes, minPartitionBytes)`.
 */
export function computeResizeBounds(
  disk: DiskDevice,
  partitionId: string,
  edge: 'left' | 'right',
  minPartitionBytes = DEFAULT_MIN_PARTITION_BYTES,
): ResizeBounds | null {
  const sorted = disk.partitions.slice().sort((a, b) => a.startBytes - b.startBytes);
  const idx = sorted.findIndex((p) => p.id === partitionId);
  if (idx === -1) {
    return null;
  }
  const part = sorted[idx]!;
  const hardFloor = Math.max(part.usedBytes, minPartitionBytes);
  const start = part.startBytes;
  const end = part.startBytes + part.sizeBytes;

  if (edge === 'right') {
    const next = sorted[idx + 1];
    const maxEnd = next ? next.startBytes : disk.sizeBytes;
    const available = Math.max(0, maxEnd - start);
    const maxSize = available;
    // Never force growth on a partition already smaller than minPartitionBytes,
    // and never let minSizeBytes exceed available space up to the neighbour.
    const minSize = Math.min(maxSize, Math.max(part.usedBytes, Math.min(hardFloor, part.sizeBytes)));
    return {
      edge: 'right',
      minSizeBytes: minSize,
      maxSizeBytes: maxSize,
      minStartBytes: start,
      maxStartBytes: start,
      minEndBytes: start + minSize,
      maxEndBytes: maxEnd,
    };
  }

  const prev = sorted[idx - 1];
  const minStart = prev ? prev.startBytes + prev.sizeBytes : 0;
  const available = Math.max(0, end - minStart);
  const maxSize = available;
  const minSize = Math.min(maxSize, Math.min(Math.max(part.usedBytes, Math.min(hardFloor, part.sizeBytes)), maxSize));
  const maxStart = Math.max(minStart, end - minSize);
  return {
    edge: 'left',
    minSizeBytes: minSize,
    maxSizeBytes: maxSize,
    minStartBytes: minStart,
    maxStartBytes: maxStart,
    minEndBytes: end,
    maxEndBytes: end,
  };
}

/** Clamp a requested size into legal bounds while never shrinking below `usedBytes`. */
export function clampResizeSize(
  bounds: ResizeBounds,
  requestedSizeBytes: number,
  alignBytes = DEFAULT_ALIGN_BYTES,
): number {
  if (!Number.isFinite(requestedSizeBytes)) {
    return bounds.minSizeBytes <= bounds.maxSizeBytes ? bounds.minSizeBytes : bounds.maxSizeBytes;
  }
  const snapped = snapBytes(requestedSizeBytes, alignBytes);
  if (bounds.minSizeBytes > bounds.maxSizeBytes) {
    return bounds.maxSizeBytes;
  }
  if (snapped < bounds.minSizeBytes) {
    return bounds.minSizeBytes;
  }
  if (snapped > bounds.maxSizeBytes) {
    return bounds.maxSizeBytes;
  }
  return snapped;
}

function makeOpId(prefix: string, seq: number): string {
  return `${prefix}-${seq}`;
}

function okValidation(): DiskPlanValidation {
  return { ok: true, code: 'ok' };
}

function failValidation(code: DiskPlanValidationCode, reason: string): DiskPlanValidation {
  return { ok: false, code, reason };
}

/** Apply (or strictly validate) a resize operation on a partition edge. */
export function applyResize(
  snapshot: DiskLayoutSnapshot,
  request: ResizeRequest,
  opSeq = 1,
): OperationResult {
  const loc = findPartitionLocation(snapshot, request.partitionId);
  if (!loc) {
    return {
      ok: false,
      snapshot,
      validation: failValidation('not_found', `Partition "${request.partitionId}" was not found.`),
    };
  }

  const { node, disk, partition } = loc;
  if (partition.locked) {
    return {
      ok: false,
      snapshot,
      validation: failValidation(
        'locked',
        partition.lockReason ?? `Partition "${partition.label}" is locked and cannot be resized.`,
      ),
    };
  }

  const minFloor = request.minPartitionBytes ?? DEFAULT_MIN_PARTITION_BYTES;
  const align = request.alignBytes ?? DEFAULT_ALIGN_BYTES;
  const bounds = computeResizeBounds(disk, partition.id, request.edge, minFloor);
  if (!bounds) {
    return {
      ok: false,
      snapshot,
      validation: failValidation('not_found', `Unable to compute bounds for "${partition.label}".`),
    };
  }

  if (!Number.isFinite(request.newSizeBytes)) {
    return {
      ok: false,
      snapshot,
      validation: failValidation(
        'below_min_size',
        `Invalid target size for "${partition.label}".`,
      ),
    };
  }

  const strict = request.clamp === false;
  let targetSize = snapBytes(request.newSizeBytes, align);

  if (strict) {
    if (request.newSizeBytes < partition.usedBytes) {
      return {
        ok: false,
        snapshot,
        validation: failValidation(
          'below_used',
          `Cannot shrink "${partition.label}" below used content (${formatBytes(partition.usedBytes)}).`,
        ),
      };
    }
    if (request.newSizeBytes < bounds.minSizeBytes) {
      return {
        ok: false,
        snapshot,
        validation: failValidation(
          'below_min_size',
          `Cannot shrink "${partition.label}" below minimum size (${formatBytes(bounds.minSizeBytes)}).`,
        ),
      };
    }
    if (request.newSizeBytes > bounds.maxSizeBytes) {
      return {
        ok: false,
        snapshot,
        validation: failValidation(
          'exceeds_bounds',
          `Cannot grow "${partition.label}" beyond adjacent free space (max ${formatBytes(bounds.maxSizeBytes)}).`,
        ),
      };
    }
    if (targetSize < bounds.minSizeBytes) {
      targetSize = bounds.minSizeBytes;
    }
    if (targetSize > bounds.maxSizeBytes) {
      targetSize = bounds.maxSizeBytes;
    }
  } else {
    targetSize = clampResizeSize(bounds, request.newSizeBytes, align);
  }

  const oldStart = partition.startBytes;
  const oldEnd = oldStart + partition.sizeBytes;
  const newStart = request.edge === 'left' ? oldEnd - targetSize : oldStart;

  if (newStart === oldStart && targetSize === partition.sizeBytes) {
    return {
      ok: false,
      snapshot,
      validation: failValidation('no_change', `Partition "${partition.label}" is already ${formatBytes(targetSize)}.`),
    };
  }

  const next = cloneSnapshot(snapshot);
  const targetPart = next.nodes[loc.nodeIndex]!.disks[loc.diskIndex]!.partitions[loc.partitionIndex]!;
  const updatedPart: DiskPartition = {
    ...targetPart,
    startBytes: newStart,
    sizeBytes: targetSize,
  };
  const diskPartitions = next.nodes[loc.nodeIndex]!.disks[loc.diskIndex]!.partitions.slice();
  diskPartitions[loc.partitionIndex] = updatedPart;
  diskPartitions.sort((a, b) => a.startBytes - b.startBytes);

  const nextDisk: DiskDevice = {
    ...next.nodes[loc.nodeIndex]!.disks[loc.diskIndex]!,
    partitions: diskPartitions,
  };
  const nextDisks = next.nodes[loc.nodeIndex]!.disks.slice();
  nextDisks[loc.diskIndex] = nextDisk;
  const nextNode: StorageNode = { ...next.nodes[loc.nodeIndex]!, disks: nextDisks };
  const nextNodes = next.nodes.slice();
  nextNodes[loc.nodeIndex] = nextNode;

  const sizeDelta = targetSize - partition.sizeBytes;
  const operation: DiskPlanOperation = {
    id: makeOpId('op', opSeq),
    type: 'resize',
    partitionId: partition.id,
    partitionLabel: partition.label,
    before: {
      nodeId: node.id,
      diskId: disk.id,
      startBytes: partition.startBytes,
      sizeBytes: partition.sizeBytes,
      usedBytes: partition.usedBytes,
    },
    after: {
      nodeId: node.id,
      diskId: disk.id,
      startBytes: newStart,
      sizeBytes: targetSize,
      usedBytes: partition.usedBytes,
    },
    sizeDeltaBytes: sizeDelta,
    summary: `Resize ${partition.label} (${disk.device}): ${formatBytes(partition.sizeBytes)} -> ${formatBytes(targetSize)} (${formatByteDelta(sizeDelta)})`,
    timestamp: Date.now(),
  };

  return {
    ok: true,
    snapshot: { ...(next.id !== undefined ? { id: next.id } : {}), nodes: nextNodes },
    operation,
    validation: okValidation(),
  };
}

/**
 * Move a partition to an unallocated gap on the same disk, a different disk on the same node,
 * or a disk on a different node. Never overlaps partitions or corrupts layout on failure.
 */
export function applyMove(
  snapshot: DiskLayoutSnapshot,
  request: MoveRequest,
  opSeq = 1,
): OperationResult {
  const loc = findPartitionLocation(snapshot, request.partitionId);
  if (!loc) {
    return {
      ok: false,
      snapshot,
      validation: failValidation('not_found', `Partition "${request.partitionId}" was not found.`),
    };
  }

  const { node: srcNode, disk: srcDisk, partition } = loc;
  if (partition.locked) {
    return {
      ok: false,
      snapshot,
      validation: failValidation(
        'locked',
        partition.lockReason ?? `Partition "${partition.label}" is locked and cannot be moved.`,
      ),
    };
  }

  const targetLoc = findDiskLocation(snapshot, request.targetDiskId, request.targetNodeId);
  if (!targetLoc) {
    return {
      ok: false,
      snapshot,
      validation: failValidation(
        'not_found',
        `Target disk "${request.targetDiskId}" on node "${request.targetNodeId}" was not found.`,
      ),
    };
  }

  const { node: dstNode, disk: dstDisk } = targetLoc;
  const isCrossNode = srcNode.id !== dstNode.id;
  const isCrossDisk = isCrossNode || srcDisk.id !== dstDisk.id;

  if (isCrossNode && request.allowCrossNode === false) {
    return {
      ok: false,
      snapshot,
      validation: failValidation(
        'cross_node_disabled',
        `Cross-node migration from ${srcNode.name} to ${dstNode.name} is disabled.`,
      ),
    };
  }

  if (request.targetStartBytes !== undefined && !Number.isFinite(request.targetStartBytes)) {
    return {
      ok: false,
      snapshot,
      validation: failValidation(
        'insufficient_space',
        `Invalid target offset on ${dstDisk.device}.`,
      ),
    };
  }

  const align = request.alignBytes ?? DEFAULT_ALIGN_BYTES;
  const targetSegments = computeDiskSegments(
    dstDisk,
    dstNode.id,
    isCrossDisk ? undefined : partition.id,
  );
  const gaps = targetSegments.filter((s): s is UnallocatedGap => s.kind === 'unallocated');

  const clampStartInGap = (gap: UnallocatedGap, requestedStart?: number): number => {
    const maxStart = gap.endBytes - partition.sizeBytes;
    if (requestedStart === undefined) {
      return gap.startBytes;
    }
    const raw = Math.max(gap.startBytes, Math.min(requestedStart, maxStart));
    const snapped = snapBytes(raw, align);
    return Math.max(gap.startBytes, Math.min(snapped, maxStart));
  };

  let chosenStart: number | null = null;

  if (request.targetGapId !== undefined) {
    let gap = gaps.find((g) => g.id === request.targetGapId);
    let origGap: UnallocatedGap | undefined;
    if (!gap && !isCrossDisk) {
      // Excluding the dragged partition merges adjacent gaps into a new ID.
      // Match by the original gap's byte range (or requested targetStartBytes), never by first-fit.
      const originalGaps = computeDiskSegments(dstDisk, dstNode.id).filter(
        (s): s is UnallocatedGap => s.kind === 'unallocated',
      );
      origGap = originalGaps.find((g) => g.id === request.targetGapId);
      if (origGap) {
        gap =
          gaps.find((g) => g.startBytes <= origGap!.startBytes && g.endBytes >= origGap!.endBytes) ??
          gaps.find(
            (g) => Math.min(g.endBytes, origGap!.endBytes) > Math.max(g.startBytes, origGap!.startBytes),
          );
      } else if (request.targetStartBytes !== undefined) {
        gap = gaps.find(
          (g) => request.targetStartBytes! >= g.startBytes && request.targetStartBytes! <= g.endBytes,
        );
      }
    }
    if (!gap) {
      return {
        ok: false,
        snapshot,
        validation: failValidation(
          'not_found',
          `Target unallocated gap on ${dstDisk.device} is no longer available.`,
        ),
      };
    } else if (gap.sizeBytes < partition.sizeBytes) {
      return {
        ok: false,
        snapshot,
        validation: failValidation(
          'insufficient_space',
          `Insufficient space in gap on ${dstDisk.device}: need ${formatBytes(partition.sizeBytes)}, available ${formatBytes(gap.sizeBytes)}.`,
        ),
      };
    } else if (request.targetStartBytes !== undefined) {
      chosenStart = clampStartInGap(gap, request.targetStartBytes);
    } else if (origGap && origGap.startBytes >= partition.startBytes + partition.sizeBytes) {
      // Adjacent gap to the right: slide to the end of the merged gap.
      chosenStart = gap.endBytes - partition.sizeBytes;
    } else {
      chosenStart = gap.startBytes;
    }
  } else if (request.targetStartBytes !== undefined) {
    const gap = gaps.find(
      (g) => request.targetStartBytes! >= g.startBytes && request.targetStartBytes! <= g.endBytes,
    );
    if (!gap || gap.sizeBytes < partition.sizeBytes) {
      const avail = gap ? formatBytes(gap.sizeBytes) : '0 B';
      return {
        ok: false,
        snapshot,
        validation: failValidation(
          'insufficient_space',
          `Insufficient space on ${dstDisk.device}: need ${formatBytes(partition.sizeBytes)}, available ${avail}.`,
        ),
      };
    }
    chosenStart = clampStartInGap(gap, request.targetStartBytes);
  } else {
    // First-fit gap search
    const firstFit = gaps.find((g) => g.sizeBytes >= partition.sizeBytes);
    if (firstFit) {
      chosenStart = firstFit.startBytes;
    } else if (request.repack) {
      const otherPartitions = dstDisk.partitions
        .filter((p) => (isCrossDisk ? true : p.id !== partition.id))
        .slice()
        .sort((a, b) => a.startBytes - b.startBytes);
      const otherAllocated = otherPartitions.reduce((sum, p) => sum + p.sizeBytes, 0);
      const totalFree = dstDisk.sizeBytes - otherAllocated;
      if (totalFree < partition.sizeBytes) {
        return {
          ok: false,
          snapshot,
          validation: failValidation(
            'insufficient_space',
            `Insufficient total free space on ${dstDisk.device}: need ${formatBytes(partition.sizeBytes)}, available ${formatBytes(totalFree)}.`,
          ),
        };
      }
      if (otherPartitions.some((p) => p.locked)) {
        return {
          ok: false,
          snapshot,
          validation: failValidation(
            'locked',
            `Cannot repack ${dstDisk.device} because it contains locked partitions.`,
          ),
        };
      }
      // Pack existing unlocked partitions at offset 0 and append the moved partition.
      const next = cloneSnapshot(snapshot);
      const srcDiskParts = next.nodes[loc.nodeIndex]!.disks[loc.diskIndex]!.partitions.filter(
        (p) => p.id !== partition.id,
      );
      const dstNodes = next.nodes.slice();

      let cursor = 0;
      const packed = otherPartitions.map((p) => {
        const updated: DiskPartition = { ...p, startBytes: cursor };
        cursor += p.sizeBytes;
        return updated;
      });
      packed.push({ ...partition, startBytes: cursor });

      const updatedSrcNode = { ...dstNodes[loc.nodeIndex]! };
      const srcDisks = updatedSrcNode.disks.slice();
      srcDisks[loc.diskIndex] = { ...srcDisks[loc.diskIndex]!, partitions: srcDiskParts };
      dstNodes[loc.nodeIndex] = { ...updatedSrcNode, disks: srcDisks };

      const updatedDstNode = { ...dstNodes[targetLoc.nodeIndex]! };
      const dstDisks = updatedDstNode.disks.slice();
      dstDisks[targetLoc.diskIndex] = { ...dstDisks[targetLoc.diskIndex]!, partitions: packed };
      dstNodes[targetLoc.nodeIndex] = { ...updatedDstNode, disks: dstDisks };

      const opType: DiskPlanOperationType = isCrossNode
        ? 'migrate_node'
        : isCrossDisk
          ? 'migrate_disk'
          : 'move';

      return {
        ok: true,
        snapshot: { ...(next.id !== undefined ? { id: next.id } : {}), nodes: dstNodes },
        operation: {
          id: makeOpId('op', opSeq),
          type: opType,
          partitionId: partition.id,
          partitionLabel: partition.label,
          before: {
            nodeId: srcNode.id,
            diskId: srcDisk.id,
            startBytes: partition.startBytes,
            sizeBytes: partition.sizeBytes,
            usedBytes: partition.usedBytes,
          },
          after: {
            nodeId: dstNode.id,
            diskId: dstDisk.id,
            startBytes: cursor,
            sizeBytes: partition.sizeBytes,
            usedBytes: partition.usedBytes,
          },
          sizeDeltaBytes: 0,
          summary: buildMoveSummary(opType, partition, srcNode, srcDisk, dstNode, dstDisk, cursor, true),
          timestamp: Date.now(),
        },
        validation: okValidation(),
      };
    } else {
      const largestGap = gaps.reduce((max, g) => Math.max(max, g.sizeBytes), 0);
      return {
        ok: false,
        snapshot,
        validation: failValidation(
          'insufficient_space',
          `No contiguous gap on ${dstDisk.device} can hold ${partition.label} (${formatBytes(partition.sizeBytes)}). Largest gap: ${formatBytes(largestGap)}.`,
        ),
      };
    }
  }

  if (chosenStart === null) {
    return {
      ok: false,
      snapshot,
      validation: failValidation('insufficient_space', `No space available on ${dstDisk.device}.`),
    };
  }

  if (!isCrossDisk && chosenStart === partition.startBytes) {
    return {
      ok: false,
      snapshot,
      validation: failValidation('no_change', `Partition "${partition.label}" is already at that offset.`),
    };
  }

  const next = cloneSnapshot(snapshot);
  const nextNodes = next.nodes.slice();

  // Remove from source disk
  const srcNodeCopy = { ...nextNodes[loc.nodeIndex]! };
  const srcDisksCopy = srcNodeCopy.disks.slice();
  const remainingSrc = srcDisksCopy[loc.diskIndex]!.partitions.filter((p) => p.id !== partition.id);
  srcDisksCopy[loc.diskIndex] = { ...srcDisksCopy[loc.diskIndex]!, partitions: remainingSrc };
  srcNodeCopy.disks = srcDisksCopy;
  nextNodes[loc.nodeIndex] = srcNodeCopy;

  // Insert into target disk
  const dstNodeCopy = { ...nextNodes[targetLoc.nodeIndex]! };
  const dstDisksCopy = dstNodeCopy.disks.slice();
  const dstParts = dstDisksCopy[targetLoc.diskIndex]!.partitions.slice();
  dstParts.push({ ...partition, startBytes: chosenStart });
  dstParts.sort((a, b) => a.startBytes - b.startBytes);
  dstDisksCopy[targetLoc.diskIndex] = { ...dstDisksCopy[targetLoc.diskIndex]!, partitions: dstParts };
  dstNodeCopy.disks = dstDisksCopy;
  nextNodes[targetLoc.nodeIndex] = dstNodeCopy;

  const opType: DiskPlanOperationType = isCrossNode
    ? 'migrate_node'
    : isCrossDisk
      ? 'migrate_disk'
      : 'move';

  return {
    ok: true,
    snapshot: { ...(next.id !== undefined ? { id: next.id } : {}), nodes: nextNodes },
    operation: {
      id: makeOpId('op', opSeq),
      type: opType,
      partitionId: partition.id,
      partitionLabel: partition.label,
      before: {
        nodeId: srcNode.id,
        diskId: srcDisk.id,
        startBytes: partition.startBytes,
        sizeBytes: partition.sizeBytes,
        usedBytes: partition.usedBytes,
      },
      after: {
        nodeId: dstNode.id,
        diskId: dstDisk.id,
        startBytes: chosenStart,
        sizeBytes: partition.sizeBytes,
        usedBytes: partition.usedBytes,
      },
      sizeDeltaBytes: 0,
      summary: buildMoveSummary(opType, partition, srcNode, srcDisk, dstNode, dstDisk, chosenStart, false),
      timestamp: Date.now(),
    },
    validation: okValidation(),
  };
}

function buildMoveSummary(
  opType: DiskPlanOperationType,
  part: DiskPartition,
  srcNode: StorageNode,
  srcDisk: DiskDevice,
  dstNode: StorageNode,
  dstDisk: DiskDevice,
  newStartBytes: number,
  repacked: boolean,
): string {
  const repackSuffix = repacked ? ' (repacked)' : '';
  if (opType === 'migrate_node') {
    return `Migrate ${part.label}: ${srcNode.name}/${srcDisk.device} -> ${dstNode.name}/${dstDisk.device}${repackSuffix}`;
  }
  if (opType === 'migrate_disk') {
    return `Move ${part.label}: ${srcDisk.device} -> ${dstDisk.device} on ${dstNode.name}${repackSuffix}`;
  }
  return `Move ${part.label} on ${dstDisk.device}: ${formatBytes(part.startBytes)} -> ${formatBytes(newStartBytes)}${repackSuffix}`;
}

/**
 * Reorder partitions sequentially on a single disk starting from byte 0.
 * Refuses if any locked partition would change offset.
 */
export function applyReorder(
  snapshot: DiskLayoutSnapshot,
  request: ReorderRequest,
  opSeq = 1,
): OperationResult {
  const diskLoc = findDiskLocation(snapshot, request.diskId);
  if (!diskLoc) {
    return {
      ok: false,
      snapshot,
      validation: failValidation('not_found', `Disk "${request.diskId}" was not found.`),
    };
  }
  const { node, disk } = diskLoc;
  if (request.orderedPartitionIds.length !== disk.partitions.length) {
    return {
      ok: false,
      snapshot,
      validation: failValidation('invalid_order', 'Reorder list must include every partition on the disk.'),
    };
  }

  const byId = new Map(disk.partitions.map((p) => [p.id, p]));
  const ordered: DiskPartition[] = [];
  for (const id of request.orderedPartitionIds) {
    const part = byId.get(id);
    if (!part) {
      return {
        ok: false,
        snapshot,
        validation: failValidation('invalid_order', `Unknown partition "${id}" on ${disk.device}.`),
      };
    }
    ordered.push(part);
    byId.delete(id);
  }

  let cursor = 0;
  const repacked: DiskPartition[] = [];
  for (const part of ordered) {
    if (part.locked && part.startBytes !== cursor) {
      return {
        ok: false,
        snapshot,
        validation: failValidation(
          'locked',
          part.lockReason ?? `Cannot reorder because locked partition "${part.label}" would move.`,
        ),
      };
    }
    repacked.push({ ...part, startBytes: cursor });
    cursor += part.sizeBytes;
  }

  if (cursor > disk.sizeBytes) {
    return {
      ok: false,
      snapshot,
      validation: failValidation('insufficient_space', `Partitions exceed ${disk.device} capacity.`),
    };
  }

  const unchanged = repacked.every((p, i) => {
    const orig = disk.partitions.find((o) => o.id === p.id);
    return orig !== undefined && orig.startBytes === p.startBytes && disk.partitions[i]?.id === p.id;
  });
  if (unchanged) {
    return {
      ok: false,
      snapshot,
      validation: failValidation('no_change', `Partition order on ${disk.device} is unchanged.`),
    };
  }

  const next = cloneSnapshot(snapshot);
  const nextNodes = next.nodes.slice();
  const nodeCopy = { ...nextNodes[diskLoc.nodeIndex]! };
  const disksCopy = nodeCopy.disks.slice();
  disksCopy[diskLoc.diskIndex] = { ...disksCopy[diskLoc.diskIndex]!, partitions: repacked };
  nodeCopy.disks = disksCopy;
  nextNodes[diskLoc.nodeIndex] = nodeCopy;

  const firstMoved = ordered[0]!;
  return {
    ok: true,
    snapshot: { ...(next.id !== undefined ? { id: next.id } : {}), nodes: nextNodes },
    operation: {
      id: makeOpId('op', opSeq),
      type: 'reorder',
      partitionId: firstMoved.id,
      partitionLabel: disk.device,
      before: {
        nodeId: node.id,
        diskId: disk.id,
        startBytes: firstMoved.startBytes,
        sizeBytes: disk.sizeBytes,
        usedBytes: disk.partitions.reduce((s, p) => s + p.usedBytes, 0),
      },
      after: {
        nodeId: node.id,
        diskId: disk.id,
        startBytes: 0,
        sizeBytes: disk.sizeBytes,
        usedBytes: disk.partitions.reduce((s, p) => s + p.usedBytes, 0),
      },
      sizeDeltaBytes: 0,
      orderedPartitionIds: [...request.orderedPartitionIds],
      summary: `Reorder partitions on ${disk.device} (${node.name})`,
      timestamp: Date.now(),
    },
    validation: okValidation(),
  };
}

/** Compute per-partition diff between initial and current snapshots. */
export function diffSnapshots(
  initial: DiskLayoutSnapshot,
  current: DiskLayoutSnapshot,
): DiskPlanDiffEntry[] {
  const diffs: DiskPlanDiffEntry[] = [];
  for (const node of initial.nodes) {
    for (const disk of node.disks) {
      for (const part of disk.partitions) {
        const curLoc = findPartitionLocation(current, part.id);
        if (!curLoc) {
          continue;
        }
        const before: DiskPlanEndpoint = {
          nodeId: node.id,
          diskId: disk.id,
          startBytes: part.startBytes,
          sizeBytes: part.sizeBytes,
          usedBytes: part.usedBytes,
        };
        const after: DiskPlanEndpoint = {
          nodeId: curLoc.node.id,
          diskId: curLoc.disk.id,
          startBytes: curLoc.partition.startBytes,
          sizeBytes: curLoc.partition.sizeBytes,
          usedBytes: curLoc.partition.usedBytes,
        };
        const moved =
          before.nodeId !== after.nodeId ||
          before.diskId !== after.diskId ||
          before.startBytes !== after.startBytes;
        const resized = before.sizeBytes !== after.sizeBytes;
        if (moved || resized) {
          diffs.push({
            partitionId: part.id,
            label: part.label,
            before,
            after,
            moved,
            resized,
            sizeDeltaBytes: after.sizeBytes - before.sizeBytes,
          });
        }
      }
    }
  }
  return diffs;
}

/** Export a structured, non-destructive JSON plan with diff + ordered operations. */
export function buildDiskPlanExport(
  initial: DiskLayoutSnapshot,
  current: DiskLayoutSnapshot,
  operations: readonly DiskPlanOperation[],
): DiskPlanExport {
  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    nonDestructive: true,
    operationCount: operations.length,
    operations: operations.map((op) => ({ ...op })),
    diff: diffSnapshots(initial, current),
  };
}
