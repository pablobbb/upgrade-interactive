// Agent mode's `--apply` (src/plan.js): an edited plan is checked against the
// project as it is now, and only a choice the pickers would offer gets through.
// Offline: hand-built projects inject the audit and the suggestions, and the
// fixtures read their frozen registry.

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { buildReport, reportToPlan } from '../../src/report.js';
import { resolvePlan, applyPlan, planScope, exitCodeOf, decodePlanText, PlanError, DRY_RUN_NOTE, UNCHECKED_NOTE } from '../../src/plan.js';
import { loadProject } from '../../src/package-file.js';
import { scopedOverrideSelection } from '../../src/override-select.js';
import {
  FIXTURES_DIR, listFixtures, readJson, stageFixture, reportFixture, overridesFromVulns,
} from '../fixture-helpers.mjs';
import { instanceFixture, planDependentFixture, resultFixture, suggestionFixture, vulnFixture } from '../typed-fixtures.mjs';
import { present } from '../narrow.mjs';

/**
 * @import { AuditResult, PackageJson, PlanDocument, RemovableOverride, ReportDeps, ResultInstall, Suggestion, Vuln } from '../../src/types.js'
 */

const fixtureNames = await listFixtures();

/** @type {string[]} */
const dirs = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

/**
 * A project on disk: the root manifest, plus workspace manifests by path.
 *
 * @param {PackageJson} root
 * @param {Record<string, PackageJson>} [workspaces]
 */
async function projectDir(root, workspaces = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'nui-plan-'));
  dirs.push(dir);
  await writeFile(path.join(dir, 'package.json'), `${JSON.stringify(root, null, 2)}\n`);
  for (const [rel, manifest] of Object.entries(workspaces)) {
    await mkdir(path.join(dir, rel), { recursive: true });
    await writeFile(path.join(dir, rel, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  }
  return dir;
}

/**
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
 * @param {{
 *   vulns?: [string, Vuln][],
 *   removable?: [string, RemovableOverride][],
 *   suggestions?: Record<string, Suggestion[]>,
 * }} [options]
 * @returns {ReportDeps}
 */
const depsFor = ({ vulns = [], removable = [], suggestions = {} } = {}) => ({
  loadSuggestions: async (d) => suggestions[d.name] ?? null,
  runAudit: async () => /** @type {AuditResult} */ ({ offline: false, vulns: new Map(vulns), removableOverrides: new Map(removable) }),
  npmVersion: async () => '11.13.0',
});

/**
 * The report for `dir` and its unedited plan.
 *
 * @param {string} dir
 * @param {ReportDeps} deps
 */
async function planFor(dir, deps) {
  const scope = { workspaces: true, filter: [], audit: true };
  const report = await buildReport(await loadProject(dir, scope), { audit: true, scope }, deps);
  return { report, plan: await reportToPlan(report) };
}

/**
 * The problems a plan is refused for, or [] when it's accepted.
 *
 * @param {unknown} plan
 * @param {import('../../src/types.js').Report} report
 */
async function problemsOf(plan, report) {
  try {
    await resolvePlan(plan, report);
    return [];
  } catch (err) {
    assert.ok(err instanceof PlanError, String(err));
    return err.problems;
  }
}

/** @param {PlanDocument} plan */
const copy = (plan) => /** @type {PlanDocument} */ (JSON.parse(JSON.stringify(plan)));

/** @param {Partial<Vuln>} fields */
const globalVuln = (fields) =>
  vulnFixture({
    advisories: [{ vulnerable_versions: '<2.0.0', severity: 'high' }],
    severity: 'high',
    current: '1.0.0',
    firstPatched: '2.0.0',
    safeVersions: ['2.0.0', '2.1.0'],
    instances: [],
    pinStrategy: 'global',
    pinConflict: false,
    inRangeFix: false,
    heldBy: [],
    ...fields,
  });

// qs under two installed versions of co-body, so its scoped pins are keyed
// "co-body@<version>".
const scopedQs = () =>
  vulnFixture({
    advisories: [{ vulnerable_versions: '<6.14.1', severity: 'moderate' }],
    severity: 'moderate',
    current: '6.10.0',
    firstPatched: '6.14.1',
    safeVersions: ['6.14.1'],
    pinStrategy: 'scoped',
    pinConflict: false,
    inRangeFix: false,
    heldBy: [],
    instances: [
      instanceFixture({ parentName: 'co-body', parentPath: 'node_modules/co-body', parentVersion: '6.1.0', declaredRange: '^6.5.0', installedVersion: '6.10.0', vulnerable: true, safeCandidates: ['6.14.1', '6.15.0'] }),
      instanceFixture({ parentName: 'co-body', parentPath: 'node_modules/x/node_modules/co-body', parentVersion: '5.0.0', declaredRange: '^6.4.0', installedVersion: '6.9.0', vulnerable: true, safeCandidates: ['6.14.1'] }),
    ],
  });

// co-body itself flagged too: its copy at 6.1.0 (under a) is pinnable, its copy
// at 5.0.0 (under x) is already safe.
const scopedCoBody = () =>
  vulnFixture({
    advisories: [{ vulnerable_versions: '>=6.0.0 <6.2.0', severity: 'high' }],
    severity: 'high',
    current: '6.1.0',
    firstPatched: '6.2.0',
    safeVersions: ['6.2.0'],
    pinStrategy: 'scoped',
    pinConflict: false,
    inRangeFix: false,
    heldBy: [],
    instances: [
      instanceFixture({ parentName: 'a', parentPath: 'node_modules/a', parentVersion: '1.0.0', declaredRange: '^6.0.0', installedVersion: '6.1.0', vulnerable: true, safeCandidates: ['6.2.0'] }),
      instanceFixture({ parentName: 'x', parentPath: 'node_modules/x', parentVersion: '2.0.0', declaredRange: '^5.0.0', installedVersion: '5.0.0', vulnerable: false, safeCandidates: [] }),
    ],
  });

// Windows PowerShell 5.1's `>` writes UTF-16LE with a byte-order mark; some
// editors save UTF-8 with one.
describe('decodePlanText', () => {
  const json = '{"schema":"upgrade-interactive/plan@1","notes":["café"]}';

  it('reads UTF-8, with or without a byte-order mark', () => {
    assert.equal(decodePlanText(Buffer.from(json, 'utf8')), json);
    assert.equal(decodePlanText(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(json, 'utf8')])), json);
  });

  it('reads UTF-16 in either byte order, by its byte-order mark', () => {
    const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(json, 'utf16le')]);
    const be = Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(json, 'utf16le').swap16()]);

    assert.equal(decodePlanText(le), json);
    assert.equal(decodePlanText(be), json);
    assert.deepEqual(JSON.parse(decodePlanText(le)).notes, ['café']);
  });
});

