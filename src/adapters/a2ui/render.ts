import {
  resolveSafeImageUrl,
  type SurfaceImagePolicyOptions,
} from '../../core/index.js';
import {
  CHOICE_SURFACE_SCHEMA_ID,
  isChoiceSurfaceSpecV1,
  type ChoiceSurfaceSpecV1,
} from '../../choice/index.js';
import {
  normalizeTriageItem,
  TRIAGE_LIST_SCHEMA_ID,
  type TriageItemV1,
} from '../../triage/index.js';
import {
  isUnsafeKey,
  sanitizeChoiceOption,
  sanitizeChoiceState,
  sanitizeTriageState,
  sanitizeUnknownValue,
} from './sanitize.js';
import {
  STATUS_VIEW_SCHEMA_ID,
  validateStatusViewSpecV1,
  type StatusViewSectionV1,
  type StatusViewSpecV1,
  type StatusViewTableRowV1,
  type StatusViewTreeNodeV1,
} from '../../contracts/status-view.v1.js';
import {
  A2UI_CATALOG_ID,
  A2UI_CHOICE_COMPONENT,
  A2UI_STATUS_VIEW_COMPONENT,
  A2UI_TRIAGE_COMPONENT,
  type A2UiChoiceRenderOptions,
  type A2UiComponentNode,
  type A2UiProtocolMessage,
  type A2UiStatusViewRenderOptions,
  type A2UiTriageRenderOptions,
} from './types.js';

function assertSafeSurfaceId(surfaceId: string): string {
  if (typeof surfaceId !== 'string' || surfaceId.trim().length === 0) {
    throw new Error('A2UI surfaceId must be a non-empty string');
  }
  const trimmed = surfaceId.trim();
  if (isUnsafeKey(trimmed)) {
    throw new Error(`A2UI surfaceId "${trimmed}" is not allowed`);
  }
  return trimmed;
}

function applyImagePolicyToTriageItem(
  item: TriageItemV1,
  imagePolicy?: SurfaceImagePolicyOptions,
): TriageItemV1 {
  if (!item.evidence) {
    return item;
  }
  const filteredEvidence = item.evidence.map((entry) => {
    if (entry.image_url === undefined) {
      return entry;
    }
    const safeImageUrl = resolveSafeImageUrl(entry.image_url, imagePolicy);
    if (safeImageUrl !== null) {
      return safeImageUrl === entry.image_url ? entry : { ...entry, image_url: safeImageUrl };
    }
    const { image_url: _dropped, ...rest } = entry;
    return rest;
  });
  return {
    ...item,
    evidence: filteredEvidence,
  };
}

export function toA2uiTriageMessages(
  surfaceId: string,
  items: readonly TriageItemV1[],
  options?: A2UiTriageRenderOptions,
): readonly A2UiProtocolMessage[] {
  const safeSurfaceId = assertSafeSurfaceId(surfaceId);
  const rootId = options?.rootId?.trim() || 'root';
  const catalogId = options?.catalogId?.trim() || A2UI_CATALOG_ID;
  const normalizedItems = items.map((item) =>
    applyImagePolicyToTriageItem(normalizeTriageItem(item), options),
  );
  const cleanState = sanitizeTriageState(options?.state);

  const itemComponentIds: string[] = [];
  const itemComponents: A2UiComponentNode[] = normalizedItems.map((item, index) => {
    const componentId = `triage-item-${index}-${item.id}`;
    itemComponentIds.push(componentId);

    const itemProps: Record<string, unknown> = {
      itemId: item.id,
      title: item.title,
      status: item.status,
      actions: {
        actionNow: { name: 'triage.action_now' },
        setStatus: { name: 'triage.set_status' },
        discuss: { name: 'triage.discuss' },
      },
    };
    if (item.summary !== undefined) {
      itemProps['summary'] = item.summary;
    }
    if (item.severity !== undefined) {
      itemProps['severity'] = item.severity;
    }
    if (item.category !== undefined) {
      itemProps['category'] = item.category;
    }
    if (item.group !== undefined) {
      itemProps['group'] = item.group;
    }
    if (item.external_ref !== undefined) {
      itemProps['externalRef'] = item.external_ref;
    }
    if (item.thread_link !== undefined) {
      itemProps['threadLink'] = item.thread_link;
    }
    if (item.evidence !== undefined) {
      itemProps['evidence'] = item.evidence;
    }

    return {
      id: componentId,
      component: {
        AgentSurfacesTriageItem: itemProps,
      },
    };
  });

  const rootProps: Record<string, unknown> = {
    schema: TRIAGE_LIST_SCHEMA_ID,
    surfaceId: safeSurfaceId,
    dataPath: '/triage',
    children: itemComponentIds,
  };
  if (options?.title !== undefined) {
    rootProps['title'] = options.title;
  }
  if (options?.summary !== undefined) {
    rootProps['summary'] = options.summary;
  }

  const rootComponent: A2UiComponentNode = {
    id: rootId,
    component: {
      [A2UI_TRIAGE_COMPONENT]: rootProps,
    },
  };

  const dataContents: Record<string, unknown> = {
    schema: TRIAGE_LIST_SCHEMA_ID,
    surfaceId: safeSurfaceId,
    items: normalizedItems,
    state: cleanState,
  };
  if (options?.title !== undefined) {
    dataContents['title'] = options.title;
  }
  if (options?.summary !== undefined) {
    dataContents['summary'] = options.summary;
  }
  if (options?.meta !== undefined) {
    dataContents['meta'] = sanitizeUnknownValue(options.meta);
  }

  return [
    {
      surfaceUpdate: {
        surfaceId: safeSurfaceId,
        components: [rootComponent, ...itemComponents],
      },
    },
    {
      dataModelUpdate: {
        surfaceId: safeSurfaceId,
        path: '/triage',
        contents: dataContents,
      },
    },
    {
      beginRendering: {
        surfaceId: safeSurfaceId,
        root: rootId,
        catalogId,
      },
    },
  ];
}

