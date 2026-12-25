import { describe, expect, it } from 'vitest';

import {
  createChannelBinding,
  fromMessagePort,
  type ChannelClientMessage,
  type ChannelPort,
  type ChannelServerMessage,
} from '../src/bindings/channel.js';
import { createHttpSseBinding, parseSseStream } from '../src/bindings/http-sse.js';
import { createRefetchBinding } from '../src/bindings/refetch.js';
import type { SurfaceFrameV1, SurfaceMutationV1 } from '../src/contracts/binding.v1.js';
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

function makeMutation(actionId: string): SurfaceMutationV1 {
  return {
    surfaceId: 'test-surface',
    type: 'item.update',
    actionId,
    target: 'items',
    payload: { title: 'Updated' },
  };
}

describe('parseSseStream', () => {
  it('parses multi-line data events, ignores comments, and handles CRLF', async () => {
    const body = sseStream([
      ': keep-alive\r\n\r\n',
      'data: {"type":"link",',
      '"state":"live"}\r\n\r\n',
      'data: {"type":"complete"}\n\n',
    ]);
    const events: string[] = [];
    for await (const e of parseSseStream(body)) {
      events.push(e);
    }
    expect(events).toEqual([
      '{"type":"link","state":"live"}',
      '{"type":"complete"}',
    ]);
  });
});

describe('createHttpSseBinding', () => {
  it('streams snapshot and complete frames and forwards cursor/awaiting', async () => {
    const seenBodies: unknown[] = [];
    const fetchMock: typeof fetch = async (_input, init) => {
      seenBodies.push(JSON.parse(String(init?.body)));
      return new Response(
        sseStream([
          'data: {"type":"snapshot","epoch":"e1","seq":1,"value":{"ok":true},"settles":[]}\n\n',
          'data: {"type":"complete"}\n\n',
        ]),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      );
    };

    const binding = createHttpSseBinding({
      baseUrl: 'https://example.test/api',
      fetch: fetchMock,
      headers: () => ({ authorization: 'Bearer test-token' }),
    });

    const frames: SurfaceFrameV1[] = [];
    await new Promise<void>((resolve) => {
      binding.subscribe(
        { source: 'items' },
        (frame) => {
          frames.push(frame);
          if (frame.type === 'complete') resolve();
        },
        { cursor: 'c0', awaiting: ['a1'] },
      );
    });

    expect(seenBodies).toEqual([{ ref: { source: 'items' }, cursor: 'c0', awaiting: ['a1'] }]);
    expect(frames).toEqual([
      { type: 'snapshot', epoch: 'e1', seq: 1, value: { ok: true }, settles: [] },
      { type: 'complete' },
    ]);
  });

  it('emits lost when stream closes without complete and never auto-reconnects', async () => {
    let calls = 0;
    const fetchMock: typeof fetch = async () => {
      calls++;
      return new Response(
        sseStream(['data: {"type":"snapshot","epoch":"e1","seq":1,"value":{}}\n\n']),
        { status: 200 },
      );
    };

    const binding = createHttpSseBinding({ baseUrl: 'https://example.test', fetch: fetchMock });
    const frames: SurfaceFrameV1[] = [];
    await new Promise<void>((resolve) => {
      binding.subscribe({ source: 'items' }, (frame) => {
        frames.push(frame);
        if (frame.type === 'lost') resolve();
      });
    });

    expect(calls).toBe(1);
    expect(frames.map((f) => f.type)).toEqual(['snapshot', 'lost']);
  });

  it('emits fatal error on malformed JSON frame and 403', async () => {
    const badJsonBinding = createHttpSseBinding({
      baseUrl: 'https://example.test',
      fetch: async () => new Response(sseStream(['data: {not json\n\n']), { status: 200 }),
    });
    const badFrame = await new Promise<SurfaceFrameV1>((resolve) => {
      badJsonBinding.subscribe({ source: 'items' }, resolve);
    });
    expect(badFrame.type).toBe('error');
    if (badFrame.type === 'error') expect(badFrame.fatal).toBe(true);

    const forbiddenBinding = createHttpSseBinding({
      baseUrl: 'https://example.test',
      fetch: async () =>
        new Response(JSON.stringify({ code: 'FORBIDDEN', message: 'No access' }), { status: 403 }),
    });
    const forbiddenFrame = await new Promise<SurfaceFrameV1>((resolve) => {
      forbiddenBinding.subscribe({ source: 'items' }, resolve);
    });
    expect(forbiddenFrame).toEqual({
      type: 'error',
      error: { code: 'FORBIDDEN', message: 'No access' },
      fatal: true,
    });
  });

  it('maps 409/5xx/network errors to unknown and 4xx to rejected on mutate', async () => {
    const conflict = createHttpSseBinding({
      baseUrl: 'https://example.test',
      fetch: async () =>
        new Response(JSON.stringify({ code: 'IN_FLIGHT', message: 'Running' }), { status: 409 }),
    });
    expect((await conflict.mutate(makeMutation('a1'))).outcome).toBe('unknown');

    const badReq = createHttpSseBinding({
      baseUrl: 'https://example.test',
      fetch: async () =>
        new Response(JSON.stringify({ code: 'INVALID', message: 'Bad' }), { status: 400 }),
    });
    expect((await badReq.mutate(makeMutation('a2'))).outcome).toBe('rejected');

    const networkErr = createHttpSseBinding({
      baseUrl: 'https://example.test',
      fetch: async () => {
        throw new Error('offline');
      },
    });
    expect((await networkErr.mutate(makeMutation('a3'))).outcome).toBe('unknown');
  });
});

