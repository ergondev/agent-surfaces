import {
  CHOICE_SURFACE_SCHEMA_ID,
  getChoiceSurfaceCss,
  isChoiceSurfaceSpecV1,
  renderChoiceSurfaceHtml,
  type ChoiceStateV1,
  type ChoiceSurfaceSpecV1,
} from '../../choice/index.js';
import {
  getBaseTokensCss,
  SURFACE_THEME_MODES,
  type SurfaceImagePolicyOptions,
  type SurfaceThemeMode,
} from '../../core/index.js';
import {
  getTriageListCss,
  renderTriageListHtml,
  TRIAGE_LIST_SCHEMA_ID,
  type TriageDiagnosticV1,
  type TriageItemV1,
  type TriageListDocumentV1,
  type TriageListStateV1,
} from '../../triage/index.js';
import {
  STATUS_VIEW_SCHEMA_ID,
  isStatusViewSpecV1,
  type StatusViewSpecV1,
} from '../../contracts/status-view.v1.js';
import {
  getStatusViewCss,
  renderStatusViewHtml,
} from '../../web/status-view.js';
import {
  OPENUI_ADAPTER_VERSION,
  OPENUI_PROTOCOL_ID,
} from './catalog.js';

export interface OpenUiSurfaceHeaderV1 {
  readonly title?: string;
  readonly subtitle?: string;
  readonly scope?: string;
  readonly project?: string;
}

export interface OpenUiTriageSurfaceEnvelope {
  readonly protocol?: typeof OPENUI_PROTOCOL_ID;
  readonly schema: typeof TRIAGE_LIST_SCHEMA_ID;
  readonly surfaceId?: string;
  readonly header?: OpenUiSurfaceHeaderV1;
  readonly title?: string;
  readonly subtitle?: string;
  readonly scope?: string;
  readonly project?: string;
  readonly payload: TriageListDocumentV1;
  readonly state?: Partial<TriageListStateV1>;
}

export interface OpenUiChoiceSurfaceEnvelope {
  readonly protocol?: typeof OPENUI_PROTOCOL_ID;
  readonly schema: typeof CHOICE_SURFACE_SCHEMA_ID;
  readonly surfaceId?: string;
  readonly header?: OpenUiSurfaceHeaderV1;
  readonly title?: string;
  readonly subtitle?: string;
  readonly scope?: string;
  readonly project?: string;
  readonly payload: ChoiceSurfaceSpecV1;
  readonly state?: Partial<ChoiceStateV1>;
}

export interface OpenUiStatusViewSurfaceEnvelope {
  readonly protocol?: typeof OPENUI_PROTOCOL_ID;
  readonly schema: typeof STATUS_VIEW_SCHEMA_ID;
  readonly surfaceId?: string;
  readonly header?: OpenUiSurfaceHeaderV1;
  readonly title?: string;
  readonly subtitle?: string;
  readonly scope?: string;
  readonly project?: string;
  readonly payload: StatusViewSpecV1;
}

export type OpenUiSurfaceEnvelope =
  | OpenUiTriageSurfaceEnvelope
  | OpenUiChoiceSurfaceEnvelope
  | OpenUiStatusViewSurfaceEnvelope
  | (TriageListDocumentV1 & { readonly schema: typeof TRIAGE_LIST_SCHEMA_ID })
  | ChoiceSurfaceSpecV1
  | StatusViewSpecV1;

export interface OpenUiRenderOptions extends SurfaceImagePolicyOptions {
  readonly theme?: SurfaceThemeMode;
  readonly tokenOverrides?: Readonly<Record<string, string>>;
  readonly state?: Partial<TriageListStateV1> | Partial<ChoiceStateV1>;
  readonly surfaceId?: string;
  readonly header?: OpenUiSurfaceHeaderV1;
  readonly title?: string;
  readonly subtitle?: string;
  readonly scope?: string;
  readonly project?: string;
  readonly defaultGroup?: string;
  readonly emptyText?: string;
  readonly onDiagnostic?: (diagnostic: TriageDiagnosticV1) => void;
}

