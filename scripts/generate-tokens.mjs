import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const repoRoot = resolve(__dirname, '..');
const tokensDir = resolve(repoRoot, 'tokens');
const generatedDir = resolve(repoRoot, 'generated');
const srcTokensDir = resolve(repoRoot, 'src/tokens');
const resolverPath = resolve(tokensDir, 'agnostic.resolver.json');
const rolesPath = resolve(tokensDir, 'roles.json');

const checkMode = process.argv.includes('--check');

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

function isTokenLeaf(node) {
  return (
    node !== null &&
    typeof node === 'object' &&
    !Array.isArray(node) &&
    Object.prototype.hasOwnProperty.call(node, '$value')
  );
}

/**
 * Flatten a DTCG 2025.10 token tree into a dot-path map.
 * `$root` tokens flatten to their parent group path.
 */
function flattenTokens(node, prefix = '', out = new Map()) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    return out;
  }
  for (const [key, value] of Object.entries(node)) {
    if (key === '$schema' || key === '$description' || key === '$extensions' || key === '$type') {
      continue;
    }
    const nextPath = key === '$root' ? prefix : prefix ? `${prefix}.${key}` : key;
    if (isTokenLeaf(value)) {
      out.set(nextPath, value);
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      flattenTokens(value, nextPath, out);
    }
  }
  return out;
}

function loadSourceList(sources) {
  const merged = new Map();
  for (const entry of sources) {
    const filePath = resolve(tokensDir, entry.$ref);
    const data = readJson(filePath);
    const flat = flattenTokens(data);
    for (const [path, token] of flat.entries()) {
      merged.set(path, token);
    }
  }
  return merged;
}

function mergeMaps(...maps) {
  const out = new Map();
  for (const m of maps) {
    for (const [k, v] of m.entries()) {
      out.set(k, v);
    }
  }
  return out;
}

function toCssVarName(tokenPath) {
  return `--as-${tokenPath.replaceAll('.', '-')}`;
}

function toUpperSnake(tokenPath) {
  return tokenPath.replaceAll('.', '_').replaceAll('-', '_').toUpperCase();
}

function toCamelCase(tokenPath) {
  const parts = tokenPath.split(/[.-]/).filter(Boolean);
  return parts
    .map((part, idx) =>
      idx === 0 ? part.toLowerCase() : part.charAt(0).toUpperCase() + part.slice(1).toLowerCase(),
    )
    .join('');
}

function formatCssValue(token) {
  const { $type: type, $value: value } = token;
  if (type === 'color') {
    if (typeof value === 'string') return value;
    return value.hex.toLowerCase();
  }
  if (type === 'dimension' || type === 'duration') {
    return `${value.value}${value.unit}`;
  }
  if (type === 'fontFamily') {
    return value
      .map((family) => (/\s/.test(family) ? `"${family}"` : family))
      .join(', ');
  }
  if (type === 'fontWeight' || type === 'number') {
    return String(value);
  }
  throw new Error(`Unsupported DTCG token type: ${String(type)}`);
}

function formatJsonValue(token) {
  const { $type: type, $value: value } = token;
  const out = {
    type,
    value: type === 'color' && typeof value === 'object' ? value.hex.toLowerCase() : value,
    cssVar: toCssVarName(token.__path),
  };
  if (typeof token.$description === 'string') {
    out.description = token.$description;
  }
  return out;
}

function hexToRgbBytes(hex) {
  const normalized = hex.replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(normalized)) {
    throw new Error(`Expected 6-digit hex color, got ${hex}`);
  }
  return [
    Number.parseInt(normalized.slice(0, 2), 16),
    Number.parseInt(normalized.slice(2, 4), 16),
    Number.parseInt(normalized.slice(4, 6), 16),
  ];
}

function sortedEntries(map) {
  return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
}

function annotatePaths(map) {
  const out = new Map();
  for (const [k, v] of map.entries()) {
    out.set(k, { ...v, __path: k });
  }
  return out;
}

function validateRolesAgainstTokens(roles, tokenMap) {
  const missing = [];
  for (const [primitiveName, states] of Object.entries(roles.primitives)) {
    for (const [stateName, parts] of Object.entries(states)) {
      for (const [partName, tokenRef] of Object.entries(parts)) {
        if (!tokenMap.has(tokenRef)) {
          missing.push(`${primitiveName}.${stateName}.${partName} -> ${tokenRef}`);
        }
      }
    }
  }
  if (missing.length > 0) {
    throw new Error(
      `Role table references missing tokens (no silent gap rule):\n${missing.map((m) => `  - ${m}`).join('\n')}`,
    );
  }
}

