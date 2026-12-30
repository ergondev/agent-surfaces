// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

import * as rootExports from '../src/index.js';
import * as webExports from '../src/web/index.js';
import {
  GIB,
  MIB,
  applyMove,
  applyReorder,
  applyResize,
  buildDiskPlanExport,
  clampResizeSize,
  computeDiskSegments,
  computeDiskTotals,
  computeResizeBounds,
  renderDiskPartitionPlanner,
  type DiskLayoutSnapshot,
} from '../src/web/disk-planner.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function makeFixture(): DiskLayoutSnapshot {
  return {
    id: 'test-layout',
    nodes: [
      {
        id: 'node-01',
        name: 'node-01',
        role: 'compute',
        disks: [
          {
            id: 'd1',
            device: '/dev/nvme0n1',
            model: 'Generic NVMe 500GB',
            bus: 'NVMe',
            tableType: 'GPT',
            sizeBytes: 500 * GIB,
            partitions: [
              {
                id: 'p-efi',
                label: 'EFI',
                fsType: 'vfat',
                mountPoint: '/boot/efi',
                startBytes: 0,
                sizeBytes: 2 * GIB,
                usedBytes: 256 * MIB,
                locked: true,
                lockReason: 'EFI partition is locked.',
              },
              {
                id: 'p-root',
                label: 'Root',
                fsType: 'ext4',
                mountPoint: '/',
                startBytes: 2 * GIB,
                sizeBytes: 100 * GIB,
                usedBytes: 60 * GIB,
              },
              {
                id: 'p-data',
                label: 'Data',
                fsType: 'btrfs',
                mountPoint: '/data',
                startBytes: 150 * GIB,
                sizeBytes: 120 * GIB,
                usedBytes: 40 * GIB,
              },
            ],
          },
          {
            id: 'd2',
            device: '/dev/sda',
            model: 'Generic SATA 1TB',
            bus: 'SATA',
            tableType: 'GPT',
            sizeBytes: 1000 * GIB,
            partitions: [
              {
                id: 'p-archive',
                label: 'Archive',
                fsType: 'xfs',
                mountPoint: '/archive',
                startBytes: 0,
                sizeBytes: 200 * GIB,
                usedBytes: 80 * GIB,
              },
            ],
          },
        ],
      },
      {
        id: 'node-02',
        name: 'node-02',
        role: 'storage',
        disks: [
          {
            id: 'd3',
            device: '/dev/sdb',
            model: 'Generic SATA 500GB',
            bus: 'SATA',
            tableType: 'GPT',
            sizeBytes: 500 * GIB,
            partitions: [
              {
                id: 'p-small-gap-blocker',
                label: 'Ledger',
                fsType: 'zfs',
                mountPoint: '/ledger',
                startBytes: 0,
                sizeBytes: 450 * GIB,
                usedBytes: 200 * GIB,
              },
            ],
          },
        ],
      },
    ],
  };
}

describe('disk-planner exports', () => {
  it('re-exports planner API from src/index.ts and src/web/index.ts', () => {
    expect(rootExports.renderDiskPartitionPlanner).toBe(renderDiskPartitionPlanner);
    expect(webExports.renderDiskPartitionPlanner).toBe(renderDiskPartitionPlanner);
    expect(rootExports.computeDiskSegments).toBe(computeDiskSegments);
    expect(webExports.applyResize).toBe(applyResize);
  });
});

