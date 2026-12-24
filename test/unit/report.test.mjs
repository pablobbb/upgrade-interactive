// Agent mode's report (src/report.js): what `nui --json` prints. Offline: the
// fixtures read their frozen registry, and hand-built projects inject the audit
// and the suggestions.

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { buildReport, reportToPlan, stringifyPlan, projectFingerprint } from '../../src/report.js';
import { loadProject } from '../../src/package-file.js';
import { pinBlockedReason } from '../../src/override-select.js';
import { vulnRowHint } from '../../src/components/Row.js';
import { FIXTURES_DIR, listFixtures, readJson, stageFixture, reportFixture } from '../fixture-helpers.mjs';
import { instanceFixture, suggestionFixture, vulnFixture } from '../typed-fixtures.mjs';
import { present } from '../narrow.mjs';

/** @import { AuditResult, PackageJson, Suggestion, Vuln } from '../../src/types.js' */

/** @type {string[]} */
const dirs = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** @param {string} name */
async function fixturePlan(name) {
  const dir = path.join(FIXTURES_DIR, name);
  const work = await stageFixture(dir);
  dirs.push(work);
  const { report } = await reportFixture(work, await readJson(path.join(dir, 'registry.snapshot.json')));
  return { report, plan: await reportToPlan(report) };
}

/**
 * @param {PackageJson} manifest
 * @param {string} [lock]
 */