describe('createChannelBinding', () => {
  function createPortPair() {
    let serverHandler: ((msg: ChannelClientMessage) => void) | null = null;
    const clientHandlers = new Set<(msg: ChannelServerMessage) => void>();
    const closeHandlers = new Set<() => void>();

    const port: ChannelPort = {
      send(msg) {
        serverHandler?.(msg);
      },
      onMessage(handler) {
        clientHandlers.add(handler);
        return () => clientHandlers.delete(handler);
      },
      onClose(handler) {
        closeHandlers.add(handler);
        return () => closeHandlers.delete(handler);
      },
    };

    return {
      port,
      onClientMessage(fn: (msg: ChannelClientMessage) => void) {
        serverHandler = fn;
      },
      sendToClient(msg: ChannelServerMessage) {
        for (const h of clientHandlers) h(msg);
      },
      close() {
        for (const h of closeHandlers) h();
      },
    };
  }

  it('uses a distinct requestId per mutate call even for the same actionId (T3)', async () => {
    const pair = createPortPair();
    const requestIds: string[] = [];
    pair.onClientMessage((msg) => {
      if (msg.kind === 'mutate') {
        requestIds.push(msg.requestId);
        queueMicrotask(() =>
          pair.sendToClient({
            kind: 'result',
            requestId: msg.requestId,
            result: { ok: true, outcome: 'applied', actionId: msg.mutation.actionId },
          }),
        );
      }
    });

    const binding = createChannelBinding({ port: pair.port });
    const m = makeMutation('dup-action');
    const [r1, r2] = await Promise.all([binding.mutate(m), binding.mutate(m)]);
    expect(r1.outcome).toBe('applied');
    expect(r2.outcome).toBe('applied');
    expect(requestIds.length).toBe(2);
    expect(requestIds[0]).not.toBe(requestIds[1]);
    binding.dispose();
  });

  it('emits lost and resolves pending mutations as unknown on close', async () => {
    const pair = createPortPair();
    const binding = createChannelBinding({ port: pair.port });
    const frames: SurfaceFrameV1[] = [];
    binding.subscribe({ source: 'items' }, (f) => frames.push(f));
    const pending = binding.mutate(makeMutation('a1'));
    pair.close();

    expect(frames).toEqual([{ type: 'lost' }]);
    expect((await pending).outcome).toBe('unknown');
    binding.dispose();
  });

  it('adapts a MessagePort-like object via fromMessagePort', async () => {
    const mc = new MessageChannel();
    const received: unknown[] = [];
    mc.port2.onmessage = (event) => {
      received.push(event.data);
      const msg = event.data as ChannelClientMessage;
      if (msg.kind === 'subscribe') {
        mc.port2.postMessage({
          kind: 'frame',
          subId: msg.subId,
          frame: { type: 'snapshot', epoch: 'e1', seq: 0, value: {} },
        });
      }
    };

    const binding = createChannelBinding({ port: fromMessagePort(mc.port1) });
    const frame = await new Promise<SurfaceFrameV1>((resolve) => {
      binding.subscribe({ source: 'demo' }, resolve);
    });
    expect(frame.type).toBe('snapshot');
    expect(received.length).toBe(1);

    binding.dispose();
    mc.port1.close();
    mc.port2.close();
  });
});

describe('createRefetchBinding', () => {
  it('emits snapshot then complete and passes conformance checks', async () => {
    const seen = new Map<string, { ok: true; outcome: 'applied'; actionId: string }>();
    const binding = createRefetchBinding({
      read: async () => ({ epoch: 'e1', seq: 1, value: { count: seen.size } }),
      write: async (m) => {
        const existing = seen.get(m.actionId);
        if (existing) return existing;
        const result = { ok: true as const, outcome: 'applied' as const, actionId: m.actionId };
        seen.set(m.actionId, result);
        return result;
      },
    });

    const frames: SurfaceFrameV1[] = [];
    await new Promise<void>((resolve) => {
      binding.subscribe({ source: 'items' }, (f) => {
        frames.push(f);
        if (f.type === 'complete') resolve();
      });
    });
    expect(frames).toEqual([
      { type: 'snapshot', epoch: 'e1', seq: 1, value: { count: 0 } },
      { type: 'complete' },
    ]);

    const report = await runBindingConformance({
      binding,
      ref: { source: 'items' },
      makeMutation,
    });
    expect(report.passed).toBe(true);
  });

  it('never rejects on thrown write errors and maps them to unknown', async () => {
    const binding = createRefetchBinding({
      read: async () => ({ epoch: 'e1', seq: 0, value: {} }),
      write: async () => {
        throw new Error('network down');
      },
    });
    const res = await binding.mutate(makeMutation('a1'));
    expect(res.outcome).toBe('unknown');
    expect(res.ok).toBe(false);
  });
});