describe('disk-planner pure layout engine', () => {
  it('computes contiguous segments covering [0, disk.sizeBytes] with exact gaps', () => {
    const snap = makeFixture();
    const disk = snap.nodes[0]!.disks[0]!;
    const segments = computeDiskSegments(disk, 'node-01');

    expect(segments.map((s) => s.kind)).toEqual([
      'partition',
      'partition',
      'unallocated',
      'partition',
      'unallocated',
    ]);
    expect(segments[0]!.startBytes).toBe(0);
    expect(segments[segments.length - 1]!.endBytes).toBe(disk.sizeBytes);

    let total = 0;
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i]!;
      total += seg.sizeBytes;
      if (i > 0) {
        expect(seg.startBytes).toBe(segments[i - 1]!.endBytes);
      }
    }
    expect(total).toBe(disk.sizeBytes);

    const totals = computeDiskTotals(disk);
    expect(totals.totalBytes).toBe(500 * GIB);
    expect(totals.allocatedBytes).toBe(222 * GIB);
    expect(totals.freeBytes).toBe(278 * GIB);
    expect(totals.unallocatedGapCount).toBe(2);
  });

  it('computes exact resize bounds for right and left edges', () => {
    const disk = makeFixture().nodes[0]!.disks[0]!;
    const rightBounds = computeResizeBounds(disk, 'p-root', 'right');
    expect(rightBounds).not.toBeNull();
    expect(rightBounds!.minSizeBytes).toBe(60 * GIB); // usedBytes floor
    expect(rightBounds!.maxSizeBytes).toBe(148 * GIB); // up to p-data start (150G - 2G)

    const leftBounds = computeResizeBounds(disk, 'p-data', 'left');
    expect(leftBounds).not.toBeNull();
    expect(leftBounds!.minSizeBytes).toBe(40 * GIB); // usedBytes floor
    expect(leftBounds!.maxSizeBytes).toBe(168 * GIB); // 120G + 48G gap before p-data
  });

  it('clamps resize strictly at usedBytes floor and rejects strict shrink below used', () => {
    const snap = makeFixture();
    const bounds = computeResizeBounds(snap.nodes[0]!.disks[0]!, 'p-root', 'right')!;
    expect(clampResizeSize(bounds, 10 * GIB)).toBe(60 * GIB);
    expect(clampResizeSize(bounds, 999 * GIB)).toBe(148 * GIB);

    const strictFail = applyResize(snap, {
      partitionId: 'p-root',
      edge: 'right',
      newSizeBytes: 30 * GIB,
      clamp: false,
    });
    expect(strictFail.ok).toBe(false);
    expect(strictFail.validation.code).toBe('below_used');

    const clampedOk = applyResize(snap, {
      partitionId: 'p-root',
      edge: 'right',
      newSizeBytes: 30 * GIB,
      clamp: true,
    });
    expect(clampedOk.ok).toBe(true);
    expect(clampedOk.operation?.after.sizeBytes).toBe(60 * GIB);
    expect(clampedOk.operation?.sizeDeltaBytes).toBe(-40 * GIB);
  });

  it('resizes from the left edge shifting startBytes cleanly without moving endBytes', () => {
    const snap = makeFixture();
    const res = applyResize(snap, {
      partitionId: 'p-data',
      edge: 'left',
      newSizeBytes: 140 * GIB,
      clamp: false,
    });
    expect(res.ok).toBe(true);
    expect(res.operation?.before.startBytes).toBe(150 * GIB);
    expect(res.operation?.after.startBytes).toBe(130 * GIB);
    expect(res.operation!.after.startBytes + res.operation!.after.sizeBytes).toBe(270 * GIB);
  });

  it('rejects resize and move on locked partitions', () => {
    const snap = makeFixture();
    const resizeLocked = applyResize(snap, {
      partitionId: 'p-efi',
      edge: 'right',
      newSizeBytes: 4 * GIB,
    });
    expect(resizeLocked.ok).toBe(false);
    expect(resizeLocked.validation.code).toBe('locked');

    const moveLocked = applyMove(snap, {
      partitionId: 'p-efi',
      targetNodeId: 'node-01',
      targetDiskId: 'd2',
    });
    expect(moveLocked.ok).toBe(false);
    expect(moveLocked.validation.code).toBe('locked');
  });

  it('moves partition within same disk, across disks, and across nodes', () => {
    const snap = makeFixture();

    // Same-disk move of p-root into trailing gap (270G..500G)
    const sameDisk = applyMove(snap, {
      partitionId: 'p-root',
      targetNodeId: 'node-01',
      targetDiskId: 'd1',
      targetStartBytes: 300 * GIB,
    });
    expect(sameDisk.ok).toBe(true);
    expect(sameDisk.operation?.type).toBe('move');

    // Cross-disk migration (node-01 d1 -> node-01 d2)
    const crossDisk = applyMove(snap, {
      partitionId: 'p-data',
      targetNodeId: 'node-01',
      targetDiskId: 'd2',
    });
    expect(crossDisk.ok).toBe(true);
    expect(crossDisk.operation?.type).toBe('migrate_disk');
    expect(crossDisk.snapshot.nodes[0]!.disks[0]!.partitions.find((p) => p.id === 'p-data')).toBeUndefined();
    expect(crossDisk.snapshot.nodes[0]!.disks[1]!.partitions.find((p) => p.id === 'p-data')).toBeDefined();

    // Cross-node migration disabled
    const crossNodeBlocked = applyMove(snap, {
      partitionId: 'p-data',
      targetNodeId: 'node-02',
      targetDiskId: 'd3',
      allowCrossNode: false,
    });
    expect(crossNodeBlocked.ok).toBe(false);
    expect(crossNodeBlocked.validation.code).toBe('cross_node_disabled');

    // Insufficient space on node-02 d3 (only 50G free, p-data is 120G)
    const noSpace = applyMove(snap, {
      partitionId: 'p-data',
      targetNodeId: 'node-02',
      targetDiskId: 'd3',
    });
    expect(noSpace.ok).toBe(false);
    expect(noSpace.validation.code).toBe('insufficient_space');

    // Cross-node migration succeeds when target has enough space
    const crossNodeOk = applyMove(
      {
        ...snap,
        nodes: [
          snap.nodes[0]!,
          {
            ...snap.nodes[1]!,
            disks: [{ ...snap.nodes[1]!.disks[0]!, sizeBytes: 700 * GIB }],
          },
        ],
      },
      {
        partitionId: 'p-data',
        targetNodeId: 'node-02',
        targetDiskId: 'd3',
      },
    );
    expect(crossNodeOk.ok).toBe(true);
    expect(crossNodeOk.operation?.type).toBe('migrate_node');
  });

  it('reorders unlocked partitions and rejects moving locked partitions', () => {
    const snap = makeFixture();
    const lockedFail = applyReorder(snap, {
      diskId: 'd1',
      orderedPartitionIds: ['p-root', 'p-efi', 'p-data'],
    });
    expect(lockedFail.ok).toBe(false);
    expect(lockedFail.validation.code).toBe('locked');

    const ok = applyReorder(snap, {
      diskId: 'd1',
      orderedPartitionIds: ['p-efi', 'p-data', 'p-root'],
    });
    expect(ok.ok).toBe(true);
    expect(ok.operation?.type).toBe('reorder');
    const parts = ok.snapshot.nodes[0]!.disks[0]!.partitions;
    expect(parts.map((p) => p.id)).toEqual(['p-efi', 'p-data', 'p-root']);
    expect(parts[1]!.startBytes).toBe(2 * GIB);
    expect(parts[2]!.startBytes).toBe(122 * GIB);
  });

  it('exports a structured non-destructive JSON plan with diff', () => {
    const snap = makeFixture();
    const r1 = applyResize(snap, {
      partitionId: 'p-root',
      edge: 'right',
      newSizeBytes: 120 * GIB,
    });
    const plan = buildDiskPlanExport(snap, r1.snapshot, [r1.operation!]);
    expect(plan.version).toBe(1);
    expect(plan.nonDestructive).toBe(true);
    expect(plan.operationCount).toBe(1);
    expect(plan.diff).toHaveLength(1);
    expect(plan.diff[0]!.resized).toBe(true);
    expect(plan.diff[0]!.sizeDeltaBytes).toBe(20 * GIB);
  });
});