async function standalone(manifest, lock) {
  const dir = await mkdtemp(path.join(tmpdir(), 'nui-report-'));
  dirs.push(dir);
  await writeFile(path.join(dir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  if (lock !== undefined) await writeFile(path.join(dir, 'package-lock.json'), lock);
  return dir;
}

/**
 * A row offering `range` and `latest`, either null.
 *
 * @param {string} current
 * @param {string | null} range
 * @param {string | null} latest
 * @returns {Suggestion[]}
 */
const columns = (current, range, latest) => [
  suggestionFixture({ key: 'current', value: null, spans: [{ text: current, color: null }] }),
  suggestionFixture({ key: 'range', value: range, spans: range ? [{ text: range, color: null }] : [] }),
  suggestionFixture({ key: 'latest', value: latest, spans: latest ? [{ text: latest, color: null }] : [] }),
];

/**
 * Build a report for a hand-made project with an injected audit.
 *
 * @param {string} dir
 * @param {{ audit?: boolean, result?: AuditResult | (() => Promise<AuditResult>), suggestions?: Record<string, Suggestion[]> }} [options]
 */
async function handReport(dir, { audit = true, result, suggestions = {} } = {}) {
  const scope = { workspaces: true, filter: [], audit };
  const project = await loadProject(dir, scope);
  return buildReport(project, { audit, scope }, {
    loadSuggestions: async (d) => suggestions[d.name] ?? null,
    runAudit: async () => (typeof result === 'function' ? result() : result ?? { offline: false, vulns: new Map() }),
    npmVersion: async () => '11.13.0',
  });
}

/** @param {Partial<Vuln>} fields */
const globalVuln = (fields) =>
  vulnFixture({
    advisories: [{ vulnerable_versions: '<2.0.0', severity: 'high', url: 'https://github.com/advisories/GHSA-aaaa-bbbb-cccc' }],
    severity: 'high',
    current: '1.0.0',
    firstPatched: '2.0.0',
    safeVersions: ['2.0.0'],
    instances: [],
    pinStrategy: 'global',
    pinConflict: false,
    inRangeFix: false,
    heldBy: [],
    ...fields,
  });

describe('reportToPlan', () => {
  it('starts every editable field at "no change"', async () => {
    const { plan } = await fixturePlan('stale-overrides-removal');

    assert.ok(plan.packages.every((p) => p.choice === 'current'));
    assert.ok(plan.vulnerabilities.every((v) => v.apply === false && (v.route === null || v.route.remove === false)));
    assert.deepEqual(plan.unusedOverrides.map((o) => [o.name, o.remove]), [['brace-expansion', false], ['left-pad', false]]);
  });

  // The bulk endpoint's severity is any string: the plan carries a level.
  it('gives each advisory a severity level, or null when it names none', async () => {
    const dir = await standalone({ dependencies: {} });
    const vuln = globalVuln({
      advisories: [
        { id: 1, vulnerable_versions: '<1.5.0', severity: 'HIGH' },
        { id: 2, vulnerable_versions: '<1.2.0', severity: 'info' },
        { id: 3, vulnerable_versions: '<1.1.0' },
      ],
    });
    const plan = await reportToPlan(await handReport(dir, { result: { offline: false, vulns: new Map([['qs', vuln]]) } }));

    assert.deepEqual(present(plan.vulnerabilities[0]).advisories.map((x) => [x.id, x.severity]), [['1', 'high'], ['2', 'low'], ['3', null]]);
  });

  it('names the audit: ok, offline, or skipped', async () => {
    const dir = await standalone({ dependencies: {} });

    assert.equal((await reportToPlan(await handReport(dir))).audit, 'ok');
    assert.equal((await reportToPlan(await handReport(dir, { result: { offline: true, vulns: new Map() } }))).audit, 'offline');
    assert.equal(
      (await reportToPlan(await handReport(dir, { result: async () => { throw new Error('ENOTFOUND'); } }))).audit,
      'offline',
      'an audit that throws reads as offline, as in the TUI'
    );
    assert.equal((await reportToPlan(await handReport(dir, { audit: false }))).audit, 'skipped');
  });

  // A package whose lookup failed is missing from packages; the plan names it, so
  // a script can tell it from "nothing new". A 404 isn't a failure.
  it('names the packages whose registry lookup failed', async () => {
    const dir = await standalone({ dependencies: { 'left-pad': '^1.0.0', 'is-odd': '^1.0.0', '@acme/private': '^1.0.0' } });
    const scope = { workspaces: true, filter: [], audit: false };
    const project = await loadProject(dir, scope);
    const report = await buildReport(project, { audit: false, scope }, {
      lookupPackage: async (name) =>
        name === 'left-pad'
          ? { meta: { versions: ['1.0.0', '1.3.0'], distTags: { latest: '1.3.0' } }, failed: false }
          : { meta: null, failed: name === 'is-odd' },
      npmVersion: async () => '11.13.0',
    });

    const plan = await reportToPlan(report);

    assert.deepEqual(plan.unreachable, ['is-odd']);
    assert.deepEqual(plan.packages.map((p) => p.name), ['left-pad']);
  });

  // The audit's lookups go through the same tracking: a failure there would
  // otherwise read as fix "none", and the README's gates would pass.
  it("names a flagged package whose lookup failed, and says why its fix is none", async () => {
    const dir = await standalone({ dependencies: {} });
    const scope = { workspaces: true, filter: [], audit: true };
    const project = await loadProject(dir, scope);
    const report = await buildReport(project, { audit: true, scope }, {
      lookupPackage: async () => ({ meta: null, failed: true }),
      runAudit: async (_args, { fetchPackageMeta }) => {
        assert.equal(await present(fetchPackageMeta)('qs'), null);
        return { offline: false, vulns: new Map([['qs', globalVuln({ safeVersions: [], firstPatched: null })]]) };
      },
      npmVersion: async () => '11.13.0',
    });

    const plan = await reportToPlan(report);

    assert.deepEqual(plan.unreachable, ['qs']);
    assert.equal(plan.vulnerabilities[0].fix, 'none');
    assert.equal(plan.vulnerabilities[0].reason, 'the registry lookup failed, so no version could be checked; try again');
  });

  it("lists each package's options, and the pin a top-level override holds for it", async () => {
    const dir = await standalone({ dependencies: { react: '^18.2.0', vue: '3.5.0' }, overrides: { vue: { '.': '3.5.0' } } });

    const plan = await reportToPlan(
      await handReport(dir, { suggestions: { react: columns('^18.2.0', '^18.3.1', '^19.1.0'), vue: columns('3.5.0', '3.5.47', null) } })
    );

    assert.deepEqual(plan.packages, [
      { id: '. dependencies react', choice: 'current', name: 'react', field: 'dependencies', workspace: null, path: '.', options: { current: '^18.2.0', range: '^18.3.1', latest: '^19.1.0' }, override: null },
      { id: '. dependencies vue', choice: 'current', name: 'vue', field: 'dependencies', workspace: null, path: '.', options: { current: '3.5.0', range: '3.5.47', latest: null }, override: '3.5.0' },
    ]);
  });

  // GHSA-3jxr-9vmj-r5cp covers brace-expansion 1.x and 2.x: one range alone
  // made a copy in the other line look safe in the agent trials.
  it('lists every vulnerable range by advisory, and the range each scoped copy falls in', async () => {
    const { plan } = await fixturePlan('stale-transitive-minimatch');
    const v = present(plan.vulnerabilities.find((x) => x.name === 'brace-expansion'));

    assert.deepEqual(v.advisories.find((a) => a.id === 'GHSA-3jxr-9vmj-r5cp')?.ranges, ['<1.1.16', '>=2.0.0 <2.1.2']);
    assert.equal(v.fix, 'scoped');
    assert.equal(v.version, null);
    assert.deepEqual(
      v.dependents?.map((d) => [d.path, d.version, d.installed, d.candidates, d.advisoryRange]),
      [
        ['node_modules/minimatch', '1.1.16', '1.1.11', ['1.1.16'], '<1.1.16'],
        ['node_modules/rimraf/node_modules/minimatch', '2.1.2', '2.0.2', ['2.1.2'], '>=2.0.0 <2.1.2'],
      ]
    );
    assert.deepEqual(v.untouched, []);
  });

  // The 2026-11-04 field report's F3: a global minimatch pin moved glob's safe 3.x.
  it("shows every copy a global pin moves, and the narrower key when one is already safe", async () => {
    const { plan } = await fixturePlan('global-pin-moves-safe-copies');
    const v = present(plan.vulnerabilities.find((x) => x.name === 'minimatch'));

    assert.equal(v.fix, 'global');
    assert.equal(v.version, '11.0.1');
    assert.deepEqual(v.versions?.[0], {
      version: '11.0.1',
      moves: [
        { path: 'node_modules/glob', parent: 'glob', declared: '^3.1.1', installed: '3.1.5', alreadySafe: true, crossesMajor: true, lowers: false },
        { path: 'node_modules/rimraf/node_modules/glob', parent: 'glob', declared: '^10.1.1', installed: '10.2.6', alreadySafe: false, crossesMajor: true, lowers: false },
      ],
    });
    assert.equal(v.narrowerKey, 'minimatch@>=7');
  });

  it('marks a copy a global pin moves within its major, and one it lowers', async () => {
    const vuln = globalVuln({
      safeVersions: ['2.0.0'],
      instances: [
        instanceFixture({ parentPath: 'node_modules/a', parentName: 'a', declaredRange: '^2.0.0-0', installedVersion: '2.0.0-beta.1', vulnerable: true }),
        instanceFixture({ parentPath: 'node_modules/b', parentName: 'b', declaredRange: '>=1', installedVersion: '3.0.0', vulnerable: false }),
      ],
    });
    const dir = await standalone({ dependencies: {} });

    const plan = await reportToPlan(await handReport(dir, { result: { offline: false, vulns: new Map([['x', vuln]]) } }));

    assert.deepEqual(
      plan.vulnerabilities[0].versions?.[0].moves.map((m) => [m.path, m.crossesMajor, m.lowers]),
      [['node_modules/a', false, false], ['node_modules/b', false, true]]
    );
    assert.equal(plan.vulnerabilities[0].narrowerKey, null);
  });

  it('gives a blocked row its reason, and the route with the pins to delete first', async () => {
    const { report, plan } = await fixturePlan('held-by-scoped-pins');
    const v = present(plan.vulnerabilities.find((x) => x.name === 'brace-expansion'));
    const vuln = present(report.auditResult?.vulns.get('brace-expansion'));

    assert.equal(v.fix, 'blocked');
    assert.equal(v.reason, pinBlockedReason(vuln, 'brace-expansion'));
    assert.deepEqual(v.route, {
      removeOverrides: [{ key: 'minimatch@5.1.9', pin: '2.1.4' }, { key: 'minimatch@9.0.9', pin: '2.1.4' }],
      run: 'npm update brace-expansion',
      remove: false,
    });
    assert.equal(v.versions, undefined);
    assert.equal(v.dependents, undefined);
  });

  it('carries a route exactly where the row hint or the blocked note offers one', async () => {
    for (const name of await listFixtures()) {
      const { report, plan } = await fixturePlan(name);
      for (const v of plan.vulnerabilities) {
        const hint = vulnRowHint(present(report.auditResult?.vulns.get(v.name)), v.name);
        assert.equal(v.route !== null, hint.includes(`run npm update ${v.name}`), `${name}: ${v.name}: ${hint}`);
      }
    }
  });

  it('gives the same JSON whatever order the audit and the registry answer in', async () => {
    const a = globalVuln({ current: '1.0.0' });
    const b = globalVuln({ current: '1.2.0' });
    const dir = await standalone({ dependencies: { zod: '^3.0.0', chalk: '^4.0.0' } });
    const suggestions = { zod: columns('^3.0.0', '^3.25.0', null), chalk: columns('^4.0.0', null, '^5.0.0') };

    const first = stringifyPlan(await reportToPlan(await handReport(dir, { suggestions, result: { offline: false, vulns: new Map([['a', a], ['b', b]]) } })));
    const second = stringifyPlan(await reportToPlan(await handReport(dir, { suggestions, result: { offline: false, vulns: new Map([['b', b], ['a', a]]) } })));

    assert.equal(first, second);
  });
});

describe('projectFingerprint', () => {
  it('is stable, and changes with a manifest or the lockfile', async () => {
    const dir = await standalone({ dependencies: { chalk: '^4.0.0' } }, '{"lockfileVersion":3,"packages":{}}\n');
    const fingerprint = async () => {
      const project = await loadProject(dir);
      return projectFingerprint(project, dir);
    };

    const before = await fingerprint();
    assert.equal(await fingerprint(), before);
    assert.match(before, /^sha256:[0-9a-f]{64}$/);

    await writeFile(path.join(dir, 'package-lock.json'), '{"lockfileVersion":3,"packages":{"":{}}}\n');
    const relocked = await fingerprint();
    assert.notEqual(relocked, before);

    await writeFile(path.join(dir, 'package.json'), `${JSON.stringify({ dependencies: { chalk: '^5.0.0' } }, null, 2)}\n`);
    assert.notEqual(await fingerprint(), relocked);
  });
});
