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

    // Final chunk anchored to current playback time.
    annotator.video.currentTime = 3.2;
    annotator.video.dispatchEvent(new Event('timeupdate'));
    capturedContext!.emitChunk({
      transcript: 'Watch the header jump here.',
      durationMs: 1100,
      audioRef: 'voice-chunk-1',
    });

    // Final chunk using offsetMs relative to dictationStartMs (2000ms).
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
});
