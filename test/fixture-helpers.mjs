// Shared helpers for the real-world fixture tests (test/fixtures/*).
//
// Fixtures store their manifest/lockfile as `manifest.json` / `lock.json` rather
// than the canonical `package.json` / `package-lock.json`, so a deliberately
// vulnerable lockfile doesn't trip repo-wide scanners (Dependabot alerts, npm
// audit, IDE npm tooling). Everything here stages a fixture into a throwaway temp
// dir under the real names before the loaders touch it.

import { readFile, readdir, mkdtemp, mkdir, copyFile, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import semver from 'semver';
import { execNpm } from '../src/npm.js';
import { loadManifest, loadProject } from '../src/package-file.js';
import { loadInstalledVersions } from '../src/lockfile.js';
import { computeVulnerabilities } from '../src/vulnerabilities.js';
import { defaultOverrideSelection } from '../src/override-select.js';
import { fetchSuggestions } from '../src/semver-suggest.js';
import { buildReport } from '../src/report.js';

/**
 * @import {
 *   Advisory, BulkAdvisories, OverrideSpec, PackageMeta, PlanDocument, RemovableOverride, Vuln,
 * } from '../src/types.js'
 */

/**
 * A fixture's frozen registry: `registry.snapshot.json`.
 * @typedef {{ meta: Record<string, PackageMeta>, advisories: Record<string, Advisory[]> }} RegistrySnapshot
 */

export const FIXTURES_DIR = fileURLToPath(new URL('./fixtures/', import.meta.url));

/**
 * Parsed JSON, typed by the caller (annotate the variable it lands in).
 * @param {string} file
 * @returns {Promise<any>}
 */
export async function readJson(file) {
  return JSON.parse(await readFile(file, 'utf8'));
}

export async function listFixtures() {
  const entries = await readdir(FIXTURES_DIR, { withFileTypes: true });
  return entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
}

// A registry double backed by a fixture's frozen snapshot (real published
// versions + real advisories), so tests are offline and deterministic.
/** @param {RegistrySnapshot} snapshot */
export function stubFromSnapshot(snapshot) {
  return {
    /** @param {string} name */
    fetchPackageMeta: async (name) => snapshot.meta[name] || null,
    /**
     * @param {Record<string, Iterable<string>>} versionsByName
     * @returns {Promise<BulkAdvisories>}
     */
    fetchBulkAdvisories: async (versionsByName) => {
      /** @type {Map<string, Advisory[]>} */
      const advisories = new Map();
      for (const [name, versions] of Object.entries(versionsByName)) {
        const matching = (snapshot.advisories[name] || []).filter((a) =>
          [...versions].some((v) => semver.satisfies(v, a.vulnerable_versions, { includePrerelease: true }))
        );
        if (matching.length > 0) advisories.set(name, matching);
      }
      return { ok: true, advisories };
    },
  };
}

// Turn the audit result into the `overrides` map applyUpgrades expects, choosing
// exactly the defaults the UI's pickers stage — via `defaultOverrideSelection`,
// the same helper the pickers use for their initial state, so the fixtures
// assert against the real default rather than a copy that could drift from it.
/** @param {Map<string, Vuln>} vulns */
export function overridesFromVulns(vulns) {
  /** @type {Record<string, OverrideSpec>} */
  const overrides = {};
  for (const [name, vuln] of vulns) {
    const spec = defaultOverrideSelection(vuln);
    if (spec != null) overrides[name] = spec;
  }
  return overrides;
}

// Copy a fixture into a fresh temp dir under the canonical filenames. Also drops
// a `.tool-versions` pinned to the running Node so `npm` works when the tests run
// under a version manager (asdf) in an otherwise unpinned temp dir; harmless in
// CI, which has no version manager.
/** @param {string} fixtureDir */
export async function stageFixture(fixtureDir) {
  const work = await mkdtemp(path.join(tmpdir(), 'nui-fixture-'));
  await copyFile(path.join(fixtureDir, 'manifest.json'), path.join(work, 'package.json'));
  await copyFile(path.join(fixtureDir, 'lock.json'), path.join(work, 'package-lock.json'));
  await writeFile(path.join(work, '.tool-versions'), `nodejs ${process.versions.node}\n`, 'utf8');
  return work;
}

// A throwaway project from a manifest, with the same `.tool-versions` as
// stageFixture. `files` are written beside it, keyed by relative path.
/**
 * @param {Record<string, unknown>} manifest
 * @param {Record<string, string>} [files]
 */
export async function stageProject(manifest, files = {}) {
  const work = await mkdtemp(path.join(tmpdir(), 'nui-project-'));
  await writeFile(path.join(work, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  await writeFile(path.join(work, '.tool-versions'), `nodejs ${process.versions.node}\n`, 'utf8');
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(work, rel)), { recursive: true });
    await writeFile(path.join(work, rel), text, 'utf8');
  }
  return work;
}