function buildResolvedJson(resolver, baseMap, lightMap, darkMap, stillMap, reducedTransparencyMap, tvMap, roles) {
  const toRecord = (map) => {
    const rec = {};
    for (const [k, v] of sortedEntries(annotatePaths(map))) {
      rec[k] = formatJsonValue(v);
    }
    return rec;
  };

  return {
    $schema: 'https://www.designtokens.org/schemas/2025.10/resolver.json',
    name: resolver.name,
    version: resolver.version,
    innerCornerRule: 'outer - padding - border',
    base: toRecord(baseMap),
    modes: {
      light: toRecord(lightMap),
      dark: toRecord(darkMap),
    },
    modifiers: {
      motionReduced: toRecord(stillMap),
      transparencyReduced: toRecord(reducedTransparencyMap),
      deviceTv: toRecord(tvMap),
    },
    roles,
  };
}

function buildCss(baseMap, lightMap, darkMap, stillMap, reducedTransparencyMap, tvMap) {
  const decls = (map, indent) =>
    sortedEntries(map)
      .map(([path, token]) => `${indent}${toCssVarName(path)}: ${formatCssValue(token)};`)
      .join('\n');

  return `/* Generated by scripts/generate-tokens.mjs from tokens/*.tokens.json. Do not edit manually. */
/* @ergondev/agent-surfaces agnostic skin (DTCG 2025.10) */

:root,
[data-as-theme="light"] {
  color-scheme: light;
${decls(baseMap, '  ')}
${decls(lightMap, '  ')}
}

[data-as-theme="dark"] {
  color-scheme: dark;
${decls(darkMap, '  ')}
}

@media (prefers-color-scheme: dark) {
  :root:not([data-as-theme="light"]),
  [data-as-theme="auto"] {
    color-scheme: dark;
${decls(darkMap, '    ')}
  }
}

[data-as-motion="reduced"] {
${decls(stillMap, '  ')}
}

@media (prefers-reduced-motion: reduce) {
  :root:not([data-as-motion="normal"]) {
${decls(stillMap, '    ')}
  }
}

[data-as-transparency="reduced"] {
${decls(reducedTransparencyMap, '  ')}
}

@media (prefers-reduced-transparency: reduce) {
  :root:not([data-as-transparency="normal"]) {
${decls(reducedTransparencyMap, '    ')}
  }
}

[data-as-device="tv"] {
${decls(tvMap, '  ')}
}

.as-surface {
  box-sizing: border-box;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  overflow-x: clip;
  overflow-wrap: anywhere;
  word-break: break-word;
  background-color: var(--as-bg-surface);
  color: var(--as-text-primary);
  border: 1px solid var(--as-border-hairline);
  border-radius: var(--as-radius-md);
  padding: var(--as-space-4);
  font-family: var(--as-font-sans);
  font-size: var(--as-font-size-sm);
  line-height: var(--as-line-height-normal);
}

.as-surface *,
.as-surface *::before,
.as-surface *::after {
  box-sizing: border-box;
  min-width: 0;
}

.as-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--as-space-2);
  width: 100%;
  max-width: 100%;
  min-width: 0;
  overflow-x: clip;
  overflow-wrap: anywhere;
}

.as-divider {
  display: block;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  height: 1px;
  border: 0;
  margin: var(--as-space-3) 0;
  background-color: var(--as-border-hairline);
  flex-shrink: 0;
}

.as-chip {
  display: inline-flex;
  align-items: center;
  gap: var(--as-space-1);
  max-width: 100%;
  min-width: 0;
  overflow-x: clip;
  overflow-wrap: anywhere;
  white-space: normal;
  padding: calc(var(--as-space-1) * 0.5) var(--as-space-2);
  border-radius: var(--as-radius-pill);
  border: 1px solid var(--as-border-hairline);
  background-color: var(--as-bg-elevated);
  color: var(--as-text-secondary);
  font-size: var(--as-font-size-xs);
  font-weight: var(--as-font-weight-medium);
  line-height: var(--as-line-height-tight);
}

@media (max-width: 480px) {
  .as-surface {
    padding: var(--as-space-3);
  }

  .as-row {
    gap: var(--as-space-2);
  }
}
`;
}

