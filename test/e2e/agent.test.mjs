// Agent mode run from a terminal: what a person sees, and what an agent harness
// that opens a pseudo-terminal sees. test/integration/headless.test.mjs runs the
// same commands through pipes. In a terminal stdout and stderr share one screen,
// so these read text off it. Needs the registry.

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { E2E_SKIP, EOF, startNui as startTerminal, closeTerminals, screenOf, exitCodeOf, lastLineIndex } from '../terminal.mjs';
import {
  FIXTURES_DIR, NUI_ENV, stageFixture, stageProject, stageUnlandedPin, planOf, applyFix,
} from '../fixture-helpers.mjs';
import { execNpm } from '../../src/npm.js';
import { STDIN_PLAN_HINT } from '../../src/summary.js';

/** @import { PlanDocument } from '../../src/types.js' */

/** @type {string[]} */
const dirs = [];
afterEach(async (context) => {
  await closeTerminals(context);
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

// left-pad's last release, 1.3.0, is from 2018, so Range on 1.0.0 stays put.
const LEFT_PAD = { name: 'e2e', version: '1.0.0', private: true, dependencies: { 'left-pad': '1.0.0' } };

/**
 * nui in a terminal wide enough that nothing asserted on wraps: tui-test reads a
 * wrapped line back as two, and a plan's widest line is over 200 columns.
 *
 * @param {string} dir
 * @param {string[]} args
 * @param {{ env?: Record<string, string> }} [options]
 */
const startNui = (dir, args, { env } = {}) => startTerminal(dir, args, { cols: 250, env });

/** @param {string} dir */
const track = (dir) => (dirs.push(dir), dir);
const readManifest = (/** @type {string} */ dir) => readFile(path.join(dir, 'package.json'), 'utf8');

/**
 * Write the plan beside the project, for `--apply plan.json`.
 *
 * @param {string} dir
 * @param {PlanDocument} plan
 */
async function writePlan(dir, plan) {
  await writeFile(path.join(dir, 'plan.json'), `${JSON.stringify(plan, null, 2)}\n`);
  return 'plan.json';
}

/** The left-pad project's plan with Range picked. */
async function leftPadAtRange() {
  const dir = track(await stageProject(LEFT_PAD));
  const plan = await planOf(dir);
  plan.packages[0].choice = 'range';
  return { dir, plan };
}

// npm can't reach a registry: the port is closed and nothing is cached. nui's
// own lookups go to registry.npmjs.org whatever npm is configured with
// (src/registry.js), so the plan still recomputes and only the install fails.
async function unreachableRegistry() {
  const cache = track(await mkdtemp(path.join(tmpdir(), 'nui-empty-cache-')));
  return { npm_config_registry: 'http://127.0.0.1:9', npm_config_fetch_retries: '0', npm_config_fetch_timeout: '2000', npm_config_cache: cache };
}

/**
 * Every line of the screen from the first `{` to the last `}`: a JSON document
 * printed to the terminal, with whatever came after it (the exit code) left out.
 *
 * @param {string} screen
 */
function jsonOnScreen(screen) {
  const lines = screen.split('\n');
  const start = lines.findIndex((l) => l.startsWith('{'));
  const end = lastLineIndex(lines, (l) => l.startsWith('}'));
  return JSON.parse(lines.slice(start, end + 1).join('\n'));
}

describe('agent mode in a terminal', { skip: E2E_SKIP }, () => {
  it('--json prints the plan, not the TUI, when stdin is a terminal', async () => {
    const dir = track(await stageProject(LEFT_PAD));
    const t = await startNui(dir, ['--json']);

    assert.equal(await exitCodeOf(t), 0);
    const screen = await screenOf(t);
    assert.doesNotMatch(screen, /Pick the packages/);
    /** @type {PlanDocument} */
    const plan = jsonOnScreen(screen);
    const piped = await planOf(dir);
    assert.equal(plan.fingerprint, piped.fingerprint);
    assert.deepEqual(plan.packages, piped.packages);
  });

  it('--apply --dry-run prints what it would write, and writes nothing', async () => {
    const dir = track(await stageFixture(path.join(FIXTURES_DIR, 'stale-transitive-minimatch')));
    const before = await readManifest(dir);
    const file = await writePlan(dir, applyFix(await planOf(dir)));
    const t = await startNui(dir, ['--apply', file, '--dry-run']);

    assert.equal(await exitCodeOf(t), 0);
    const screen = await screenOf(t);
    assert.match(screen, /brace-expansion/);
    assert.match(screen, /Dry run: nothing was written\. Only the install shows whether npm applies the pins\./);
    assert.equal(await readManifest(dir), before);
  });

  it('--apply runs npm install in the terminal, then prints the summary', async () => {
    const { dir, plan } = await leftPadAtRange();
    const file = await writePlan(dir, plan);
    const t = await startNui(dir, ['--apply', file]);

    assert.equal(await exitCodeOf(t), 0);
    assert.match(await screenOf(t), /(added|up to date)[\s\S]*left-pad {2}1\.0\.0 → 1\.3\.0/);
    const lock = JSON.parse(await readFile(path.join(dir, 'package-lock.json'), 'utf8'));
    assert.equal(lock.packages['node_modules/left-pad'].version, '1.3.0');
  });

  it("exits 3, naming the pin and its route, when a pin doesn't land", async () => {
    const dir = track(await stageUnlandedPin());
    const plan = await planOf(dir);
    const qs = plan.vulnerabilities.find((v) => v.name === 'qs');
    assert.ok(qs && qs.fix === 'global', `qs should offer a global pin: ${JSON.stringify(qs)}`);
    qs.apply = true;
    const t = await startNui(dir, ['--apply', await writePlan(dir, plan)]);

    assert.equal(await exitCodeOf(t), 3);
    const screen = await screenOf(t);
    assert.match(screen, /qs/);
    assert.match(screen, /npm update qs/);
  });

  it('exits 4 when npm install fails after writing package.json', async () => {
    const { dir, plan } = await leftPadAtRange();
    const file = await writePlan(dir, plan);
    const t = await startNui(dir, ['--apply', file], { env: await unreachableRegistry() });

    assert.equal(await exitCodeOf(t), 4);
    assert.match(await screenOf(t), /npm install failed with exit code \d+\. package\.json was written, so run it again once the error is fixed\./);
    assert.match(await readManifest(dir), /"left-pad": "1\.3\.0"/);
  });

  // The fixture's own pin, 1.1.16, is inside today's advisory, so the plan offers
  // another version. Pinning the manifest to that version gives a plan whose
  // only fix is already in package.json, which the lockfile doesn't reflect.
  it('exits 4 without claiming a write when the pins were already present', async () => {
    const dir = track(await stageFixture(path.join(FIXTURES_DIR, 'unapplied-override-toplevel')));
    const offered = (await planOf(dir)).vulnerabilities.find((v) => v.name === 'brace-expansion');
    assert.ok(offered && offered.fix === 'global' && offered.version, JSON.stringify(offered));
    const manifest = JSON.parse(await readManifest(dir));
    manifest.overrides['brace-expansion'] = offered.version;
    await writeFile(path.join(dir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    const before = await readManifest(dir);
    const file = await writePlan(dir, applyFix(await planOf(dir)));
    const t = await startNui(dir, ['--apply', file], { env: await unreachableRegistry() });

    assert.equal(await exitCodeOf(t), 4);
    const screen = await screenOf(t);
    assert.match(screen, /These pins were already in package\.json, so nothing was written\.[\s\S]*npm install failed with exit code \d+\. Run it again once the error is fixed\./);
    assert.doesNotMatch(screen, /package\.json was written/);
    assert.equal(await readManifest(dir), before);
  });

  it('--apply - says how to end the plan, then applies what was typed', async () => {
    const { dir, plan } = await leftPadAtRange();
    const t = await startNui(dir, ['--apply', '-', '--no-install']);
    await t.getByText(STDIN_PLAN_HINT).wait();

    // Line by line, as a paste arrives: a terminal reading a line at a time
    // holds at most 1024 bytes of one.
    for (const line of JSON.stringify(plan, null, 2).split('\n')) {
      assert.ok(Buffer.byteLength(line) < 1024, `a plan line too long to type: ${line.length} bytes`);
      await t.type(line);
      await t.press('Enter');
    }
    await t.press(...EOF);

    assert.equal(await exitCodeOf(t), 0);
    assert.match(await screenOf(t), /left-pad {2}1\.0\.0 → 1\.3\.0/);
    assert.match(await readManifest(dir), /"left-pad": "1\.3\.0"/);
  });

  it('--apply - --json says how to end the plan too, on stderr', async () => {
    const { dir } = await leftPadAtRange();
    const t = await startNui(dir, ['--apply', '-', '--json']);
    await t.getByText(STDIN_PLAN_HINT).wait();

    await t.press(...EOF);

    // Not parsed: the terminal echoes Ctrl+D as "^D" and two backspaces, and the
    // document's "{" lands on that line.
    assert.equal(await exitCodeOf(t), 1);
    const screen = await screenOf(t);
    assert.match(screen, /"schema": "upgrade-interactive\/result@1",\n {2}"ok": false/);
    assert.match(screen, /It isn't valid JSON/);
  });

  describe('the ignored-config note names only the settings the run uses', () => {
    // The root has no config block; packages/a's would turn off all three.
    async function workspace() {
      const dir = track(await stageProject({ name: 'e2e-workspaces', private: true, workspaces: ['packages/*'] }, {
        'packages/a/package.json': `${JSON.stringify(
          { name: 'a', version: '1.0.0', dependencies: { 'left-pad': '1.0.0' }, 'upgrade-interactive': { install: false, audit: false, section: false } },
          null,
          2
        )}\n`,
      }));
      await execNpm(['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: dir, env: NUI_ENV, timeout: 120000 });
      return dir;
    }
    const NOTE = /ignoring "upgrade-interactive" in packages\/a\/package\.json \(([^)]*)\)/g;
    const named = (/** @type {string} */ screen) => [...screen.matchAll(NOTE)].map((m) => m[1]);

    it('--json: audit', async () => {
      const dir = await workspace();
      const t = await startNui(dir, ['--json']);

      assert.equal(await exitCodeOf(t), 0);
      assert.deepEqual(named(await screenOf(t)), ['audit']);
    });

    it('--apply: install', async () => {
      const dir = await workspace();
      const file = await writePlan(dir, await planOf(dir));
      const t = await startNui(dir, ['--apply', file]);

      assert.equal(await exitCodeOf(t), 0);
      assert.deepEqual(named(await screenOf(t)), ['install']);
    });

    it('--apply --dry-run: nothing', async () => {
      const dir = await workspace();
      const file = await writePlan(dir, await planOf(dir));
      const t = await startNui(dir, ['--apply', file, '--dry-run']);

      assert.equal(await exitCodeOf(t), 0);
      assert.match(await screenOf(t), /No changes in the plan\./);
      assert.deepEqual(named(await screenOf(t)), []);
    });
  });
});