// The override names the tool would offer to drop (the `x` removal flow): every
// existing override flagged dead or redundant. Kept (unverifiable / still-needed)
// overrides are never in this map, so they survive.
/** @param {Map<string, RemovableOverride> | null | undefined} removableOverrides */
export function removalsFromRemovable(removableOverrides) {
  return removableOverrides ? [...removableOverrides.keys()] : [];
}

// Run load -> audit against a staged working copy, returning the loaded manifest,
// the computed vulns, the removable existing overrides, and the overrides the
// installed tree never applied, so callers can build + apply both additions and
// removals and assert on what npm's own resolution left un-honoured.
/**
 * @param {string} work
 * @param {RegistrySnapshot} snapshot
 */
export async function auditFixture(work, snapshot) {
  const manifest = await loadManifest(work);
  // Every fixture is a single-package project, so the root is the only manifest
  // — the same value cli.js computes via manifestPathsOf for a standalone run.
  const manifestPaths = [''];
  const installed = await loadInstalledVersions(work);
  const { vulns, removableOverrides, unappliedOverrides } = await computeVulnerabilities(
    {
      descriptors: manifest.descriptors,
      installed,
      overrides: manifest.json.overrides || {},
      manifestPaths,
    },
    stubFromSnapshot(snapshot)
  );
  return { manifest, installed, vulns, removableOverrides, unappliedOverrides };
}

// Agent mode's report on a staged working copy, offline: suggestions and the
// audit both read the fixture's frozen registry, and npm's release is fixed.
// Returns the report and the deps that built it, so a test can rebuild it the
// same way (src/plan.js recomputes the report on apply).
/**
 * @param {string} work
 * @param {RegistrySnapshot} snapshot
 */
export async function reportFixture(work, snapshot) {
  const stub = stubFromSnapshot(snapshot);
  const deps = {
    /** @param {import('../src/types.js').Descriptor} d */
    loadSuggestions: (d) => fetchSuggestions(d, { fetchPackageMeta: stub.fetchPackageMeta }),
    /** @param {import('../src/types.js').AuditArgs} args */
    runAudit: async ({ cwd, descriptors, overrides, manifestPaths }) =>
      computeVulnerabilities({ descriptors, installed: await loadInstalledVersions(cwd), overrides, manifestPaths }, stub),
    npmVersion: async () => '11.13.0',
  };
  const scope = { workspaces: true, filter: [], audit: true };
  const project = await loadProject(work, scope);
  return { report: await buildReport(project, { audit: true, scope }, deps), deps };
}

// ---------------------------------------------------------------------------
// Agent mode, run as a script runs it: shared by test/integration/headless.test.mjs
// and the terminal suites in test/e2e/.

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));

/** nui's environment: this process's, with npm found under asdf in a staged project. */
export const NUI_ENV = { ...process.env, ASDF_NODEJS_VERSION: process.versions.node };

/**
 * Run nui with no terminal: stdin is a pipe (or closed), stdout and stderr are
 * collected apart.
 *
 * @param {string} cwd
 * @param {string[]} args
 * @param {string} [input]
 * @returns {Promise<{ code: number | null, stdout: string, stderr: string }>}
 */
export function nui(cwd, args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd, env: NUI_ENV, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (d) => (stdout += d));
    child.stderr.setEncoding('utf8').on('data', (d) => (stderr += d));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(input ?? '');
  });
}

/**
 * The project's plan, from `nui --json`.
 *
 * @param {string} cwd
 * @returns {Promise<PlanDocument>}
 */
export async function planOf(cwd) {
  const { code, stdout, stderr } = await nui(cwd, ['--json']);
  assert.equal(code, 0, stderr);
  return JSON.parse(stdout);
}

// The fix each fixture was built around. Only that one: against today's
// registry a fixture can flag more, and two of those pins together can be a
// layout the writer refuses, as the TUI would.
export const FIXED = 'brace-expansion';

/**
 * The plan with FIXED's pin applied, as `o` then Enter stages it.
 *
 * @param {PlanDocument} plan
 */
export function applyFix(plan) {
  const v = plan.vulnerabilities.find((x) => x.name === FIXED);
  assert.ok(v && (v.fix === 'global' || v.fix === 'scoped'), `${FIXED} should offer a pin: ${JSON.stringify(v)}`);
  v.apply = true;
  return plan;
}

// A workspace reaches co-body, which locked qs before its fix. On every npm
// measured (10.8.2 to 12.2.3), `npm install` leaves a locked copy only a
// workspace reaches where it is (docs/2026-12-16-spike-npm-releases.md), so a
// pin on qs can't land: the shape of an exit 3.
export async function stageUnlandedPin() {
  const root = await stageProject({ name: 'headless', private: true, workspaces: ['packages/*'] }, {
    'packages/a/package.json': `${JSON.stringify({ name: 'a', version: '1.0.0', dependencies: { 'co-body': '6.2.0' } }, null, 2)}\n`,
  });
  await execNpm(['install', '--before=2026-10-01', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: root, env: NUI_ENV, timeout: 120000 });
  return root;
}
