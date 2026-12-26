#!/usr/bin/env node
//
// Assemble the GitHub Pages site in _site/:
//
//   npm run build:site
//
// - everything in site/ except the demo's sources (site/demo/),
// - the README screenshot (assets/ keeps the only copy in the repo),
// - demo.js: site/demo/main.js bundled for the browser, the live TUI, and
//   agent-demo.js: site/demo/agent.js, the runnable --json / --apply round
//   trip. Both are the real code from src/ plus the shims in site/demo/shims/
//   for the Node built-ins it imports, so the live demos on the page are the
//   code npm ships.
//
// .github/workflows/pages.yml deploys what this writes, and the CI `site` job
// builds it and checks in headless Chrome that both demos start.

import { build } from 'esbuild';
import { copyFile, cp, mkdir, rm, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const site = path.join(root, 'site');
const out = path.join(root, '_site');
const shims = path.join(site, 'demo', 'shims');

// demo.js is loaded on every visit, in place of a 190 KB image. A jump past this
// means something heavy got pulled in (Ink's devtools, say), not growth.
const GZIP_BUDGET = 250 * 1024;

// Each Node built-in the bundles reach, and its browser stand-in. One missing
// here fails the build ("Could not resolve"), which is the point: a new import
// in src/ should be looked at, not silently stubbed.
/** @type {Record<string, string>} */
const BUILTINS = {
  process: 'process.js',
  events: 'events.js',
  stream: 'stream.js',
  buffer: 'buffer.js',
  path: 'path.js',
  url: 'url.js',
  assert: 'assert.js',
  fs: 'fs.js',
  'fs/promises': 'fs.js',
  crypto: 'crypto.js',
  child_process: 'unavailable.js',
  os: 'unavailable.js',
  util: 'unavailable.js',
  module: 'unavailable.js',
};

/** @type {import('esbuild').Plugin} */
const browserShims = {
  name: 'browser-shims',
  setup(b) {
    b.onResolve({ filter: /^(node:)?[a-z_]+(\/[a-z_]+)?$/ }, (args) => {
      const shim = BUILTINS[args.path.replace(/^node:/, '')];
      return shim ? { path: path.join(shims, shim) } : undefined;
    });
    // chalk picks its colour support through a package.json "imports" alias.
    b.onResolve({ filter: /^#supports-color$/ }, () => ({ path: path.join(shims, 'supports-color.js') }));
    // Ink loads its devtools only when DEV=true; never in the demo.
    b.onResolve({ filter: /\/devtools\.js$/ }, (args) =>
      args.importer.includes(`${path.sep}ink${path.sep}`) ? { path: path.join(shims, 'empty.js') } : undefined
    );
  },
};

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const demoSources = path.join(site, 'demo');
await cp(site, out, { recursive: true, filter: (src) => src !== demoSources && !src.startsWith(demoSources + path.sep) });
await copyFile(path.join(root, 'assets', 'screenshot.png'), path.join(out, 'screenshot.png'));

await build({
  entryPoints: [
    { in: path.join(site, 'demo', 'main.js'), out: 'demo' },
    { in: path.join(site, 'demo', 'agent.js'), out: 'agent-demo' },
  ],
  outdir: out,
  bundle: true,
  format: 'esm', // yoga-layout loads its wasm with a top-level await
  platform: 'browser',
  target: 'es2022',
  minify: true,
  legalComments: 'eof',
  define: { 'process.env.NODE_ENV': '"production"', global: 'globalThis' },
  inject: [path.join(shims, 'process-global.js')],
  plugins: [browserShims],
  logLevel: 'warning',
});

const kb = (/** @type {number} */ n) => `${Math.round(n / 1024)} KB`;
let over = false;
for (const name of ['demo.js', 'agent-demo.js']) {
  const bundle = await readFile(path.join(out, name));
  const gzipped = gzipSync(bundle, { level: 9 }).length;
  console.log(`_site/${name}: ${kb(bundle.length)}, ${kb(gzipped)} gzipped`);
  if (gzipped > GZIP_BUDGET) {
    console.error(`build-site: ${name} is ${kb(gzipped)} gzipped, over the ${kb(GZIP_BUDGET)} budget`);
    over = true;
  }
}
if (over) process.exit(1);
