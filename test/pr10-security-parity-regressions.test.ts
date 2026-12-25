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
});