describe('planScope', () => {
  it('refuses a document that is not a plan, before any network call', () => {
    assert.throws(() => planScope([]), PlanError);
    assert.throws(() => planScope({ schema: 'something/else@1' }), /Not an upgrade-interactive plan/);
    assert.throws(() => planScope({ schema: 'upgrade-interactive/plan@1', scope: { workspaces: 'yes' } }), /"scope" is missing or malformed/);
  });
});

describe('resolvePlan', () => {
  it('resolves an unedited plan to no changes', async () => {
    const dir = await projectDir({ dependencies: { react: '^18.2.0' }, overrides: { 'left-pad': '1.3.0' } });
    const { report, plan } = await planFor(dir, depsFor({
      suggestions: { react: columns('^18.2.0', '^18.3.1', '^19.0.0') },
      vulns: [['qs', globalVuln({})]],
      removable: [['left-pad', { pin: '1.3.0', reason: 'dead' }]],
    }));

    const resolved = await resolvePlan(plan, report);

    assert.deepEqual(resolved, { selections: new Map(), overrides: {}, removals: [], warnings: [] });
  });

  it('turns each edited field into what the writer takes', async () => {
    const dir = await projectDir({ dependencies: { react: '^18.2.0' }, overrides: { 'left-pad': '1.3.0' } });
    const { report, plan } = await planFor(dir, depsFor({
      suggestions: { react: columns('^18.2.0', '^18.3.1', '^19.0.0') },
      vulns: [['qs', globalVuln({})]],
      removable: [['left-pad', { pin: '1.3.0', reason: 'dead' }]],
    }));
    const edited = copy(plan);
    edited.packages[0].choice = 'latest';
    edited.vulnerabilities[0].apply = true;
    edited.vulnerabilities[0].version = '2.1.0';
    edited.unusedOverrides[0].remove = true;

    const resolved = await resolvePlan(edited, report);

    assert.deepEqual(resolved.selections, new Map([['. dependencies react', '^19.0.0']]));
    assert.deepEqual(resolved.overrides, { qs: '2.1.0' });
    assert.deepEqual(resolved.removals, ['left-pad']);
  });

  it('refuses a plan made against another state of the project', async () => {
    const dir = await projectDir({ dependencies: {} });
    const { report, plan } = await planFor(dir, depsFor());

    assert.deepEqual(await problemsOf({ ...plan, fingerprint: 'sha256:0' }, report), [
      'The project changed since the plan was made (package.json or package-lock.json); re-run nui --json.',
    ]);
  });

  it('reports every problem at once, and names both values when the registry moved', async () => {
    const dir = await projectDir({ dependencies: { react: '^18.2.0', zod: '^3.0.0' }, overrides: { 'left-pad': '1.3.0' } });
    const { report, plan } = await planFor(dir, depsFor({
      suggestions: { react: columns('^18.2.0', '^18.3.1', null), zod: columns('^3.0.0', '^3.25.0', null) },
      vulns: [['qs', globalVuln({})], ['minimist', globalVuln({ pinConflict: true, instances: [instanceFixture({ conflict: true, conflictRanges: ['^1.0.0', '^2.0.0'] })] })]],
    }));
    const edited = copy(plan);
    const [react, zod] = edited.packages;
    react.choice = 'latest'; // not offered
    zod.choice = 'range';
    zod.options.range = '^3.24.0'; // the registry moved since
    const qs = present(edited.vulnerabilities.find((v) => v.name === 'qs'));
    qs.apply = true;
    qs.version = '1.9.0'; // not offered
    present(edited.vulnerabilities.find((v) => v.name === 'minimist')).apply = true; // blocked
    edited.unusedOverrides.push({ name: 'left-pad', remove: true, pin: '1.3.0', reason: 'dead' }); // not unused now

    assert.deepEqual(await problemsOf(edited, report), [
      ". dependencies react: latest isn't offered.",
      '. dependencies zod: range was ^3.24.0 in the plan, now ^3.25.0; re-run nui --json.',
      'minimist: no pin is offered (workspaces declare different ranges (^1.0.0 vs ^2.0.0) — upgrade each row instead).',
      'qs: "version" must be one of the offered versions (2.0.0, 2.1.0), not "1.9.0".',
      'left-pad: not an unused override now; re-run nui --json.',
    ]);
  });

  // Dropped silently, the field would leave the pin at versions the agent
  // didn't choose.
  it('refuses a field that belongs to the other kind of fix', async () => {
    const dir = await projectDir({ dependencies: { 'co-body': '^6.1.0' } });
    const { report, plan } = await planFor(dir, depsFor({ vulns: [['qs', scopedQs()], ['ms', globalVuln({})]] }));
    const edited = copy(plan);
    const qs = present(edited.vulnerabilities.find((v) => v.name === 'qs'));
    const ms = present(edited.vulnerabilities.find((v) => v.name === 'ms'));
    qs.apply = true;
    qs.version = '6.14.1';
    ms.apply = true;
    ms.dependents = [planDependentFixture({ path: 'node_modules/whatever', version: '9.9.9' })];

    assert.deepEqual(await problemsOf(edited, report), [
      'ms: a global fix takes "version", not "dependents"; re-run nui --json.',
      'qs: a scoped fix takes each "dependents[].version", not "version"; leave it null.',
    ]);
  });

  // A failed lookup isn't "no upgrade now": running --json again won't help,
  // trying again might.
  it('says when an upgrade is missing because its registry lookup failed', async () => {
    const dir = await projectDir({ dependencies: { react: '^18.2.0' } });
    const { report, plan } = await planFor(dir, depsFor({ suggestions: { react: columns('^18.2.0', '^18.3.1', null) } }));
    const edited = copy(plan);
    edited.packages[0].choice = 'range';

    assert.deepEqual(await problemsOf(edited, { ...report, entries: [], unreachable: ['react'] }), [
      '. dependencies react: the registry lookup for react failed; try again.',
    ]);
  });

  it('refuses a value of the wrong kind in an editable field', async () => {
    const dir = await projectDir({ dependencies: { react: '^18.2.0' } });
    const { report, plan } = await planFor(dir, depsFor({ suggestions: { react: columns('^18.2.0', '^18.3.1', null) }, vulns: [['qs', globalVuln({})]] }));
    const edited = /** @type {any} */ (copy(plan));
    edited.packages[0].choice = '^19.0.0';
    edited.vulnerabilities[0].apply = 'yes';

    assert.deepEqual(await problemsOf(edited, report), [
      '. dependencies react: "choice" must be "current", "range" or "latest", not "^19.0.0".',
      'qs: "apply" must be true or false.',
    ]);
  });

  // A string "true" would otherwise read as false: nothing removed, exit 0.
  it("refuses a route's remove that isn't true or false", async () => {
    const dir = await projectDir({ dependencies: {} });
    const { report, plan } = await planFor(dir, depsFor({ vulns: [['qs', globalVuln({})]] }));
    const edited = /** @type {any} */ (copy(plan));
    edited.vulnerabilities[0].route = { remove: 'true', removeOverrides: [], run: 'npm update qs' };

    assert.deepEqual(await problemsOf(edited, report), ['qs: "route.remove" must be true or false.']);
  });

  // With two entries for one item, the last would silently win.
  it('refuses an item listed twice', async () => {
    const dir = await projectDir({ dependencies: { react: '^18.2.0' } });
    const { report, plan } = await planFor(dir, depsFor({ suggestions: { react: columns('^18.2.0', '^18.3.1', null) }, vulns: [['qs', globalVuln({})]] }));
    const edited = copy(plan);
    edited.packages.push({ ...edited.packages[0], choice: 'range' });
    edited.vulnerabilities.push({ ...edited.vulnerabilities[0], apply: true });

    assert.deepEqual(await problemsOf(edited, report), [
      '. dependencies react: listed twice; keep one entry.',
      'qs: listed twice; keep one entry.',
    ]);
  });

  // Every fix would otherwise read "not flagged any more", and the next --json
  // would show no vulnerabilities at all.
  it("refuses fixes and removals when the audit can't run, but not upgrades", async () => {
    const dir = await projectDir({ dependencies: { react: '^18.2.0' } });
    const suggestions = { react: columns('^18.2.0', '^18.3.1', null) };
    const { plan } = await planFor(dir, depsFor({ suggestions, vulns: [['qs', globalVuln({})]] }));
    const { report: offline } = await planFor(dir, {
      ...depsFor({ suggestions }),
      runAudit: async () => /** @type {AuditResult} */ ({ offline: true, vulns: new Map() }),
    });
    const edited = copy(plan);
    edited.packages[0].choice = 'range';

    assert.deepEqual(await problemsOf(edited, offline), []);

    edited.vulnerabilities[0].apply = true;
    assert.deepEqual(await problemsOf(edited, offline), [
      "The audit couldn't reach npm's advisory service this time, so the plan's fixes and removals can't be checked; try again.",
    ]);
  });

  // A route's `remove` deletes exactly the pins the route listed when the plan
  // was made, and only while the recomputed route still lists those.
  describe("a route's remove", () => {
    /** @param {string} name */
    async function fixturePlan(name) {
      const dir = path.join(FIXTURES_DIR, name);
      const work = await stageFixture(dir);
      dirs.push(work);
      const { report } = await reportFixture(work, await readJson(path.join(dir, 'registry.snapshot.json')));
      return { report, plan: copy(await reportToPlan(report)) };
    }

    it('deletes the pins the route lists', async () => {
      const { report, plan } = await fixturePlan('held-by-scoped-pins');
      present(present(plan.vulnerabilities.find((v) => v.name === 'brace-expansion')).route).remove = true;

      const { removals, overrides } = await resolvePlan(plan, report);

      assert.deepEqual(removals, [
        { key: 'minimatch@5.1.9', pin: '2.1.4', name: 'brace-expansion' },
        { key: 'minimatch@9.0.9', pin: '2.1.4', name: 'brace-expansion' },
      ]);
      assert.deepEqual(overrides, {});
    });

    // Untrusted input: an entry that isn't an object is a problem, not a crash.
    it('is refused, not thrown, when the plan lists an entry that isn\'t a pin', async () => {
      const { report, plan } = await fixturePlan('held-by-scoped-pins');
      const route = /** @type {any} */ (present(present(plan.vulnerabilities.find((v) => v.name === 'brace-expansion')).route));
      route.remove = true;
      route.removeOverrides = [...route.removeOverrides, null];

      assert.deepEqual(await problemsOf(plan, report), [
        'brace-expansion: "route.removeOverrides" must list the route\'s pins, as nui --json prints them.',
      ]);
    });

    it('is refused when the plan lists other pins than the route does now', async () => {
      const { report, plan } = await fixturePlan('held-by-scoped-pins');
      const route = present(present(plan.vulnerabilities.find((v) => v.name === 'brace-expansion')).route);
      route.remove = true;
      route.removeOverrides = [route.removeOverrides[0]];

      assert.deepEqual(await problemsOf(plan, report), [
        "brace-expansion: the route's overrides changed since the plan; re-run nui --json.",
      ]);
    });

    it('is refused when no route is offered now', async () => {
      const { report, plan } = await fixturePlan('global-pin-moves-safe-copies');
      const v = present(plan.vulnerabilities.find((x) => x.name === 'minimatch'));
      assert.equal(v.route, null);
      v.route = { removeOverrides: [{ key: 'minimatch', pin: '10.2.6' }], run: 'npm update minimatch', remove: true };

      assert.deepEqual(await problemsOf(plan, report), ['minimatch: no route is offered now; re-run nui --json.']);
    });
  });

  describe('a scoped fix', () => {
    it("resolves each dependent's version to the picker's own spec", async () => {
      const dir = await projectDir({ dependencies: {} });
      const qs = scopedQs();
      const { report, plan } = await planFor(dir, depsFor({ vulns: [['qs', qs]] }));
      const edited = copy(plan);
      const v = edited.vulnerabilities[0];
      v.apply = true;
      present(v.dependents?.find((d) => d.path === 'node_modules/co-body')).version = '6.14.1';

      const resolved = await resolvePlan(edited, report);

      assert.deepEqual(resolved.overrides, { qs: scopedOverrideSelection(qs.instances, [0, 0]) });
    });

    it("refuses a version that isn't the dependent's own candidate, and a missing dependent", async () => {
      const dir = await projectDir({ dependencies: {} });
      const { report, plan } = await planFor(dir, depsFor({ vulns: [['qs', scopedQs()]] }));
      const edited = copy(plan);
      const v = edited.vulnerabilities[0];
      v.apply = true;
      const deps = present(v.dependents);
      deps[0].version = '6.15.0'; // node_modules/co-body's list has it; x's doesn't
      deps[1].version = '6.15.0';
      deps.shift();

      assert.deepEqual(await problemsOf(edited, report), [
        'qs: dependent node_modules/co-body is missing from the plan; re-run nui --json.',
        'qs: dependent node_modules/x/node_modules/co-body must take one of 6.14.1, not "6.15.0".',
      ]);
    });
  });

  describe('a scoped fix, continued', () => {
    // With two entries for one dependent, the last would silently win.
    it('refuses a dependent listed twice', async () => {
      const dir = await projectDir({ dependencies: {} });
      const { report, plan } = await planFor(dir, depsFor({ vulns: [['qs', scopedQs()]] }));
      const edited = copy(plan);
      const v = edited.vulnerabilities[0];
      v.apply = true;
      const deps = present(v.dependents);
      deps.push({ ...deps[0] });

      assert.deepEqual(await problemsOf(edited, report), [`qs: dependent ${deps[0].path} is listed twice; keep one entry.`]);
    });
  });

  // Rule 5: in the root the pin silently overwrites the chosen range, and in a
  // workspace npm rejects the root-level pin with EOVERRIDE.
  describe('an upgrade and a pin on one package', () => {
    for (const where of ['root', 'workspace']) {
      it(`is refused (${where})`, async () => {
        const manifest = { dependencies: { qs: '^6.10.0' } };
        const dir = where === 'root'
          ? await projectDir(manifest)
          : await projectDir({ workspaces: ['packages/*'] }, { 'packages/api': { name: '@acme/api', ...manifest } });
        const { report, plan } = await planFor(dir, depsFor({ suggestions: { qs: columns('^6.10.0', '^6.15.0', null) }, vulns: [['qs', globalVuln({})]] }));
        const edited = copy(plan);
        edited.packages[0].choice = 'range';
        edited.vulnerabilities[0].apply = true;
        const id = edited.packages[0].id;

        assert.deepEqual(await problemsOf(edited, report), [`qs: pick either the upgrade (${id}) or the pin, not both.`]);
      });
    }
  });

  // Rule 6: three `vue` rows in the agent trials.
  describe('an upgrade an existing override cancels', () => {
    /**
     * A one-package project whose `vue` row the plan upgrades to ^3.5.47.
     *
     * @param {'root' | 'workspace' | 'nameless workspace'} where
     * @param {string} declared
     * @param {Record<string, any>} overrides
     * @param {[string, RemovableOverride][]} [removable]
     */
    async function upgradeVue(where, declared, overrides, removable = []) {
      const dir = where === 'root'
        ? await projectDir({ dependencies: { vue: declared }, overrides })
        : await projectDir({ workspaces: ['packages/*'], overrides }, {
            'packages/web': { ...(where === 'workspace' && { name: '@acme/web' }), dependencies: { vue: declared } },
          });
      const { report, plan } = await planFor(dir, depsFor({ suggestions: { vue: columns(declared, '^3.5.47', null) }, removable }));
      const edited = copy(plan);
      edited.packages[0].choice = 'range';
      return { report, edited, id: edited.packages[0].id };
    }

    /** @param {string} id @param {string} pin */
    const eoverride = (id, pin) =>
      `${id}: overrides pins vue ${pin}, and npm rejects an override of a root dependency that differs from its range (EOVERRIDE); remove the override first, or set it to "$vue".`;

    it('is refused in a workspace when the pin falls outside the new range, unless the plan removes it', async () => {
      const { report, edited, id } = await upgradeVue('workspace', '^3.5.40', { vue: '3.5.43' }, [['vue', { pin: '3.5.43', reason: 'redundant' }]]);

      assert.equal(edited.packages[0].override, '3.5.43');
      assert.deepEqual(await problemsOf(edited, report), [`${id}: overrides pins vue 3.5.43, outside ^3.5.47; bump or remove the override first.`]);

      edited.unusedOverrides[0].remove = true;
      assert.deepEqual(await problemsOf(edited, report), []);
    });

    it('is refused in a workspace for a range override the new range doesn\'t cover', async () => {
      const { report, edited, id } = await upgradeVue('workspace', '^3.5.40', { vue: '^3.5.0' });

      assert.deepEqual(await problemsOf(edited, report), [`${id}: overrides pins vue ^3.5.0, outside ^3.5.47; bump or remove the override first.`]);
    });

    // A workspace with no `name` has a null `workspace`, like the root: it
    // still gets the workspace rule, not EOVERRIDE.
    for (const where of /** @type {const} */ (['workspace', 'nameless workspace'])) {
      it(`accepts an upgrade in a ${where} whose range still covers the pin`, async () => {
        const { report, edited } = await upgradeVue(where, '^3.5.40', { vue: '3.5.47' });

        assert.deepEqual(await problemsOf(edited, report), []);
      });
    }

    it('is refused in a nameless workspace when the pin falls outside the new range', async () => {
      const { report, edited, id } = await upgradeVue('nameless workspace', '^3.5.40', { vue: '3.5.43' });

      assert.equal(edited.packages[0].workspace, null);
      assert.deepEqual(await problemsOf(edited, report), [`${id}: overrides pins vue 3.5.43, outside ^3.5.47; bump or remove the override first.`]);
    });

    // npm 11.13.0 fails the install unless a root dependency's override is the
    // identical string, so an upgrade conflicts whatever the pin.
    for (const pin of ['3.5.47', '^3.5.40']) {
      it(`is refused on a root dependency whatever the override holds (${pin}), unless the plan removes it`, async () => {
        const { report, edited, id } = await upgradeVue('root', '^3.5.40', { vue: pin }, [['vue', { pin, reason: 'redundant' }]]);

        assert.deepEqual(await problemsOf(edited, report), [eoverride(id, pin)]);

        edited.unusedOverrides[0].remove = true;
        assert.deepEqual(await problemsOf(edited, report), []);
      });
    }

    // npm applies a selector-qualified key to the root's own edge whenever the
    // range admits the selector (src/override-keys.js).
    it('is refused on a root dependency when a qualified key covers the new range', async () => {
      const { report, edited, id } = await upgradeVue('root', '^3.5.40', { 'vue@^3': '^3.5.40' });

      assert.deepEqual(await problemsOf(edited, report), [
        `${id}: the override "vue@^3" also applies to vue ^3.5.47, and npm rejects one that differs from a root dependency's range (EOVERRIDE); remove the override first.`,
      ]);
    });

    // npm installs a qualified key's value in a workspace even outside the range
    // the workspace declares (measured on npm 11.13.0).
    it('is refused in a workspace when a qualified key covering the new range pins outside it', async () => {
      const { report, edited, id } = await upgradeVue('workspace', '^3.5.40', { 'vue@^3': '3.5.43' });

      assert.deepEqual(await problemsOf(edited, report), [
        `${id}: the override "vue@^3" pins vue 3.5.43, outside ^3.5.47; bump or remove the override first.`,
      ]);
    });

    it('accepts a workspace upgrade a qualified key pins inside, or doesn\'t reach', async () => {
      for (const overrides of [{ 'vue@^3': '3.5.48' }, { 'vue@^2': '2.7.16' }, { 'vue@^3': { 'brace-expansion': '2.1.7' } }]) {
        const { report, edited } = await upgradeVue('workspace', '^3.5.40', overrides);

        assert.deepEqual(await problemsOf(edited, report), [], JSON.stringify(overrides));
      }
    });

    it("accepts an upgrade a qualified key's selector doesn't cover", async () => {
      const { report, edited } = await upgradeVue('root', '^3.5.40', { 'vue@^2': '2.7.16' });

      assert.deepEqual(await problemsOf(edited, report), []);
    });

    // A pin on a root dependency bumps its range and leaves its override alone,
    // so npm would fail the install just as for an upgrade.
    it("is refused for a pin on a root dependency its own override holds, unless it's \"$name\"", async () => {
      for (const [held, expected] of /** @type {const} */ ([['2.1.0', true], ['$qs', false]])) {
        const dir = await projectDir({ dependencies: { qs: '2.1.0' }, overrides: { qs: held } });
        const { report, plan } = await planFor(dir, depsFor({ vulns: [['qs', globalVuln({})]] }));
        const edited = copy(plan);
        edited.vulnerabilities[0].apply = true;
        edited.vulnerabilities[0].version = '2.0.0';

        assert.deepEqual(
          await problemsOf(edited, report),
          expected
            ? [`qs (the pin bumps the root's range to 2.0.0): overrides pins qs 2.1.0, and npm rejects an override of a root dependency that differs from its range (EOVERRIDE); remove the override first, or set it to "$qs".`]
            : [],
          held
        );
      }
    });

    it('accepts an upgrade of a root dependency whose override is "$name"', async () => {
      const { report, edited } = await upgradeVue('root', '^3.5.40', { vue: '$vue' });

      assert.deepEqual(await problemsOf(edited, report), []);
    });

    // Measured on npm 11.13.0: "$other" stands for another package's spec, which
    // npm rejects beside a root dependency like any other value.
    it('is refused on a root dependency whose override references another package', async () => {
      const { report, edited, id } = await upgradeVue('root', '^3.5.40', { vue: '$other' });

      assert.deepEqual(await problemsOf(edited, report), [eoverride(id, '$other')]);
    });

    // Measured on npm 11.13.0: "$vue" stands for the root's range, which a
    // workspace's upgrade alone doesn't change, so the lockfile stays put.
    it('resolves "$name" in a workspace to the root\'s range, after the plan\'s own root upgrade', async () => {
      const dir = await projectDir(
        { workspaces: ['packages/*'], dependencies: { vue: '^3.5.40' }, overrides: { vue: '$vue' } },
        { 'packages/web': { name: '@acme/web', dependencies: { vue: '^3.5.40' } } }
      );
      const { report, plan } = await planFor(dir, depsFor({ suggestions: { vue: columns('^3.5.40', '^3.5.47', null) } }));
      const edited = copy(plan);
      const web = present(edited.packages.find((p) => p.path === 'packages/web'));
      web.choice = 'range';

      assert.deepEqual(await problemsOf(edited, report), [
        `${web.id}: overrides pins vue $vue (the root's ^3.5.40), outside ^3.5.47; bump or remove the override first.`,
      ]);

      for (const p of edited.packages) p.choice = 'range';
      assert.deepEqual(await problemsOf(edited, report), []);
    });

    // Removing a child pin under the key leaves its "." pin in place.
    it('is still refused when the plan removes only a child pin under the same key', async () => {
      const overrides = { vue: { '.': '^3.5.40', 'brace-expansion': '2.1.4' } };
      const dir = await projectDir({ dependencies: { vue: '^3.5.40' }, overrides });
      const held = vulnFixture({
        ...globalVuln({}),
        pinStrategy: 'scoped',
        inRangeFix: true,
        heldBy: [{ key: 'vue', pin: '2.1.4' }],
        instances: [instanceFixture({ parentName: 'p', vulnerable: true, safeCandidates: ['2.1.7'], pinRefusal: { kind: 'shadowed', by: 'vue' } })],
      });
      const { report, plan } = await planFor(dir, depsFor({ suggestions: { vue: columns('^3.5.40', '^3.5.47', null) }, vulns: [['brace-expansion', held]] }));
      const edited = copy(plan);
      edited.packages[0].choice = 'range';
      present(edited.vulnerabilities[0].route).remove = true;

      assert.deepEqual(await problemsOf(edited, report), [eoverride(edited.packages[0].id, '^3.5.40')]);
    });
  });

  // Rule 7: the upgrade replaces that parent version, so the pin matches nothing.
  describe('a scoped pin keyed to a parent version the plan upgrades', () => {
    for (const where of ['root', 'workspace']) {
      it(`is refused (${where})`, async () => {
        const manifest = { dependencies: { 'co-body': '^6.1.0' } };
        const dir = where === 'root'
          ? await projectDir(manifest)
          : await projectDir({ workspaces: ['packages/*'] }, { 'packages/api': { name: '@acme/api', ...manifest } });
        const { report, plan } = await planFor(dir, depsFor({ suggestions: { 'co-body': columns('^6.1.0', '^6.2.0', null) }, vulns: [['qs', scopedQs()]] }));
        const edited = copy(plan);
        edited.packages[0].choice = 'range';
        edited.vulnerabilities[0].apply = true;

        assert.deepEqual(await problemsOf(edited, report), [
          'qs: the pin under "co-body@6.1.0" would match nothing once co-body is upgraded by this plan; pick the pin or the upgrade.',
        ]);
      });
    }
  });

  // The same, when a pin in the plan moves the parent instead of an upgrade.
  describe('a scoped pin keyed to a parent version another pin in the plan moves', () => {
    it('is refused when the parent has a scoped fix that moves that copy', async () => {
      const dir = await projectDir({ dependencies: { a: '^1.0.0' } });
      const { report, plan } = await planFor(dir, depsFor({ vulns: [['co-body', scopedCoBody()], ['qs', scopedQs()]] }));
      const edited = copy(plan);
      for (const v of edited.vulnerabilities) v.apply = true;

      assert.deepEqual(await problemsOf(edited, report), [
        'qs: the pin under "co-body@6.1.0" would match nothing once this plan\'s pin moves co-body off 6.1.0; pick one of the two pins, then re-run nui --json.',
      ]);
    });

    it('is refused when the parent has a global pin, which moves every copy', async () => {
      const dir = await projectDir({ dependencies: { a: '^1.0.0' } });
      const coBody = globalVuln({ instances: scopedCoBody().instances });
      const { report, plan } = await planFor(dir, depsFor({ vulns: [['co-body', coBody], ['qs', scopedQs()]] }));
      const edited = copy(plan);
      for (const v of edited.vulnerabilities) v.apply = true;

      assert.deepEqual(await problemsOf(edited, report), [
        'qs: the pin under "co-body@6.1.0" would match nothing once this plan\'s pin moves co-body off 6.1.0; pick one of the two pins, then re-run nui --json.',
      ]);
    });

    it('is accepted when the parent\'s pin leaves that copy alone', async () => {
      const dir = await projectDir({ dependencies: { a: '^1.0.0' } });
      // qs only under co-body 5.0.0, which co-body's fix doesn't pin.
      const qs = scopedQs();
      qs.instances = qs.instances.map((i) => ({ ...i, parentVersion: i.parentVersion === '6.1.0' ? '5.0.0' : '4.0.0' }));
      const { report, plan } = await planFor(dir, depsFor({ vulns: [['co-body', scopedCoBody()], ['qs', qs]] }));
      const edited = copy(plan);
      for (const v of edited.vulnerabilities) v.apply = true;

      assert.deepEqual(await problemsOf(edited, report), []);
    });
  });

  describe('warnings', () => {
    it('flags a pin whose dependent the plan upgrades, which may fix it', async () => {
      const dir = await projectDir({ dependencies: { nuxt: '^4.6.2' } });
      const vuln = globalVuln({ instances: [instanceFixture({ parentName: 'nuxt', parentPath: 'node_modules/nuxt', declaredRange: '^1.0.0', installedVersion: '1.0.0', vulnerable: true })] });
      const { report, plan } = await planFor(dir, depsFor({ suggestions: { nuxt: columns('^4.6.2', '^4.6.4', null) }, vulns: [['@nuxt/vite-builder', vuln]] }));
      const edited = copy(plan);
      edited.packages[0].choice = 'range';
      edited.vulnerabilities[0].apply = true;

      const { warnings } = await resolvePlan(edited, report);

      assert.deepEqual(warnings, [
        '@nuxt/vite-builder: its dependent nuxt is upgraded by this plan, which may fix it; see the two-pass order in nui --help.',
      ]);
    });

    it('flags a pin whose dependent another pin in the plan moves', async () => {
      const dir = await projectDir({ dependencies: { a: '^1.0.0' } });
      const qs = globalVuln({ instances: [instanceFixture({ parentName: 'co-body', parentPath: 'node_modules/co-body', declaredRange: '^1.0.0', installedVersion: '1.0.0', vulnerable: true })] });
      const { report, plan } = await planFor(dir, depsFor({ vulns: [['co-body', scopedCoBody()], ['qs', qs]] }));
      const edited = copy(plan);
      for (const v of edited.vulnerabilities) v.apply = true;

      const { warnings } = await resolvePlan(edited, report);

      assert.deepEqual(warnings, ['qs: its dependent co-body is pinned by this plan, which may fix it; see the two-pass order in nui --help.']);
    });

    // A scoped fix under jsdom says nothing about nuxt's copy, which it leaves alone.
    it('ignores an upgraded parent whose copy a scoped fix leaves alone', async () => {
      const dir = await projectDir({ dependencies: { nuxt: '^4.6.2' } });
      const undici = vulnFixture({
        ...globalVuln({}),
        pinStrategy: 'scoped',
        instances: [
          instanceFixture({ parentName: 'jsdom', parentPath: 'node_modules/jsdom', parentVersion: '27.0.0', declaredRange: '^7.0.0', installedVersion: '7.30.0', vulnerable: true, safeCandidates: ['7.30.5'] }),
          instanceFixture({ parentName: 'nuxt', parentPath: 'node_modules/nuxt', parentVersion: '4.6.2', declaredRange: '^7.0.0', installedVersion: '7.31.0', vulnerable: false, safeCandidates: [] }),
        ],
      });
      const { report, plan } = await planFor(dir, depsFor({ suggestions: { nuxt: columns('^4.6.2', '^4.6.4', null) }, vulns: [['undici', undici]] }));
      const edited = copy(plan);
      edited.packages[0].choice = 'range';
      edited.vulnerabilities[0].apply = true;

      const { warnings, overrides } = await resolvePlan(edited, report);

      assert.deepEqual(Object.keys(overrides), ['undici']);
      assert.deepEqual(warnings, []);
    });

    it('flags a pin and a removal on the same key: the pin wins', async () => {
      const dir = await projectDir({ dependencies: {}, overrides: { 'serialize-javascript': '6.0.0' } });
      const { report, plan } = await planFor(dir, depsFor({
        vulns: [['serialize-javascript', globalVuln({})]],
        removable: [['serialize-javascript', { pin: '6.0.0', reason: 'redundant' }]],
      }));
      const edited = copy(plan);
      edited.vulnerabilities[0].apply = true;
      edited.unusedOverrides[0].remove = true;

      const { warnings, overrides, removals } = await resolvePlan(edited, report);

      assert.deepEqual(overrides, { 'serialize-javascript': '2.0.0' });
      assert.deepEqual(removals, ['serialize-javascript']);
      assert.deepEqual(warnings, ['serialize-javascript: this plan both pins and removes it; the pin wins and the override is rewritten.']);
    });

    it("stays quiet when the pin and the removal share a key but not a package: both happen", async () => {
      const dir = await projectDir({ dependencies: {}, overrides: { minimatch: { '.': '3.0.0', 'brace-expansion': '2.1.4' } } });
      const held = vulnFixture({
        ...globalVuln({}),
        pinStrategy: 'scoped',
        inRangeFix: true,
        heldBy: [{ key: 'minimatch', pin: '2.1.4' }],
        instances: [instanceFixture({ parentName: 'p', vulnerable: true, safeCandidates: ['2.1.7'], pinRefusal: { kind: 'shadowed', by: 'minimatch' } })],
      });
      const { report, plan } = await planFor(dir, depsFor({ vulns: [['brace-expansion', held], ['minimatch', globalVuln({})]] }));
      const edited = copy(plan);
      present(present(edited.vulnerabilities.find((v) => v.name === 'brace-expansion')).route).remove = true;
      present(edited.vulnerabilities.find((v) => v.name === 'minimatch')).apply = true;

      const { warnings, overrides, removals } = await resolvePlan(edited, report);

      assert.deepEqual(overrides, { minimatch: '2.0.0' });
      assert.deepEqual(removals, [{ key: 'minimatch', pin: '2.1.4', name: 'brace-expansion' }]);
      assert.deepEqual(warnings, []);
    });
  });

  // `--apply` and the picker must stage the same pins: every fixture, every
  // fixable vulnerability applied with its default.
  describe('parity with the TUI', () => {
    for (const name of fixtureNames) {
      it(`stages exactly what o then Enter stages (${name})`, async () => {
        const dir = path.join(FIXTURES_DIR, name);
        const work = await stageFixture(dir);
        dirs.push(work);
        const { report } = await reportFixture(work, await readJson(path.join(dir, 'registry.snapshot.json')));
        const edited = copy(await reportToPlan(report));
        for (const v of edited.vulnerabilities) v.apply = v.fix === 'global' || v.fix === 'scoped';

        const { overrides } = await resolvePlan(edited, report);

        assert.deepEqual(overrides, overridesFromVulns(present(report.auditResult).vulns));
      });
    }
  });
});

