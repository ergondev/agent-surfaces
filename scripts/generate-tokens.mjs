import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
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

const SAFE_TOKEN_KEY_RE = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/i;
const UNSAFE_STRING_CHAR_RE = /[;{}\\"'\n\r$\x00-\x1f\x7f]/;
const ALLOWED_DIMENSION_UNITS = new Set(['px', 'rem']);
const GEOMETRY_ROLE_PARTS = new Set(['space', 'radius']);

function compareCodePoint(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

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

function assertSafeTokenKey(tokenPath) {
  if (!tokenPath || !SAFE_TOKEN_KEY_RE.test(tokenPath)) {
    throw new Error(`Invalid token key "${tokenPath}": must match ${SAFE_TOKEN_KEY_RE}`);
  }
}

function assertFiniteNumber(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Expected finite number for ${label}, got ${String(value)}`);
  }
  return value;
}

function assertSafeString(value, label) {
  if (typeof value !== 'string' || value.length === 0 || UNSAFE_STRING_CHAR_RE.test(value)) {
    throw new Error(`Invalid or unsafe string for ${label}: ${JSON.stringify(value)}`);
  }
  return value;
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

function validateAndNormalizeToken(tokenPath, token) {
  assertSafeTokenKey(tokenPath);
  const { $type: type, $value: value } = token;

  if (type === 'color') {
    const hex = typeof value === 'string' ? value : value?.hex;
    if (typeof hex !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(hex)) {
      throw new Error(`Invalid hex color for token "${tokenPath}": ${String(hex)}`);
    }
    if (typeof value === 'object' && value !== null && Array.isArray(value.components)) {
      if (value.components.length !== 3) {
        throw new Error(`Color "${tokenPath}" components must have length 3`);
      }
      const rgb = hexToRgbBytes(hex);
      const compBytes = value.components.map((c, idx) => {
        assertFiniteNumber(c, `${tokenPath}.components[${idx}]`);
        if (c < 0 || c > 1) {
          throw new Error(`Color "${tokenPath}" component[${idx}] out of [0,1] range: ${c}`);
        }
        return Math.round(c * 255);
      });
      if (compBytes[0] !== rgb[0] || compBytes[1] !== rgb[1] || compBytes[2] !== rgb[2]) {
        throw new Error(
          `Color "${tokenPath}" components [${compBytes.join(', ')}] do not match hex ${hex} [${rgb.join(', ')}]`,
        );
      }
    }
    return token;
  }

  if (type === 'dimension') {
    if (!value || typeof value !== 'object') {
      throw new Error(`Dimension token "${tokenPath}" must be an object with value and unit`);
    }
    assertFiniteNumber(value.value, `${tokenPath}.value`);
    if (!ALLOWED_DIMENSION_UNITS.has(value.unit)) {
      throw new Error(
        `Unsupported dimension unit "${String(value.unit)}" for token "${tokenPath}" (allowed: px, rem)`,
      );
    }
    return token;
  }

  if (type === 'duration') {
    if (!value || typeof value !== 'object') {
      throw new Error(`Duration token "${tokenPath}" must be an object with value and unit`);
    }
    const numeric = assertFiniteNumber(value.value, `${tokenPath}.value`);
    if (value.unit === 'ms') {
      return token;
    }
    if (value.unit === 's') {
      return {
        ...token,
        $value: {
          value: numeric * 1000,
          unit: 'ms',
        },
      };
    }
    throw new Error(
      `Unsupported duration unit "${String(value.unit)}" for token "${tokenPath}" (allowed: ms, s)`,
    );
  }

  if (type === 'fontFamily') {
    if (!Array.isArray(value) || value.length === 0) {
      throw new Error(`fontFamily token "${tokenPath}" must be a non-empty array of strings`);
    }
    for (let i = 0; i < value.length; i++) {
      assertSafeString(value[i], `${tokenPath}[${i}]`);
    }
    return token;
  }

  if (type === 'fontWeight' || type === 'number') {
    assertFiniteNumber(value, tokenPath);
    return token;
  }

  if (type === 'cubicBezier') {
    if (!Array.isArray(value) || value.length !== 4) {
      throw new Error(`cubicBezier token "${tokenPath}" must be an array of four numbers`);
    }
    value.forEach((part, idx) => {
      assertFiniteNumber(part, `${tokenPath}[${idx}]`);
      // The curve runs forward in time, so both x values stay between 0 and 1.
      if (idx % 2 === 0 && (part < 0 || part > 1)) {
        throw new Error(`cubicBezier "${tokenPath}" x value[${idx}] out of [0,1] range: ${part}`);
      }
    });
    return token;
  }

  throw new Error(`Unsupported DTCG token type "${String(type)}" for token "${tokenPath}"`);
}

function assertUniqueName(seen, name, context) {
  if (seen.has(name)) {
    throw new Error(
      `Generated identifier collision in ${context}: "${name}" (from "${seen.get(name)}" and current token)`,
    );
  }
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
      out.set(nextPath, validateAndNormalizeToken(nextPath, value));
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      flattenTokens(value, nextPath, out);
    }
  }
  return out;
}

function loadSourceList(sources) {
  const merged = new Map();
  const basePrefix = tokensDir.endsWith(sep) ? tokensDir : `${tokensDir}${sep}`;
  for (const entry of sources) {
    if (typeof entry?.$ref !== 'string' || entry.$ref.length === 0) {
      throw new Error(`Invalid resolver source $ref: ${JSON.stringify(entry)}`);
    }
    const filePath = resolve(tokensDir, entry.$ref);
    if (!filePath.startsWith(basePrefix)) {
      throw new Error(`Resolver source $ref escapes tokens directory: "${entry.$ref}"`);
    }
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
    if (typeof value === 'string') return value.toLowerCase();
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
  if (type === 'cubicBezier') {
    return `cubic-bezier(${value.join(', ')})`;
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

function sortedEntries(map) {
  return [...map.entries()].sort(([a], [b]) => compareCodePoint(a, b));
}

function annotatePaths(map) {
  const out = new Map();
  for (const [k, v] of map.entries()) {
    out.set(k, { ...v, __path: k });
  }
  return out;
}

function validateModeKeyParity(lightMap, darkMap) {
  const onlyLight = [...lightMap.keys()].filter((k) => !darkMap.has(k)).sort(compareCodePoint);
  const onlyDark = [...darkMap.keys()].filter((k) => !lightMap.has(k)).sort(compareCodePoint);
  if (onlyLight.length > 0 || onlyDark.length > 0) {
    const details = [];
    if (onlyLight.length > 0) details.push(`only in light: ${onlyLight.join(', ')}`);
    if (onlyDark.length > 0) details.push(`only in dark: ${onlyDark.join(', ')}`);
    throw new Error(`Mode token key parity mismatch:\n  - ${details.join('\n  - ')}`);
  }
}

function validateModifierKeys(modifierName, modMap, validKeys) {
  const unknown = [...modMap.keys()].filter((k) => !validKeys.has(k)).sort(compareCodePoint);
  if (unknown.length > 0) {
    throw new Error(
      `Modifier "${modifierName}" overrides unknown token keys: ${unknown.join(', ')}`,
    );
  }
}

function validateRolesAgainstTokens(roles, lightTokenMap, darkTokenMap) {
  const errors = [];
  const expectedStates = roles.states;
  if (!Array.isArray(expectedStates) || expectedStates.length === 0) {
    throw new Error('Role table must declare a non-empty states array');
  }
  const expectedStateSet = new Set(expectedStates);

  for (const [primitiveName, states] of Object.entries(roles.primitives)) {
    const actualStateNames = Object.keys(states);
    for (const stateName of expectedStates) {
      if (!Object.prototype.hasOwnProperty.call(states, stateName)) {
        errors.push(`missing state ${primitiveName}.${stateName}`);
      }
    }
    for (const stateName of actualStateNames) {
      if (!expectedStateSet.has(stateName)) {
        errors.push(`unexpected state ${primitiveName}.${stateName}`);
      }
    }

    const normalParts = states.normal
      ? Object.keys(states.normal).filter((p) => !GEOMETRY_ROLE_PARTS.has(p))
      : [];

    for (const [stateName, parts] of Object.entries(states)) {
      for (const requiredPart of normalParts) {
        if (!Object.prototype.hasOwnProperty.call(parts, requiredPart)) {
          errors.push(`missing part ${primitiveName}.${stateName}.${requiredPart} (declared in normal)`);
        }
      }
      for (const [partName, tokenRef] of Object.entries(parts)) {
        if (!lightTokenMap.has(tokenRef)) {
          errors.push(`unresolved light token ${primitiveName}.${stateName}.${partName} -> ${tokenRef}`);
        }
        if (!darkTokenMap.has(tokenRef)) {
          errors.push(`unresolved dark token ${primitiveName}.${stateName}.${partName} -> ${tokenRef}`);
        }
      }
    }
  }

  if (errors.length > 0) {
    throw new Error(
      `Role table validation failed (no silent gap rule):\n${errors.map((e) => `  - ${e}`).join('\n')}`,
    );
  }
}

function diffMap(overlayMap, baseMap) {
  const diff = new Map();
  for (const [k, v] of overlayMap.entries()) {
    const baseToken = baseMap.get(k);
    if (!baseToken || formatCssValue(baseToken) !== formatCssValue(v)) {
      diff.set(k, v);
    }
  }
  return diff;
}

function loadSchemes(resolver) {
  const schemeMod = resolver.modifiers?.scheme;
  if (!schemeMod || !schemeMod.contexts) {
    return new Map();
  }
  const schemes = new Map();
  for (const [schemeId, sources] of Object.entries(schemeMod.contexts)) {
    if (!/^[a-z][a-z0-9-]*$/.test(schemeId)) {
      throw new Error(
        `Invalid scheme id "${schemeId}" (must match /^[a-z][a-z0-9-]*$/)`,
      );
    }
    if (schemeId === 'agnostic' || !Array.isArray(sources) || sources.length === 0) {
      continue;
    }
    const lightSources = sources.filter(
      (entry) => typeof entry?.$ref === 'string' && entry.$ref.endsWith('.light.tokens.json'),
    );
    const darkSources = sources.filter(
      (entry) => typeof entry?.$ref === 'string' && entry.$ref.endsWith('.dark.tokens.json'),
    );
    if (lightSources.length === 0 || darkSources.length === 0) {
      throw new Error(
        `Scheme "${schemeId}" must reference both .light.tokens.json and .dark.tokens.json files`,
      );
    }
    schemes.set(schemeId, {
      light: loadSourceList(lightSources),
      dark: loadSourceList(darkSources),
    });
  }
  return schemes;
}

function buildResolvedJson(resolver, baseMap, lightMap, darkMap, stillMap, reducedTransparencyMap, tvMap, schemesMap, roles) {
  const toRecord = (map) => {
    const rec = {};
    for (const [k, v] of sortedEntries(annotatePaths(map))) {
      rec[k] = formatJsonValue(v);
    }
    return rec;
  };

  const schemes = {};
  for (const [schemeId, { light, dark }] of [...schemesMap.entries()].sort(([a], [b]) => compareCodePoint(a, b))) {
    schemes[schemeId] = {
      light: toRecord(light),
      dark: toRecord(dark),
    };
  }

  return {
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
    schemes,
    roles,
  };
}

function validateCssNameCollisions(maps) {
  const seen = new Map();
  for (const map of maps) {
    for (const path of map.keys()) {
      const cssVar = toCssVarName(path);
      if (seen.has(cssVar) && seen.get(cssVar) !== path) {
        throw new Error(
          `CSS custom property collision: "${cssVar}" from "${seen.get(cssVar)}" and "${path}"`,
        );
      }
      seen.set(cssVar, path);
    }
  }
}

function buildCss(baseMap, lightMap, darkMap, stillMap, reducedTransparencyMap, tvMap, schemesMap) {
  const collisionMaps = [baseMap, lightMap, darkMap, stillMap, reducedTransparencyMap, tvMap];
  for (const { light, dark } of schemesMap.values()) {
    collisionMaps.push(light, dark);
  }
  validateCssNameCollisions(collisionMaps);

  const decls = (map, indent, opts = {}) =>
    sortedEntries(map)
      .map(([path, token]) => {
        const cssVar = toCssVarName(path);
        const value = formatCssValue(token);
        if (opts.useGlassOverride && path === 'glass.opacity') {
          return `${indent}${cssVar}: var(--as-glass-opacity-override, ${value});`;
        }
        return `${indent}${cssVar}: ${value};`;
      })
      .join('\n');

  const reducedTransparencyDecls = (indent) =>
    sortedEntries(reducedTransparencyMap)
      .map(([path, token]) => {
        const cssVar = toCssVarName(path);
        const value = formatCssValue(token);
        if (path === 'glass.opacity') {
          return `${indent}--as-glass-opacity-override: ${value};\n${indent}${cssVar}: ${value};`;
        }
        return `${indent}${cssVar}: ${value};`;
      })
      .join('\n');

  return `/* Generated by scripts/generate-tokens.mjs from tokens/*.tokens.json. Do not edit manually. */
/* @ergondev/agent-surfaces agnostic skin (DTCG 2025.10) */

:root {
${decls(baseMap, '  ')}
}

:root,
[data-as-theme="light"] {
  color-scheme: light;
${decls(lightMap, '  ', { useGlassOverride: true })}
}

[data-as-theme="dark"] {
  color-scheme: dark;
${decls(darkMap, '  ', { useGlassOverride: true })}
}

@media (prefers-color-scheme: dark) {
  :root:not([data-as-theme="light"]),
  [data-as-theme="auto"] {
    color-scheme: dark;
${decls(darkMap, '    ', { useGlassOverride: true })}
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
${reducedTransparencyDecls('  ')}
}

@media (prefers-reduced-transparency: reduce) {
  :root:not([data-as-transparency="normal"]) {
${reducedTransparencyDecls('    ')}
  }
}

[data-as-device="tv"] {
${decls(tvMap, '  ')}
}
${[...schemesMap.entries()]
  .sort(([a], [b]) => compareCodePoint(a, b))
  .map(([schemeId, { light, dark }]) => {
    const fullLight = mergeMaps(lightMap, light);
    const fullDark = mergeMaps(darkMap, dark);
    const lightVars = [];
    const darkVars = [];
    for (const key of [...fullLight.keys()].sort(compareCodePoint)) {
      // The palette holds the plain value. A `var()` in it would resolve at the element with the scheme,
      // so an element inside that asks for less transparency would lose its override.
      const lVal = formatCssValue(fullLight.get(key));
      const dVal = formatCssValue(fullDark.get(key));
      lightVars.push(`  --as-sc-l-${key.replace(/\./g, '-')}: ${lVal};`);
      darkVars.push(`  --as-sc-d-${key.replace(/\./g, '-')}: ${dVal};`);
    }
    return `
[data-as-scheme="${schemeId}"] {
${lightVars.join('\n')}
${darkVars.join('\n')}
}`;
  })
  .join('\n')}

${(() => {
  const keys = [...lightMap.keys()].sort(compareCodePoint);
  const assign = (side, indent) =>
    keys
      .map((key) => {
        const n = key.replace(/\./g, '-');
        const scheme = `var(--as-sc-${side}-${n})`;
        const value = key === 'glass.opacity' ? `var(--as-glass-opacity-override, ${scheme})` : scheme;
        return `${indent}--as-${n}: ${value};`;
      })
      .join('\n');
  const assignLight = assign('l', '  ');
  const assignDark = assign('d', '  ');
  const assignLightMedia = assign('l', '    ');
  const assignDarkMedia = assign('d', '    ');
  return `[data-as-scheme]:not([data-as-scheme="default"]),
[data-as-scheme]:not([data-as-scheme="default"]) [data-as-theme="auto"]:not([data-as-scheme]) {
  color-scheme: light;
${assignLight}
}

[data-as-theme="dark"] [data-as-scheme]:not([data-as-scheme="default"]):not([data-as-theme]) {
  color-scheme: dark;
${assignDark}
}

[data-as-theme="light"] [data-as-scheme]:not([data-as-scheme="default"]):not([data-as-theme]) {
  color-scheme: light;
${assignLight}
}

[data-as-theme="light"] [data-as-theme="dark"] [data-as-scheme]:not([data-as-scheme="default"]):not([data-as-theme]) {
  color-scheme: dark;
${assignDark}
}

[data-as-theme="dark"] [data-as-theme="light"] [data-as-scheme]:not([data-as-scheme="default"]):not([data-as-theme]) {
  color-scheme: light;
${assignLight}
}

@media (prefers-color-scheme: dark) {
  [data-as-scheme]:not([data-as-scheme="default"]):not([data-as-theme="light"]),
  [data-as-scheme]:not([data-as-scheme="default"]) [data-as-theme="auto"]:not([data-as-scheme]) {
    color-scheme: dark;
${assignDarkMedia}
  }

  [data-as-theme="light"] [data-as-scheme]:not([data-as-scheme="default"]):not([data-as-theme]) {
    color-scheme: light;
${assignLightMedia}
  }

  [data-as-theme="light"] [data-as-theme="dark"] [data-as-scheme]:not([data-as-scheme="default"]):not([data-as-theme]) {
    color-scheme: dark;
${assignDarkMedia}
  }
}

[data-as-scheme]:not([data-as-scheme="default"])[data-as-theme="dark"],
[data-as-scheme]:not([data-as-scheme="default"]) [data-as-theme="dark"]:not([data-as-scheme]) {
  color-scheme: dark;
${assignDark}
}

[data-as-scheme]:not([data-as-scheme="default"])[data-as-theme="light"],
[data-as-scheme]:not([data-as-scheme="default"]) [data-as-theme="light"]:not([data-as-scheme]) {
  color-scheme: light;
${assignLight}
}`;
})()}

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

  const baseSeen = new Map();
  for (const [path, token] of sortedEntries(baseMap)) {
    const name = toUpperSnake(path);
    if (token.$type === 'dimension') {
      const suffix = token.$value.unit === 'rem' ? 'REM' : 'PX';
      const constName = `${name}_${suffix}`;
      assertUniqueName(baseSeen, constName, 'rust::base');
      baseSeen.set(constName, path);
      lines.push(`    pub const ${constName}: f32 = ${formatFloat(token.$value.value)}f32;`);
    } else if (token.$type === 'duration') {
      const constName = `${name}_MS`;
      assertUniqueName(baseSeen, constName, 'rust::base');
      baseSeen.set(constName, path);
      lines.push(`    pub const ${constName}: u32 = ${token.$value.value};`);
    } else if (token.$type === 'fontWeight') {
      assertUniqueName(baseSeen, name, 'rust::base');
      baseSeen.set(name, path);
      lines.push(`    pub const ${name}: u16 = ${token.$value};`);
    } else if (token.$type === 'number') {
      assertUniqueName(baseSeen, name, 'rust::base');
      baseSeen.set(name, path);
      lines.push(`    pub const ${name}: f32 = ${formatFloat(token.$value)}f32;`);
    } else if (token.$type === 'fontFamily') {
      assertUniqueName(baseSeen, name, 'rust::base');
      baseSeen.set(name, path);
      lines.push(`    pub const ${name}: &str = ${JSON.stringify(formatCssValue(token))};`);
    } else if (token.$type === 'cubicBezier') {
      assertUniqueName(baseSeen, name, 'rust::base');
      baseSeen.set(name, path);
      lines.push(`    pub const ${name}: [f32; 4] = [${token.$value.map((part) => `${formatFloat(part)}f32`).join(', ')}];`);
    }
  }
  lines.push('}', '');

  const emitModeMod = (modName, map) => {
    const entries = sortedEntries(map);
    const hasColor = entries.some(([, token]) => token.$type === 'color');
    const seen = new Map();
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
        const hexName = `${name}_HEX`;
        assertUniqueName(seen, name, `rust::${modName}`);
        seen.set(name, path);
        assertUniqueName(seen, hexName, `rust::${modName}`);
        seen.set(hexName, path);
        lines.push(`    pub const ${name}: RgbaColor = RgbaColor::rgb(${r}, ${g}, ${b});`);
        lines.push(`    pub const ${hexName}: &str = "${hex}";`);
      } else if (token.$type === 'number') {
        assertUniqueName(seen, name, `rust::${modName}`);
        seen.set(name, path);
        lines.push(`    pub const ${name}: f32 = ${formatFloat(token.$value)}f32;`);
      } else if (token.$type === 'dimension') {
        const suffix = token.$value.unit === 'rem' ? 'REM' : 'PX';
        const constName = `${name}_${suffix}`;
        assertUniqueName(seen, constName, `rust::${modName}`);
        seen.set(constName, path);
        lines.push(`    pub const ${constName}: f32 = ${formatFloat(token.$value.value)}f32;`);
      } else if (token.$type === 'duration') {
        const constName = `${name}_MS`;
        assertUniqueName(seen, constName, `rust::${modName}`);
        seen.set(constName, path);
        lines.push(`    pub const ${constName}: u32 = ${token.$value.value};`);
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
    'package org.ergondev.agentsurfaces.tokens',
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

  const baseSeen = new Map();
  for (const [path, token] of sortedEntries(baseMap)) {
    const name = toCamelCase(path);
    if (token.$type === 'dimension') {
      assertUniqueName(baseSeen, name, 'kotlin::Base');
      baseSeen.set(name, path);
      if (token.$value.unit === 'rem') {
        const sp = token.$value.value * 16;
        lines.push(`        val ${name}: TextUnit = ${formatFloat(sp)}.sp`);
      } else {
        lines.push(`        val ${name}: Dp = ${formatFloat(token.$value.value)}.dp`);
      }
    } else if (token.$type === 'duration') {
      const constName = `${name}Ms`;
      assertUniqueName(baseSeen, constName, 'kotlin::Base');
      baseSeen.set(constName, path);
      lines.push(`        const val ${constName}: Long = ${token.$value.value}L`);
    } else if (token.$type === 'fontWeight') {
      assertUniqueName(baseSeen, name, 'kotlin::Base');
      baseSeen.set(name, path);
      lines.push(`        const val ${name}: Int = ${token.$value}`);
    } else if (token.$type === 'number') {
      assertUniqueName(baseSeen, name, 'kotlin::Base');
      baseSeen.set(name, path);
      lines.push(`        const val ${name}: Float = ${formatFloat(token.$value)}f`);
    } else if (token.$type === 'fontFamily') {
      assertUniqueName(baseSeen, name, 'kotlin::Base');
      baseSeen.set(name, path);
      const rendered = formatCssValue(token);
      if (rendered.includes('$')) {
        throw new Error(`Unsafe "$" character in Kotlin string literal for "${path}"`);
      }
      lines.push(`        const val ${name}: String = ${JSON.stringify(rendered)}`);
    } else if (token.$type === 'cubicBezier') {
      assertUniqueName(baseSeen, name, 'kotlin::Base');
      baseSeen.set(name, path);
      lines.push(`        val ${name}: FloatArray = floatArrayOf(${token.$value.map((part) => `${formatFloat(part)}f`).join(', ')})`);
    }
  }
  lines.push('    }', '');

  const emitKtObj = (objName, map) => {
    const seen = new Map();
    lines.push(`    object ${objName} {`);
    for (const [path, token] of sortedEntries(map)) {
      const name = toCamelCase(path);
      if (token.$type === 'color') {
        assertUniqueName(seen, name, `kotlin::${objName}`);
        seen.set(name, path);
        const hex = token.$value.hex.replace(/^#/, '').toUpperCase();
        lines.push(`        val ${name}: Color = Color(0xFF${hex})`);
      } else if (token.$type === 'number') {
        assertUniqueName(seen, name, `kotlin::${objName}`);
        seen.set(name, path);
        lines.push(`        const val ${name}: Float = ${formatFloat(token.$value)}f`);
      } else if (token.$type === 'dimension') {
        assertUniqueName(seen, name, `kotlin::${objName}`);
        seen.set(name, path);
        if (token.$value.unit === 'rem') {
          lines.push(`        val ${name}: TextUnit = ${formatFloat(token.$value.value * 16)}.sp`);
        } else {
          lines.push(`        val ${name}: Dp = ${formatFloat(token.$value.value)}.dp`);
        }
      } else if (token.$type === 'duration') {
        const constName = `${name}Ms`;
        assertUniqueName(seen, constName, `kotlin::${objName}`);
        seen.set(constName, path);
        lines.push(`        const val ${constName}: Long = ${token.$value.value}L`);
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

  const baseSeen = new Map();
  for (const [path, token] of sortedEntries(baseMap)) {
    const name = toCamelCase(path);
    if (token.$type === 'dimension') {
      assertUniqueName(baseSeen, name, 'swift::Base');
      baseSeen.set(name, path);
      const value = token.$value.unit === 'rem' ? token.$value.value * 16 : token.$value.value;
      lines.push(`        public static let ${name}: CGFloat = ${formatFloat(value)}`);
    } else if (token.$type === 'duration') {
      const constName = `${name}Ms`;
      assertUniqueName(baseSeen, constName, 'swift::Base');
      baseSeen.set(constName, path);
      lines.push(`        public static let ${constName}: Int = ${token.$value.value}`);
    } else if (token.$type === 'fontWeight') {
      assertUniqueName(baseSeen, name, 'swift::Base');
      baseSeen.set(name, path);
      lines.push(`        public static let ${name}: Int = ${token.$value}`);
    } else if (token.$type === 'number') {
      assertUniqueName(baseSeen, name, 'swift::Base');
      baseSeen.set(name, path);
      lines.push(`        public static let ${name}: Double = ${formatFloat(token.$value)}`);
    } else if (token.$type === 'fontFamily') {
      assertUniqueName(baseSeen, name, 'swift::Base');
      baseSeen.set(name, path);
      lines.push(`        public static let ${name}: String = ${JSON.stringify(formatCssValue(token))}`);
    } else if (token.$type === 'cubicBezier') {
      assertUniqueName(baseSeen, name, 'swift::Base');
      baseSeen.set(name, path);
      lines.push(`        public static let ${name}: [Double] = [${token.$value.map(formatFloat).join(', ')}]`);
    }
  }
  lines.push('    }', '');

  const emitSwiftEnum = (enumName, map) => {
    const seen = new Map();
    lines.push(`    public enum ${enumName} {`);
    for (const [path, token] of sortedEntries(map)) {
      const name = toCamelCase(path);
      if (token.$type === 'color') {
        assertUniqueName(seen, name, `swift::${enumName}`);
        seen.set(name, path);
        const [r, g, b] = hexToRgbBytes(token.$value.hex);
        const rf = (r / 255).toFixed(6);
        const gf = (g / 255).toFixed(6);
        const bf = (b / 255).toFixed(6);
        lines.push(`        public static let ${name} = Color(red: ${rf}, green: ${gf}, blue: ${bf})`);
      } else if (token.$type === 'number') {
        assertUniqueName(seen, name, `swift::${enumName}`);
        seen.set(name, path);
        lines.push(`        public static let ${name}: Double = ${formatFloat(token.$value)}`);
      } else if (token.$type === 'dimension') {
        assertUniqueName(seen, name, `swift::${enumName}`);
        seen.set(name, path);
        const value = token.$value.unit === 'rem' ? token.$value.value * 16 : token.$value.value;
        lines.push(`        public static let ${name}: CGFloat = ${formatFloat(value)}`);
      } else if (token.$type === 'duration') {
        const constName = `${name}Ms`;
        assertUniqueName(seen, constName, `swift::${enumName}`);
        seen.set(constName, path);
        lines.push(`        public static let ${constName}: Int = ${token.$value.value}`);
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
  const schemesMap = loadSchemes(resolver);

  // Enforce strict no-silent-gap validation across modes, modifiers, schemes, and role table.
  validateModeKeyParity(lightMap, darkMap);
  const validKeys = new Set([...baseMap.keys(), ...lightMap.keys(), ...darkMap.keys()]);
  validateModifierKeys('motion.reduced', stillMap, validKeys);
  validateModifierKeys('transparency.reduced', reducedTransparencyMap, validKeys);
  validateModifierKeys('device.tv', tvMap, validKeys);
  for (const [schemeId, { light, dark }] of schemesMap.entries()) {
    validateModeKeyParity(light, dark);
    validateModifierKeys(`scheme.${schemeId}.light`, light, validKeys);
    validateModifierKeys(`scheme.${schemeId}.dark`, dark, validKeys);
  }
  validateRolesAgainstTokens(roles, mergeMaps(baseMap, lightMap), mergeMaps(baseMap, darkMap));

  const resolvedJson = buildResolvedJson(
    resolver,
    baseMap,
    lightMap,
    darkMap,
    stillMap,
    reducedTransparencyMap,
    tvMap,
    schemesMap,
    roles,
  );
  const agnosticCss = buildCss(baseMap, lightMap, darkMap, stillMap, reducedTransparencyMap, tvMap, schemesMap);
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
  const forbidden = [/dynacom\.dev/i, /momento/i, /t3\.widget\.v1/i];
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
