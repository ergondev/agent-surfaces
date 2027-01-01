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
  SIDEBAR_COUNTS_ATTR,
  SIDEBAR_INDICATOR_ATTR,
  SIDEBAR_INDICATOR_POSITIONS,
  applySidebarCountsVisibility,
  applySidebarIndicatorPosition,
  normalizeSidebarIndicatorPosition,
} from './web/sidebar-indicator.js';
export type { SidebarIndicatorPosition } from './web/sidebar-indicator.js';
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
  renderBatchTriage,
  renderCitationStrip,
  renderDelegationRun,
  renderDiffReviewBlock,
  renderReleasePipeline,
  renderRunPlan,
  renderStructuredError,
  renderThinkingStatus,
  renderToolCallTrace,
  renderUsageMeter,
} from './web/rich-transcript.js';
export type {
  BatchFindingRow,
  BatchSortKey,
  BatchTriageOptions,
  BatchTriageSummary,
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
  PipelineGate,
  PipelineGateState,
  ReleasePipeline,
  ReleasePipelineOptions,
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
  TriageTile,
  UsageMeter,
  UsageSegment,
} from './web/rich-transcript.js';

export {
  DEFAULT_ALIGN_BYTES,
  DEFAULT_MIN_PARTITION_BYTES,
  GIB,
  MIB,
  applyMove,
  applyReorder,
  applyResize,
  buildDiskPlanExport,
  clampResizeSize,
  cloneSnapshot,
  computeDiskSegments,
  computeDiskTotals,
  computeResizeBounds,
  findPartitionLocation,
  formatByteDelta,
  formatBytes,
  renderDiskPartitionPlanner,
} from './web/disk-planner.js';
export type {
  DiskDevice,
  DiskFilesystemType,
  DiskLayoutSnapshot,
  DiskPartition,
  DiskPlanDiffEntry,
  DiskPlanEndpoint,
  DiskPlanExport,
  DiskPlanOperation,
  DiskPlanOperationType,
  DiskPlanValidation,
  DiskPlanValidationCode,
  DiskPlannerHandle,
  DiskPlannerOptions,
  DiskPlannerSurface,
  DiskPlannerState,
  DiskSegment,
  DiskTotals,
  MoveRequest,
  OperationResult,
  PartitionLocation,
  PartitionSegment,
  ReorderRequest,
  ResizeBounds,
  ResizeRequest,
  StorageNode,
  UnallocatedGap,
} from './web/disk-planner.js';