describe('applyPlan', () => {
  /** @param {string} name */
  async function fixture(name) {
    const dir = path.join(FIXTURES_DIR, name);
    const work = await stageFixture(dir);
    dirs.push(work);
    const { report, deps } = await reportFixture(work, await readJson(path.join(dir, 'registry.snapshot.json')));
    return { work, plan: copy(await reportToPlan(report)), deps };
  }

  // The route never runs: `--apply` deletes the listed pins, and the command is
  // the agent's to run afterwards.
  it("deletes exactly a route's held pins, and runs nothing but the install", async () => {
    const { work, plan, deps } = await fixture('held-by-scoped-pins');
    const before = JSON.parse(await readFile(path.join(work, 'package.json'), 'utf8')).overrides;
    present(plan.vulnerabilities.find((v) => v.name === 'brace-expansion')?.route).remove = true;
    /** @type {string[]} */
    const ran = [];

    const { result } = await applyPlan(plan, { cwd: work, runInstall: async () => (ran.push('npm install'), 0) }, deps);

    const after = JSON.parse(await readFile(path.join(work, 'package.json'), 'utf8')).overrides;
    const expected = JSON.parse(JSON.stringify(before));
    for (const key of ['minimatch@5.1.9', 'minimatch@9.0.9']) {
      delete expected[key]['brace-expansion'];
      if (Object.keys(expected[key]).length === 0) delete expected[key];
    }
    assert.deepEqual(after ?? {}, expected);
    assert.deepEqual(result.removed, [
      { name: 'brace-expansion', parent: 'minimatch@5.1.9' },
      { name: 'brace-expansion', parent: 'minimatch@9.0.9' },
    ]);
    assert.deepEqual(ran, ['npm install']);
    assert.equal(result.install?.code, 0);
    assert.deepEqual(result.notes, []);
  });

  it('writes nothing on a dry run, and reports what it would write', async () => {
    const { work, plan, deps } = await fixture('single-version-global');
    const original = await readFile(path.join(work, 'package.json'), 'utf8');
    for (const v of plan.vulnerabilities) v.apply = v.fix === 'global';

    const { result } = await applyPlan(plan, { cwd: work, dryRun: true, runInstall: async () => assert.fail('no install on a dry run') }, deps);

    assert.equal(await readFile(path.join(work, 'package.json'), 'utf8'), original);
    assert.equal(result.dryRun, true);
    assert.deepEqual(result.notes, [DRY_RUN_NOTE], 'says what a dry run cannot show');
    assert.ok(result.overrides.length + result.applied.length > 0);
    assert.equal(result.install, null);
  });

  // The 2026-11-04 field report's F1: the override is in package.json, but npm
  // never applied it. Accepting the fix again writes nothing, and only the
  // install and the lockfile say whether it lands.
  it('installs and checks a pin that was already in package.json', async () => {
    const { work, plan, deps } = await fixture('unapplied-override-toplevel');
    const original = await readFile(path.join(work, 'package.json'), 'utf8');
    for (const v of plan.vulnerabilities) v.apply = v.fix === 'global';
    /** @type {string[]} */
    const ran = [];

    const { result } = await applyPlan(plan, { cwd: work, runInstall: async () => (ran.push('npm install'), 0) }, deps);

    assert.equal(await readFile(path.join(work, 'package.json'), 'utf8'), original);
    assert.equal(result.alreadyPresent.length, 1);
    assert.deepEqual(ran, ['npm install']);
    assert.equal(result.install?.code, 0);
    assert.equal(present(result.install).checked, true);
    assert.equal(present(result.install).notLanded.length, 1, 'the untouched lockfile still holds the old copy');
    assert.equal(exitCodeOf(result), 3);
  });

  // A run with the install off bumped the root's range to the pin; the lockfile
  // still holds the vulnerable copy, so the fix is offered again.
  it('installs a pin on a root dependency whose range is already the pinned version', async () => {
    const dir = await projectDir({ dependencies: { 'brace-expansion': '1.1.16' } });
    const vuln = globalVuln({ current: '1.1.11', firstPatched: '1.1.16', safeVersions: ['1.1.16'] });
    const deps = depsFor({ vulns: [['brace-expansion', vuln]] });
    const { plan } = await planFor(dir, deps);
    present(plan.vulnerabilities[0]).apply = true;
    /** @type {string[]} */
    const ran = [];

    const { result } = await applyPlan(plan, { cwd: dir, runInstall: async () => (ran.push('npm install'), 0) }, deps);

    assert.deepEqual(result.applied, []);
    assert.deepEqual(result.alreadyPresent, [{ name: 'brace-expansion', to: '1.1.16' }]);
    assert.deepEqual(ran, ['npm install']);
  });

  // package-lock=false in .npmrc, say: the audit still flags the declared
  // range, so the plan holds a pin, but there's nothing to read it back from.
  it('says nothing was checked when the install leaves no lockfile, and still exits 0', async () => {
    const dir = await projectDir({ dependencies: { qs: '^6.10.0' } });
    const deps = depsFor({ vulns: [['minimist', globalVuln({})]] });
    const { plan } = await planFor(dir, deps);
    present(plan.vulnerabilities[0]).apply = true;

    const { result } = await applyPlan(plan, { cwd: dir, runInstall: async () => 0 }, deps);

    assert.equal(result.overrides.length, 1);
    assert.equal(present(result.install).checked, false);
    assert.deepEqual(result.notes, [UNCHECKED_NOTE]);
    assert.equal(exitCodeOf(result), 0);
  });

  it('refuses a plan for a project that changed before any network call', async () => {
    const dir = await projectDir({ dependencies: { react: '^18.2.0' } });
    const { plan } = await planFor(dir, depsFor());
    /** @type {ReportDeps} */
    const offline = {
      loadSuggestions: async () => assert.fail('no registry lookup'),
      runAudit: async () => assert.fail('no audit'),
      npmVersion: async () => assert.fail('no npm'),
    };

    await assert.rejects(applyPlan({ ...plan, fingerprint: 'sha256:0' }, { cwd: dir }, offline), (err) => {
      assert.ok(err instanceof PlanError);
      assert.deepEqual(err.problems, ['The project changed since the plan was made (package.json or package-lock.json); re-run nui --json.']);
      return true;
    });
  });

  // The plain-text summary heads a nameless workspace's upgrades with its path,
  // and an agent tells them from the root's the same way.
  it("gives each applied upgrade its manifest's path, for a workspace with no name", async () => {
    const dir = await projectDir({ workspaces: ['packages/*'], dependencies: { react: '^18.2.0' } }, {
      'packages/a': { dependencies: { react: '^18.2.0' } },
    });
    const { plan } = await planFor(dir, depsFor({ suggestions: { react: columns('^18.2.0', '^18.3.1', null) } }));
    for (const p of plan.packages) p.choice = 'range';

    const { result } = await applyPlan(plan, { cwd: dir, dryRun: true }, depsFor({ suggestions: { react: columns('^18.2.0', '^18.3.1', null) } }));

    assert.deepEqual(
      result.applied.map(({ workspace, path }) => ({ workspace, path })),
      [{ workspace: null, path: '.' }, { workspace: null, path: 'packages/a' }]
    );
  });

  it('skips the install when the toggle is off, asking with the loaded project', async () => {
    const { work, plan, deps } = await fixture('single-version-global');
    for (const v of plan.vulnerabilities) v.apply = v.fix === 'global';
    /** @type {string[]} */
    const asked = [];

    const { result } = await applyPlan(
      plan,
      { cwd: work, install: (project) => (asked.push(project.root.filePath), false), runInstall: async () => assert.fail('install is off') },
      deps
    );

    assert.deepEqual(asked, [path.join(work, 'package.json')]);
    assert.equal(result.install, null);
  });
});

describe('exitCodeOf', () => {
  /** @param {Partial<ResultInstall> | null} install */
  const result = (install) =>
    resultFixture({
      install: install && { code: 0, notLanded: [], unmatched: [], stale: [], stillVulnerable: [], staleApplied: [], ...install },
    });

  it('is 0 with no install, or when every pin landed', () => {
    assert.equal(exitCodeOf(result(null)), 0);
    assert.equal(exitCodeOf(result({})), 0);
  });

  it("is 3 when a pin didn't land or matched nothing", () => {
    assert.equal(exitCodeOf(result({ notLanded: [{ name: 'qs', parent: null, pin: '6.14.1', copies: [], inRange: true, route: '' }] })), 3);
    assert.equal(exitCodeOf(result({ unmatched: [{ name: 'qs', parent: 'co-body@6.2.0', pin: '6.17.1' }] })), 3);
  });

  // npm usually fails with 1, which means "refused, nothing written".
  it("is 4 when npm install failed or couldn't start, after the write", () => {
    assert.equal(exitCodeOf(result({ code: 1 })), 4);
    assert.equal(exitCodeOf(result({ code: 217 })), 4);
    assert.equal(exitCodeOf(result({ code: null })), 4);
  });
});
