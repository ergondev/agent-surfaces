import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

import { parseOverlay, type Overlay } from './src/overlay.js';

const root = dirname(fileURLToPath(import.meta.url));

/** The page needs nothing but its own files, on any host. */
const POLICY = "default-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'";

/** The build facts and the host overlay travel in one inert JSON block, so the bundle holds no host address and no product skin. */
function bootData(): Plugin {
  let base = '/';
  return {
    name: 'catalogue-boot-data',
    configResolved(config) {
      base = config.base;
    },
    transformIndexHtml(_html, { server }) {
      const boot = {
        base,
        version: '0.3.0-alpha',
        date: buildDate(),
        sha: commit(),
        overlay: readOverlay(),
      };
      const policy = { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: POLICY }, injectTo: 'head-prepend' as const };
      return [
        // The development server needs inline code and a socket, so only the built page has the policy.
        ...(server ? [] : [policy]),
        {
          tag: 'script',
          attrs: { type: 'application/json', id: 'catalogue-boot' },
          children: JSON.stringify(boot).replace(/</g, '\\u003c'),
          injectTo: 'head' as const,
        },
      ];
    },
  };
}

/** `CATALOGUE_OVERLAY` names a JSON file outside this repository. A bad file stops the build. */
function readOverlay(): Overlay {
  const file = process.env['CATALOGUE_OVERLAY'];
  if (!file) return { skins: [] };
  return parseOverlay(JSON.parse(readFileSync(resolve(file), 'utf8')));
}

function buildDate(): string {
  const epoch = process.env['SOURCE_DATE_EPOCH'];
  return (epoch ? new Date(Number(epoch) * 1000) : new Date()).toISOString();
}

function commit(): string {
  if (process.env['CATALOGUE_SHA']) return process.env['CATALOGUE_SHA'].slice(0, 7);
  try {
    return execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

export default defineConfig({
  root,
  base: process.env['CATALOGUE_BASE'] ?? '/',
  plugins: [bootData()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
  },
});