function buildRust(baseMap, lightMap, darkMap, stillMap, reducedTransparencyMap, tvMap) {
  const lines = [
    '// Generated by scripts/generate-tokens.mjs from tokens/*.tokens.json. Do not edit manually.',
    '// @ergondev/agent-surfaces agnostic skin tokens (DTCG 2025.10)',
    '',
    '#[derive(Debug, Clone, Copy, PartialEq, Eq)]',
    'pub struct RgbaColor {',
    '    pub r: u8,',
    '    pub g: u8,',
    '    pub b: u8,',
    '    pub a: u8,',
    '}',
    '',
    'impl RgbaColor {',
    '    pub const fn rgb(r: u8, g: u8, b: u8) -> Self {',
    '        Self { r, g, b, a: 255 }',
    '    }',
    '}',
    '',
    '/// Inner corner radius rule: outer - padding - border (clamped to >= 0).',
    'pub const fn inner_corner_radius_px(outer_px: f32, padding_px: f32, border_px: f32) -> f32 {',
    '    let value = outer_px - padding_px - border_px;',
    '    if value > 0.0 { value } else { 0.0 }',
    '}',
    '',
    'pub mod base {',
  ];

  for (const [path, token] of sortedEntries(baseMap)) {
    const name = toUpperSnake(path);
    if (token.$type === 'dimension') {
      const suffix = token.$value.unit === 'rem' ? 'REM' : 'PX';
      lines.push(`    pub const ${name}_${suffix}: f32 = ${formatFloat(token.$value.value)}f32;`);
    } else if (token.$type === 'duration') {
      lines.push(`    pub const ${name}_MS: u32 = ${token.$value.value};`);
    } else if (token.$type === 'fontWeight') {
      lines.push(`    pub const ${name}: u16 = ${token.$value};`);
    } else if (token.$type === 'number') {
      lines.push(`    pub const ${name}: f32 = ${formatFloat(token.$value)}f32;`);
    } else if (token.$type === 'fontFamily') {
      lines.push(`    pub const ${name}: &str = ${JSON.stringify(formatCssValue(token))};`);
    }
  }
  lines.push('}', '');

  const emitModeMod = (modName, map) => {
    const entries = sortedEntries(map);
    const hasColor = entries.some(([, token]) => token.$type === 'color');
    lines.push(`pub mod ${modName} {`);
    if (hasColor) {
      lines.push('    use super::RgbaColor;');
    }
    lines.push('');
    for (const [path, token] of entries) {
      const name = toUpperSnake(path);
      if (token.$type === 'color') {
        const hex = token.$value.hex.toLowerCase();
        const [r, g, b] = hexToRgbBytes(hex);
        lines.push(`    pub const ${name}: RgbaColor = RgbaColor::rgb(${r}, ${g}, ${b});`);
        lines.push(`    pub const ${name}_HEX: &str = "${hex}";`);
      } else if (token.$type === 'number') {
        lines.push(`    pub const ${name}: f32 = ${formatFloat(token.$value)}f32;`);
      } else if (token.$type === 'dimension') {
        const suffix = token.$value.unit === 'rem' ? 'REM' : 'PX';
        lines.push(`    pub const ${name}_${suffix}: f32 = ${formatFloat(token.$value.value)}f32;`);
      } else if (token.$type === 'duration') {
        lines.push(`    pub const ${name}_MS: u32 = ${token.$value.value};`);
      }
    }
    lines.push('}', '');
  };

  emitModeMod('light', lightMap);
  emitModeMod('dark', darkMap);
  emitModeMod('motion_reduced', stillMap);
  emitModeMod('transparency_reduced', reducedTransparencyMap);
  emitModeMod('tv', tvMap);

  return `${lines.join('\n')}`;
}

function formatFloat(num) {
  const s = Number(num).toString();
  return s.includes('.') ? s : `${s}.0`;
}

