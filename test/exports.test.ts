import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import * as rootModule from '../src/index.js';
import * as coreModule from '../src/core/index.js';
import * as triageModule from '../src/triage/index.js';
import * as choiceModule from '../src/choice/index.js';
import * as openuiModule from '../src/adapters/openui/index.js';
import * as a2uiModule from '../src/adapters/a2ui/index.js';
import * as agUiModule from '../src/adapters/ag-ui/index.js';
import * as webModule from '../src/web/index.js';
import * as reactModule from '../src/react/index.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

interface PackageJsonExports {
  name: string;
  version: string;
  exports: Record<string, string | { types: string; import: string }>;
}

const packageJson = JSON.parse(
  readFileSync(resolve(repoRoot, 'package.json'), 'utf8'),
) as PackageJsonExports;

const REQUIRED_SUBPATHS = [
  '.',
  './core',
  './contracts/message-delivery',
  './contracts/reference-reply',
  './contracts/vendor-extension-display',
  './triage',
  './choice',
  './tokens',
  './adapters/openui',
  './adapters/a2ui',
  './adapters/ag-ui',
  './bindings/http-sse',
  './bindings/channel',
  './bindings/refetch',
  './testing',
  './web',
  './react',
] as const;

const REQUIRED_CSS_SUBPATHS = ['./tokens.css', './core/tokens.css'] as const;
const AGNOSTIC_CSS_SUBPATH = './tokens/agnostic.css' as const;
const WEB_PRIMITIVES_CSS_SUBPATH = './web/primitives.css' as const;

