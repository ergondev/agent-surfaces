export {
  PRIMITIVE_NAMES_V1,
  PRIMITIVE_REGISTRY_V1,
  createSurfaceRenderer,
  mountSurface,
} from './renderer.js';

export type {
  SurfacePressDispatch,
  SurfaceRenderUpdateOptions,
  SurfaceWebRenderer,
  WebRendererDiagnostic,
  WebRendererOptions,
} from './renderer.js';

export type { SurfaceScheme } from '../tokens/index.js';

export {
  resolveSafeLinkUrl,
  resolveSafeMediaUrl,
  revealBidiControls,
} from './security.js';

export { normalizeTone, resolveStatusMeta, shapeOfState } from './statuses.js';
export { createStatusMarkSvg } from './status-mark.js';
export type { ResolvedStatusMeta, StatusShape } from './statuses.js';
export {
  SIDEBAR_COUNTS_ATTR,
  SIDEBAR_INDICATOR_ATTR,
  SIDEBAR_INDICATOR_POSITIONS,
  SIDEBAR_INDICATOR_STACKS,
  SIDEBAR_INDICATOR_STACK_ATTR,
  SIDEBAR_INDICATOR_STYLES,
  SIDEBAR_INDICATOR_STYLE_ATTR,
  applySidebarCountsVisibility,
  applySidebarIndicatorPosition,
  applySidebarIndicatorStack,
  applySidebarIndicatorStyle,
  normalizeSidebarIndicatorPosition,
  normalizeSidebarIndicatorStack,
  normalizeSidebarIndicatorStyle,
} from './sidebar-indicator.js';
export type {
  SidebarIndicatorPosition,
  SidebarIndicatorStack,
  SidebarIndicatorStyle,
} from './sidebar-indicator.js';

export { ICON_PATHS, createSvgIcon, lookupIconPath } from './icons.js';
export { renderSafeMarkdown } from './markdown.js';
export { createVideoAnnotator } from './video-annotator.js';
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
} from './video-annotator.js';
export { captureTextExcerptAnchor, createReplyTray } from './reply-tray.js';
export type {
  CaptureSelectionOptions,
  ReplyTrayController,
  ReplyTrayEnterAction,
  ReplyTrayOptions,
  ReplyTrayOptionsUpdate,
  ReplyTrayState,
} from './reply-tray.js';

export {
  clientToNormalizedPoint,
  computeRenderedImageBox,
  createImageAnnotator,
  rectFromPoints,
  thinPoints,
} from './image-annotator.js';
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
} from './image-annotator.js';

export { createDocumentPreview } from './document-preview.js';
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
} from './document-preview.js';

export {
  createStatusViewRenderer,
  getStatusViewCss,
  renderStatusViewHtml,
} from './status-view.js';
export type {
  StatusViewActionEvent,
  StatusViewController,
  StatusViewRendererOptions,
} from './status-view.js';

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
} from './rich-transcript.js';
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
} from './rich-transcript.js';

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
} from './disk-planner.js';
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
} from './disk-planner.js';
