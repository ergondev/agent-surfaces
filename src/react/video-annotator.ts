import { createElement, useEffect, useLayoutEffect, useRef, type ReactElement } from 'react';
import {
  createVideoAnnotator,
  type VideoAnnotatorController,
  type VideoAnnotatorOptions,
} from '../web/video-annotator.js';

export interface VideoAnnotatorProps extends Omit<VideoAnnotatorOptions, 'document'> {
  readonly className?: string;
}

type VideoAnnotatorCallbacks = Pick<
  VideoAnnotatorOptions,
  | 'onCommit'
  | 'onDirectReply'
  | 'onAddToBatch'
  | 'onSelectAnnotation'
  | 'onSeek'
  | 'onPlayStateChange'
  | 'onDraftChange'
  | 'onDiagnostic'
>;

interface MountedVideoAnnotator {
  readonly mediaId: string;
  readonly controller: VideoAnnotatorController;
}

/** A server has no layout, and React warns when a layout effect runs there. */
const useCommitEffect = typeof document === 'undefined' ? useEffect : useLayoutEffect;

function createCallbackProxies(callbacks: { readonly current: VideoAnnotatorCallbacks }) {
  return {
    onCommit: (event) => callbacks.current.onCommit?.(event),
    onDirectReply: (anchor, noteText) => callbacks.current.onDirectReply?.(anchor, noteText),
    onAddToBatch: (anchor, noteText) => callbacks.current.onAddToBatch?.(anchor, noteText),
    onSelectAnnotation: (anchor, index) => callbacks.current.onSelectAnnotation?.(anchor, index),
    onSeek: (timeMs) => callbacks.current.onSeek?.(timeMs),
    onPlayStateChange: (playing) => callbacks.current.onPlayStateChange?.(playing),
    onDraftChange: (draft) => callbacks.current.onDraftChange?.(draft),
    onDiagnostic: (diagnostic) => callbacks.current.onDiagnostic?.(diagnostic),
  } satisfies VideoAnnotatorCallbacks;
}

/**
 * Thin React adapter over the zero-dependency `@ergondev/agent-surfaces/web` video annotator.
 * Mounts once per `mediaId` and patches options in place across re-renders so active playback,
 * spatial highlights, and synced voice dictation survive React commits.
 */
export function VideoAnnotator(props: VideoAnnotatorProps): ReactElement {
  const {
    className,
    mediaId,
    uri,
    durationMs,
    frameStepMs,
    imagePolicy,
    annotations,
    voiceAdapter,
    onCommit,
    onDirectReply,
    onAddToBatch,
    onSelectAnnotation,
    onSeek,
    onPlayStateChange,
    onDraftChange,
    onDiagnostic,
  } = props;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef<MountedVideoAnnotator | null>(null);
  const callbacksRef = useRef<VideoAnnotatorCallbacks>({});
  const proxiesRef = useRef<ReturnType<typeof createCallbackProxies> | null>(null);

  useCommitEffect(() => {
    callbacksRef.current = {
      onCommit,
      onDirectReply,
      onAddToBatch,
      onSelectAnnotation,
      onSeek,
      onPlayStateChange,
      onDraftChange,
      onDiagnostic,
    };
  });

  const hasOnCommit = onCommit !== undefined;
  const hasOnDirectReply = onDirectReply !== undefined;
  const hasOnAddToBatch = onAddToBatch !== undefined;
  const hasOnSelectAnnotation = onSelectAnnotation !== undefined;
  const hasOnSeek = onSeek !== undefined;
  const hasOnPlayStateChange = onPlayStateChange !== undefined;
  const hasOnDraftChange = onDraftChange !== undefined;
  const hasOnDiagnostic = onDiagnostic !== undefined;

  useCommitEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }
    proxiesRef.current ??= createCallbackProxies(callbacksRef);
    const proxies = proxiesRef.current;

    const nextOptions: VideoAnnotatorOptions = {
      mediaId,
      uri,
      durationMs,
      frameStepMs,
      imagePolicy,
      annotations,
      voiceAdapter,
      document: container.ownerDocument,
      onCommit: hasOnCommit ? proxies.onCommit : undefined,
      onDirectReply: hasOnDirectReply ? proxies.onDirectReply : undefined,
      onAddToBatch: hasOnAddToBatch ? proxies.onAddToBatch : undefined,
      onSelectAnnotation: hasOnSelectAnnotation ? proxies.onSelectAnnotation : undefined,
      onSeek: hasOnSeek ? proxies.onSeek : undefined,
      onPlayStateChange: hasOnPlayStateChange ? proxies.onPlayStateChange : undefined,
      onDraftChange: hasOnDraftChange ? proxies.onDraftChange : undefined,
      onDiagnostic: hasOnDiagnostic ? proxies.onDiagnostic : undefined,
    };

    if (mountedRef.current?.mediaId !== mediaId) {
      mountedRef.current?.controller.destroy();
      const controller = createVideoAnnotator(nextOptions);
      container.appendChild(controller.element);
      mountedRef.current = { mediaId, controller };
      return;
    }

    mountedRef.current.controller.update({
      mediaId,
      uri,
      durationMs,
      frameStepMs,
      imagePolicy,
      annotations,
      voiceAdapter,
      onCommit: hasOnCommit ? proxies.onCommit : undefined,
      onDirectReply: hasOnDirectReply ? proxies.onDirectReply : undefined,
      onAddToBatch: hasOnAddToBatch ? proxies.onAddToBatch : undefined,
      onSelectAnnotation: hasOnSelectAnnotation ? proxies.onSelectAnnotation : undefined,
      onSeek: hasOnSeek ? proxies.onSeek : undefined,
      onPlayStateChange: hasOnPlayStateChange ? proxies.onPlayStateChange : undefined,
      onDraftChange: hasOnDraftChange ? proxies.onDraftChange : undefined,
      onDiagnostic: hasOnDiagnostic ? proxies.onDiagnostic : undefined,
    });
  }, [
    mediaId,
    uri,
    durationMs,
    frameStepMs,
    imagePolicy,
    annotations,
    voiceAdapter,
    hasOnCommit,
    hasOnDirectReply,
    hasOnAddToBatch,
    hasOnSelectAnnotation,
    hasOnSeek,
    hasOnPlayStateChange,
    hasOnDraftChange,
    hasOnDiagnostic,
  ]);

  useEffect(
    () => () => {
      mountedRef.current?.controller.destroy();
      mountedRef.current = null;
    },
    [],
  );

  return createElement('div', {
    ref: containerRef,
    className,
    'data-as-react-video-annotator': 'true',
  });
}

export type {
  VideoAnnotationCommitEvent,
  VideoAnnotationDispatchMode,
  VideoAnnotationDraft,
  VideoAnnotationTool,
  VideoAnnotatorController,
  VideoAnnotatorDiagnostic,
  VideoAnnotatorOptions,
  VideoAnnotatorUpdateOptions,
  VideoMediaPolicyOptions,
  VideoVoiceDictationAdapter,
  VideoVoiceDictationChunk,
  VideoVoiceDictationContext,
} from '../web/video-annotator.js';