describe('@ergondev/agent-surfaces subpath exports', () => {
  it('declares all required subpaths in package.json exports', () => {
    expect(packageJson.name).toBe('@ergondev/agent-surfaces');
    expect(packageJson.version).toBe(coreModule.PACKAGE_VERSION);

    for (const subpath of REQUIRED_SUBPATHS) {
      const entry = packageJson.exports[subpath];
      expect(entry).toBeDefined();
      expect(typeof entry).toBe('object');
      if (typeof entry === 'object') {
        expect(entry.import.endsWith('.js')).toBe(true);
        expect(entry.types.endsWith('.d.ts')).toBe(true);
      }
    }

    for (const cssSubpath of REQUIRED_CSS_SUBPATHS) {
      const entry = packageJson.exports[cssSubpath];
      expect(entry).toBe('./dist/core/tokens.css');
    }

    expect(packageJson.exports[AGNOSTIC_CSS_SUBPATH]).toBe('./dist/tokens/agnostic.css');
    expect(packageJson.exports[WEB_PRIMITIVES_CSS_SUBPATH]).toBe('./dist/web/primitives.css');
  });

  it('exports core metadata and creates typed surface envelopes', () => {
    expect(coreModule.PACKAGE_NAME).toBe('@ergondev/agent-surfaces');
    expect(coreModule.CORE_SURFACE_METADATA).toEqual({
      id: 'core',
      schemaVersion: coreModule.CORE_SCHEMA_VERSION,
    });
    expect(coreModule.SURFACE_MODULE_IDS).toEqual([
      'core',
      'triage',
      'choice',
      'adapters/openui',
      'adapters/a2ui',
      'adapters/ag-ui',
    ]);

    const envelope = coreModule.createSurfaceEnvelope(
      'triage',
      triageModule.TRIAGE_SCHEMA_VERSION,
      { items: [] },
    );
    expect(envelope).toEqual({
      module: 'triage',
      schemaVersion: triageModule.TRIAGE_SCHEMA_VERSION,
      payload: { items: [] },
    });
  });

  it('exports metadata and version constants for every surface and adapter module', () => {
    expect(triageModule.TRIAGE_SURFACE_METADATA).toEqual({
      id: 'triage',
      schemaVersion: triageModule.TRIAGE_SCHEMA_VERSION,
    });
    expect(choiceModule.CHOICE_SURFACE_METADATA).toEqual({
      id: 'choice',
      schemaVersion: choiceModule.CHOICE_SCHEMA_VERSION,
    });
    expect(openuiModule.OPENUI_ADAPTER_METADATA).toEqual({
      id: 'adapters/openui',
      schemaVersion: openuiModule.OPENUI_ADAPTER_VERSION,
    });
    expect(a2uiModule.A2UI_ADAPTER_METADATA).toEqual({
      id: 'adapters/a2ui',
      schemaVersion: a2uiModule.A2UI_ADAPTER_VERSION,
    });
    expect(agUiModule.AG_UI_ADAPTER_METADATA).toEqual({
      id: 'adapters/ag-ui',
      schemaVersion: agUiModule.AG_UI_ADAPTER_VERSION,
    });
  });

  it('re-exports every surface and adapter module from the root entry', () => {
    expect(rootModule.CORE_SURFACE_METADATA).toEqual(coreModule.CORE_SURFACE_METADATA);
    expect(rootModule.createMemoryStateStore).toBe(coreModule.createMemoryStateStore);
    expect(rootModule.AS_CSS_TOKENS).toEqual(coreModule.AS_CSS_TOKENS);
    expect(rootModule.getBaseTokensCss).toBe(coreModule.getBaseTokensCss);
    expect(rootModule.CORE_JSON_SCHEMAS).toEqual(coreModule.CORE_JSON_SCHEMAS);
    expect(rootModule.TRIAGE_SURFACE_METADATA).toEqual(triageModule.TRIAGE_SURFACE_METADATA);
    expect(rootModule.CHOICE_SURFACE_METADATA).toEqual(choiceModule.CHOICE_SURFACE_METADATA);
    expect(rootModule.OPENUI_ADAPTER_METADATA).toEqual(openuiModule.OPENUI_ADAPTER_METADATA);
    expect(rootModule.A2UI_ADAPTER_METADATA).toEqual(a2uiModule.A2UI_ADAPTER_METADATA);
    expect(rootModule.AG_UI_ADAPTER_METADATA).toEqual(agUiModule.AG_UI_ADAPTER_METADATA);
    expect(rootModule.createReplyTray).toBe(webModule.createReplyTray);
    expect(rootModule.captureTextExcerptAnchor).toBe(webModule.captureTextExcerptAnchor);
    expect(typeof reactModule.ReplyTray).toBe('function');
  });

  it('resolves every built package subpath export when dist artifacts exist', async () => {
    const distRoot = resolve(repoRoot, 'dist/index.js');
    if (!existsSync(distRoot)) {
      return;
    }

    for (const subpath of REQUIRED_SUBPATHS) {
      const entry = packageJson.exports[subpath];
      if (!entry || typeof entry === 'string') {
        throw new Error(`Expected object export map for ${subpath}`);
      }
      expect(existsSync(resolve(repoRoot, entry.import))).toBe(true);
      expect(existsSync(resolve(repoRoot, entry.types))).toBe(true);

      const specifier =
        subpath === '.'
          ? packageJson.name
          : `${packageJson.name}/${subpath.slice(2)}`;
      const loaded = (await import(specifier)) as Record<string, unknown>;
      expect(Object.keys(loaded).length).toBeGreaterThan(0);
    }

    for (const cssSubpath of REQUIRED_CSS_SUBPATHS) {
      const entry = packageJson.exports[cssSubpath];
      if (typeof entry !== 'string') {
        throw new Error(`Expected string CSS export for ${cssSubpath}`);
      }
      const cssPath = resolve(repoRoot, entry);
      expect(existsSync(cssPath)).toBe(true);
      expect(readFileSync(cssPath, 'utf8')).toBe(coreModule.getBaseTokensCss());
    }

    const agnosticCssEntry = packageJson.exports[AGNOSTIC_CSS_SUBPATH];
    if (typeof agnosticCssEntry !== 'string') {
      throw new Error(`Expected string CSS export for ${AGNOSTIC_CSS_SUBPATH}`);
    }
    const agnosticCssPath = resolve(repoRoot, agnosticCssEntry);
    expect(existsSync(agnosticCssPath)).toBe(true);
    expect(readFileSync(agnosticCssPath, 'utf8')).toBe(
      readFileSync(resolve(repoRoot, 'generated/tokens.css'), 'utf8'),
    );

    const webCssEntry = packageJson.exports[WEB_PRIMITIVES_CSS_SUBPATH];
    if (typeof webCssEntry !== 'string') {
      throw new Error(`Expected string CSS export for ${WEB_PRIMITIVES_CSS_SUBPATH}`);
    }
    const webCssPath = resolve(repoRoot, webCssEntry);
    expect(existsSync(webCssPath)).toBe(true);
    expect(readFileSync(webCssPath, 'utf8')).toBe(
      readFileSync(resolve(repoRoot, 'src/web/primitives.css'), 'utf8'),
    );
  });
});
