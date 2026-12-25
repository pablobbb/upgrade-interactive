#!/usr/bin/env node
//
// Check that the built site's live demos start: serve _site/ (npm run
// build:site first), open it in headless Chrome, wait for the TUI demo to swap
// in with its first frame, then open the Agent / CI view and run --json and
// --apply --dry-run in the agent demo.
//
//   npm run check:site
//
// The bundle stubs Node built-ins for the browser, and some of src/ calls them
// as soon as it loads, so a change can build cleanly and still fail on the page.
// Only running it catches that. The CI `site` job runs this on every PR, since
// Pages itself only redeploys on a release or a site change.
//
// It drives Chrome over the DevTools protocol in real time rather than with
// --dump-dom: under --virtual-time-budget the demo's start-up keys stall at
// random, which says nothing about the page a visitor gets. Needs Node 22+ (the
// global WebSocket). Chrome is found on the usual macOS and Linux paths; set
// CHROME to override.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const site = path.join(root, '_site');
const EXPECTED = ['Pick the packages you want to upgrade', '❯ react', 'Override to a safe version', 'Unused overrides'];

const CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
];

/** @param {string} message */
function fail(message) {
  console.error(`check-site: ${message}`);
  process.exit(1);
}

if (typeof WebSocket === 'undefined') fail('needs Node 22 or later (the global WebSocket)');
const chrome = process.env.CHROME || CHROME_CANDIDATES.find((p) => existsSync(p));
if (!chrome || !existsSync(chrome)) fail(`no Chrome found (set CHROME). Tried:\n  ${CHROME_CANDIDATES.join('\n  ')}`);
if (!existsSync(path.join(site, 'demo.js'))) fail('no _site/demo.js; run npm run build:site first');

// --- serve _site/ -------------------------------------------------------------

/** @type {Record<string, string>} */
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.png': 'image/png', '.css': 'text/css' };
const server = http.createServer(async (req, res) => {
  const pathname = decodeURIComponent(new URL(req.url || '/', 'http://localhost').pathname);
  const file = path.join(site, pathname.endsWith('/') ? `${pathname}index.html` : pathname);
  if (!file.startsWith(site + path.sep)) return void res.writeHead(403).end();
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' }).end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
const address = server.address();
const url = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/`;

// --- Chrome over the DevTools protocol ----------------------------------------

const profile = await mkdtemp(path.join(os.tmpdir(), 'nui-check-site-'));
const browser = spawn(
  chrome,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--no-first-run',
    `--user-data-dir=${profile}`,
    '--remote-debugging-port=0',
    // Tall enough that the screenshot, and so the demo's loader, is on screen.
    '--window-size=1280,1000',
    'about:blank',
  ],
  { stdio: ['ignore', 'ignore', 'pipe'] }
);

/** @type {string[]} */
const pageErrors = [];
let exitCode = 1;
try {
  const endpoint = await new Promise((resolve, reject) => {
    let log = '';
    const timer = setTimeout(() => reject(new Error(`Chrome did not start:\n${log}`)), 30000);
    browser.stderr.on('data', (chunk) => {
      log += chunk;
      const match = log.match(/DevTools listening on (ws:\/\/\S+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    browser.on('exit', () => reject(new Error(`Chrome exited:\n${log}`)));
  });

  const ws = new WebSocket(endpoint);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve);
    ws.addEventListener('error', reject);
  });
  let nextId = 0;
  /** @type {Map<number, (msg: any) => void>} */
  const pending = new Map();
  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(String(event.data));
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)?.(msg);
      pending.delete(msg.id);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      pageErrors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
    } else if (msg.method === 'Runtime.consoleAPICalled' && ['warning', 'error'].includes(msg.params.type)) {
      pageErrors.push(msg.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
    }
  });
  /**
   * @param {string} method
   * @param {Record<string, unknown>} [params]
   * @param {string} [sessionId]
   * @returns {Promise<any>}
   */
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, (msg) => (msg.error ? reject(new Error(`${method}: ${msg.error.message}`)) : resolve(msg.result)));
      ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });

  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Runtime.enable', {}, sessionId);
  await send('Page.navigate', { url }, sessionId);
  /** @param {string} expression */
  const evaluate = async (expression) =>
    (await send('Runtime.evaluate', { expression, returnByValue: true }, sessionId)).result.value;

  const deadline = Date.now() + 30000;
  let ready = false;
  while (Date.now() < deadline) {
    ready = await evaluate(`document.documentElement.dataset.demo === 'ready'`).catch(() => false);
    if (ready) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!ready) {
    const errors = pageErrors.length ? `\npage errors:\n  ${pageErrors.join('\n  ')}` : '';
    throw new Error(`the live demo did not start within 30s, so the page still shows the screenshot${errors}`);
  }
  const text = await evaluate(`document.querySelector('.term-screen').textContent`);
  const missing = EXPECTED.filter((s) => !String(text).includes(s));
  if (missing.length > 0) throw new Error(`the demo's first frame is missing ${missing.map((s) => `"${s}"`).join(', ')}:\n${text}`);
  console.log('check-site: the live TUI demo starts and opens on the screenshot frame');

  // The agent demo: --json, then --apply --dry-run of the unedited plan.
  await send('Page.navigate', { url: `${url}#agent` }, sessionId);
  /** @param {string} expression @param {string} what */
  const waitFor = async (expression, what) => {
    const until = Date.now() + 30000;
    while (Date.now() < until) {
      if (await evaluate(expression).catch(() => false)) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const errors = pageErrors.length ? `\npage errors:\n  ${pageErrors.join('\n  ')}` : '';
    throw new Error(`the agent demo: no ${what} within 30s${errors}`);
  };
  await waitFor(`document.documentElement.dataset.agentDemo === 'ready'`, 'demo');
  /** @param {number} step */
  const runStep = async (step) => {
    await evaluate(`document.querySelectorAll('.agent-run')[${step}].click()`);
    await waitFor(`/exit \\d/.test(document.querySelectorAll('.agent-out')[${step}].textContent)`, `output from step ${step + 1}`);
    return String(await evaluate(`document.querySelectorAll('.agent-out')[${step}].textContent`));
  };
  const report = await runStep(0);
  const plan = JSON.parse(String(await evaluate(`document.querySelector('.agent-editor').value`)));
  if (!/exit 0/.test(report) || plan.schema !== 'upgrade-interactive/plan@1' || !/^sha256:[0-9a-f]{64}$/.test(plan.fingerprint)) {
    throw new Error(`--json in the agent demo didn't produce a plan:\n${report}`);
  }
  const dryRun = await runStep(1);
  if (!/No changes in the plan\./.test(dryRun) || !/exit 0/.test(dryRun)) {
    throw new Error(`--apply --dry-run of the unedited plan in the agent demo:\n${dryRun}`);
  }
  ws.close();
  console.log('check-site: the agent demo runs --json and --apply --dry-run');
  exitCode = 0;
} catch (err) {
  console.error(`check-site: ${err instanceof Error ? err.message : err}`);
} finally {
  browser.kill();
  server.close();
  await rm(profile, { recursive: true, force: true }).catch(() => {});
}
process.exit(exitCode);