export function toA2uiChoiceMessages(
  spec: ChoiceSurfaceSpecV1,
  options?: A2UiChoiceRenderOptions,
): readonly A2UiProtocolMessage[] {
  if (!isChoiceSurfaceSpecV1(spec)) {
    throw new Error('Invalid ChoiceSurfaceSpecV1 payload for A2UI adapter');
  }

  const safeSurfaceId = assertSafeSurfaceId(spec.surface_id);
  const rootId = options?.rootId?.trim() || 'root';
  const catalogId = options?.catalogId?.trim() || A2UI_CATALOG_ID;
  const sanitizedOptions = spec.options.map((option) =>
    sanitizeChoiceOption(option, options),
  );
  const cleanState = sanitizeChoiceState(options?.state);
  const selectionMode = spec.selection_mode ?? 'single';
  const allowCustomNote = spec.allow_custom_note ?? false;

  const optionComponentIds: string[] = [];
  const optionComponents: A2UiComponentNode[] = sanitizedOptions.map((option, index) => {
    const componentId = `choice-option-${index}-${option.id}`;
    optionComponentIds.push(componentId);

    const optionProps: Record<string, unknown> = {
      optionId: option.id,
      label: option.label,
      actions: {
        selectOption: { name: 'choice.select_option' },
        compareToggle: { name: 'choice.compare_toggle' },
        requestRevision: { name: 'choice.request_revision' },
      },
    };
    if (option.summary !== undefined) {
      optionProps['summary'] = option.summary;
    }
    if (option.recommended !== undefined) {
      optionProps['recommended'] = option.recommended;
    }
    if (option.agent !== undefined) {
      optionProps['agent'] = option.agent;
    }
    if (option.pros !== undefined) {
      optionProps['pros'] = option.pros;
    }
    if (option.cons !== undefined) {
      optionProps['cons'] = option.cons;
    }
    if (option.metrics !== undefined) {
      optionProps['metrics'] = option.metrics;
    }
    if (option.artifacts !== undefined) {
      optionProps['artifacts'] = option.artifacts;
    }

    return {
      id: componentId,
      component: {
        AgentSurfacesChoiceOption: optionProps,
      },
    };
  });

  const rootProps: Record<string, unknown> = {
    schema: CHOICE_SURFACE_SCHEMA_ID,
    surfaceId: safeSurfaceId,
    prompt: spec.prompt,
    selectionMode,
    allowCustomNote,
    dataPath: '/choice',
    children: optionComponentIds,
    actions: {
      dismiss: { name: 'choice.dismiss' },
    },
  };
  if (spec.description !== undefined) {
    rootProps['description'] = spec.description;
  }

  const rootComponent: A2UiComponentNode = {
    id: rootId,
    component: {
      [A2UI_CHOICE_COMPONENT]: rootProps,
    },
  };

  const dataContents: Record<string, unknown> = {
    schema: CHOICE_SURFACE_SCHEMA_ID,
    surface_id: safeSurfaceId,
    prompt: spec.prompt,
    selection_mode: selectionMode,
    allow_custom_note: allowCustomNote,
    options: sanitizedOptions,
    state: cleanState,
  };
  if (spec.description !== undefined) {
    dataContents['description'] = spec.description;
  }

  return [
    {
      surfaceUpdate: {
        surfaceId: safeSurfaceId,
        components: [rootComponent, ...optionComponents],
      },
    },
    {
      dataModelUpdate: {
        surfaceId: safeSurfaceId,
        path: '/choice',
        contents: dataContents,
      },
    },
    {
      beginRendering: {
        surfaceId: safeSurfaceId,
        root: rootId,
        catalogId,
      },
    },
  ];
}

