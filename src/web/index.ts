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

export {
  resolveSafeLinkUrl,
  resolveSafeMediaUrl,
  revealBidiControls,
} from './security.js';

export { normalizeTone, resolveStatusMeta } from './statuses.js';
export type { ResolvedStatusMeta, StatusShape } from './statuses.js';

export { ICON_PATHS, createSvgIcon, lookupIconPath } from './icons.js';
export { renderSafeMarkdown } from './markdown.js';
export { captureTextExcerptAnchor, createReplyTray } from './reply-tray.js';
export type {
  CaptureSelectionOptions,
  ReplyTrayController,
  ReplyTrayEnterAction,
  ReplyTrayOptions,
  ReplyTrayOptionsUpdate,
  ReplyTrayState,
} from './reply-tray.js';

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
