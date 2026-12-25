import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

import { parseOverlay, type Overlay } from './src/overlay.js';

const root = dirname(fileURLToPath(import.meta.url));

/** The build facts and the host overlay travel in one inert JSON block, so the bundle holds no host address and no product skin. */
function bootData(): Plugin {
  let base = '/';
  return {
    name: 'catalogue-boot-data',
    configResolved(config) {
      base = config.base;
    },
    transformIndexHtml() {
      const boot = {
        base,
        version: '0.1.0-alpha',
        date: buildDate(),
        sha: commit(),
        overlay: readOverlay(),
      };
      return [
        {
          tag: 'script',
          attrs: { type: 'application/json', id: 'catalogue-boot' },
          children: JSON.stringify(boot).replace(/</g, '\\u003c'),
          injectTo: 'head',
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
  preview: {
    // A strict policy here finds a build that needs more than its own origin.
    headers: {
      'Content-Security-Policy':
        "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self'; media-src 'self'; frame-ancestors 'self'",
    },
  },
});
