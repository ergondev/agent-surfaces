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
  it('renders transparent fieldset/legend nodes, disks, partitions, used overlays, and no inspector or top filter chrome', () => {
    const onChange = vi.fn();
    const handle = renderDiskPartitionPlanner(makeFixture(), { onChange });
    document.body.appendChild(handle.element);

    const nodes = handle.element.querySelectorAll('fieldset.as-dp-node');
    expect(nodes).toHaveLength(2);
    expect(handle.element.querySelectorAll('legend.as-dp-node-legend')).toHaveLength(2);
    expect(handle.element.querySelectorAll('.as-dp-disk')).toHaveLength(3);
    expect(handle.element.querySelectorAll('.as-dp-part')).toHaveLength(5);
    expect(handle.element.querySelectorAll('.as-dp-gap').length).toBeGreaterThanOrEqual(3);
    expect(handle.element.querySelectorAll('.as-dp-used-fill')).toHaveLength(5);
    expect(handle.element.querySelectorAll('.as-sr-only')).toHaveLength(0);
    expect(handle.element.querySelectorAll('.as-sr').length).toBeGreaterThanOrEqual(1);

    // No inspector panel, no top header/filter chrome, no HTML5 draggable
    expect(handle.element.querySelector('.as-dp-inspector')).toBeNull();
    expect(handle.element.querySelector('.as-dp-input')).toBeNull();
    expect(handle.element.querySelector('.as-dp-slider')).toBeNull();
    expect(handle.element.querySelector('.as-dp-header')).toBeNull();
    expect(handle.element.querySelector('[draggable="true"]')).toBeNull();

    // Minimal footer strip present with Copy JSON / Undo / Redo / Reset
    const footer = handle.element.querySelector('footer.as-dp-footer');
    expect(footer).not.toBeNull();
    const btnLabels = Array.from(footer!.querySelectorAll('button')).map((b) => b.textContent?.trim());
    expect(btnLabels).toEqual(['Undo', 'Redo', 'Reset', 'Copy JSON']);

    handle.destroy();
  });

  it('supports inline window-delegated pointer edge-drag resize clamped at content floor', () => {
    const handle = renderDiskPartitionPlanner(makeFixture());
    document.body.appendChild(handle.element);

    const bar = handle.element.querySelector<HTMLElement>('.as-dp-bar[data-disk-id="d1"]')!;
    Object.defineProperty(bar, 'getBoundingClientRect', {
      value: () => ({ left: 0, top: 0, right: 500, bottom: 68, width: 500, height: 68 }),
    });

    // Drag p-root right edge +20px (+20 GiB on 500 GiB / 500px bar)
    const rightHandle = handle.element.querySelector<HTMLElement>(
      '.as-dp-handle-right[data-partition-id="p-root"]',
    )!;
    rightHandle.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, button: 0, clientX: 102, clientY: 30, bubbles: true }));
    window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 122, clientY: 30 }));
    window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientX: 122, clientY: 30 }));

    expect(handle.getState().operations).toHaveLength(1);
    expect(handle.getState().operations[0]!.type).toBe('resize');
    expect(handle.getState().operations[0]!.after.sizeBytes).toBe(120 * GIB);

    // Drag p-root right edge far left past usedBytes (60 GiB) -> clamps at floor and shows tooltip readout
    const rightHandle2 = handle.element.querySelector<HTMLElement>(
      '.as-dp-handle-right[data-partition-id="p-root"]',
    )!;
    rightHandle2.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 2, button: 0, clientX: 122, clientY: 30, bubbles: true }));
    window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 2, clientX: 10, clientY: 30 }));
    const tooltip = handle.element.querySelector<HTMLElement>('.as-dp-drag-tooltip')!;
    expect(tooltip.hidden).toBe(false);
    expect(tooltip.textContent).toContain('at content floor');
    window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 2, clientX: 10, clientY: 30 }));

    expect(handle.getState().operations).toHaveLength(2);
    expect(handle.getState().operations[1]!.after.sizeBytes).toBe(60 * GIB);

    handle.destroy();
  });

  it('supports inline pointer body-drag move within disk and across disks/nodes', () => {
    const snap = makeFixture();
    // Give node-02 d3 enough free space for p-data (120 GiB)
    const roomy: DiskLayoutSnapshot = {
      ...snap,
      nodes: [
        snap.nodes[0]!,
        {
          ...snap.nodes[1]!,
          disks: [{ ...snap.nodes[1]!.disks[0]!, sizeBytes: 700 * GIB }],
        },
      ],
    };
    const handle = renderDiskPartitionPlanner(roomy);
    document.body.appendChild(handle.element);

    const mockRect = (el: HTMLElement | null, left: number, top: number, right: number, bottom: number) => {
      if (!el) return;
      Object.defineProperty(el, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({ left, top, right, bottom, width: right - left, height: bottom - top }),
      });
    };

    // Mock target gap on node-02 d3 (trailing gap after p-small-gap-blocker)
    const targetGap = handle.element.querySelector<HTMLElement>('.as-dp-gap[data-disk-id="d3"]')!;
    mockRect(targetGap, 200, 300, 500, 368);

    // Drag p-data from d1 across nodes onto d3 gap
    const dataPart = handle.element.querySelector<HTMLElement>('[data-partition-id="p-data"]')!;
    mockRect(dataPart, 150, 10, 270, 78);

    dataPart.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 10, button: 0, clientX: 200, clientY: 40, bubbles: true }));
    window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 10, clientX: 260, clientY: 330 }));

    // Highlighted gaps and floating drag ghost are shown during drag
    expect(handle.element.querySelectorAll('.as-dp-drop-valid').length).toBeGreaterThanOrEqual(1);
    expect(handle.element.querySelector<HTMLElement>('.as-dp-drag-ghost')!.hidden).toBe(false);

    window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 10, clientX: 260, clientY: 330 }));

    expect(handle.getState().operations).toHaveLength(1);
    expect(handle.getState().operations[0]!.type).toBe('migrate_node');

    // Now move p-root within d1 into trailing gap
    const d1Gaps = handle.element.querySelectorAll<HTMLElement>('.as-dp-gap[data-disk-id="d1"]');
    const trailingGap = d1Gaps[d1Gaps.length - 1]!;
    mockRect(trailingGap, 150, 10, 490, 78);

    const rootPart = handle.element.querySelector<HTMLElement>('[data-partition-id="p-root"]')!;
    rootPart.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 11, button: 0, clientX: 50, clientY: 40, bubbles: true }));
    window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 11, clientX: 300, clientY: 40 }));
    window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 11, clientX: 300, clientY: 40 }));

    expect(handle.getState().operations).toHaveLength(2);
    expect(handle.getState().operations[1]!.type).toBe('move');

    handle.destroy();
  });

  it('supports keyboard handle resize, undo, redo, reset, and exportPlan', () => {
    const onExportPlan = vi.fn();
    const handle = renderDiskPartitionPlanner(makeFixture(), { onExportPlan });
    document.body.appendChild(handle.element);

    // Select p-root
    const rootEl = handle.element.querySelector<HTMLElement>('[data-partition-id="p-root"]')!;
    rootEl.click();
    expect(handle.getState().selectedPartitionId).toBe('p-root');
    const updatedRootEl = handle.element.querySelector<HTMLElement>('[data-partition-id="p-root"]')!;
    expect(updatedRootEl.getAttribute('aria-pressed')).toBe('true');

    // Resize p-root right edge via ArrowRight on handle (+1 GiB)
    const rightHandle = handle.element.querySelector<HTMLElement>(
      '.as-dp-handle-right[data-partition-id="p-root"]',
    )!;
    rightHandle.focus();
    rightHandle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));

    expect(handle.getState().operations).toHaveLength(1);
    expect(handle.getState().operations[0]!.after.sizeBytes).toBe(101 * GIB);
    expect(handle.element.querySelectorAll('.as-dp-op-row')).toHaveLength(1);

    // Undo / Redo / Export / Reset
    expect(handle.undo()).toBe(true);
    expect(handle.getState().operations).toHaveLength(0);
    expect(handle.getState().canRedo).toBe(true);

    expect(handle.redo()).toBe(true);
    expect(handle.getState().operations).toHaveLength(1);

    const plan = handle.exportPlan();
    expect(onExportPlan).toHaveBeenCalledTimes(1);
    expect(plan.operationCount).toBe(1);
    expect(plan.nonDestructive).toBe(true);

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

  it('satisfies CSS invariants: no thick left accent borders, transparent dotted layout, 12px handles', () => {
    const css = readFileSync(resolve(repoRoot, 'src/web/primitives.css'), 'utf8');
    const dpStart = css.indexOf('/* ---------------------------------------------------------------- disk & partition planner */');
    const dpEnd = css.indexOf('/* ---------------------------------------------------------------- less motion */');
    expect(dpStart).toBeGreaterThan(-1);
    expect(dpEnd).toBeGreaterThan(dpStart);

    const section = css.slice(dpStart, dpEnd);
    expect(section).not.toMatch(/border-left\s*:\s*[2-9]px/i);
    expect(section).not.toMatch(/border-inline-start\s*:\s*[2-9]px/i);
    expect(section).not.toContain('position: fixed');
    expect(section).not.toContain('.as-dp-inspector');
    expect(section).toContain('var(--as-');
    expect(section).toContain('tabular-nums');
    expect(section).toContain('forced-colors: active');
    expect(section).toContain('overflow-x: clip');
    expect(section).toContain('min-width: 0');
    expect(section).toContain('border: 1px dotted var(--as-border-strong)');
    expect(section).toContain('background: transparent');
    expect(section).toContain('width: 12px');
    expect(section).toContain('cursor: ew-resize');
    expect(section).toContain('touch-action: none');
    expect(section).toContain('min-width: 8px');
  });
});
