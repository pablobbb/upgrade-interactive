// Agent mode end to end: `nui --json` and `nui --apply`, spawned with no TTY, as
// an agent's shell runs them. Needs the registry: suggestions, the audit and the
// install are all live.

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, rm, chmod, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { execNpm } from '../../src/npm.js';
import { decodePlanText } from '../../src/plan.js';
import { loadManifest, applyUpgrades } from '../../src/package-file.js';
import { loadInstalledVersions } from '../../src/lockfile.js';
import { computeVulnerabilities } from '../../src/vulnerabilities.js';
import { bulkColumn } from '../../src/components/rows.js';
import { FIXTURES_DIR, stageFixture, overridesFromVulns } from '../fixture-helpers.mjs';
import { suggestionFixture } from '../typed-fixtures.mjs';

/** @import { PlanDocument, PlanPackage, ResultDocument } from '../../src/types.js' */

const CLI = fileURLToPath(new URL('../../src/cli.js', import.meta.url));
const README = fileURLToPath(new URL('../../README.md', import.meta.url));
const env = { ...process.env, ASDF_NODEJS_VERSION: process.versions.node };

/** @type {string[]} */
const dirs = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

/**
 * Run nui with no terminal: stdin is a pipe (or closed), stdout and stderr are
 * collected apart.
 *
 * @param {string} cwd
 * @param {string[]} args
 * @param {string} [input]
 * @returns {Promise<{ code: number | null, stdout: string, stderr: string }>}
 */
function nui(cwd, args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (d) => (stdout += d));
    child.stderr.setEncoding('utf8').on('data', (d) => (stderr += d));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(input ?? '');
  });
}

/** @param {string} name */
async function staged(name) {
  const work = await stageFixture(path.join(FIXTURES_DIR, name));
  dirs.push(work);
  return work;
}

/**
 * @param {string} work
 * @returns {Promise<PlanDocument>}
 */
async function planOf(work) {
  const { code, stdout, stderr } = await nui(work, ['--json']);
  assert.equal(code, 0, stderr);
  return JSON.parse(stdout);
}

// The fix each fixture was built around. Only that one: against today's
// registry a fixture can flag more, and two of those pins together can be a
// layout the writer refuses, as the TUI would.
const FIXED = 'brace-expansion';

/** @param {PlanDocument} plan */
function applyFix(plan) {
  const v = plan.vulnerabilities.find((x) => x.name === FIXED);
  assert.ok(v && (v.fix === 'global' || v.fix === 'scoped'), `${FIXED} should offer a pin: ${JSON.stringify(v)}`);
  v.apply = true;
  return plan;
}

const readManifest = (/** @type {string} */ dir) => readFile(path.join(dir, 'package.json'), 'utf8');

describe('nui --json', () => {
  it('prints one JSON plan on stdout, and nothing else', async () => {
    const work = await staged('stale-transitive-minimatch');

    const { code, stdout } = await nui(work, ['--json']);

    assert.equal(code, 0);
    const plan = JSON.parse(stdout);
    assert.equal(plan.schema, 'upgrade-interactive/plan@1');
    assert.deepEqual(plan.scope, { workspaces: true, filter: [], audit: true });
    assert.match(plan.fingerprint, /^sha256:[0-9a-f]{64}$/);
    assert.ok(['ok', 'offline'].includes(plan.audit));
    for (const key of ['packages', 'vulnerabilities', 'unusedOverrides', 'overridesNotInEffect', 'notes']) {
      assert.ok(Array.isArray(plan[key]), key);
    }
  });

  it('prints errors as JSON too, so an agent never parses prose', async () => {
    const work = await staged('stale-transitive-minimatch');

    for (const args of [['--json', '--dryrun'], ['--json', '--apply', 'missing.json'], ['--json', '-w', 'nothing-matches']]) {
      const { code, stdout } = await nui(work, args);
      assert.equal(code, 1, args.join(' '));
      const doc = JSON.parse(stdout);
      assert.equal(doc.schema, 'upgrade-interactive/result@1');
      assert.equal(doc.ok, false);
      assert.equal(typeof doc.error, 'string');
    }
  });

  it('points a run with no terminal at --json and --apply', async () => {
    const work = await staged('stale-transitive-minimatch');

    const { code, stderr } = await nui(work, []);

    assert.equal(code, 1);
    assert.match(stderr, /requires an interactive terminal/);
    assert.match(stderr, /nui --json prints a plan, and nui --apply <file> applies it/);
  });
});

