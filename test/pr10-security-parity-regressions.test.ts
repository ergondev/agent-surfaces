import http from 'node:http';
import { describe, expect, it } from 'vitest';

import { createChannelBinding, fromMessagePort } from '../src/bindings/channel.js';
import { createHttpSseBinding, parseSseStream } from '../src/bindings/http-sse.js';
import { createRefetchBinding } from '../src/bindings/refetch.js';
import type { SurfaceFrameV1, SurfaceMutationV1 } from '../src/contracts/binding.v1.js';
import {
  applyOps,
  initial,
  isValidFrame,
  MAX_OWN_EDITS,
  MAX_POINTER_DEPTH,
  MAX_VALUE_DEPTH,
  normalizeMutationOutcome,
  parsePointer,
  reduce,
  view,
} from '../src/runtime/core.js';
import { press, resolve } from '../src/runtime/surface.js';
import { runBindingConformance } from '../src/testing/conformance.js';

function sseStream(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

function makeMutation(actionId = 'a1'): SurfaceMutationV1 {
  return {
    surfaceId: 's1',
    type: 'item.update',
    actionId,
    target: 'items',
  };
}

describe('PR #10 security, parity, and hygiene regressions', () => {
  it('H1: drops incomplete SSE event at EOF so stream emits lost instead of INVALID_FRAME', async () => {
    const binding = createHttpSseBinding({
      baseUrl: 'https://example.test',
      fetch: async () =>
        new Response(
          sseStream([
            'data: {"type":"snapshot","epoch":"e1","seq":1,"value":{}}\n\n',
            'data: {"type":"del',
          ]),
        ),
    });

    const frames: SurfaceFrameV1[] = [];
    await new Promise<void>((res) => {
      binding.subscribe({ source: 'items' }, (frame) => {
        frames.push(frame);
        if (frame.type === 'lost' || (frame.type === 'error' && frame.fatal)) res();
      });
    });

    expect(frames.map((f) => f.type)).toEqual(['snapshot', 'lost']);
  });

  it('H2: times out hanging headers() on mutate and settles closed channel mutations immediately', async () => {
    const httpBinding = createHttpSseBinding({
      baseUrl: 'https://example.test',
      headers: () => new Promise(() => {}),
      mutateTimeoutMs: 40,
      fetch: async () => new Response('{}'),
    });
    const timedOut = await httpBinding.mutate(makeMutation('a-timeout'));
    expect(timedOut.outcome).toBe('unknown');
    expect(timedOut.error?.code).toBe('TIMEOUT');

    const closeHandlers: (() => void)[] = [];
    const chBinding = createChannelBinding({
      port: {
        send() {},
        onMessage: () => () => {},
        onClose(h) {
          closeHandlers.push(h);
          return () => {};
        },
      },
      mutateTimeoutMs: 5000,
    });

    chBinding.subscribe({ source: 'items' }, () => {
      throw new Error('observer boom');
    });
    const secondFrames: SurfaceFrameV1[] = [];
    chBinding.subscribe({ source: 'other' }, (f) => secondFrames.push(f));
    const pending = chBinding.mutate(makeMutation('a-in-flight'));

    expect(() => closeHandlers.forEach((h) => h())).not.toThrow();
    expect(secondFrames).toEqual([{ type: 'lost' }]);
    expect((await pending).outcome).toBe('unknown');

    const afterClose = await chBinding.mutate(makeMutation('a-after-close'));
    expect(afterClose.outcome).toBe('unknown');
    expect(afterClose.error?.code).toBe('CHANNEL_CLOSED');
    chBinding.dispose();
  });

  it('H2: wires MessagePort close event in fromMessagePort', async () => {
    const mc = new MessageChannel();
    const binding = createChannelBinding({ port: fromMessagePort(mc.port1) });
    const frames: SurfaceFrameV1[] = [];
    binding.subscribe({ source: 'items' }, (f) => frames.push(f));
    const pending = binding.mutate(makeMutation('a-mc'));

    mc.port2.close();
    const result = await pending;
    expect(result.outcome).toBe('unknown');
    expect(frames).toEqual([{ type: 'lost' }]);
    mc.port1.close();
  });

  it('H3: validates mutation outcome in bindings and core.ts', async () => {
    expect(normalizeMutationOutcome('applied')).toBe('applied');
    expect(normalizeMutationOutcome('accepted')).toBe('accepted');
    expect(normalizeMutationOutcome('rejected')).toBe('rejected');
    expect(normalizeMutationOutcome('unknown')).toBe('unknown');
    expect(normalizeMutationOutcome('bogus')).toBe('unknown');
    expect(normalizeMutationOutcome(undefined)).toBe('unknown');

    for (const body of ['{}', '{"ok":true,"outcome":"bogus"}']) {
      const binding = createHttpSseBinding({
        baseUrl: 'https://example.test',
        fetch: async () => new Response(body),
      });
      const r = await binding.mutate(makeMutation('a-bad-outcome'));
      expect(r.ok).toBe(false);
      expect(r.outcome).toBe('unknown');
    }

    let s = reduce(initial(), { kind: 'open', sources: { items: { source: 'items' } } }).state;
    s = reduce(s, {
      kind: 'frame',
      alias: 'items',
      sub: 1,
      frame: { type: 'snapshot', epoch: 'e1', seq: 1, value: {} },
    }).state;
    s = reduce(s, { kind: 'mutate', mutation: makeMutation('a-bad') as never }).state;
    const res = reduce(s, {
      kind: 'result',
      actionId: 'a-bad',
      result: { ok: true, outcome: 'invalid' as 'applied' },
    });
    expect(res.effects.some((e) => e.kind === 'done')).toBe(false);
    expect(res.state.pending[0]?.status).toBe('unknown');
  });

  it('H4: validates incoming frames and rejects unknown patch ops', () => {
    expect(isValidFrame({ type: 'delta', epoch: 'e1', base: 1, seq: 2 })).toBe(false);
    expect(isValidFrame({ type: 'link', state: 'weird' })).toBe(false);
    expect(isValidFrame({ type: 'snapshot', epoch: 'e1', seq: 1.5, value: {} })).toBe(false);
    expect(
      isValidFrame({ type: 'delta', epoch: 'e1', base: 1, seq: 2, ops: [{ op: 'test', path: '/a', value: 1 }] }),
    ).toBe(false);

    const doc = { a: 1 };
    expect(applyOps(doc, [{ op: 'test', path: '/a', value: 1 } as never])).toEqual({ ok: false });
    expect(applyOps(doc, [{ op: 'move', from: '/a', path: '/b' } as never])).toEqual({ ok: false });
    expect(applyOps(doc, [{ op: 'copy', from: '/a', path: '/b' } as never])).toEqual({ ok: false });
  });

  it('H5 & M1: caps pointer depth and nested value depth in TS', () => {
    expect(parsePointer('/a'.repeat(MAX_POINTER_DEPTH))).not.toBeNull();
    expect(parsePointer('/a'.repeat(MAX_POINTER_DEPTH + 1))).toBeNull();

    let deep: unknown = 1;
    for (let i = 0; i < MAX_VALUE_DEPTH + 5; i++) {
      deep = { a: deep };
    }
    expect(applyOps({}, [{ op: 'add', path: '/x', value: deep as never }])).toEqual({ ok: false });

    const doc = {
      schema: 'agent-surfaces.surface.v1',
      id: 's-deep',
      root: 'b',
      nodes: {
        b: {
          type: 'button',
          props: { label: 'OK' },
          on: { press: { set: { ['/local' + '/a'.repeat(1000)]: 1 } } },
        },
      },
    };
    const r = resolve(
      doc,
      { data: { local: {} } },
      { registry: { button: [1] }, limits: { depth: 32, nodes: 100, rows: 50, work: 1000 } },
    );
    expect(r.diagnostics.some((d) => d.code === 'unsafe_set_path')).toBe(true);
    expect(r.tree?.on?.['press']).toBeUndefined();
    expect(press([], { value: null, actionId: 'a', time: '' }, 's-deep', { local: {} }).events).toEqual([]);
  });

  it('M2: rejects Window-like targets without origin/source verification and uses random IDs', () => {
    const win = new EventTarget() as EventTarget & { postMessage: (m: unknown, targetOrigin?: string) => void };
    win.postMessage = () => {};
    expect(() => fromMessagePort(win as never)).toThrow(/allowedOrigin/);

    const trustedSource = { tag: 'trusted-parent' };
    const port = fromMessagePort(win as never, {
      allowedOrigin: 'https://trusted.example',
      expectedSource: trustedSource,
    });
    const received: unknown[] = [];
    port.onMessage((m) => received.push(m));

    win.dispatchEvent(
      new MessageEvent('message', {
        origin: 'https://evil.example',
        data: { kind: 'frame', subId: 'sub-1', frame: { type: 'complete' } },
      }),
    );
    win.dispatchEvent(
      new MessageEvent('message', {
        origin: 'https://trusted.example',
        data: { kind: 'frame', subId: 'sub-1', frame: { type: 'complete' } },
      }),
    );
    expect(received).toHaveLength(0);

    const sentSubIds: string[] = [];
    const ch = createChannelBinding({
      port: {
        send: (m) => {
          if (m.kind === 'subscribe') sentSubIds.push(m.subId);
        },
        onMessage: () => () => {},
      },
    });
    ch.subscribe({ source: 'a' }, () => {});
    expect(sentSubIds[0]).not.toBe('sub-1');
    ch.dispose();
  });

  it('M3: defaults fetch redirect to error so headers and bodies do not leak cross-origin', async () => {
    let otherOriginHit = false;
    const target = http.createServer((_req, res) => {
      otherOriginHit = true;
      res.end('{"ok":true,"outcome":"applied"}');
    });
    await new Promise<void>((r) => target.listen(0, '127.0.0.1', r));
    const targetPort = (target.address() as { port: number }).port;

    const origin = http.createServer((_req, res) => {
      res.writeHead(307, { location: `http://127.0.0.1:${targetPort}/leak` });
      res.end();
    });
    await new Promise<void>((r) => origin.listen(0, '127.0.0.1', r));
    const originPort = (origin.address() as { port: number }).port;

    try {
      const binding = createHttpSseBinding({
        baseUrl: `http://127.0.0.1:${originPort}`,
        headers: { Authorization: 'Bearer secret', 'X-Api-Key': 'secret' },
      });
      const res = await binding.mutate(makeMutation('a-redirect'));
      expect(res.outcome).toBe('unknown');
      expect(otherOriginHit).toBe(false);
    } finally {
      origin.close();
      target.close();
      origin.closeAllConnections();
      target.closeAllConnections();
    }
  });

  it('M4 & L2: handles split CRLF, caps SSE event size, cancels stream, and clamps Retry-After', async () => {
    const out: string[] = [];
    for await (const ev of parseSseStream(sseStream(['data: {"a":1,\r', '\ndata: "b":2}\r\n\r\n']))) {
      out.push(ev);
    }
    expect(out).toEqual(['{"a":1,\n"b":2}']);

    await expect(async () => {
      for await (const _ of parseSseStream(sseStream(['data: ' + 'x'.repeat(200) + '\n\n']), {
        maxEventBytes: 64,
      })) {
        // drain
      }
    }).rejects.toThrow(/exceeded maximum size/);

    const retryFrames: SurfaceFrameV1[] = [];
    const binding = createHttpSseBinding({
      baseUrl: 'https://example.test',
      fetch: async () => new Response('', { status: 503, headers: { 'retry-after': '99999999999' } }),
    });
    await new Promise<void>((r) => {
      binding.subscribe({ source: 'items' }, (f) => {
        retryFrames.push(f);
        r();
      });
    });
    expect(retryFrames).toEqual([{ type: 'lost', retryAfterMs: 300_000 }]);
  });

  it('M5: ignores AbortError only when closed and emits lost after non-fatal classified error', async () => {
    const abortErr = new Error('foreign abort');
    abortErr.name = 'AbortError';
    const httpBinding = createHttpSseBinding({
      baseUrl: 'https://example.test',
      fetch: async () => {
        throw abortErr;
      },
    });
    const httpFrames: SurfaceFrameV1[] = [];
    await new Promise<void>((r) => {
      httpBinding.subscribe({ source: 'items' }, (f) => {
        httpFrames.push(f);
        r();
      });
    });
    expect(httpFrames).toEqual([{ type: 'lost' }]);

    const refetchBinding = createRefetchBinding({
      read: async () => {
        throw new Error('temp');
      },
      write: async () => ({ ok: true, outcome: 'applied' }),
      classifyReadError: () => ({ fatal: false, error: { code: 'TEMP', message: 'retry' } }),
    });
    const refetchFrames: SurfaceFrameV1[] = [];
    await new Promise<void>((r) => {
      refetchBinding.subscribe({ source: 'items' }, (f) => {
        refetchFrames.push(f);
        if (f.type === 'lost') r();
      });
    });
    expect(refetchFrames.map((f) => f.type)).toEqual(['error', 'lost']);
  });

  it('M7: conformance handles sync emits, rejects always-unknown, and detects double-apply', async () => {
    const alwaysUnknown = await runBindingConformance({
      ref: { source: 'items' },
      makeMutation,
      binding: {
        subscribe(_r, obs) {
          obs({ type: 'snapshot', epoch: 'e1', seq: 0, value: 0 });
          return { close() {} };
        },
        mutate: async () => ({ ok: false, outcome: 'unknown' }),
      },
    });
    expect(alwaysUnknown.passed).toBe(false);
    expect(alwaysUnknown.checks.find((c) => c.name === 'initial-snapshot')?.passed).toBe(true);
    expect(alwaysUnknown.checks.find((c) => c.name === 'mutation-outcome')?.passed).toBe(false);

    let applied = 0;
    const doubleApply = await runBindingConformance({
      ref: { source: 'items' },
      makeMutation,
      getEffectCount: () => applied,
      binding: {
        subscribe(_r, obs) {
          queueMicrotask(() => obs({ type: 'snapshot', epoch: 'e1', seq: applied, value: applied }));
          return { close() {} };
        },
        mutate: async () => {
          applied++;
          return { ok: true, outcome: 'applied' };
        },
      },
    });
    expect(doubleApply.passed).toBe(false);
    expect(doubleApply.checks.find((c) => c.name === 'mutation-idempotency')?.passed).toBe(false);
  });

  it('M8: fails closed on omitted host.actions and strips unsafe href URLs', () => {
    const doc = {
      schema: 'agent-surfaces.surface.v1',
      id: 's-policy',
      root: 'r',
      nodes: {
        r: { type: 'stack', children: ['l1', 'l2', 'l3', 'l4', 'b'] },
        l1: { type: 'link', props: { label: 'js', href: 'javascript:alert(1)' } },
        l2: { type: 'link', props: { label: 'data', href: 'data:text/html,hi' } },
        l3: { type: 'link', props: { label: 'blob', href: 'blob:https://example.com/1' } },
        l4: { type: 'link', props: { label: 'file', href: 'file:///etc/passwd' } },
        b: { type: 'button', props: { label: 'pay' }, on: { press: { type: 'billing.pay' } } },
      },
    };
    const r = resolve(
      doc,
      { data: {} },
      { registry: { stack: [1], link: [1], button: [1] }, limits: { depth: 8, nodes: 100, rows: 10, work: 1000 } },
    );
    expect(r.tree?.children[0]?.props['href']).toBeUndefined();
    expect(r.tree?.children[1]?.props['href']).toBeUndefined();
    expect(r.tree?.children[2]?.props['href']).toBeUndefined();
    expect(r.tree?.children[3]?.props['href']).toBeUndefined();
    expect(r.tree?.children[4]?.on?.['press']).toBeUndefined();
    expect(r.diagnostics.some((d) => d.code === 'action_not_allowed')).toBe(true);
    expect(r.diagnostics.filter((d) => d.code === 'unsafe_url')).toHaveLength(4);
  });

  it('L1 & L3: uses null-prototype maps in view() and bounds settled own edit history', () => {
    let s = reduce(initial(), { kind: 'open', sources: { items: { source: 'items' } } }).state;
    s = reduce(s, {
      kind: 'frame',
      alias: 'items',
      sub: 1,
      frame: { type: 'snapshot', epoch: 'e1', seq: 1, value: {} },
    }).state;
    const v = view(s);
    expect(Object.getPrototypeOf(v.data)).toBeNull();
    expect(Object.getPrototypeOf(v.links)).toBeNull();

    for (let i = 0; i < MAX_OWN_EDITS + 50; i++) {
      const m = { surfaceId: 's', type: 't', actionId: `w${i}`, target: 'items', expect: { path: '/n', revision: 'r0' } };
      s = reduce(s, { kind: 'mutate', mutation: m }).state;
      s = reduce(s, { kind: 'result', actionId: `w${i}`, result: { ok: true, outcome: 'applied' } }).state;
      s = reduce(s, {
        kind: 'frame',
        alias: 'items',
        sub: s.sources['items']!.sub,
        frame: { type: 'snapshot', epoch: 'e1', seq: i + 2, value: {} },
      }).state;
    }
    expect(s.own['items']!.edits.length).toBeLessThanOrEqual(MAX_OWN_EDITS);
  });

  it('R2-H1: handles internal pointers and event values at depths 63, 64, and 65 without throwing', () => {
    const nest = (n: number, leaf: any) => {
      let v = leaf;
      for (let i = 0; i < n; i++) v = { a: v };
      return v;
    };
    const lim = { depth: 32, nodes: 2000, rows: 100, work: 200000 };
    const reg = { text: [1], card: [1], button: [1] };
    const mk = (nodes: Record<string, any>, extra: Record<string, any> = {}) => ({
      schema: 'agent-surfaces.surface.v1',
      id: 's',
      root: 'r',
      nodes,
      ...extra,
    });

    for (const depth of [63, 64, 65]) {
      // P1: $bind at deep props with pending write
      expect(() =>
        resolve(
          mk({ r: { type: 'text', props: nest(depth, { $bind: '/i/x' }) } }, { sources: { i: { source: 'i' } } }),
          { data: { i: { x: 1 } }, pending: [{ target: 'i', paths: ['/x'], status: 'queued' }] },
          { registry: reg, limits: lim },
        ),
      ).not.toThrow();

      // P2: $msg at deep props with template
      expect(() =>
        resolve(
          mk({ r: { type: 'card', props: nest(depth, { $msg: 'm' }) } }),
          { data: {} },
          { registry: reg, limits: lim, templates: { 'card@1': { roots: { card: 'b' }, nodes: { b: { type: 'text' } } } } },
        ),
      ).not.toThrow();

      // P3: $event at deep payload + press
      const r3 = resolve(
        mk({ r: { type: 'button', on: { press: { type: 'pay', payload: nest(depth, { $event: '/value' }) } } } }),
        { data: {} },
        { registry: reg, limits: lim, actions: ['pay'] },
      );
      expect(press(r3.tree!.on!['press']!, { value: 1, actionId: 'a', time: '' }, 's', {}).events).toHaveLength(1);

      // P4: template emit into deep payload
      expect(() =>
        resolve(
          mk({ r: { type: 'card', on: { go: { type: 'pay', payload: nest(depth, { $event: '/value' }) } } } }),
          { data: {} },
          {
            registry: reg,
            limits: lim,
            actions: ['pay'],
            templates: { 'card@1': { roots: { card: 'b' }, nodes: { b: { type: 'button', on: { press: { emit: 'go', value: 1 } } } } } },
          },
        ),
      ).not.toThrow();

      // P5: template /state set with deep segments + press
      const r5 = resolve(
        mk({ r: { type: 'card' } }),
        { data: {} },
        {
          registry: reg,
          limits: lim,
          templates: {
            'card@1': {
              roots: { card: 'b' },
              nodes: { b: { type: 'button', on: { press: { set: { ['/state' + '/a'.repeat(depth - 1)]: 1 } } } } },
            },
          },
        },
      );
      const on5 = r5.tree?.body?.on?.['press'];
      if (on5) {
        expect(press(on5, { value: 1, actionId: 'a', time: '' }, 's', { local: {} }).events).toHaveLength(1);
      }

      // P6: event.value at deep depth into payload.a
      const r6 = resolve(
        mk({ r: { type: 'button', on: { press: { type: 'pay', payload: { a: { $event: '/value' } } } } } }),
        { data: {} },
        { registry: reg, limits: lim, actions: ['pay'] },
      );
      expect(press(r6.tree!.on!['press']!, { value: nest(depth, 1), actionId: 'a', time: '' }, 's', {}).events).toHaveLength(1);
    }
  });

  it('R2-M1 & R2-M2: rejects over-deep snapshots fatally and avoids per-op full-document scans', () => {
    let deep: any = 1;
    for (let i = 0; i < 70; i++) deep = { a: deep };
    let s = reduce(initial(), { kind: 'open', sources: { i: { source: 'i' } }, limits: { attempts: 3 } }).state;
    const snapRes = reduce(s, {
      kind: 'frame',
      alias: 'i',
      sub: 1,
      frame: { type: 'snapshot', epoch: 'e', seq: 1, value: { n: 0, d: deep } },
    });
    expect(snapRes.effects.filter((e) => e.kind === 'subscribe')).toHaveLength(0);
    expect(snapRes.state.sources['i']?.fatal).toBe(true);
    expect(snapRes.state.sources['i']?.error?.code).toBe('INVALID_FRAME');

    // Performance regression check: 1000 ops on 20k-row doc should complete quickly
    const big = Object.fromEntries(Array.from({ length: 20_000 }, (_, i) => [`k${i}`, { id: i }]));
    const ops = Array.from({ length: 1000 }, (_, i) => ({ op: 'replace' as const, path: '/n', value: i }));
    const start = performance.now();
    const res = applyOps({ n: 0, rows: big }, ops);
    const elapsed = performance.now() - start;
    expect(res.ok).toBe(true);
    expect(elapsed).toBeLessThan(200);
  });

  it('R2-M3 & R2-M4: validates malformed mutation results to unknown and normalises null optional fields', () => {
    const base = () => {
      let s = reduce(initial(), { kind: 'open', sources: { i: { source: 'i' } } }).state;
      s = reduce(s, { kind: 'frame', alias: 'i', sub: 1, frame: { type: 'snapshot', epoch: 'e', seq: 1, value: {} } }).state;
      s = reduce(s, {
        kind: 'mutate',
        mutation: {
          surfaceId: 's',
          type: 't',
          actionId: 'a1',
          target: 'i',
          epoch: null as any,
          metadata: null as any,
          timestamp: null as any,
          source: null as any,
          cancel: null as any,
        },
      }).state;
      return s;
    };

    for (const badResult of [
      { ok: true, outcome: 'applied', at: { epoch: '', seq: 1 } },
      { ok: true, outcome: 'applied', at: { epoch: 'e', seq: -5 } },
      { ok: true, outcome: 'applied', at: { epoch: 'e', seq: '0' } },
      { ok: true, outcome: 'applied', revision: 7 },
      { ok: false, outcome: 'rejected', error: 'boom' },
    ]) {
      const r = reduce(base(), { kind: 'result', actionId: 'a1', result: badResult as any });
      expect(r.state.pending[0]?.status).toBe('unknown');
    }

    const errState = reduce(
      reduce(initial(), { kind: 'open', sources: { i: { source: 'i' } } }).state,
      {
        kind: 'frame',
        alias: 'i',
        sub: 1,
        frame: { type: 'error', error: { code: 'x', message: '', retryable: null as any, details: null as any }, fatal: false },
      },
    ).state;
    expect(view(errState).links['i']?.error).toEqual({ code: 'x', message: '' });
  });

  it('R2-M5 & L-a/L-b/L-d/L-e/L-f/L-g: SSE fatal EVENT_TOO_LARGE, retryAfter clamping, Worker port, $msg href, timeouts, classifyReadError', async () => {
    // R2-M5: oversized SSE event emits fatal EVENT_TOO_LARGE (no retry loop)
    const enc = new TextEncoder();
    const sseFrames: SurfaceFrameV1[] = [];
    const sseBinding = createHttpSseBinding({
      baseUrl: 'https://x.test',
      maxEventBytes: 128,
      fetch: async () =>
        new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(enc.encode(`data: {"type":"snapshot","epoch":"e","seq":1,"value":"${'x'.repeat(200)}"}\n\n`));
              c.close();
            },
          }),
        ),
    });
    await new Promise<void>((res) => {
      sseBinding.subscribe({ source: 'i' }, (f) => {
        sseFrames.push(f);
        if (f.type === 'error' || f.type === 'lost') res();
      });
    });
    expect(sseFrames).toHaveLength(1);
    expect(sseFrames[0]?.type).toBe('error');
    if (sseFrames[0]?.type === 'error') {
      expect(sseFrames[0].fatal).toBe(true);
      expect(sseFrames[0].error.code).toBe('EVENT_TOO_LARGE');
    }

    // L-g: SSE cap counts UTF-8 bytes, not UTF-16 code units (4-byte emoji = 4 bytes, 2 code units)
    const multiByte = sseStream([`data: ${'😀'.repeat(10)}\n\n`]);
    await expect(
      (async () => {
        for await (const _ of parseSseStream(multiByte, { maxEventBytes: 30 })) {
          // should throw before emitting
        }
      })(),
    ).rejects.toThrow(/exceeded maximum size/);

    // L-a: Retry-After huge value and body frame retryAfterMs clamp to 300_000 (never 0)
    const hugeHeaderFrames: SurfaceFrameV1[] = [];
    const hugeHeaderBinding = createHttpSseBinding({
      baseUrl: 'https://x.test',
      fetch: async () => new Response('', { status: 429, headers: { 'retry-after': '1e308' } }),
    });
    await new Promise<void>((res) => {
      hugeHeaderBinding.subscribe({ source: 'i' }, (f) => {
        hugeHeaderFrames.push(f);
        res();
      });
    });
    expect(hugeHeaderFrames).toEqual([{ type: 'lost', retryAfterMs: 300_000 }]);

    const hugeBodyFrames: SurfaceFrameV1[] = [];
    const hugeBodyBinding = createHttpSseBinding({
      baseUrl: 'https://x.test',
      fetch: async () =>
        new Response(sseStream(['data: {"type":"lost","retryAfterMs":99999999999000}\n\n'])),
    });
    await new Promise<void>((res) => {
      hugeBodyBinding.subscribe({ source: 'i' }, (f) => {
        hugeBodyFrames.push(f);
        res();
      });
    });
    expect(hugeBodyFrames).toEqual([{ type: 'lost', retryAfterMs: 300_000 }]);

    // L-b: Worker-shaped target works without allowedOrigin/expectedSource
    class WorkerLike extends EventTarget {
      postMessage() {}
      terminate() {}
    }
    expect(() => fromMessagePort(new WorkerLike() as any)).not.toThrow();

    // L-d: href with $msg key having unsafe scheme emits unsafe_url
    const msgHref = resolve(
      {
        schema: 'agent-surfaces.surface.v1',
        id: 's',
        root: 'l',
        nodes: { l: { type: 'link', props: { href: { $msg: 'javascript:alert(1)' } } } },
      },
      { data: {} },
      { registry: { link: [1] }, limits: { depth: 8, nodes: 100, rows: 10, work: 1000 } },
    );
    expect(msgHref.diagnostics.some((d) => d.code === 'unsafe_url')).toBe(true);
    expect(msgHref.tree?.props['href']).toBeUndefined();

    // L-e: non-aborting custom fetch still times out; conformance applies timeoutMs to mutate
    const nonAborting = createHttpSseBinding({
      baseUrl: 'https://x.test',
      mutateTimeoutMs: 40,
      fetch: () => new Promise(() => {}),
    });
    const rTimeout = await nonAborting.mutate(makeMutation('a-no-abort'));
    expect(rTimeout.outcome).toBe('unknown');
    expect(rTimeout.error?.code).toBe('TIMEOUT');

    const report = await runBindingConformance({
      timeoutMs: 40,
      ref: { source: 'i' },
      makeMutation: (a) => makeMutation(a),
      binding: {
        subscribe(_r, ob) {
          ob({ type: 'snapshot', epoch: 'e', seq: 0, value: 0 });
          return { close() {} };
        },
        mutate: () => new Promise(() => {}),
      },
    });
    expect(report.passed).toBe(false);
    expect(report.checks.some((c) => c.name === 'mutation-outcome' && !c.passed)).toBe(true);

    // L-f: throwing classifyReadError emits lost without unhandled rejection
    const refetchFrames: SurfaceFrameV1[] = [];
    const refetch = createRefetchBinding({
      read: async () => {
        throw new Error('read boom');
      },
      write: async () => ({ ok: true, outcome: 'applied' }),
      classifyReadError: () => {
        throw new Error('classifier boom');
      },
    });
    await new Promise<void>((res) => {
      refetch.subscribe({ source: 'i' }, (f) => {
        refetchFrames.push(f);
        if (f.type === 'lost') res();
      });
    });
    expect(refetchFrames).toEqual([{ type: 'lost' }]);
  });

  it('R3-M1: parses a 900 KB SSE event in small 256-byte chunks in linear time', async () => {
    const payload = 'x'.repeat(900 * 1024);
    const bytes = new TextEncoder().encode(`data: ${payload}\n\n`);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let offset = 0; offset < bytes.byteLength; offset += 256) {
          controller.enqueue(bytes.subarray(offset, Math.min(offset + 256, bytes.byteLength)));
        }
        controller.close();
      },
    });
    const t0 = Date.now();
    const events: string[] = [];
    for await (const ev of parseSseStream(body)) {
      events.push(ev);
    }
    const elapsedMs = Date.now() - t0;
    expect(events).toHaveLength(1);
    expect(events[0]).toBe(payload);
    expect(elapsedMs).toBeLessThan(1000);
  });
});
