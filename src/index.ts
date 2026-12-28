export * from './core/index.js';
export * from './contracts/index.js';
export * from './runtime/index.js';
export * from './triage/index.js';
export * from './choice/index.js';
export * from './adapters/openui/index.js';
export * from './adapters/a2ui/index.js';
export * from './adapters/ag-ui/index.js';
export { createVideoAnnotator } from './web/video-annotator.js';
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
} from './web/video-annotator.js';
export { captureTextExcerptAnchor, createReplyTray } from './web/reply-tray.js';
export type {
  CaptureSelectionOptions,
  ReplyTrayController,
  ReplyTrayEnterAction,
  ReplyTrayOptions,
  ReplyTrayOptionsUpdate,
  ReplyTrayState,
} from './web/reply-tray.js';
export {
  clientToNormalizedPoint,
  computeRenderedImageBox,
  createImageAnnotator,
  rectFromPoints,
  thinPoints,
} from './web/image-annotator.js';
export type {
  ImageAnnotationEntry,
  ImageAnnotatorController,
  ImageAnnotatorCrop,
  ImageAnnotatorDiagnostic,
  ImageAnnotatorMediaPolicy,
  ImageAnnotatorOptions,
  ImageAnnotatorOptionsUpdate,
  ImageAnnotatorTransform,
  ImageRegionSubmission,
  RectLike,
} from './web/image-annotator.js';
export { createDocumentPreview } from './web/document-preview.js';
export type {
  DocumentPreviewController,
  DocumentPreviewDiagnostic,
  DocumentPreviewEmission,
  DocumentPreviewKind,
  DocumentPreviewOptions,
  DocumentPreviewPin,
  DocumentPreviewSource,
  DocxBlock,
  DocxDocumentSource,
  DocxDocumentSourceAdapter,
  DocxHeadingBlock,
  DocxParagraphBlock,
  DocxSection,
  DocxStructuredDocument,
  DocxTableBlock,
  MarkdownDocumentSource,
  PdfDocumentSource,
  PdfPageRendererAdapter,
  PdfRenderedPage,
  PdfTextRun,
} from './web/document-preview.js';

export {
  createStatusViewRenderer,
  getStatusViewCss,
  renderStatusViewHtml,
} from './web/status-view.js';
export type {
  StatusViewActionEvent,
  StatusViewController,
  StatusViewRendererOptions,
} from './web/status-view.js';

export {
  renderCitationStrip,
  renderDelegationRun,
  renderDiffReviewBlock,
  renderRunPlan,
  renderStructuredError,
  renderThinkingStatus,
  renderToolCallTrace,
  renderUsageMeter,
} from './web/rich-transcript.js';
export type {
  CitationSource,
  CitationStrip,
  DelegationAgent,
  DelegationAgentState,
  DelegationHandoff,
  DelegationRun,
  DelegationRunOptions,
  DelegationSpan,
  DiffFinding,
  DiffReview,
  ExtractionField,
  FindingSeverity,
  RichTranscriptOptions,
  RichTranscriptView,
  RunPlan,
  RunPlanOptions,
  RunPlanStep,
  RunPlanStepState,
  StructuredError,
  StructuredErrorOptions,
  ThinkingStatus,
  ToolCall,
  ToolCallState,
  ToolCallTrace,
  ToolCallTraceOptions,
  UsageMeter,
  UsageSegment,
} from './web/rich-transcript.js';