describe('disk-planner DOM component', () => {
  it('renders nodes, disks, partitions, used overlays, and unallocated gaps', () => {
    const onChange = vi.fn();
    const handle = renderDiskPartitionPlanner(makeFixture(), { onChange });
    document.body.appendChild(handle.element);

    expect(handle.element.querySelectorAll('.as-dp-node')).toHaveLength(2);
    expect(handle.element.querySelectorAll('.as-dp-disk')).toHaveLength(3);
    expect(handle.element.querySelectorAll('.as-dp-part')).toHaveLength(5);
    expect(handle.element.querySelectorAll('.as-dp-gap').length).toBeGreaterThanOrEqual(3);
    expect(handle.element.querySelectorAll('.as-dp-used-fill')).toHaveLength(5);
    expect(handle.element.querySelectorAll('.as-sr-only')).toHaveLength(0);
    expect(handle.element.querySelectorAll('.as-sr').length).toBeGreaterThanOrEqual(1);

    handle.destroy();
  });

  it('supports selection, inspector resize, move, undo, redo, reset, and exportPlan', () => {
    const onExportPlan = vi.fn();
    const handle = renderDiskPartitionPlanner(makeFixture(), { onExportPlan });
    document.body.appendChild(handle.element);

    // Select p-root
    const rootEl = handle.element.querySelector<HTMLElement>('[data-partition-id="p-root"]')!;
    rootEl.click();
    expect(handle.getState().selectedPartitionId).toBe('p-root');
    expect(rootEl.getAttribute('aria-pressed')).toBe('false'); // replaced on render
    const updatedRootEl = handle.element.querySelector<HTMLElement>('[data-partition-id="p-root"]')!;
    expect(updatedRootEl.getAttribute('aria-pressed')).toBe('true');

    // Attempt invalid shrink below usedBytes via numeric input + Apply
    const numInput = handle.element.querySelector<HTMLInputElement>('.as-dp-input')!;
    numInput.value = String(20 * 1024); // 20 GiB < 60 GiB used
    const applyBtn = Array.from(handle.element.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.trim() === 'Apply',
    )!;
    applyBtn.click();
    expect(handle.getState().operations).toHaveLength(0);
    expect(handle.element.querySelector('.as-dp-validation')?.hasAttribute('hidden')).toBe(false);

    // Valid resize via inspector
    const numInput2 = handle.element.querySelector<HTMLInputElement>('.as-dp-input')!;
    numInput2.value = String(120 * 1024); // 120 GiB
    const applyBtn2 = Array.from(handle.element.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.trim() === 'Apply',
    )!;
    applyBtn2.click();
    expect(handle.getState().operations).toHaveLength(1);
    expect(handle.element.querySelectorAll('.as-dp-op-row')).toHaveLength(1);

    // Undo / Redo / Reset
    expect(handle.undo()).toBe(true);
    expect(handle.getState().operations).toHaveLength(0);
    expect(handle.getState().canRedo).toBe(true);

    expect(handle.redo()).toBe(true);
    expect(handle.getState().operations).toHaveLength(1);

    // Export plan
    const plan = handle.exportPlan();
    expect(onExportPlan).toHaveBeenCalledTimes(1);
    expect(plan.operationCount).toBe(1);
    expect(plan.nonDestructive).toBe(true);

    // Reset
    handle.reset();
    expect(handle.getState().operations).toHaveLength(0);
    expect(handle.getState().canUndo).toBe(false);

    handle.destroy();
  });

  it('disables mutations in readOnly mode', () => {
    const handle = renderDiskPartitionPlanner(makeFixture(), { readOnly: true });
    document.body.appendChild(handle.element);

    const res = handle.resizePartition({
      partitionId: 'p-root',
      edge: 'right',
      newSizeBytes: 120 * GIB,
    });
    expect(res.ok).toBe(false);
    expect(res.validation.code).toBe('read_only');
    expect(handle.element.querySelectorAll('.as-dp-handle')).toHaveLength(0);

    handle.destroy();
  });

  it('satisfies CSS invariants: no thick left accent borders, uses --as-* tokens', () => {
    const css = readFileSync(resolve(repoRoot, 'src/web/primitives.css'), 'utf8');
    const dpStart = css.indexOf('/* ---------------------------------------------------------------- disk & partition planner */');
    const dpEnd = css.indexOf('/* ---------------------------------------------------------------- less motion */');
    expect(dpStart).toBeGreaterThan(-1);
    expect(dpEnd).toBeGreaterThan(dpStart);

    const section = css.slice(dpStart, dpEnd);
    expect(section).not.toMatch(/border-left\s*:\s*[2-9]px/i);
    expect(section).not.toMatch(/border-inline-start\s*:\s*[2-9]px/i);
    expect(section).toContain('var(--as-');
    expect(section).toContain('tabular-nums');
    expect(section).toContain('forced-colors: active');
    expect(section).toContain('overflow-x: clip');
    expect(section).toContain('min-width: 0');
  });
});