describe('nui --apply', () => {
  it('writes nothing for an unedited plan', async () => {
    const work = await staged('stale-transitive-minimatch');
    const before = await readManifest(work);
    const plan = await planOf(work);

    const { code, stdout } = await nui(work, ['--apply', '-', '--no-install', '--json'], JSON.stringify(plan));

    assert.equal(code, 0);
    const result = JSON.parse(stdout);
    assert.deepEqual([result.applied, result.overrides, result.removed], [[], [], []]);
    assert.equal(await readManifest(work), before);
  });

  it('leaves package.json byte-identical on a dry run', async () => {
    const work = await staged('stale-transitive-minimatch');
    const before = await readManifest(work);
    const plan = applyFix(await planOf(work));
    const file = path.join(work, 'plan.json');
    await writeFile(file, JSON.stringify(plan));

    const { code, stdout } = await nui(work, ['--apply', file, '--dry-run', '--json']);

    assert.equal(code, 0);
    const result = /** @type {Extract<ResultDocument, { ok: true }>} */ (JSON.parse(stdout));
    assert.equal(result.dryRun, true);
    assert.match(result.notes.join('\n'), /Only the install shows whether npm applies the pins/);
    assert.ok(result.overrides.length + result.applied.length > 0, 'the dry run reports what it would write');
    assert.equal(await readManifest(work), before);
  });

  // The same pins the TUI's pickers stage by default, from the same live audit.
  for (const name of ['stale-transitive-minimatch', 'single-version-global']) {
    it(`writes exactly what o then Enter writes (${name})`, async () => {
      const viaCli = await staged(name);
      const inProcess = await staged(name);
      const plan = applyFix(await planOf(viaCli));

      const { code, stderr } = await nui(viaCli, ['--apply', '-', '--no-install'], JSON.stringify(plan));
      assert.equal(code, 0, stderr);

      const manifest = await loadManifest(inProcess);
      const { vulns } = await computeVulnerabilities({
        descriptors: manifest.descriptors,
        installed: await loadInstalledVersions(inProcess),
        overrides: manifest.json.overrides || {},
        manifestPaths: [''],
      });
      await applyUpgrades(manifest, new Map(), overridesFromVulns(new Map([...vulns].filter(([n]) => n === FIXED))));

      assert.equal(await readManifest(viaCli), await readManifest(inProcess));
    });
  }

  it('refuses a plan once the project has changed, and writes nothing', async () => {
    const work = await staged('stale-transitive-minimatch');
    const plan = applyFix(await planOf(work));
    const json = JSON.parse(await readManifest(work));
    json.description = 'edited after the plan';
    await writeFile(path.join(work, 'package.json'), `${JSON.stringify(json, null, 2)}\n`);
    const before = await readManifest(work);

    const { code, stdout } = await nui(work, ['--apply', '-', '--json'], JSON.stringify(plan));

    assert.equal(code, 1);
    assert.deepEqual(JSON.parse(stdout).problems, [
      'The project changed since the plan was made (package.json or package-lock.json); re-run nui --json.',
    ]);
    assert.equal(await readManifest(work), before);
  });

  // A workspace reaches co-body, which locked qs before its fix. On every npm
  // measured (10.8.2 to 12.2.3), `npm install` leaves a locked copy only a
  // workspace reaches where it is (docs/2026-12-16-spike-npm-releases.md), so the
  // pin can't land, and the run must say so rather than end as if it worked.
  it("exits 3 when a pin doesn't land, with the copy and its route in the result", async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'nui-headless-'));
    dirs.push(root);
    await writeFile(path.join(root, '.tool-versions'), `nodejs ${process.versions.node}\n`);
    await writeFile(path.join(root, 'package.json'), `${JSON.stringify({ name: 'headless', private: true, workspaces: ['packages/*'] }, null, 2)}\n`);
    await mkdir(path.join(root, 'packages', 'a'), { recursive: true });
    await writeFile(
      path.join(root, 'packages', 'a', 'package.json'),
      `${JSON.stringify({ name: 'a', version: '1.0.0', dependencies: { 'co-body': '6.2.0' } }, null, 2)}\n`
    );
    await execNpm(['install', '--before=2026-10-01', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: root, env, timeout: 120000 });

    const plan = await planOf(root);
    const qs = plan.vulnerabilities.find((v) => v.name === 'qs');
    assert.ok(qs && qs.fix === 'global', `qs should offer a global pin: ${JSON.stringify(qs)}`);
    qs.apply = true;

    const { code, stdout } = await nui(root, ['--apply', '-', '--json'], JSON.stringify(plan));

    assert.equal(code, 3);
    const result = /** @type {Extract<ResultDocument, { ok: true }>} */ (JSON.parse(stdout));
    assert.equal(result.install?.code, 0);
    const gap = result.install?.notLanded.find((g) => g.name === 'qs');
    assert.ok(gap, JSON.stringify(result.install));
    assert.deepEqual(gap.copies.map((c) => c.version), ['6.16.0']);
    assert.match(gap.route, /npm update qs/);
  });
});