function applyImagePolicyToStatusTreeNodes(
  nodes: readonly StatusViewTreeNodeV1[],
  imagePolicy?: SurfaceImagePolicyOptions,
): readonly StatusViewTreeNodeV1[] {
  return nodes.map((node) => {
    const safeIcon =
      node.icon_url !== undefined ? resolveSafeImageUrl(node.icon_url, imagePolicy) : null;
    const { icon_url: _dropped, children, ...rest } = node;
    return {
      ...rest,
      ...(safeIcon !== null ? { icon_url: safeIcon } : {}),
      ...(children !== undefined
        ? { children: applyImagePolicyToStatusTreeNodes(children, imagePolicy) }
        : {}),
    };
  });
}

function applyImagePolicyToStatusRows(
  rows: readonly StatusViewTableRowV1[],
  imagePolicy?: SurfaceImagePolicyOptions,
): readonly StatusViewTableRowV1[] {
  return rows.map((row) => {
    const safeIcon =
      row.icon_url !== undefined ? resolveSafeImageUrl(row.icon_url, imagePolicy) : null;
    const { icon_url: _dropped, ...rest } = row;
    return {
      ...rest,
      ...(safeIcon !== null ? { icon_url: safeIcon } : {}),
    };
  });
}

function sanitizeStatusViewSpecForTransport(
  spec: StatusViewSpecV1,
  imagePolicy?: SurfaceImagePolicyOptions,
): StatusViewSpecV1 {
  const sections: StatusViewSectionV1[] = spec.sections.map((section) => {
    if (section.kind === 'tree') {
      return {
        ...section,
        nodes: applyImagePolicyToStatusTreeNodes(section.nodes, imagePolicy),
      };
    }
    if (section.kind === 'table') {
      return {
        ...section,
        rows: applyImagePolicyToStatusRows(section.rows, imagePolicy),
      };
    }
    return section;
  });
  return {
    ...spec,
    sections,
  };
}

const SECTION_COMPONENT_NAME: Readonly<Record<StatusViewSectionV1['kind'], string>> = {
  table: 'AgentSurfacesStatusTable',
  tree: 'AgentSurfacesStatusTree',
  progress: 'AgentSurfacesStatusProgress',
  chart: 'AgentSurfacesStatusChart',
};

export function toA2uiStatusViewMessages(
  spec: StatusViewSpecV1,
  options?: A2UiStatusViewRenderOptions,
): readonly A2UiProtocolMessage[] {
  const validation = validateStatusViewSpecV1(spec);
  if (!validation.ok) {
    throw new Error(
      `Invalid StatusViewSpecV1 payload for A2UI adapter: ${validation.errors[0]?.message ?? 'validation failed'}`,
    );
  }
  const safeSurfaceId = assertSafeSurfaceId(spec.surface_id);
  const rootId = options?.rootId?.trim() || 'root';
  const catalogId = options?.catalogId?.trim() || A2UI_CATALOG_ID;
  const sanitizedSpec: StatusViewSpecV1 = {
    ...sanitizeStatusViewSpecForTransport(spec, options),
    surface_id: safeSurfaceId,
  };

  const sectionIds: string[] = [];
  const sectionNodes: A2UiComponentNode[] = sanitizedSpec.sections.map((section, idx) => {
    const componentId = `status-section-${idx}-${section.id}`;
    sectionIds.push(componentId);
    const componentName = SECTION_COMPONENT_NAME[section.kind];
    return {
      id: componentId,
      component: {
        [componentName]: {
          ...section,
        },
      },
    };
  });

  const rootProps: Record<string, unknown> = {
    schema: STATUS_VIEW_SCHEMA_ID,
    surfaceId: safeSurfaceId,
    title: sanitizedSpec.title,
    dataPath: '/statusView',
    children: sectionIds,
  };
  if (sanitizedSpec.subtitle !== undefined) {
    rootProps['subtitle'] = sanitizedSpec.subtitle;
  }
  if (sanitizedSpec.summary !== undefined) {
    rootProps['summary'] = sanitizedSpec.summary;
  }
  if (sanitizedSpec.query !== undefined) {
    rootProps['query'] = sanitizedSpec.query;
  }
  if (sanitizedSpec.metrics !== undefined) {
    rootProps['metrics'] = sanitizedSpec.metrics;
  }

  const rootComponent: A2UiComponentNode = {
    id: rootId,
    component: {
      [A2UI_STATUS_VIEW_COMPONENT]: rootProps,
    },
  };

  return [
    {
      surfaceUpdate: {
        surfaceId: safeSurfaceId,
        components: [rootComponent, ...sectionNodes],
      },
    },
    {
      dataModelUpdate: {
        surfaceId: safeSurfaceId,
        path: '/statusView',
        contents: {
          schema: STATUS_VIEW_SCHEMA_ID,
          surfaceId: safeSurfaceId,
          spec: sanitizedSpec,
        },
      },
    },
    {
      beginRendering: {
        surfaceId: safeSurfaceId,
        root: rootId,
        catalogId,
      },
    },
  ];
}