function buildKotlin(baseMap, lightMap, darkMap, stillMap, reducedTransparencyMap, tvMap) {
  const lines = [
    '// Generated by scripts/generate-tokens.mjs from tokens/*.tokens.json. Do not edit manually.',
    '// @ergondev/agent-surfaces agnostic skin tokens (DTCG 2025.10)',
    '',
    'package dev.ergon.agentsurfaces.tokens',
    '',
    'import androidx.compose.ui.graphics.Color',
    'import androidx.compose.ui.unit.Dp',
    'import androidx.compose.ui.unit.TextUnit',
    'import androidx.compose.ui.unit.dp',
    'import androidx.compose.ui.unit.sp',
    '',
    'object AgentSurfacesTokens {',
    '    const val INNER_CORNER_RULE: String = "outer - padding - border"',
    '',
    '    fun innerCornerRadiusDp(outer: Dp, padding: Dp, border: Dp = 1.dp): Dp {',
    '        val result = outer - padding - border',
    '        return if (result > 0.dp) result else 0.dp',
    '    }',
    '',
    '    object Base {',
  ];

  for (const [path, token] of sortedEntries(baseMap)) {
    const name = toCamelCase(path);
    if (token.$type === 'dimension') {
      if (token.$value.unit === 'rem') {
        const sp = token.$value.value * 16;
        lines.push(`        val ${name}: TextUnit = ${formatFloat(sp)}.sp`);
      } else {
        lines.push(`        val ${name}: Dp = ${formatFloat(token.$value.value)}.dp`);
      }
    } else if (token.$type === 'duration') {
      lines.push(`        const val ${name}Ms: Long = ${token.$value.value}L`);
    } else if (token.$type === 'fontWeight') {
      lines.push(`        const val ${name}: Int = ${token.$value}`);
    } else if (token.$type === 'number') {
      lines.push(`        const val ${name}: Float = ${formatFloat(token.$value)}f`);
    } else if (token.$type === 'fontFamily') {
      lines.push(`        const val ${name}: String = ${JSON.stringify(formatCssValue(token))}`);
    }
  }
  lines.push('    }', '');

  const emitKtObj = (objName, map) => {
    lines.push(`    object ${objName} {`);
    for (const [path, token] of sortedEntries(map)) {
      const name = toCamelCase(path);
      if (token.$type === 'color') {
        const hex = token.$value.hex.replace(/^#/, '').toUpperCase();
        lines.push(`        val ${name}: Color = Color(0xFF${hex})`);
      } else if (token.$type === 'number') {
        lines.push(`        const val ${name}: Float = ${formatFloat(token.$value)}f`);
      } else if (token.$type === 'dimension') {
        if (token.$value.unit === 'rem') {
          lines.push(`        val ${name}: TextUnit = ${formatFloat(token.$value.value * 16)}.sp`);
        } else {
          lines.push(`        val ${name}: Dp = ${formatFloat(token.$value.value)}.dp`);
        }
      } else if (token.$type === 'duration') {
        lines.push(`        const val ${name}Ms: Long = ${token.$value.value}L`);
      }
    }
    lines.push('    }', '');
  };

  emitKtObj('Light', lightMap);
  emitKtObj('Dark', darkMap);
  emitKtObj('MotionReduced', stillMap);
  emitKtObj('TransparencyReduced', reducedTransparencyMap);
  emitKtObj('Tv', tvMap);

  lines.push('}', '');
  return lines.join('\n');
}

function buildSwift(baseMap, lightMap, darkMap, stillMap, reducedTransparencyMap, tvMap) {
  const lines = [
    '// Generated by scripts/generate-tokens.mjs from tokens/*.tokens.json. Do not edit manually.',
    '// @ergondev/agent-surfaces agnostic skin tokens (DTCG 2025.10)',
    '',
    'import SwiftUI',
    '',
    'public enum AgentSurfacesTokens {',
    '    public static let innerCornerRule: String = "outer - padding - border"',
    '',
    '    public static func innerCornerRadius(outer: CGFloat, padding: CGFloat, border: CGFloat = 1) -> CGFloat {',
    '        return max(0, outer - padding - border)',
    '    }',
    '',
    '    public enum Base {',
  ];

  for (const [path, token] of sortedEntries(baseMap)) {
    const name = toCamelCase(path);
    if (token.$type === 'dimension') {
      const value = token.$value.unit === 'rem' ? token.$value.value * 16 : token.$value.value;
      lines.push(`        public static let ${name}: CGFloat = ${formatFloat(value)}`);
    } else if (token.$type === 'duration') {
      lines.push(`        public static let ${name}Ms: Int = ${token.$value.value}`);
    } else if (token.$type === 'fontWeight') {
      lines.push(`        public static let ${name}: Int = ${token.$value}`);
    } else if (token.$type === 'number') {
      lines.push(`        public static let ${name}: Double = ${formatFloat(token.$value)}`);
    } else if (token.$type === 'fontFamily') {
      lines.push(`        public static let ${name}: String = ${JSON.stringify(formatCssValue(token))}`);
    }
  }
  lines.push('    }', '');

  const emitSwiftEnum = (enumName, map) => {
    lines.push(`    public enum ${enumName} {`);
    for (const [path, token] of sortedEntries(map)) {
      const name = toCamelCase(path);
      if (token.$type === 'color') {
        const [r, g, b] = hexToRgbBytes(token.$value.hex);
        const rf = (r / 255).toFixed(6);
        const gf = (g / 255).toFixed(6);
        const bf = (b / 255).toFixed(6);
        lines.push(`        public static let ${name} = Color(red: ${rf}, green: ${gf}, blue: ${bf})`);
      } else if (token.$type === 'number') {
        lines.push(`        public static let ${name}: Double = ${formatFloat(token.$value)}`);
      } else if (token.$type === 'dimension') {
        const value = token.$value.unit === 'rem' ? token.$value.value * 16 : token.$value.value;
        lines.push(`        public static let ${name}: CGFloat = ${formatFloat(value)}`);
      } else if (token.$type === 'duration') {
        lines.push(`        public static let ${name}Ms: Int = ${token.$value.value}`);
      }
    }
    lines.push('    }', '');
  };

  emitSwiftEnum('Light', lightMap);
  emitSwiftEnum('Dark', darkMap);
  emitSwiftEnum('MotionReduced', stillMap);
  emitSwiftEnum('TransparencyReduced', reducedTransparencyMap);
  emitSwiftEnum('TV', tvMap);

  lines.push('}', '');
  return lines.join('\n');
}

function main() {
  const resolver = readJson(resolverPath);
  const roles = readJson(rolesPath);

  const baseMap = loadSourceList(resolver.sets.base.sources);
  const lightMap = loadSourceList(resolver.modifiers.mode.contexts.light);
  const darkMap = loadSourceList(resolver.modifiers.mode.contexts.dark);
  const stillMap = loadSourceList(resolver.modifiers.motion.contexts.reduced);
  const reducedTransparencyMap = loadSourceList(resolver.modifiers.transparency.contexts.reduced);
  const tvMap = loadSourceList(resolver.modifiers.device.contexts.tv);

  // Enforce the "no silent gap" rule across both modes.
  validateRolesAgainstTokens(roles, mergeMaps(baseMap, lightMap));
  validateRolesAgainstTokens(roles, mergeMaps(baseMap, darkMap));

  const resolvedJson = buildResolvedJson(
    resolver,
    baseMap,
    lightMap,
    darkMap,
    stillMap,
    reducedTransparencyMap,
    tvMap,
    roles,
  );
  const agnosticCss = buildCss(baseMap, lightMap, darkMap, stillMap, reducedTransparencyMap, tvMap);
  const generatedTs = `// Generated by scripts/generate-tokens.mjs from tokens/*.tokens.json. Do not edit manually.
// @ergondev/agent-surfaces agnostic skin tokens (DTCG 2025.10)

export const AGNOSTIC_TOKENS = ${JSON.stringify(resolvedJson, null, 2)} as const;

export const AGNOSTIC_TOKENS_CSS: string = ${JSON.stringify(agnosticCss)};
`;

  const outputs = new Map([
    [resolve(generatedDir, 'agnostic.tokens.json'), `${JSON.stringify(resolvedJson, null, 2)}\n`],
    [resolve(generatedDir, 'tokens.css'), agnosticCss],
    [resolve(generatedDir, 'tokens.rs'), buildRust(baseMap, lightMap, darkMap, stillMap, reducedTransparencyMap, tvMap)],
    [resolve(generatedDir, 'AgentSurfacesTokens.kt'), buildKotlin(baseMap, lightMap, darkMap, stillMap, reducedTransparencyMap, tvMap)],
    [resolve(generatedDir, 'AgentSurfacesTokens.swift'), buildSwift(baseMap, lightMap, darkMap, stillMap, reducedTransparencyMap, tvMap)],
    [resolve(srcTokensDir, 'generated.ts'), generatedTs],
  ]);

  // Verify no private/internal identifiers leak into generated files.
  const forbidden = [/dynacom\.dev/i, /momento/i, /t3\.widget\.v1/i, /circuit\s*hairline/i];
  for (const [filePath, content] of outputs.entries()) {
    for (const pattern of forbidden) {
      if (pattern.test(content)) {
        throw new Error(`Forbidden private reference matching ${pattern} found in ${filePath}`);
      }
    }
  }

  if (checkMode) {
    const stale = [];
    for (const [target, expected] of outputs.entries()) {
      const label = target.slice(repoRoot.length + 1);
      if (!existsSync(target)) {
        stale.push(`${label} (missing)`);
        continue;
      }
      const actual = readFileSync(target, 'utf8');
      if (actual !== expected) {
        stale.push(`${label} (out of sync)`);
      }
    }
    if (stale.length > 0) {
      console.error(`Token generation drift detected:\n${stale.map((s) => `  - ${s}`).join('\n')}`);
      console.error('Run: pnpm tokens:generate');
      process.exit(1);
    }
    console.log(`tokens:check passed (${outputs.size} files in sync).`);
    return;
  }

  mkdirSync(generatedDir, { recursive: true });
  mkdirSync(srcTokensDir, { recursive: true });
  for (const [target, content] of outputs.entries()) {
    writeFileSync(target, content, 'utf8');
  }
  console.log(`Generated ${outputs.size} token artifacts.`);
}

main();