// What only a real npm, or a real shell, shows: the unit tests can't reach these.
describe('nui --apply against a real npm and shell', () => {
  /**
   * A temporary project with a lockfile-free root, run under asdf's Node.
   *
   * @param {Record<string, unknown>} manifest
   */
  async function project(manifest) {
    const root = await mkdtemp(path.join(tmpdir(), 'nui-headless-'));
    dirs.push(root);
    await writeFile(path.join(root, '.tool-versions'), `nodejs ${process.versions.node}\n`);
    await writeFile(path.join(root, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    return root;
  }

  // The out-of-memory killer, or a CI timeout. On Windows the tool runs the
  // npm-cli.js beside npm.cmd, so a stand-in on PATH can't take its place.
  it('exits 4 when npm install is killed by a signal', { skip: process.platform === 'win32' && 'npm is found another way on Windows' }, async () => {
    const work = await staged('single-version-global');
    const plan = applyFix(await planOf(work));
    const bin = await mkdtemp(path.join(tmpdir(), 'nui-fake-npm-'));
    dirs.push(bin);
    const npm = path.join(bin, 'npm');
    await writeFile(npm, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo 11.13.0; exit 0; fi\nkill -9 $$\n');
    await chmod(npm, 0o755);

    const killed = { ...env, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}` };
    const child = spawn(process.execPath, [CLI, '--apply', '-', '--json'], { cwd: work, env: killed, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    child.stdout.setEncoding('utf8').on('data', (d) => (stdout += d));
    child.stdin.end(JSON.stringify(plan));
    const code = await new Promise((resolve) => child.on('close', resolve));

    assert.equal(code, 4, stdout);
    const result = /** @type {Extract<ResultDocument, { ok: true }>} */ (JSON.parse(stdout));
    assert.equal(result.install?.code, 137);
  });

  // npm writes no lockfile with package-lock=false, but the audit still flags
  // the declared range, so the plan holds a pin with nothing to read it back from.
  it('says nothing was checked when npm writes no lockfile', async () => {
    const root = await project({ name: 'no-lock', private: true, dependencies: { minimist: '1.2.0' } });
    await writeFile(path.join(root, '.npmrc'), 'package-lock=false\n');
    const plan = await planOf(root);
    const minimist = plan.vulnerabilities.find((v) => v.name === 'minimist');
    assert.ok(minimist && minimist.fix === 'global', `minimist should offer a pin: ${JSON.stringify(minimist)}`);
    minimist.apply = true;

    const { code, stdout, stderr } = await nui(root, ['--apply', '-', '--json'], JSON.stringify(plan));

    assert.equal(code, 0, stderr);
    const result = /** @type {Extract<ResultDocument, { ok: true }>} */ (JSON.parse(stdout));
    assert.equal(result.install?.code, 0);
    assert.equal(result.install?.checked, false);
    assert.match(result.notes.join('\n'), /no package-lock\.json to read/);
    await assert.rejects(access(path.join(root, 'package-lock.json')));
  });

  // Windows PowerShell 5.1's `>` decodes nui's output through the console's code
  // page, then writes UTF-16LE with a byte-order mark. A workspace path with an
  // accent has to survive both, in the scope and in an edited row.
  it('round-trips a plan through Windows PowerShell 5.1', { skip: process.platform !== 'win32' && 'needs Windows PowerShell' }, async () => {
    const root = await project({ name: 'ps', private: true, workspaces: ['packages/*'] });
    const ws = path.join(root, 'packages', 'café');
    await mkdir(ws, { recursive: true });
    await writeFile(path.join(ws, 'package.json'), `${JSON.stringify({ name: 'cafe', version: '1.0.0', dependencies: { ms: '^2.0.0' } }, null, 2)}\n`);
    await execNpm(['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: root, env, timeout: 120000 });
    const quote = (/** @type {string} */ s) => `'${s.replace(/'/g, "''")}'`;
    execFileSync('powershell', ['-NoProfile', '-Command', `& ${quote(process.execPath)} ${quote(CLI)} --json -w 'packages/café' > plan.json`], { cwd: root, env });

    const bytes = await readFile(path.join(root, 'plan.json'));
    assert.deepEqual([...bytes.subarray(0, 2)], [0xff, 0xfe], 'PowerShell 5.1 writes UTF-16LE with a byte-order mark');
    const plan = /** @type {PlanDocument} */ (JSON.parse(decodePlanText(bytes)));
    assert.deepEqual(plan.scope.filter, ['packages/café']);
    const row = plan.packages.find((p) => p.path === 'packages/café');
    assert.ok(row && row.options.range, JSON.stringify(plan.packages));
    row.choice = 'range';
    await writeFile(path.join(root, 'edited.json'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(JSON.stringify(plan), 'utf16le')]));

    const { code, stdout, stderr } = await nui(root, ['--apply', 'edited.json', '--dry-run', '--json']);

    assert.equal(code, 0, stderr);
    const result = /** @type {Extract<ResultDocument, { ok: true }>} */ (JSON.parse(stdout));
    assert.deepEqual(result.applied.map((a) => a.path), ['packages/café']);
  });
});