const VALID_THEME_MODES = new Set<string>(SURFACE_THEME_MODES);
const CSS_TOKEN_NAME_PATTERN = /^--as-[a-z0-9-]+$/;
const UNSAFE_CSS_VALUE_PATTERNS: readonly RegExp[] = [
  /[\u0000-\u001f\u007f]/,
  /[;{}<>\\"']/,
  /\/\*|\*\//,
  /url\s*\(/i,
  /(?:-webkit-)?image-set\s*\(/i,
  /(?:^|[^a-z0-9_-])src\s*\(/i,
  /(?:^|[^a-z0-9_-])image\s*\(/i,
  /@import\b/i,
  /@charset\b/i,
  /@namespace\b/i,
  /expression\s*\(/i,
  /javascript\s*:/i,
];

function hasBalancedParens(value: string): boolean {
  let depth = 0;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      depth -= 1;
      if (depth < 0) {
        return false;
      }
    }
  }
  return depth === 0;
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidTriageItem(value: unknown): value is TriageItemV1 {
  if (!isPlainRecord(value)) {
    return false;
  }
  return (
    typeof value['id'] === 'string' &&
    value['id'].trim().length > 0 &&
    typeof value['title'] === 'string' &&
    value['title'].trim().length > 0 &&
    typeof value['status'] === 'string' &&
    value['status'].trim().length > 0
  );
}

function isValidTriageDocument(value: unknown): value is TriageListDocumentV1 {
  if (!isPlainRecord(value)) {
    return false;
  }
  if (!Array.isArray(value['items'])) {
    return false;
  }
  return value['items'].every(isValidTriageItem);
}

export function validateOpenUiCssTokenOverrides(
  overrides: Readonly<Record<string, string>>,
): ReadonlyArray<readonly [string, string]> {
  if (!isPlainRecord(overrides)) {
    throw new Error('OpenUI tokenOverrides must be a plain object.');
  }

  const sanitized: Array<readonly [string, string]> = [];

  for (const [tokenName, rawValue] of Object.entries(overrides)) {
    if (!CSS_TOKEN_NAME_PATTERN.test(tokenName)) {
      throw new Error(
        `Invalid OpenUI CSS token name "${tokenName}": must match /^--as-[a-z0-9-]+$/.`,
      );
    }

    if (typeof rawValue !== 'string') {
      throw new Error(
        `Invalid OpenUI CSS token value for "${tokenName}": expected string.`,
      );
    }

    const trimmed = rawValue.trim();
    if (trimmed.length === 0) {
      throw new Error(
        `Invalid OpenUI CSS token value for "${tokenName}": value must not be empty.`,
      );
    }

    for (const pattern of UNSAFE_CSS_VALUE_PATTERNS) {
      if (pattern.test(trimmed)) {
        throw new Error(
          `Rejected unsafe OpenUI CSS token value for "${tokenName}".`,
        );
      }
    }

    if (!hasBalancedParens(trimmed)) {
      throw new Error(
        `Rejected unsafe OpenUI CSS token value for "${tokenName}": unbalanced parentheses.`,
      );
    }

    sanitized.push([tokenName, trimmed] as const);
  }

  return sanitized;
}

function formatTokenOverrideCss(
  overrides: Readonly<Record<string, string>> | undefined,
): string {
  if (!overrides) {
    return '';
  }

  const entries = validateOpenUiCssTokenOverrides(overrides);
  if (entries.length === 0) {
    return '';
  }

  const declarations = entries
    .map(([name, value]) => `  ${name}: ${value};`)
    .join('\n');

  return `\n.as-openui-surface[data-openui-protocol="${OPENUI_PROTOCOL_ID}"][data-as-theme] {\n${declarations}\n}\n`;
}

function resolveTheme(theme: SurfaceThemeMode | undefined): SurfaceThemeMode {
  if (theme === undefined) {
    return 'auto';
  }
  if (typeof theme !== 'string' || !VALID_THEME_MODES.has(theme)) {
    throw new Error(
      `Invalid OpenUI theme "${String(theme)}": expected "dark", "light", or "auto".`,
    );
  }
  return theme;
}

function normalizeHeaderValue(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function resolveHeaderField(
  field: keyof OpenUiSurfaceHeaderV1,
  envelope: Record<string, unknown>,
  options: OpenUiRenderOptions | undefined,
): string | undefined {
  const optionsHeader =
    options?.header !== undefined && isPlainRecord(options.header)
      ? options.header
      : undefined;
  const envelopeHeader = isPlainRecord(envelope['header'])
    ? envelope['header']
    : undefined;

  if (typeof optionsHeader?.[field] === 'string') {
    return normalizeHeaderValue(optionsHeader[field]);
  }
  if (typeof options?.[field] === 'string') {
    return normalizeHeaderValue(options[field]);
  }

  const hasPayload = 'payload' in envelope && envelope['payload'] !== undefined;
  const isBareStatusView = !hasPayload && envelope['schema'] === STATUS_VIEW_SCHEMA_ID;

  return (
    normalizeHeaderValue(envelopeHeader?.[field]) ??
    (hasPayload || (field !== 'title' && !(isBareStatusView && field === 'subtitle'))
      ? normalizeHeaderValue(envelope[field])
      : undefined)
  );
}

function resolveOpenUiHeader(
  envelope: Record<string, unknown>,
  options: OpenUiRenderOptions | undefined,
): OpenUiSurfaceHeaderV1 | undefined {
  const title = resolveHeaderField('title', envelope, options);
  const subtitle = resolveHeaderField('subtitle', envelope, options);
  const scope = resolveHeaderField('scope', envelope, options);
  const project = resolveHeaderField('project', envelope, options);

  if (
    title === undefined &&
    subtitle === undefined &&
    scope === undefined &&
    project === undefined
  ) {
    return undefined;
  }

  return {
    ...(title !== undefined ? { title } : {}),
    ...(subtitle !== undefined ? { subtitle } : {}),
    ...(scope !== undefined ? { scope } : {}),
    ...(project !== undefined ? { project } : {}),
  };
}

function renderOpenUiHeaderHtml(header: OpenUiSurfaceHeaderV1 | undefined): string {
  if (!header) {
    return '';
  }

  const parts: string[] = [];

  if (header.scope !== undefined || header.project !== undefined) {
    const chips: string[] = [];
    if (header.scope !== undefined) {
      chips.push(
        `<span class="as-chip as-openui-header-scope" data-openui-header-field="scope">${escapeHtmlAttr(header.scope)}</span>`,
      );
    }
    if (header.project !== undefined) {
      chips.push(
        `<span class="as-chip as-openui-header-project" data-openui-header-field="project">${escapeHtmlAttr(header.project)}</span>`,
      );
    }
    parts.push(`<div class="as-openui-header-meta">${chips.join('')}</div>`);
  }

  if (header.title !== undefined) {
    parts.push(
      `<div class="as-openui-header-title" data-openui-header-field="title">${escapeHtmlAttr(header.title)}</div>`,
    );
  }

  if (header.subtitle !== undefined) {
    parts.push(
      `<div class="as-openui-header-subtitle" data-openui-header-field="subtitle">${escapeHtmlAttr(header.subtitle)}</div>`,
    );
  }

  if (parts.length === 0) {
    return '';
  }

  return `<header class="as-openui-header">${parts.join('')}</header>`;
}

export function getOpenUiWrapperCss(): string {
  return `.as-openui-surface {
  box-sizing: border-box;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  overflow-x: clip;
  overflow-wrap: anywhere;
  font-family: var(--as-font-sans);
}

.as-openui-surface *,
.as-openui-surface *::before,
.as-openui-surface *::after {
  box-sizing: border-box;
  min-width: 0;
}

.as-openui-header {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  padding: 0.625rem 0.75rem;
  margin-bottom: 0.5rem;
  border: 1px solid var(--as-border-hairline);
  border-radius: var(--as-radius-md, 0.5rem);
  background: var(--as-bg-surface, transparent);
  color: var(--as-text-primary, inherit);
  font-family: var(--as-font-sans);
  overflow-wrap: anywhere;
}

.as-openui-header-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.375rem;
  min-width: 0;
}

.as-openui-header-scope,
.as-openui-header-project {
  max-width: 100%;
  min-width: 0;
  border-radius: var(--as-radius-sm, 6px);
  overflow-wrap: anywhere;
  word-break: break-word;
  white-space: normal;
}

.as-openui-header-title {
  margin: 0;
  font-size: var(--as-font-size-md, 0.9375rem);
  font-weight: 600;
  line-height: 1.3;
  color: var(--as-text-primary, inherit);
  overflow-wrap: anywhere;
}

.as-openui-header-subtitle {
  margin: 0;
  font-size: var(--as-font-size-sm, 0.8125rem);
  line-height: 1.35;
  color: var(--as-text-secondary, inherit);
  overflow-wrap: anywhere;
}`;
}

export function renderOpenUiSurfaceDocument(
  envelope: OpenUiSurfaceEnvelope,
  options?: OpenUiRenderOptions,
): string {
  if (!isPlainRecord(envelope)) {
    throw new Error('OpenUI surface envelope must be an object.');
  }

  if (
    envelope['protocol'] !== undefined &&
    envelope['protocol'] !== OPENUI_PROTOCOL_ID
  ) {
    throw new Error(
      `Unsupported OpenUI protocol "${String(envelope['protocol'])}": expected "${OPENUI_PROTOCOL_ID}".`,
    );
  }

  const theme = resolveTheme(options?.theme);
  const overrideCss = formatTokenOverrideCss(options?.tokenOverrides);
  const resolvedHeader = resolveOpenUiHeader(envelope, options);
  const headerHtml = renderOpenUiHeaderHtml(resolvedHeader);
  const wrapperCss = getOpenUiWrapperCss();
  const schema = envelope['schema'];

  if (schema === TRIAGE_LIST_SCHEMA_ID) {
    const payload =
      'payload' in envelope && envelope.payload !== undefined
        ? envelope.payload
        : envelope;

    if (!isValidTriageDocument(payload)) {
      throw new Error(
        `Invalid payload for OpenUI schema "${TRIAGE_LIST_SCHEMA_ID}".`,
      );
    }

    const envelopeSurfaceId =
      'surfaceId' in envelope && typeof envelope.surfaceId === 'string'
        ? envelope.surfaceId
        : undefined;
    const surfaceId = options?.surfaceId ?? envelopeSurfaceId ?? payload.surfaceId;

    const envelopeState =
      'state' in envelope && isPlainRecord(envelope.state)
        ? (envelope.state as Partial<TriageListStateV1>)
        : undefined;
    const mergedState =
      (options?.state as Partial<TriageListStateV1> | undefined) ??
      envelopeState ??
      payload.state;

    const bodyHtml = renderTriageListHtml({
      items: payload.items,
      includeStyles: false,
      ...(surfaceId !== undefined ? { surfaceId } : {}),
      ...(payload.title !== undefined ? { title: payload.title } : {}),
      ...(payload.summary !== undefined ? { summary: payload.summary } : {}),
      ...(mergedState !== undefined ? { state: mergedState } : {}),
      ...(options?.defaultGroup !== undefined
        ? { defaultGroup: options.defaultGroup }
        : {}),
      ...(options?.emptyText !== undefined ? { emptyText: options.emptyText } : {}),
      ...(options?.allowedImageOrigins !== undefined
        ? { allowedImageOrigins: options.allowedImageOrigins }
        : {}),
      ...(options?.resolveImageUrl !== undefined
        ? { resolveImageUrl: options.resolveImageUrl }
        : {}),
      ...(options?.onDiagnostic !== undefined
        ? { onDiagnostic: options.onDiagnostic }
        : {}),
    });

    const styleCss = `${getBaseTokensCss()}\n${wrapperCss}\n${getTriageListCss()}${overrideCss}`;
    const surfaceAttr = surfaceId
      ? ` data-as-surface-id="${escapeHtmlAttr(surfaceId)}"`
      : '';

    return `<div class="as-openui-surface" data-openui-protocol="${OPENUI_PROTOCOL_ID}" data-openui-version="${OPENUI_ADAPTER_VERSION}" data-openui-schema="${escapeHtmlAttr(TRIAGE_LIST_SCHEMA_ID)}" data-as-theme="${escapeHtmlAttr(theme)}"${surfaceAttr}><style>${styleCss}</style>${headerHtml}${bodyHtml}</div>`;
  }

  if (schema === CHOICE_SURFACE_SCHEMA_ID) {
    const rawPayload =
      'payload' in envelope && envelope.payload !== undefined
        ? envelope.payload
        : envelope;

    if (!isChoiceSurfaceSpecV1(rawPayload)) {
      throw new Error(
        `Invalid payload for OpenUI schema "${CHOICE_SURFACE_SCHEMA_ID}".`,
      );
    }

    const envelopeSurfaceId =
      'surfaceId' in envelope && typeof envelope.surfaceId === 'string'
        ? envelope.surfaceId
        : undefined;
    const surfaceId = options?.surfaceId ?? envelopeSurfaceId ?? rawPayload.surface_id;

    const envelopeState =
      'state' in envelope && isPlainRecord(envelope.state)
        ? (envelope.state as Partial<ChoiceStateV1>)
        : undefined;
    const mergedState =
      (options?.state as Partial<ChoiceStateV1> | undefined) ?? envelopeState;

    const imagePolicy: SurfaceImagePolicyOptions | undefined =
      options?.allowedImageOrigins !== undefined ||
      options?.resolveImageUrl !== undefined
        ? {
            ...(options.allowedImageOrigins !== undefined
              ? { allowedImageOrigins: options.allowedImageOrigins }
              : {}),
            ...(options.resolveImageUrl !== undefined
              ? { resolveImageUrl: options.resolveImageUrl }
              : {}),
          }
        : undefined;
    const bodyHtml = renderChoiceSurfaceHtml(rawPayload, mergedState, imagePolicy);
    const styleCss = `${getBaseTokensCss()}\n${wrapperCss}\n${getChoiceSurfaceCss()}${overrideCss}`;
    const surfaceAttr = surfaceId
      ? ` data-as-surface-id="${escapeHtmlAttr(surfaceId)}"`
      : '';

    return `<div class="as-openui-surface" data-openui-protocol="${OPENUI_PROTOCOL_ID}" data-openui-version="${OPENUI_ADAPTER_VERSION}" data-openui-schema="${escapeHtmlAttr(CHOICE_SURFACE_SCHEMA_ID)}" data-as-theme="${escapeHtmlAttr(theme)}"${surfaceAttr}><style>${styleCss}</style>${headerHtml}${bodyHtml}</div>`;
  }

  if (schema === STATUS_VIEW_SCHEMA_ID) {
    const rawPayload =
      'payload' in envelope && envelope.payload !== undefined
        ? envelope.payload
        : envelope;

    if (!isStatusViewSpecV1(rawPayload)) {
      throw new Error(
        `Invalid payload for OpenUI schema "${STATUS_VIEW_SCHEMA_ID}".`,
      );
    }

    const envelopeSurfaceId =
      'surfaceId' in envelope && typeof envelope.surfaceId === 'string'
        ? envelope.surfaceId
        : undefined;
    const surfaceId = options?.surfaceId ?? envelopeSurfaceId ?? rawPayload.surface_id;
    const imagePolicy: SurfaceImagePolicyOptions | undefined =
      options?.allowedImageOrigins !== undefined ||
      options?.resolveImageUrl !== undefined
        ? {
            ...(options.allowedImageOrigins !== undefined
              ? { allowedImageOrigins: options.allowedImageOrigins }
              : {}),
            ...(options.resolveImageUrl !== undefined
              ? { resolveImageUrl: options.resolveImageUrl }
              : {}),
          }
        : undefined;

    const bodyHtml = renderStatusViewHtml(rawPayload, {
      ...imagePolicy,
      omitHeader:
        headerHtml.length > 0 &&
        resolvedHeader?.title !== undefined,
    });
    const styleCss = `${getBaseTokensCss()}\n${wrapperCss}\n${getStatusViewCss()}${overrideCss}`;
    const surfaceAttr = surfaceId
      ? ` data-as-surface-id="${escapeHtmlAttr(surfaceId)}"`
      : '';

    return `<div class="as-openui-surface" data-openui-protocol="${OPENUI_PROTOCOL_ID}" data-openui-version="${OPENUI_ADAPTER_VERSION}" data-openui-schema="${escapeHtmlAttr(STATUS_VIEW_SCHEMA_ID)}" data-as-theme="${escapeHtmlAttr(theme)}"${surfaceAttr}><style>${styleCss}</style>${headerHtml}${bodyHtml}</div>`;
  }

  throw new Error(`Unsupported OpenUI surface schema "${String(schema)}".`);
}
