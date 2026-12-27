// @vitest-environment happy-dom

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  validateReferenceAnchorV1,
  type VideoAnnotationAnchorV1,
} from '../src/contracts/reference-reply.v1.js';
import {
  createVideoAnnotator,
  type VideoVoiceDictationAdapter,
  type VideoVoiceDictationContext,
} from '../src/web/index.js';
import { VideoAnnotator } from '../src/react/index.js';
import * as rootModule from '../src/index.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mountHost(): HTMLDivElement {
  const host = document.createElement('div');
  document.body.appendChild(host);
  return host;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('createVideoAnnotator', () => {
  it('re-exports createVideoAnnotator from root entry', () => {
    expect(rootModule.createVideoAnnotator).toBe(createVideoAnnotator);
  });

  it('creates a valid single-frame note at the scrubbed timestamp', () => {
    const onDirectReply = vi.fn();
    const onCommit = vi.fn();
    const annotator = createVideoAnnotator({
      mediaId: 'vid-1',
      uri: 'https://cdn.example.com/demo.mp4',
      durationMs: 10_000,
      imagePolicy: { allowedImageOrigins: ['https://cdn.example.com'] },
      onDirectReply,
      onCommit,
    });
    document.body.appendChild(annotator.element);

    annotator.seek(2450);
    const noteInput = annotator.element.querySelector<HTMLInputElement>('.as-video-note-input')!;
    noteInput.value = 'Button alignment issue';

    const replyBtn = annotator.element.querySelector<HTMLButtonElement>(
      '[data-as-action="commit-direct"]',
    )!;
    replyBtn.click();

    expect(onDirectReply).toHaveBeenCalledTimes(1);
    const anchor = onDirectReply.mock.calls[0]![0] as VideoAnnotationAnchorV1;
    expect(validateReferenceAnchorV1(anchor).ok).toBe(true);
    expect(anchor).toEqual({
      kind: 'video_annotation',
      mediaId: 'vid-1',
      uri: 'https://cdn.example.com/demo.mp4',
      timestampMs: 2450,
      label: 'Button alignment issue',
    });
    expect(onCommit).toHaveBeenCalledWith({
      mode: 'direct',
      anchor,
      noteText: 'Button alignment issue',
    });

    annotator.destroy();
  });

  it('supports pause -> highlight -> play while highlight persists -> commit span [startMs, endMs]', () => {
    const onAddToBatch = vi.fn();
    const draftChanges: Array<{ startMs: number; endMs: number; persist: boolean } | null> = [];
    const annotator = createVideoAnnotator({
      mediaId: 'vid-persist',
      durationMs: 15_000,
      onAddToBatch,
      onDraftChange: (draft) => {
        draftChanges.push(
          draft
            ? {
                startMs: draft.startMs,
                endMs: draft.endMs,
                persist: draft.persistShapeAcrossSpan,
              }
            : null,
        );
      },
    });
    document.body.appendChild(annotator.element);

    // Pause at 1.2s and draw a rect highlight.
    annotator.seek(1200);
    annotator.pause();
    annotator.setShape({ kind: 'rect', x: 0.1, y: 0.2, width: 0.3, height: 0.25 });

    const draftShapeBeforePlay = annotator.element.querySelector('.as-video-shape-draft');
    expect(draftShapeBeforePlay).not.toBeNull();
    expect(draftShapeBeforePlay?.getAttribute('data-as-shape-kind')).toBe('rect');

    // Click Play while the highlight stays visible and active.
    annotator.element.querySelector<HTMLButtonElement>('[data-as-action="toggle-play"]')!.click();
    expect(annotator.element.getAttribute('data-as-playing')).toBe('true');

    // Advance playback to 4.8s via timeupdate events.
    annotator.video.currentTime = 3.0;
    annotator.video.dispatchEvent(new Event('timeupdate'));
    expect(annotator.getDraft()?.startMs).toBe(1200);
    expect(annotator.getDraft()?.endMs).toBe(3000);
    expect(annotator.getDraft()?.persistShapeAcrossSpan).toBe(true);

    const activeShapeDuringPlay = annotator.element.querySelector('.as-video-shape-draft');
    expect(activeShapeDuringPlay).not.toBeNull();
    expect(activeShapeDuringPlay?.getAttribute('data-as-persistent')).toBe('true');

    annotator.video.currentTime = 4.8;
    annotator.video.dispatchEvent(new Event('timeupdate'));
    expect(annotator.getDraft()?.endMs).toBe(4800);

    // Commit to batch tray.
    const anchor = annotator.commit('batch', 'Track this panel across transition');
    expect(anchor).not.toBeNull();
    expect(validateReferenceAnchorV1(anchor).ok).toBe(true);
    expect(anchor).toEqual({
      kind: 'video_annotation',
      mediaId: 'vid-persist',
      timestampMs: 1200,
      endMs: 4800,
      shape: { kind: 'rect', x: 0.1, y: 0.2, width: 0.3, height: 0.25 },
      persistShapeAcrossSpan: true,
      label: 'Track this panel across transition',
    });
    expect(onAddToBatch).toHaveBeenCalledWith(anchor, 'Track this panel across transition');
    expect(draftChanges.some((entry) => entry?.persist === true && entry.endMs === 4800)).toBe(
      true,
    );

    annotator.destroy();
  });

  it('supports synced voice dictation adapter producing timestamped voiceSegments during playback', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-26T10:00:00.000Z'));
      let capturedContext: VideoVoiceDictationContext | null = null;
      const stopSpy = vi.fn();
      const adapter: VideoVoiceDictationAdapter = {
        start: (context) => {
          capturedContext = context;
        },
        stop: stopSpy,
      };

      const annotator = createVideoAnnotator({
        mediaId: 'vid-voice',
        durationMs: 20_000,
        voiceAdapter: adapter,
      });
      document.body.appendChild(annotator.element);

      annotator.seek(2000);
      annotator.setShape({ kind: 'pin', x: 0.5, y: 0.4 });
      annotator.play();
      await annotator.startVoiceDictation();

      expect(capturedContext).not.toBeNull();
      expect(capturedContext!.mediaId).toBe('vid-voice');
      expect(capturedContext!.isPlaying()).toBe(true);
      expect(annotator.element.getAttribute('data-as-dictating')).toBe('true');

      // Interim transcript shows preview without creating a committed segment.
      capturedContext!.emitChunk({ transcript: 'Watch the...', final: false });
      expect(
        annotator.element.querySelector('.as-video-transcript-interim')?.textContent,
      ).toBe('Watch the...');
      expect(annotator.getDraft()?.voiceSegments).toHaveLength(0);

      // Final chunk anchored to current playback time after 1.2s of playback.
      vi.advanceTimersByTime(1200);
      annotator.video.currentTime = 3.2;
      annotator.video.dispatchEvent(new Event('timeupdate'));
      capturedContext!.emitChunk({
        transcript: 'Watch the header jump here.',
        durationMs: 1100,
        audioRef: 'voice-chunk-1',
      });

      // Final chunk using offsetMs relative to dictation clock (2000 + 2800 = 4800ms).
      capturedContext!.emitChunk({
        transcript: 'Then it snaps back.',
        offsetMs: 2800,
        durationMs: 900,
      });

      const rows = annotator.element.querySelectorAll('.as-video-transcript-row');
      expect(rows).toHaveLength(2);
      expect(rows[0]!.textContent).toContain('Watch the header jump here.');
      expect(rows[1]!.textContent).toContain('Then it snaps back.');

      const anchor = annotator.commit('direct');
      expect(anchor).not.toBeNull();
      expect(validateReferenceAnchorV1(anchor).ok).toBe(true);
      expect(anchor?.voiceSegments).toEqual([
        {
          startMs: 3200,
          endMs: 4300,
          transcript: 'Watch the header jump here.',
          audioRef: 'voice-chunk-1',
        },
        {
          startMs: 4800,
          endMs: 5700,
          transcript: 'Then it snaps back.',
        },
      ]);
      expect(stopSpy).toHaveBeenCalledTimes(1);

      annotator.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('renders timeline markers with click-to-seek and hover/focus summary', () => {
    const onSeek = vi.fn();
    const onSelectAnnotation = vi.fn();
    const saved: VideoAnnotationAnchorV1[] = [
      {
        kind: 'video_annotation',
        mediaId: 'vid-markers',
        timestampMs: 1500,
        shape: { kind: 'pin', x: 0.25, y: 0.75 },
        label: 'First pin',
      },
      {
        kind: 'video_annotation',
        mediaId: 'vid-markers',
        timestampMs: 4000,
        endMs: 7000,
        shape: {
          kind: 'polygon',
          points: [
            { x: 0.1, y: 0.1 },
            { x: 0.4, y: 0.1 },
            { x: 0.25, y: 0.5 },
          ],
        },
        persistShapeAcrossSpan: true,
        label: 'Polygon span',
      },
    ];

    const annotator = createVideoAnnotator({
      mediaId: 'vid-markers',
      durationMs: 10_000,
      annotations: saved,
      onSeek,
      onSelectAnnotation,
    });
    document.body.appendChild(annotator.element);

    const markers = annotator.element.querySelectorAll<HTMLButtonElement>('.as-video-marker');
    expect(markers).toHaveLength(2);
    expect(markers[0]!.getAttribute('data-as-marker-kind')).toBe('frame');
    expect(markers[1]!.getAttribute('data-as-marker-kind')).toBe('span');

    markers[1]!.dispatchEvent(new FocusEvent('focus'));
    expect(
      annotator.element.querySelector('.as-video-marker-summary')?.textContent,
    ).toContain('Polygon span');

    markers[1]!.click();
    expect(onSeek).toHaveBeenCalledWith(4000);
    expect(onSelectAnnotation).toHaveBeenCalledWith(saved[1], 1);
    expect(
      annotator.element.querySelector('.as-video-shape-saved')?.getAttribute('data-as-shape-kind'),
    ).toBe('polygon');

    annotator.destroy();
  });

  it('rejects unsafe video URLs and emits a diagnostic', () => {
    const onDiagnostic = vi.fn();
    const annotator = createVideoAnnotator({
      mediaId: 'vid-unsafe',
      uri: 'javascript:alert(1)',
      onDiagnostic,
    });
    document.body.appendChild(annotator.element);

    expect(annotator.video.hasAttribute('src')).toBe(false);
    expect(annotator.video.hidden).toBe(true);
    expect(annotator.element.querySelector<HTMLElement>('.as-video-blocked')?.hidden).toBe(false);
    expect(onDiagnostic).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'unsafe_media_url' }),
    );

    annotator.destroy();
  });

  it('handles keyboard shortcuts (Space, ArrowLeft/Right, Escape) and ignores text inputs', () => {
    const onSeek = vi.fn();
    const annotator = createVideoAnnotator({
      mediaId: 'vid-keys',
      durationMs: 10_000,
      frameStepMs: 50,
      onSeek,
    });
    document.body.appendChild(annotator.element);

    annotator.element.dispatchEvent(
      new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }),
    );
    expect(annotator.element.getAttribute('data-as-playing')).toBe('true');

    annotator.element.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }),
    );
    expect(onSeek).toHaveBeenLastCalledWith(50);

    annotator.element.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }),
    );
    expect(onSeek).toHaveBeenLastCalledWith(0);

    // Space inside note input must not toggle playback.
    const noteInput = annotator.element.querySelector<HTMLInputElement>('.as-video-note-input')!;
    noteInput.dispatchEvent(
      new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }),
    );
    expect(annotator.element.getAttribute('data-as-playing')).toBe('true');

    // Escape cancels active draft highlight.
    annotator.setShape({ kind: 'pin', x: 0.5, y: 0.5 });
    expect(annotator.getDraft()).not.toBeNull();
    annotator.element.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
    expect(annotator.getDraft()).toBeNull();

    annotator.destroy();
  });

  it('mounts once in React adapter, patches in place, and forwards latest callbacks', () => {
    const host = mountHost();
    let root: Root | null = null;
    const firstReply = vi.fn();
    const secondReply = vi.fn();

    act(() => {
      root = createRoot(host);
      root.render(
        createElement(VideoAnnotator, {
          mediaId: 'vid-react',
          durationMs: 10_000,
          onDirectReply: firstReply,
        }),
      );
    });

    const initialElement = host.querySelector('.as-video-annotator');
    expect(initialElement).not.toBeNull();

    act(() => {
      root!.render(
        createElement(VideoAnnotator, {
          mediaId: 'vid-react',
          durationMs: 12_000,
          onDirectReply: secondReply,
        }),
      );
    });

    const updatedElement = host.querySelector('.as-video-annotator');
    expect(updatedElement).toBe(initialElement);

    act(() => {
      updatedElement!
        .querySelector<HTMLButtonElement>('[data-as-action="commit-direct"]')!
        .click();
    });

    expect(firstReply).not.toHaveBeenCalled();
    expect(secondReply).toHaveBeenCalledTimes(1);

    act(() => {
      root!.unmount();
    });
    expect(host.querySelector('.as-video-annotator')).toBeNull();
  });

  // --------------------------------------------------- PR #19 security & correctness regressions

  it('B1: stops the exact started voice adapter on swap/remove and survives throwing stop in destroy', async () => {
    const oldStop = vi.fn();
    const newStop = vi.fn();
    const swapped = createVideoAnnotator({
      mediaId: 'vid-b1-swap',
      voiceAdapter: { start() {}, stop: oldStop },
    });
    await swapped.startVoiceDictation();
    swapped.update({ voiceAdapter: { start() {}, stop: newStop } });
    await swapped.stopVoiceDictation();
    expect(oldStop).toHaveBeenCalledTimes(1);
    expect(newStop).not.toHaveBeenCalled();
    swapped.destroy();

    const removedStop = vi.fn();
    const removed = createVideoAnnotator({
      mediaId: 'vid-b1-remove',
      voiceAdapter: { start() {}, stop: removedStop },
    });
    await removed.startVoiceDictation();
    removed.update({ voiceAdapter: undefined });
    removed.destroy();
    expect(removedStop).toHaveBeenCalledTimes(1);

    const throwing = createVideoAnnotator({
      mediaId: 'vid-b1-throw',
      voiceAdapter: {
        start() {},
        stop() {
          throw new Error('boom');
        },
      },
    });
    document.body.appendChild(throwing.element);
    await throwing.startVoiceDictation();
    expect(() => throwing.destroy()).not.toThrow();
    expect(throwing.element.isConnected).toBe(false);
  });

  it('B2: drops late dictation chunks after commit, cancel, or session rotation', async () => {
    let ctx: VideoVoiceDictationContext | null = null;
    const adapter: VideoVoiceDictationAdapter = {
      start: (c) => {
        ctx = c;
      },
      stop: async () => {
        await Promise.resolve();
        ctx?.emitChunk({ transcript: 'late tail words' });
      },
    };
    const annotator = createVideoAnnotator({
      mediaId: 'vid-b2',
      durationMs: 10_000,
      voiceAdapter: adapter,
    });

    await annotator.startVoiceDictation();
    const firstCtx = ctx!;
    firstCtx.emitChunk({ transcript: 'first' });
    const firstCommit = annotator.commit('direct');
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(firstCommit?.voiceSegments?.map((s) => s.transcript)).toEqual(['first']);
    expect(annotator.getDraft()).toBeNull();

    const secondCommit = annotator.commit('direct', 'unrelated');
    expect(secondCommit?.voiceSegments).toBeUndefined();

    // Cancel drops late chunks from that session.
    await annotator.startVoiceDictation();
    const secondCtx = ctx!;
    secondCtx.emitChunk({ transcript: 'secret' });
    annotator.cancelDraft();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(annotator.getDraft()).toBeNull();

    // Old session callback cannot inject into a newly started session.
    await annotator.startVoiceDictation();
    firstCtx.emitChunk({ transcript: 'stale session chunk' });
    expect(annotator.getDraft()?.voiceSegments).toEqual([]);

    annotator.destroy();
  });

  it('B3: omits uri on committed anchor for non-surface asset IDs while still resolving playback URL', () => {
    const onDiagnostic = vi.fn();
    const annotator = createVideoAnnotator({
      mediaId: 'vid-b3',
      uri: 'asset:demo',
      durationMs: 9000,
      imagePolicy: {
        resolveAssetUrl: () => 'https://cdn.example.com/signed.mp4?token=secret',
      },
      onDiagnostic,
    });

    expect(annotator.video.getAttribute('src')).toBe(
      'https://cdn.example.com/signed.mp4?token=secret',
    );
    const anchor = annotator.commit('direct', 'looks good');
    expect(anchor).not.toBeNull();
    expect(anchor?.mediaId).toBe('vid-b3');
    expect(anchor?.uri).toBeUndefined();
    expect(onDiagnostic).not.toHaveBeenCalled();

    annotator.destroy();
  });

  it('B4: syncs voice offsetMs to actual playback clock (pause, seek, playbackRate) and clamps to duration', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-26T10:00:00.000Z'));
      let ctx: VideoVoiceDictationContext | null = null;
      const annotator = createVideoAnnotator({
        mediaId: 'vid-b4',
        durationMs: 5000,
        voiceAdapter: {
          start: (c) => {
            ctx = c;
          },
          stop() {},
        },
      });

      // Paused video: offsetMs=10000 stays at playhead 2000ms and endMs clamps to durationMs (5000ms).
      annotator.seek(2000);
      annotator.setShape({ kind: 'pin', x: 0.5, y: 0.5 });
      await annotator.startVoiceDictation();
      ctx!.emitChunk({
        transcript: 'paused comment',
        offsetMs: 10_000,
        durationMs: 6000,
      });
      const pausedCommit = annotator.commit('direct');
      expect(pausedCommit?.voiceSegments).toEqual([
        { startMs: 2000, endMs: 5000, transcript: 'paused comment' },
      ]);

      // Playback rate = 2x: 1000ms offset advances video clock by 2000ms (500 + 2000 = 2500ms).
      annotator.seek(500);
      Object.defineProperty(annotator.video, 'playbackRate', {
        configurable: true,
        value: 2,
      });
      annotator.play();
      await annotator.startVoiceDictation();
      vi.advanceTimersByTime(1000);
      ctx!.emitChunk({
        transcript: 'double speed',
        offsetMs: 1000,
        durationMs: 500,
      });
      // Explicit seek to 4000ms clamps endMs to 5000ms.
      vi.advanceTimersByTime(500);
      annotator.seek(4000);
      ctx!.emitChunk({
        transcript: 'after seek',
        offsetMs: 1500,
        durationMs: 2000,
      });

      const rateCommit = annotator.commit('direct');
      expect(rateCommit?.voiceSegments).toEqual([
        { startMs: 2500, endMs: 3000, transcript: 'double speed' },
        { startMs: 4000, endMs: 5000, transcript: 'after seek' },
      ]);

      annotator.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('B5: does not extend a single-frame draft into a span on timeupdate while paused', () => {
    const annotator = createVideoAnnotator({
      mediaId: 'vid-b5',
      durationMs: 9000,
    });

    annotator.seek(1000);
    annotator.setShape({ kind: 'pin', x: 0.5, y: 0.5 });
    annotator.seek(5000);
    annotator.video.dispatchEvent(new Event('timeupdate'));

    expect(annotator.getDraft()?.startMs).toBe(1000);
    expect(annotator.getDraft()?.endMs).toBe(1000);
    expect(annotator.getDraft()?.persistShapeAcrossSpan).toBe(false);

    annotator.destroy();
  });

  it('pauses and reloads blocked media, deduplicates redacted diagnostics, and resets draft on mediaId change', () => {
    const loadSpy = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    const onDiagnostic = vi.fn();

    const annotator = createVideoAnnotator({
      mediaId: 'vid-A',
      uri: 'https://cdn.example.com/demo.mp4?token=supersecret',
      durationMs: 9000,
      imagePolicy: { allowedImageOrigins: ['https://cdn.example.com'] },
      onDiagnostic,
    });
    annotator.play();
    loadSpy.mockClear();
    pauseSpy.mockClear();

    // Policy revocation blocks playback and calls pause() + load().
    annotator.update({ imagePolicy: { allowedImageOrigins: [] } });
    expect(annotator.video.hasAttribute('src')).toBe(false);
    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(loadSpy).toHaveBeenCalledTimes(1);
    expect(annotator.element.getAttribute('data-as-playing')).toBe('false');
    expect(onDiagnostic).toHaveBeenCalledTimes(1);
    expect(onDiagnostic.mock.calls[0]![0].message).not.toContain('supersecret');

    // Re-render with a new inline policy object must not duplicate the diagnostic.
    annotator.update({ imagePolicy: { allowedImageOrigins: [] } });
    expect(onDiagnostic).toHaveBeenCalledTimes(1);

    // Changing mediaId resets the active draft.
    annotator.setShape({ kind: 'pin', x: 0.5, y: 0.5 });
    expect(annotator.getDraft()).not.toBeNull();
    annotator.update({ mediaId: 'vid-B' });
    expect(annotator.getDraft()).toBeNull();

    loadSpy.mockRestore();
    pauseSpy.mockRestore();
    annotator.destroy();
  });

  it('stops adapter if start() resolves after stop() or destroy() (mo-lwaicn)', async () => {
    let resolveStart!: () => void;
    const adapter = {
      start: vi.fn(() => new Promise<void>((resolve) => { resolveStart = resolve; })),
      stop: vi.fn(),
    };
    const annotator = createVideoAnnotator({
      mediaId: 'vid-stale',
      durationMs: 10000,
      voiceAdapter: adapter,
    });

    const startPromise = annotator.startVoiceDictation();
    await annotator.stopVoiceDictation();
    expect(adapter.stop).toHaveBeenCalledTimes(1);

    resolveStart();
    await startPromise;
    expect(adapter.stop).toHaveBeenCalledTimes(2);
    annotator.destroy();
  });

  it('does not stop a newer dictation session on the same adapter when an older start resolves late (mo-lwaicn N1)', async () => {
    let resolveFirst!: () => void;
    let callCount = 0;
    const adapter = {
      start: vi.fn(() => {
        callCount += 1;
        if (callCount === 1) {
          return new Promise<void>((resolve) => { resolveFirst = resolve; });
        }
        return Promise.resolve();
      }),
      stop: vi.fn(),
    };
    const annotator = createVideoAnnotator({
      mediaId: 'vid-stale-same-adapter',
      durationMs: 10000,
      voiceAdapter: adapter,
    });

    const firstStart = annotator.startVoiceDictation();
    await annotator.stopVoiceDictation();
    expect(adapter.stop).toHaveBeenCalledTimes(1);

    await annotator.startVoiceDictation();
    resolveFirst();
    await firstStart;
    // The stale first start must not call adapter.stop() and kill the active second session.
    expect(adapter.stop).toHaveBeenCalledTimes(1);
    annotator.destroy();
  });

  it('re-clamps voice segments to durationMs at commit time (mo-lwaicn)', () => {
    const annotator = createVideoAnnotator({
      mediaId: 'vid-clamp',
      // Duration initially unknown.
    });
    annotator.emitVoiceChunk({
      transcript: 'Late duration',
      videoTimeMs: 8000,
      durationMs: 3000,
    });
    annotator.update({ durationMs: 5000 });
    const committed = annotator.commit('direct');
    expect(committed?.voiceSegments).toEqual([
      { startMs: 5000, endMs: 5000, transcript: 'Late duration' },
    ]);
    annotator.destroy();
  });

  it('keeps isPlaying false when video.play() rejects and pauses/loads when clearing uri (mo-lwaicn)', async () => {
    const playStates: boolean[] = [];
    const playSpy = vi
      .spyOn(HTMLMediaElement.prototype, 'play')
      .mockRejectedValue(new Error('Autoplay blocked'));
    const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    const loadSpy = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});

    const annotator = createVideoAnnotator({
      mediaId: 'vid-play-reject',
      uri: 'https://cdn.example.com/demo.mp4',
      imagePolicy: { allowedImageOrigins: ['https://cdn.example.com'] },
      onPlayStateChange: (p) => playStates.push(p),
    });

    annotator.play();
    await Promise.resolve();
    await Promise.resolve();
    expect(annotator.element.getAttribute('data-as-playing')).toBe('false');
    expect(playStates[playStates.length - 1]).toBe(false);

    pauseSpy.mockClear();
    loadSpy.mockClear();
    annotator.update({ uri: '' });
    expect(annotator.video.hasAttribute('src')).toBe(false);
    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(loadSpy).toHaveBeenCalledTimes(1);

    playSpy.mockRestore();
    pauseSpy.mockRestore();
    loadSpy.mockRestore();
    annotator.destroy();
  });

  it('clears typed note input on mediaId change and redacts invalid URIs to placeholder (mo-lwaicn)', () => {
    const onDiagnostic = vi.fn();
    const annotator = createVideoAnnotator({
      mediaId: 'vid-1',
      uri: 'http://user:supersecret@:bad-port/video.mp4',
      onDiagnostic,
    });

    const diag = onDiagnostic.mock.calls.find((c) => c[0].code === 'unsafe_media_url');
    expect(diag).toBeDefined();
    expect(diag![0].message).toContain('[invalid-uri]');
    expect(diag![0].message).not.toContain('supersecret');

    const input = annotator.element.querySelector('.as-video-note-input') as HTMLInputElement;
    input.value = 'Draft note';
    annotator.update({ mediaId: 'vid-2' });
    expect(input.value).toBe('');

    annotator.destroy();
  });
});