// The README's recipes, run as written: each must stage what the TUI's keys
// stage, and the README must carry them word for word.
describe('the README recipes', () => {
  /** @type {string | null} */
  let jq = null;
  try {
    execFileSync('jq', ['--version'], { stdio: 'ignore' });
    jq = 'jq';
  } catch {
    // Not installed: the recipes can't run here.
  }
  const RECIPES = {
    range: `jq '.packages |= map(.choice = if .options.range then "range" else "current" end)'`,
    latest: `jq '.packages |= map(.choice = if .options.latest then "latest" elif .options.range then "range" else "current" end)'`,
    fixes: `jq '.vulnerabilities |= map(.apply = (.fix == "global" or .fix == "scoped"))'`,
    audited: `jq -e '.audit == "ok" and (.unreachable | length == 0)'`,
    clean: `jq -e '[.vulnerabilities[] | select(.fix == "global" or .fix == "scoped" or .route)] | length == 0'`,
  };

  /**
   * @param {string} recipe  as the README writes it
   * @param {string} input
   */
  const run = (recipe, input) => {
    const args = [...recipe.matchAll(/'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2]).slice(1);
    try {
      return { code: 0, out: execFileSync(/** @type {string} */ (jq), args, { input, encoding: 'utf8' }) };
    } catch (err) {
      return { code: /** @type {{ status: number }} */ (err).status, out: '' };
    }
  };

  /** @param {PlanPackage} p */
  const suggestionsOf = (p) =>
    /** @type {const} */ (['current', 'range', 'latest']).map((key) =>
      suggestionFixture({ key, value: p.options[key], spans: p.options[key] ? [{ text: String(p.options[key]), color: null }] : [] })
    );

  it('appear in the README word for word', async () => {
    const readme = await readFile(README, 'utf8');
    for (const recipe of Object.values(RECIPES)) assert.ok(readme.includes(recipe), recipe);
  });

  it('pick what r, l and o then Enter pick', { skip: !jq && 'jq is not installed' }, async () => {
    const plan = await planOf(await staged('stale-transitive-minimatch'));
    const text = JSON.stringify(plan);

    for (const [recipe, key] of /** @type {const} */ ([[RECIPES.range, 'r'], [RECIPES.latest, 'l']])) {
      const edited = /** @type {PlanDocument} */ (JSON.parse(run(recipe, text).out));
      for (const p of edited.packages) {
        const col = bulkColumn(suggestionsOf(p), key);
        assert.equal(p.choice, ['current', 'range', 'latest'][col], `${key}: ${p.id}`);
      }
    }

    // Every row `o` opens a picker on; the specs those pins resolve to are the
    // pickers' defaults (the parity tests above and in test/unit/plan.test.mjs).
    const fixed = /** @type {PlanDocument} */ (JSON.parse(run(RECIPES.fixes, text).out));
    for (const v of fixed.vulnerabilities) assert.equal(v.apply, v.fix === 'global' || v.fix === 'scoped', v.name);

    assert.equal(run(RECIPES.audited, JSON.stringify({ ...plan, audit: 'ok' })).code, 0);
    assert.equal(run(RECIPES.audited, JSON.stringify({ ...plan, audit: 'offline' })).code, 1);
    assert.equal(run(RECIPES.audited, JSON.stringify({ ...plan, audit: 'ok', unreachable: ['left-pad'] })).code, 1);
    assert.equal(run(RECIPES.clean, JSON.stringify({ ...plan, vulnerabilities: [] })).code, 0);
    assert.equal(run(RECIPES.clean, text).code, plan.vulnerabilities.some((v) => v.fix === 'global' || v.fix === 'scoped' || v.route) ? 1 : 0);
  });
});
