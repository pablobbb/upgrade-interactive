// Unit tests for the vulnerability + removable-override decision logic.
//
// The registry collaborators (metadata + advisory lookups) are stubbed, so
// these tests are fully isolated from the network: fast, deterministic, and
// trustworthy. Each test follows Arrange / Act / Assert and checks one behavior.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { computeVulnerabilities, checkInstall, staleOverrides, staleOverridesApplied, toSeverity } from '../../src/vulnerabilities.js';
import { defaultOverrideSelection, isPinBlocked, pinBlockedReason } from '../../src/override-select.js';
import { vulnFixture } from '../typed-fixtures.mjs';
import { present } from '../narrow.mjs';

/** @import { Advisory, BulkAdvisories, Descriptor, InstalledTree, LockPackages, Overrides, PackageMeta, Vuln } from '../../src/types.js' */

// --- Test data builders ------------------------------------------------------

// A registry double: `meta` maps name -> { versions, distTags }; `advisories`
// maps name -> advisory[]. `ok:false` simulates a failed advisory lookup.
/**
 * @param {{ meta?: Record<string, PackageMeta>, advisories?: Record<string, Advisory[]>, ok?: boolean }} [registry]
 */
function stubRegistry({ meta = {}, advisories = {}, ok = true } = {}) {
  return {
    /** @param {string} name */
    fetchPackageMeta: async (name) => (name in meta ? meta[name] : null),
    /**
     * @param {Record<string, Iterable<string>>} versionsByName
     * @returns {Promise<BulkAdvisories>}
     */
    fetchBulkAdvisories: async (versionsByName) => {
      /** @type {Map<string, Advisory[]>} */
      const found = new Map();
      for (const name of Object.keys(versionsByName)) {
        if (advisories[name]) found.set(name, advisories[name]);
      }
      return { ok, advisories: found };
    },
  };
}

/**
 * @param {Partial<Advisory>} [overrides]
 * @returns {Advisory}
 */
function advisory(overrides = {}) {
  return {
    vulnerable_versions: '<1.0.0',
    severity: 'low',
    url: 'https://github.com/advisories/GHSA-test',
    cves: [],
    ...overrides,
  };
}

// An `installed` tree with one benign package, so tests exercise a realistic
// non-empty tree without every test having to spell one out.
/** @param {Partial<InstalledTree> & { direct?: Set<string> }} [extra] */
function treeWith(extra = {}) {
  return {
    versions: new Map([['keep-alive', new Set(['1.0.0'])]]),
    direct: new Set(),
    packages: { '': {} },
    ...extra,
  };
}

// --- Vulnerability detection -------------------------------------------------

describe('computeVulnerabilities — detection', () => {
  it('flags an installed direct dependency whose version is vulnerable', async () => {
    const installed = {
      versions: new Map([['lodash', new Set(['4.17.11'])]]),
      direct: new Set(['lodash']),
      packages: {},
    };
    const registry = stubRegistry({
      meta: { lodash: { versions: ['4.17.11', '4.17.21'], distTags: {} } },
      advisories: { lodash: [advisory({ vulnerable_versions: '<4.17.19', severity: 'high' })] },
    });

    const { vulns } = await computeVulnerabilities({ installed }, registry);

    const v = vulns.get('lodash');
    assert.ok(v, 'lodash should be flagged');
    assert.equal(v.severity, 'high');
    assert.equal(v.current, '4.17.11', 'the newest still-vulnerable installed version');
    assert.equal(v.firstPatched, '4.17.21');
  });

  it('flags a vulnerable transitive dependency the descriptors never mention', async () => {
    const installed = {
      versions: new Map([['minimist', new Set(['1.2.0'])]]),
      packages: {},
    };
    const registry = stubRegistry({
      meta: { minimist: { versions: ['1.2.0', '1.2.6'], distTags: {} } },
      advisories: { minimist: [advisory({ vulnerable_versions: '<1.2.6', severity: 'critical' })] },
    });

    const { vulns } = await computeVulnerabilities({ installed }, registry);

    const v = vulns.get('minimist');
    assert.ok(v, 'a package only present in the lockfile is still audited');
    assert.equal(v.severity, 'critical');
    assert.equal(v.firstPatched, '1.2.6');
  });

  it('reports the worst severity and its advisory when several match', async () => {
    const installed = {
      versions: new Map([['pkg', new Set(['1.0.0'])]]),
      direct: new Set(['pkg']),
      packages: {},
    };
    const registry = stubRegistry({
      meta: { pkg: { versions: ['1.0.0', '2.0.0'], distTags: {} } },
      advisories: {
        pkg: [
          advisory({ vulnerable_versions: '<2.0.0', severity: 'moderate' }),
          advisory({ vulnerable_versions: '<1.5.0', severity: 'critical', url: 'https://github.com/advisories/GHSA-crit' }),
        ],
      },
    });

    const { vulns } = await computeVulnerabilities({ installed }, registry);

    const v = vulns.get('pkg');
    assert.ok(v);
    assert.equal(v.severity, 'critical');
    assert.equal(v.cve, 'GHSA-crit', 'the critical advisory should drive the primary link');
  });

  it('reports offline (and no vulns) when the advisory lookup fails', async () => {
    const installed = {
      versions: new Map([['pkg', new Set(['1.0.0'])]]),
      direct: new Set(['pkg']),
      packages: {},
    };
    const registry = stubRegistry({
      meta: { pkg: { versions: ['1.0.0'], distTags: {} } },
      ok: false,
    });

    const { offline, vulns } = await computeVulnerabilities({ installed }, registry);

    assert.equal(offline, true);
    assert.equal(vulns.size, 0);
  });

  it('returns empty results when there is nothing to check', async () => {
    const registry = stubRegistry();

    const res = await computeVulnerabilities({ descriptors: [], installed: null }, registry);

    assert.equal(res.offline, false);
    assert.equal(res.vulns.size, 0);
    assert.equal(res.removableOverrides.size, 0);
  });
});

// --- Pin-strategy / instance analysis (scoped overrides) ---------------------

describe('computeVulnerabilities — pin instances', () => {
  // dependency-a is vulnerable at 1.2 under pkg-a but installed safe at 0.4
  // under pkg-b (a version a global 1.3 pin would break). This is the case
  // scoped pins exist for.
  it('goes scoped when a safe instance would be disturbed by a global pin', async () => {
    const installed = {
      versions: new Map([['dependency-a', new Set(['1.2.0', '0.4.0'])]]),
      direct: new Set(['pkg-a', 'pkg-b']),
      packages: {
        '': { dependencies: { 'pkg-a': '^1.0.0', 'pkg-b': '^1.0.0' } },
        'node_modules/pkg-a': { version: '1.0.0', dependencies: { 'dependency-a': '^1.2.0' } },
        'node_modules/pkg-b': { version: '1.0.0', dependencies: { 'dependency-a': '^0.4.0' } },
        'node_modules/dependency-a': { version: '1.2.0' }, // hoisted for pkg-a
        'node_modules/pkg-b/node_modules/dependency-a': { version: '0.4.0' }, // nested for pkg-b
      },
    };
    const registry = stubRegistry({
      meta: { 'dependency-a': { versions: ['0.4.0', '1.2.0', '1.3.0'], distTags: {} } },
      advisories: { 'dependency-a': [advisory({ vulnerable_versions: '>=1.0.0 <1.3.0', severity: 'high' })] },
    });

    const { vulns } = await computeVulnerabilities({ installed }, registry);
    const v = vulns.get('dependency-a');
    assert.ok(v);

    assert.equal(v.pinStrategy, 'scoped');
    const byParent = Object.fromEntries(v.instances.map((i) => [i.parentName, i]));
    assert.equal(byParent['pkg-a'].vulnerable, true);
    assert.equal(byParent['pkg-a'].bestSafeInRange, '1.3.0', 'the vulnerable instance can move to 1.3.0');
    assert.equal(byParent['pkg-b'].vulnerable, false, 'the 0.4.0 instance is already safe');
    assert.equal(byParent['pkg-b'].installedVersion, '0.4.0', 'nested resolution finds the right node');
  });

  it('stays global when every instance is vulnerable and one safe version fits all', async () => {
    const installed = {
      versions: new Map([['dependency-a', new Set(['1.2.0', '1.1.0'])]]),
      direct: new Set(['pkg-a', 'pkg-b']),
      packages: {
        '': { dependencies: { 'pkg-a': '^1.0.0', 'pkg-b': '^1.0.0' } },
        'node_modules/pkg-a': { version: '1.0.0', dependencies: { 'dependency-a': '^1.2.0' } },
        'node_modules/pkg-b': { version: '1.0.0', dependencies: { 'dependency-a': '^1.1.0' } },
        'node_modules/dependency-a': { version: '1.2.0' },
        'node_modules/pkg-b/node_modules/dependency-a': { version: '1.1.0' },
      },
    };
    const registry = stubRegistry({
      meta: { 'dependency-a': { versions: ['1.1.0', '1.2.0', '1.3.0'], distTags: {} } },
      advisories: { 'dependency-a': [advisory({ vulnerable_versions: '>=1.0.0 <1.3.0', severity: 'high' })] },
    });

    const { vulns } = await computeVulnerabilities({ installed }, registry);

    assert.equal(vulns.get('dependency-a')?.pinStrategy, 'global');
  });

  it('goes scoped when vulnerable instances need different safe versions per major', async () => {
    const installed = {
      versions: new Map([['dependency-a', new Set(['2.5.0', '1.2.0'])]]),
      direct: new Set(['pkg-a', 'pkg-b']),
      packages: {
        '': { dependencies: { 'pkg-a': '^1.0.0', 'pkg-b': '^1.0.0' } },
        'node_modules/pkg-a': { version: '1.0.0', dependencies: { 'dependency-a': '^2.0.0' } },
        'node_modules/pkg-b': { version: '1.0.0', dependencies: { 'dependency-a': '^1.0.0' } },
        'node_modules/dependency-a': { version: '2.5.0' },
        'node_modules/pkg-b/node_modules/dependency-a': { version: '1.2.0' },
      },
    };
    const registry = stubRegistry({
      // 1.2.0 and 2.5.0 are the only bad versions; each major has an in-range fix.
      meta: { 'dependency-a': { versions: ['1.2.0', '1.4.0', '2.5.0', '2.7.0'], distTags: {} } },
      advisories: { 'dependency-a': [advisory({ vulnerable_versions: '1.2.0 || 2.5.0', severity: 'high' })] },
    });

    const { vulns } = await computeVulnerabilities({ installed }, registry);
    const v = vulns.get('dependency-a');
    assert.ok(v);
    const byParent = Object.fromEntries(v.instances.map((i) => [i.parentName, i]));

    assert.equal(v.pinStrategy, 'scoped');
    assert.equal(byParent['pkg-a'].bestSafeInRange, '2.7.0');
    assert.equal(byParent['pkg-b'].bestSafeInRange, '1.4.0', 'the 1.x consumer gets an in-range 1.x fix, not a forced major bump');
  });

  it('stays global for a single installed version even across several dependents', async () => {
    const installed = {
      versions: new Map([['lodash', new Set(['4.17.11'])]]),
      direct: new Set(['pkg-a']),
      packages: {
        '': { dependencies: { 'pkg-a': '^1.0.0' } },
        'node_modules/pkg-a': { version: '1.0.0', dependencies: { lodash: '^4.0.0' } },
        'node_modules/pkg-b': { version: '1.0.0', dependencies: { lodash: '^4.17.0' } },
        'node_modules/lodash': { version: '4.17.11' },
      },
    };
    const registry = stubRegistry({
      meta: { lodash: { versions: ['4.17.11', '4.17.21'], distTags: {} } },
      advisories: { lodash: [advisory({ vulnerable_versions: '<4.17.19', severity: 'high' })] },
    });

    const { vulns } = await computeVulnerabilities({ installed }, registry);

    assert.equal(vulns.get('lodash')?.pinStrategy, 'global');
  });

  it('collapses copies of the same parent@version into a single scoped decision', async () => {
    // pkg-a@1.0.0 is installed twice (different tree locations), each resolving
    // dependency-a to a different vulnerable version. npm can't pin those two
    // copies separately, so they must become one row. pkg-b keeps an unrelated
    // safe copy, which forces the overall strategy to scoped.
    const installed = {
      versions: new Map([['dependency-a', new Set(['1.2.0', '1.4.0', '0.4.0'])]]),
      direct: new Set(['pkg-a', 'pkg-b']),
      packages: {
        '': { dependencies: { x: '^1.0.0', y: '^1.0.0', 'pkg-b': '^1.0.0' } },
        'node_modules/x/node_modules/pkg-a': { version: '1.0.0', dependencies: { 'dependency-a': '^1.0.0' } },
        'node_modules/y/node_modules/pkg-a': { version: '1.0.0', dependencies: { 'dependency-a': '^1.0.0' } },
        'node_modules/x/node_modules/pkg-a/node_modules/dependency-a': { version: '1.2.0' },
        'node_modules/y/node_modules/pkg-a/node_modules/dependency-a': { version: '1.4.0' },
        'node_modules/pkg-b': { version: '1.0.0', dependencies: { 'dependency-a': '^0.4.0' } },
        'node_modules/pkg-b/node_modules/dependency-a': { version: '0.4.0' },
      },
    };
    const registry = stubRegistry({
      meta: { 'dependency-a': { versions: ['0.4.0', '1.2.0', '1.4.0', '1.5.0'], distTags: {} } },
      advisories: { 'dependency-a': [advisory({ vulnerable_versions: '>=1.0.0 <1.5.0', severity: 'high' })] },
    });

    const { vulns } = await computeVulnerabilities({ installed }, registry);
    const v = vulns.get('dependency-a');
    assert.ok(v);

    assert.equal(v.pinStrategy, 'scoped');
    const pkgA = v.instances.filter((i) => i.parentName === 'pkg-a');
    assert.equal(pkgA.length, 1, 'the two pkg-a@1.0.0 copies collapse into one instance');
    assert.equal(pkgA[0].installedVersion, '1.4.0', 'the merged floor is the highest installed copy (no downgrade)');
    assert.equal(pkgA[0].vulnerable, true);
    assert.equal(pkgA[0].bestSafeInRange, '1.5.0', 'one version fixes both copies');
    assert.equal(v.instances.length, 2, 'pkg-a (merged) + pkg-b');
  });

  it('falls back to global when there is no lockfile tree to inspect', async () => {
    const installed = {
      versions: new Map([['lodash', new Set(['4.17.11'])]]),
      direct: new Set(['lodash']),
      packages: {},
    };
    const registry = stubRegistry({
      meta: { lodash: { versions: ['4.17.11', '4.17.21'], distTags: {} } },
      advisories: { lodash: [advisory({ vulnerable_versions: '<4.17.19' })] },
    });

    const { vulns } = await computeVulnerabilities({ installed }, registry);

    assert.equal(vulns.get('lodash')?.pinStrategy, 'global');
    assert.deepEqual(vulns.get('lodash')?.instances, []);
  });
});

// --- Advisory labeling and fix-version fallbacks ------------------------------

describe('computeVulnerabilities — advisory fallbacks', () => {
  // One vulnerable installed package; only the advisory shape varies per test.
  /**
   * @param {Partial<Advisory>} advisoryFields
   * @param {string[]} [metaVersions]
   */
  function vulnerableWith(advisoryFields, metaVersions = ['1.0.0', '2.0.0']) {
    const installed = {
      versions: new Map([['pkg', new Set(['1.0.0'])]]),
      direct: new Set(['pkg']),
      packages: {},
    };
    const registry = stubRegistry({
      meta: { pkg: { versions: metaVersions, distTags: {} } },
      advisories: { pkg: [advisory({ vulnerable_versions: '<2.0.0', ...advisoryFields })] },
    });
    return computeVulnerabilities({ installed }, registry);
  }

  it('prefers the CVE number over the GHSA id as the label', async () => {
    const { vulns } = await vulnerableWith({ cves: ['CVE-2020-1234'], github_advisory_id: 'GHSA-zzzz' });

    assert.equal(vulns.get('pkg')?.cve, 'CVE-2020-1234');
  });

  it('falls back to the GHSA id and derives the advisory url from it', async () => {
    const { vulns } = await vulnerableWith({ url: null, github_advisory_id: 'GHSA-abcd' });

    const v = vulns.get('pkg');
    assert.ok(v);
    assert.equal(v.cve, 'GHSA-abcd');
    assert.equal(v.url, 'https://github.com/advisories/GHSA-abcd');
  });

  it('labels by numeric advisory id when no CVE, GHSA id, or GHSA url exists', async () => {
    const { vulns } = await vulnerableWith({ url: 'https://example.com/adv/9', id: 9 });

    assert.equal(vulns.get('pkg')?.cve, 'advisory 9');
  });

  it('derives firstPatched from patched_versions when no safe version is published yet', async () => {
    const { vulns } = await vulnerableWith({ patched_versions: '>=2.0.0' }, ['1.0.0']);

    const v = vulns.get('pkg');
    assert.ok(v);
    assert.deepEqual(v.safeVersions, [], 'nothing published is safe');
    assert.equal(v.firstPatched, '2.0.0', 'the advisory itself names the fix');
  });

  it('ignores an advisory whose affected range is unparseable instead of crashing', async () => {
    const { vulns } = await vulnerableWith({ vulnerable_versions: 'garbage ~~ range' });

    assert.equal(vulns.has('pkg'), false);
  });
});

// --- Removable-override analysis ---------------------------------------------

describe('computeVulnerabilities — removable overrides', () => {
  it("flags an override as 'dead' when nothing in the tree depends on it", async () => {
    const installed = treeWith({ packages: { '': {}, 'node_modules/unrelated': { version: '1.0.0' } } });
    const registry = stubRegistry();

    const { removableOverrides } = await computeVulnerabilities(
      { overrides: { leftpad: '1.3.0' }, installed },
      registry
    );

    assert.deepEqual(removableOverrides.get('leftpad'), { pin: '1.3.0', reason: 'dead' });
  });

  it("flags an override as 'redundant' when deps would now resolve to a safe version", async () => {
    const installed = treeWith({
      packages: { '': {}, 'node_modules/consumer': { version: '1.0.0', dependencies: { lodash: '^4.17.0' } } },
    });
    const registry = stubRegistry({
      meta: { lodash: { versions: ['4.17.11', '4.17.21'], distTags: {} } },
      advisories: { lodash: [advisory({ vulnerable_versions: '<4.17.19' })] },
    });

    const { removableOverrides } = await computeVulnerabilities(
      { overrides: { lodash: '4.17.21' }, installed },
      registry
    );

    assert.deepEqual(removableOverrides.get('lodash'), { pin: '4.17.21', reason: 'redundant' });
  });

  it('does NOT flag an override that is still preventing a vulnerable resolution', async () => {
    const installed = treeWith({
      packages: { '': {}, 'node_modules/consumer': { version: '1.0.0', dependencies: { lodash: '^4.17.0' } } },
    });
    // No non-vulnerable version is published, so removing the pin would regress.
    const registry = stubRegistry({
      meta: { lodash: { versions: ['4.17.11', '4.17.15'], distTags: {} } },
      advisories: { lodash: [advisory({ vulnerable_versions: '<4.17.19' })] },
    });

    const { removableOverrides } = await computeVulnerabilities(
      { overrides: { lodash: '4.17.21' }, installed },
      registry
    );

    assert.equal(removableOverrides.has('lodash'), false);
  });

  it('never flags a non-dead override when the advisory lookup failed', async () => {
    const installed = treeWith({
      packages: { '': {}, 'node_modules/consumer': { version: '1.0.0', dependencies: { lodash: '^4.17.0' } } },
    });
    const registry = stubRegistry({
      meta: { lodash: { versions: ['4.17.11', '4.17.21'], distTags: {} } },
      ok: false,
    });

    const { removableOverrides } = await computeVulnerabilities(
      { overrides: { lodash: '4.17.21' }, installed },
      registry
    );

    assert.equal(removableOverrides.has('lodash'), false);
  });

  it('still flags a dead override even when the advisory lookup failed', async () => {
    const installed = treeWith({ packages: { '': {}, 'node_modules/unrelated': { version: '1.0.0' } } });
    const registry = stubRegistry({ ok: false });

    const { removableOverrides } = await computeVulnerabilities(
      { overrides: { leftpad: '1.3.0' }, installed },
      registry
    );

    assert.equal(removableOverrides.get('leftpad')?.reason, 'dead');
  });

  it("does not flag when a dependent's range is not a semver range at all", async () => {
    const installed = treeWith({
      packages: { '': {}, 'node_modules/consumer': { version: '1.0.0', dependencies: { lodash: 'git://github.com/x/y' } } },
    });
    const registry = stubRegistry({
      meta: { lodash: { versions: ['4.17.21'], distTags: {} } },
    });

    const { removableOverrides } = await computeVulnerabilities(
      { overrides: { lodash: '4.17.21' }, installed },
      registry
    );

    assert.equal(removableOverrides.has('lodash'), false, 'unresolvable ranges must never be treated as safe to unpin');
  });

  it("does not flag when a dependent's range matches no published version", async () => {
    const installed = treeWith({
      packages: { '': {}, 'node_modules/consumer': { version: '1.0.0', dependencies: { lodash: '^99.0.0' } } },
    });
    const registry = stubRegistry({
      meta: { lodash: { versions: ['4.17.21'], distTags: {} } },
    });

    const { removableOverrides } = await computeVulnerabilities(
      { overrides: { lodash: '4.17.21' }, installed },
      registry
    );

    assert.equal(removableOverrides.has('lodash'), false);
  });

  it('does not flag when the override target metadata cannot be fetched', async () => {
    const installed = treeWith({
      packages: { '': {}, 'node_modules/consumer': { version: '1.0.0', dependencies: { ghost: '^1.0.0' } } },
    });
    const registry = stubRegistry({ meta: {} }); // getMeta('ghost') -> null

    const { removableOverrides } = await computeVulnerabilities(
      { overrides: { ghost: '1.0.0' }, installed },
      registry
    );

    assert.equal(removableOverrides.has('ghost'), false);
  });

  it('ignores a nested (object-valued) override entry', async () => {
    const installed = treeWith();
    const registry = stubRegistry();

    const { removableOverrides } = await computeVulnerabilities(
      { overrides: { 'pkg-a': { 'dependency-a': '1.3.0' } }, installed },
      registry
    );

    assert.equal(removableOverrides.has('pkg-a'), false);
  });

  it('ignores overrides that reference another dependency ($-syntax)', async () => {
    const installed = treeWith();
    const registry = stubRegistry();

    const { removableOverrides } = await computeVulnerabilities(
      { overrides: { foo: '$foo' }, installed },
      registry
    );

    assert.equal(removableOverrides.has('foo'), false);
  });

  // Regression: a dead override must survive the "nothing to vuln-check" early
  // return. Here the lockfile shows an empty tree (nothing installed), so there
  // are no versions to check, yet the override is genuinely dead weight.
  it('surfaces a dead override even when there is nothing else to vuln-check', async () => {
    const installed = { versions: new Map(), direct: new Set(), packages: { '': {} } };
    const registry = stubRegistry();

    const { removableOverrides } = await computeVulnerabilities(
      { overrides: { leftpad: '1.3.0' }, installed },
      registry
    );

    assert.deepEqual(removableOverrides.get('leftpad'), { pin: '1.3.0', reason: 'dead' });
  });

  // Regression: without a lockfile we cannot see the tree, so we must NOT guess
  // that an override is dead — that would be a false positive. A resolvable
  // descriptor is present so this reaches the full analysis (not the early
  // return), which is where the old code wrongly flagged it as dead.
  it('does not classify an override as dead when there is no lockfile to inspect', async () => {
    const registry = stubRegistry({
      meta: { somepkg: { versions: ['1.0.0'], distTags: {} } },
    });

    const { removableOverrides } = await computeVulnerabilities(
      {
        descriptors: [{ name: 'somepkg', range: '^1.0.0', field: 'dependencies' }],
        overrides: { leftpad: '1.3.0' },
        installed: null,
      },
      registry
    );

    assert.equal(removableOverrides.has('leftpad'), false);
  });
});

// --- Overrides vs. the vulnerability list ------------------------------------
// The versions an override's dependents would fall back to are a *probe*: they
// tell us whether the pin still earns its keep. They are not versions the
// project has, so they must never flag a package as vulnerable — while still
// reaching the advisory lookup, which is the only way to judge the fallback.
describe('computeVulnerabilities — an existing override is not re-flagged', () => {
  it('does not flag a package the override already pins to a safe version', async () => {
    const installed = {
      versions: new Map([['unhead', new Set(['2.1.13'])]]),
      direct: new Set(),
      packages: {
        '': { dependencies: { '@vueuse/head': '^2.0.0' } },
        'node_modules/@vueuse/head': { version: '2.0.0', dependencies: { unhead: '^1.11.0' } },
        'node_modules/unhead': { version: '2.1.13' },
      },
    };
    const registry = stubRegistry({
      meta: { unhead: { versions: ['1.11.20', '2.1.13'], distTags: {} } },
      advisories: { unhead: [advisory({ vulnerable_versions: '<=2.1.10', severity: 'moderate' })] },
    });

    const { vulns, removableOverrides } = await computeVulnerabilities(
      { overrides: { unhead: '2.1.13' }, installed },
      registry
    );

    assert.equal(vulns.has('unhead'), false, 'the installed version is safe — the pin is working');
    assert.equal(
      removableOverrides.has('unhead'),
      false,
      'and dropping the pin would fall back to 1.11.20, so it is not removable either'
    );
  });

  it("asks the advisory service about an override's fallback versions", async () => {
    const installed = treeWith({
      packages: { '': {}, 'node_modules/consumer': { version: '1.0.0', dependencies: { lodash: '^4.17.0' } } },
    });
    const registry = stubRegistry({ meta: { lodash: { versions: ['4.17.11', '4.17.15'], distTags: {} } } });
    const inner = registry.fetchBulkAdvisories;
    /** @type {Record<string, Iterable<string>> | null} */
    let queried = null;
    registry.fetchBulkAdvisories = async (versionsByName) => {
      queried = versionsByName;
      return inner(versionsByName);
    };

    await computeVulnerabilities({ overrides: { lodash: '4.17.21' }, installed }, registry);

    // `queried` is assigned inside the stub, where TypeScript can't follow it.
    const seen = /** @type {Record<string, Iterable<string>> | null} */ (queried);
    assert.deepEqual(
      [...(seen?.lodash ?? [])],
      ['4.17.15'],
      'lodash is installed nowhere, but the version its dependent would fall back to still needs checking'
    );
  });

  it('still resolves an override verdict when the only versions to check are its fallbacks', async () => {
    const installed = {
      versions: new Map(),
      direct: new Set(),
      packages: { '': {}, 'node_modules/consumer': { version: '1.0.0', dependencies: { lodash: '^4.17.0' } } },
    };
    const registry = stubRegistry({
      meta: { lodash: { versions: ['4.17.11', '4.17.21'], distTags: {} } },
      advisories: { lodash: [advisory({ vulnerable_versions: '<4.17.19' })] },
    });

    const { vulns, removableOverrides } = await computeVulnerabilities(
      { overrides: { lodash: '4.17.21' }, installed },
      registry
    );

    assert.deepEqual(removableOverrides.get('lodash'), { pin: '4.17.21', reason: 'redundant' });
    assert.equal(vulns.has('lodash'), false, 'a fallback version is not something the project has');
  });
});

// --- Workspaces --------------------------------------------------------------
// The instance walk (resolveInstalledPath) must resolve a workspace's edges,
// whether the dependency is hoisted to the root node_modules or installed local
// to the workspace, and classify a workspace's direct dep as direct.
describe('computeVulnerabilities — workspaces', () => {
  const lodashRegistry = () =>
    stubRegistry({
      meta: { lodash: { versions: ['4.17.11', '4.17.21'], distTags: {} } },
      advisories: { lodash: [advisory({ vulnerable_versions: '<4.17.19', severity: 'high' })] },
    });
  /** @type {Pick<Descriptor, 'name' | 'range' | 'field'>[]} */
  const lodashDescriptor = [{ name: 'lodash', range: '^4.17.0', field: 'dependencies' }];

  it('classifies a workspace direct dependency as direct and resolves its hoisted install', async () => {
    const packages = {
      '': { name: 'root' },
      'packages/a': { name: '@acme/a', version: '1.0.0', dependencies: { lodash: '^4.17.0' } },
      'node_modules/@acme/a': { link: true, resolved: 'packages/a' }, // symlink node, no version
      'node_modules/lodash': { version: '4.17.11' }, // hoisted to the root
    };
    const installed = { versions: new Map([['lodash', new Set(['4.17.11'])]]), direct: new Set(['lodash']), packages };

    const { vulns } = await computeVulnerabilities({ descriptors: lodashDescriptor, installed }, lodashRegistry());

    const v = vulns.get('lodash');
    assert.ok(v, 'lodash should be flagged');
    assert.equal(v.pinStrategy, 'global', 'one hoisted version → a single global pin');
    assert.deepEqual(v.instances.map((i) => i.installedVersion), ['4.17.11'], "the workspace's edge resolves to the hoisted copy");
    assert.equal(v.firstPatched, '4.17.21');
  });

  it('resolves a workspace-local (non-hoisted) install', async () => {
    const packages = {
      '': { name: 'root' },
      'packages/a': { name: '@acme/a', version: '1.0.0', dependencies: { lodash: '^4.17.0' } },
      'node_modules/@acme/a': { link: true, resolved: 'packages/a' },
      'packages/a/node_modules/lodash': { version: '4.17.11' }, // local to the workspace, not hoisted
    };
    const installed = { versions: new Map([['lodash', new Set(['4.17.11'])]]), direct: new Set(['lodash']), packages };

    const { vulns } = await computeVulnerabilities({ descriptors: lodashDescriptor, installed }, lodashRegistry());

    const v = vulns.get('lodash');
    assert.ok(v);
    assert.deepEqual(v.instances.map((i) => i.installedVersion), ['4.17.11'], 'the workspace-local copy is resolved');
  });

  it('still merges manifests that agree on the declared range', async () => {
    const packages = {
      '': { name: 'root', dependencies: { lodash: '^4.17.0' } },
      'packages/a': { name: '@acme/a', version: '1.0.0', dependencies: { lodash: '^4.17.0' } },
      'node_modules/@acme/a': { link: true, resolved: 'packages/a' },
      'node_modules/lodash': { version: '4.17.11' },
    };
    const installed = { versions: new Map([['lodash', new Set(['4.17.11'])]]), direct: new Set(['lodash']), packages };

    const { vulns } = await computeVulnerabilities({ descriptors: lodashDescriptor, installed }, lodashRegistry());

    const v = vulns.get('lodash');
    assert.ok(v);
    assert.equal(v.pinConflict, false, 'agreeing manifests are not a conflict');
    assert.equal(v.instances.length, 1, 'the root and the workspace collapse into one pin');
    assert.deepEqual(v.instances[0].safeCandidates, ['4.17.21']);
  });

  // npm honors `overrides` only in the root manifest, so when the root and a
  // workspace declare different ranges for the same package there is no single
  // entry that fixes both: a pin satisfying one silently rewrites or under-fixes
  // the other. Offer nothing rather than something wrong.
  it('refuses to pin when manifests declare different ranges', async () => {
    const registry = stubRegistry({
      meta: { lodash: { versions: ['3.10.1', '4.17.11', '4.17.21'], distTags: {} } },
      advisories: { lodash: [advisory({ vulnerable_versions: '<4.17.19', severity: 'high' })] },
    });
    const packages = {
      '': { name: 'root', dependencies: { lodash: '^3.0.0' } },
      'packages/a': { name: '@acme/a', version: '1.0.0', dependencies: { lodash: '^4.17.0' } },
      'node_modules/@acme/a': { link: true, resolved: 'packages/a' },
      'node_modules/lodash': { version: '3.10.1' }, // the root's copy, hoisted
      'packages/a/node_modules/lodash': { version: '4.17.11' }, // the workspace's own
    };
    const installed = {
      versions: new Map([['lodash', new Set(['3.10.1', '4.17.11'])]]),
      direct: new Set(['lodash']),
      packages,
    };

    const { vulns } = await computeVulnerabilities(
      {
        descriptors: [{ name: 'lodash', range: '^3.0.0', field: 'dependencies' }],
        installed,
        manifestPaths: ['', 'packages/a'],
      },
      registry
    );

    const v = vulns.get('lodash');
    assert.ok(v, 'lodash is still flagged as vulnerable');
    assert.equal(v.pinConflict, true, 'the divergent ranges are reported as a conflict');
    const merged = v.instances.find((i) => i.conflict);
    assert.ok(merged, 'the collapsed root/workspace instance carries the flag');
    assert.deepEqual(merged.safeCandidates, [], 'no candidate is offered for the conflicted instance');
    assert.equal(merged.bestSafeInRange, null);
    assert.deepEqual(merged.conflictRanges?.sort(), ['^3.0.0', '^4.17.0']);
    assert.equal(
      defaultOverrideSelection(v),
      null,
      'the default selection stages nothing, so `o` cannot write a wrong pin'
    );
    assert.equal(isPinBlocked(v), true);
  });

  // npm implements workspaces as `file:` links, so an ordinary local dependency
  // ("lib": "file:./lib") produces a top-level `lib` lockfile entry with exactly
  // a workspace's shape. Path shape therefore cannot decide what is one of our
  // manifests — only the discovered set can. A single-package project must not
  // be treated as a monorepo and must keep its pre-workspaces behavior.
  it('does not report a conflict for a file: dependency in a single-package project', async () => {
    const registry = stubRegistry({
      meta: { lodash: { versions: ['3.10.1', '4.17.11', '4.17.21'], distTags: {} } },
      advisories: { lodash: [advisory({ vulnerable_versions: '<4.17.19', severity: 'high' })] },
    });
    // Identical to the two-workspace case above, except `lib` is a plain local
    // dependency and the project declares no workspaces.
    const packages = {
      '': { name: 'app', dependencies: { lodash: '^3.0.0', lib: 'file:./lib' } },
      lib: { name: 'lib', version: '1.0.0', dependencies: { lodash: '^4.17.0' } },
      'node_modules/lib': { link: true, resolved: 'lib' },
      'node_modules/lodash': { version: '3.10.1' },
      'lib/node_modules/lodash': { version: '4.17.11' },
    };
    const installed = {
      versions: new Map([['lodash', new Set(['3.10.1', '4.17.11'])]]),
      direct: new Set(['lodash']),
      packages,
    };

    const { vulns } = await computeVulnerabilities(
      {
        descriptors: [{ name: 'lodash', range: '^3.0.0', field: 'dependencies' }],
        installed,
        manifestPaths: [''], // standalone: the root is the only manifest
      },
      registry
    );

    const v = vulns.get('lodash');
    assert.ok(v, 'lodash is still flagged as vulnerable');
    assert.equal(v.pinConflict, false, 'a local dependency is not a second manifest');
    assert.ok(!v.instances.some((i) => i.conflict), 'no instance is flagged');
  });
});

// --- Unapplied overrides -----------------------------------------------------
//
// An override npm never applied: the pin is in package.json, but resolution
// happened before it was added, so the lockfile still holds the old version.
// See docs/2026-08-26-spike-reresolve.md for the measured npm behavior.

describe('computeVulnerabilities — unapplied overrides', () => {
  // jsdom's undici edge: declared ^7.25.0, resolved 7.28.0, mandated 7.29.0.
  /** @param {string} undiciVersion */
  const scopedTree = (undiciVersion) =>
    treeWith({
      packages: {
        '': {},
        'node_modules/jsdom': { version: '29.1.1', dependencies: { undici: '^7.25.0' } },
        'node_modules/undici': { version: undiciVersion },
      },
    });

  it('flags a scoped pin the lockfile does not reflect', async () => {
    const { unappliedOverrides } = await computeVulnerabilities(
      { overrides: { jsdom: { undici: '7.29.0' } }, installed: scopedTree('7.28.0') },
      stubRegistry()
    );

    assert.deepEqual(unappliedOverrides.get('jsdom')?.mandates, [
      {
        name: 'undici',
        mandated: '7.29.0',
        found: [
          {
            parentName: 'jsdom',
            parentVersion: '29.1.1',
            path: 'node_modules/undici',
            installedVersion: '7.28.0',
          },
        ],
      },
    ]);
  });

  it('does not flag a scoped pin the lockfile already reflects', async () => {
    const { unappliedOverrides } = await computeVulnerabilities(
      { overrides: { jsdom: { undici: '7.29.0' } }, installed: scopedTree('7.29.0') },
      stubRegistry()
    );

    assert.equal(unappliedOverrides.size, 0);
  });

  it('flags a top-level pin the lockfile does not reflect', async () => {
    const installed = treeWith({
      packages: { '': {}, 'node_modules/undici': { version: '7.28.0' } },
    });

    const { unappliedOverrides } = await computeVulnerabilities(
      { overrides: { undici: '7.29.0' }, installed },
      stubRegistry()
    );

    assert.equal(unappliedOverrides.get('undici')?.mandates[0].mandated, '7.29.0');
    assert.equal(unappliedOverrides.get('undici')?.mandates[0].found[0].installedVersion, '7.28.0');
  });

  it("leaves an override for a package no longer in the tree as 'dead', not unapplied", async () => {
    const installed = treeWith({ packages: { '': {}, 'node_modules/unrelated': { version: '1.0.0' } } });

    const { unappliedOverrides, removableOverrides } = await computeVulnerabilities(
      { overrides: { leftpad: '1.3.0' }, installed },
      stubRegistry()
    );

    assert.equal(unappliedOverrides.size, 0);
    assert.deepEqual(removableOverrides.get('leftpad'), { pin: '1.3.0', reason: 'dead' });
  });

  it('never offers an unapplied override for removal', async () => {
    // Nothing declares a dependency on `leftpad`, so the tree-based analysis
    // would call it 'dead' — but the tree never applied the pin, so that verdict
    // is drawn from a resolution this override had no part in.
    const installed = treeWith({
      packages: { '': {}, 'node_modules/leftpad': { version: '1.2.0' } },
    });

    const { unappliedOverrides, removableOverrides } = await computeVulnerabilities(
      { overrides: { leftpad: '1.3.0' }, installed },
      stubRegistry()
    );

    assert.equal(unappliedOverrides.has('leftpad'), true);
    assert.equal(removableOverrides.has('leftpad'), false);
  });

  it('ignores a versionless workspace link rather than inventing a finding', async () => {
    const installed = treeWith({
      packages: {
        '': {},
        'packages/web': { version: '1.0.0' },
        // How npm records a workspace: a link with no version of its own.
        'node_modules/@acme/web': { resolved: 'packages/web', link: true },
      },
    });

    const { unappliedOverrides } = await computeVulnerabilities(
      { overrides: { '@acme/web': '2.0.0' }, installed },
      stubRegistry()
    );

    assert.equal(unappliedOverrides.size, 0);
  });

  it('does not judge a version-scoped key it cannot parse', async () => {
    const installed = treeWith({
      packages: {
        '': {},
        'node_modules/minimatch': { version: '9.0.9', dependencies: { 'brace-expansion': '^2.0.1' } },
        'node_modules/brace-expansion': { version: '2.0.1' },
      },
    });

    const { unappliedOverrides } = await computeVulnerabilities(
      { overrides: { 'brace-expansion@2': '2.1.4' }, installed },
      stubRegistry()
    );

    assert.equal(unappliedOverrides.size, 0);
  });

  it('ignores a "$name" reference, which pins no concrete version', async () => {
    const installed = treeWith({
      packages: { '': {}, 'node_modules/undici': { version: '7.28.0' } },
    });

    const { unappliedOverrides } = await computeVulnerabilities(
      { overrides: { undici: '$undici' }, installed },
      stubRegistry()
    );

    assert.equal(unappliedOverrides.size, 0);
  });
});

// --- Fixes that need no override --------------------------------------------

// Whether re-resolving alone would fix every copy, and which of the user's own
// overrides stand in the way (the 2026-10-17 field report, F1 and F2).
describe('computeVulnerabilities — fixable in range', () => {
  const twoDependents = (pkgBRange = '^1.2.0') => ({
    versions: new Map([['dependency-a', new Set(['1.2.0'])]]),
    direct: new Set(['pkg-a', 'pkg-b']),
    packages: {
      '': { dependencies: { 'pkg-a': '^1.0.0', 'pkg-b': '^1.0.0' } },
      'node_modules/pkg-a': { version: '1.0.0', dependencies: { 'dependency-a': '^1.2.0' } },
      'node_modules/pkg-b': { version: '1.0.0', dependencies: { 'dependency-a': pkgBRange } },
      'node_modules/dependency-a': { version: '1.2.0' },
    },
  });
  const registry = (extra = {}) =>
    stubRegistry({
      meta: { 'dependency-a': { versions: ['1.2.0', '1.3.0'], distTags: {} } },
      advisories: { 'dependency-a': [advisory({ vulnerable_versions: '<1.3.0', severity: 'high' })] },
      ...extra,
    });
  /**
   * @param {InstalledTree} installed
   * @param {Overrides} [overrides]
   * @param {ReturnType<typeof registry>} [reg]
   */
  const audit = async (installed, overrides, reg = registry()) =>
    (await computeVulnerabilities({ installed, overrides }, reg)).vulns.get('dependency-a');

  // The F2 shape: the next run would call a pin here "not needed".
  it('reports a fix every dependent\'s range already allows', async () => {
    const v = await audit(twoDependents());
    assert.ok(v);

    assert.equal(v.inRangeFix, true);
    assert.deepEqual(v.heldBy, []);
    assert.equal(defaultOverrideSelection(v), '1.3.0', 'what `o` stages is unchanged until v3');
  });

  it('is false when one dependent\'s newest in-range version is still vulnerable', async () => {
    const v = await audit(twoDependents('~1.2.0'));
    assert.ok(v);

    assert.equal(v.inRangeFix, false, 'pkg-b can only reach 1.2.x');
  });

  it('is false, and judges no override, when candidates could not be verified', async () => {
    const v = await audit(twoDependents(), { 'dependency-a': '1.2.0' }, registry({ ok: false }));
    assert.ok(v);

    assert.equal(v.inRangeFix, false);
    assert.equal(v.heldBy, null);
  });

  it('names a top-level or scoped pin that holds a vulnerable version', async () => {
    const v = await audit(twoDependents(), { 'dependency-a': '1.2.0', 'pkg-b': { 'dependency-a': '~1.2.0' } });
    assert.ok(v);

    assert.deepEqual(v.heldBy, [
      { key: 'dependency-a', pin: '1.2.0' },
      { key: 'pkg-b', pin: '~1.2.0' },
    ]);
  });

  it('leaves out a pin that lands on a safe version', async () => {
    const v = await audit(twoDependents(), { 'pkg-a': { 'dependency-a': '^1.3.0' }, 'pkg-b': { '.': '1.0.0' } });
    assert.ok(v);

    assert.deepEqual(v.heldBy, []);
  });

  it('cannot judge a pin nested deeper than the writer puts one', async () => {
    const v = await audit(twoDependents(), { 'pkg-a': { other: { 'dependency-a': '1.2.0' } } });
    assert.ok(v);

    assert.equal(v.heldBy, null);
  });
});

// --- After the install ---------------------------------------------------------

describe('checkInstall', () => {
  // The 2026-11-04 field report's shape, cut down: a workspace reaches co-body
  // (qs ^6.5.2) and editorconfig (minimatch ~10.2.4), and npm kept the locked
  // versions after the run wrote pins for both.
  /** @param {Record<string, string>} [versions] */
  const tree = (versions = {}) => /** @type {LockPackages} */ ({
    '': {},
    'packages/a': { name: '@acme/a', version: '1.0.0', dependencies: { 'co-body': '6.2.0', editorconfig: '3.0.2' } },
    'node_modules/@acme/a': { link: true },
    'node_modules/co-body': { version: '6.2.0', dependencies: { qs: '^6.5.2' } },
    'node_modules/qs': { version: versions.qs ?? '6.16.0' },
    'node_modules/editorconfig': { version: '3.0.2', dependencies: { minimatch: '~10.2.4' } },
    'node_modules/minimatch': { version: versions.minimatch ?? '10.2.6' },
  });
  const pins = [{ name: 'qs', to: '6.17.1' }, { name: 'minimatch', to: '11.0.4' }];
  const overrides = { qs: '6.17.1', minimatch: '11.0.4' };

  it('reports each pin the lockfile is still below, with what its dependents declare', () => {
    const { notLanded } = checkInstall(tree(), overrides, pins, null);

    assert.deepEqual(notLanded, [
      {
        name: 'qs',
        parent: null,
        pin: '6.17.1',
        copies: [{ path: 'node_modules/qs', version: '6.16.0', dependents: [{ name: 'co-body', range: '^6.5.2' }] }],
        inRange: true,
      },
      {
        name: 'minimatch',
        parent: null,
        pin: '11.0.4',
        copies: [
          { path: 'node_modules/minimatch', version: '10.2.6', dependents: [{ name: 'editorconfig', range: '~10.2.4' }] },
        ],
        inRange: false,
      },
    ]);
  });

  // npm 11's `npm update` lands on the newest version in range, which can be past
  // the pin (field report, F2). That copy isn't held back by anything.
  it('stays quiet about a copy that landed above its pin', () => {
    const { notLanded } = checkInstall(tree({ qs: '6.17.2', minimatch: '11.0.4' }), overrides, pins, null);

    assert.deepEqual(notLanded, []);
  });

  it('only judges pins from this run', () => {
    const { notLanded } = checkInstall(tree(), overrides, [], null);

    assert.deepEqual(notLanded, []);
  });

  it('reports a scoped pin under the parent it was written for', () => {
    const packages = {
      ...tree(),
      'node_modules/jsdom': { version: '29.1.1', dependencies: { undici: '^7.25.0' } },
      'node_modules/jsdom/node_modules/undici': { version: '7.30.0' },
    };
    const { notLanded } = checkInstall(
      packages,
      { jsdom: { undici: '7.30.1' } },
      [{ name: 'undici', to: '7.30.1', parent: 'jsdom' }],
      null
    );

    assert.deepEqual(notLanded.map((g) => [g.parent, g.name, g.copies[0].version, g.inRange]), [['jsdom', 'undici', '7.30.0', true]]);
  });

  // npm never applies an override inside a bundled dependency.
  it('leaves out a bundled copy', () => {
    const packages = {
      ...tree(),
      'node_modules/bundler': { version: '1.0.0', dependencies: { minimatch: '^9.0.0' } },
      'node_modules/bundler/node_modules/minimatch': { version: '9.0.0', inBundle: true },
    };

    const { notLanded } = checkInstall(packages, overrides, pins, null);

    assert.deepEqual(notLanded.find((g) => g.name === 'minimatch')?.copies.map((c) => c.version), ['10.2.6']);
  });

  // A reinstall, and `npm update` on some npm releases, applies every override in
  // the file. The run in the field report would have lowered devalue a major.
  it('lists older overrides not in effect, once there is a route to print', () => {
    const packages = { ...tree(), 'node_modules/devalue': { version: '6.0.3' }, 'node_modules/nuxt': { version: '4.6.4', dependencies: { devalue: '^6.0.3' } } };
    const all = { ...overrides, devalue: '5.9.4' };

    assert.deepEqual(checkInstall(packages, all, pins, null).stale, [
      { name: 'devalue', parent: null, pin: '5.9.4', installed: ['6.0.3'] },
    ]);
    assert.deepEqual(checkInstall(packages, all, [], null).stale, [], 'no gap, so no route that could apply it');
  });

  describe('what is still vulnerable', () => {
    /**
     * @param {string} range
     * @param {Partial<Vuln>} [extra]
     */
    const flagged = (range, extra = {}) =>
      vulnFixture({ advisories: [advisory({ vulnerable_versions: range })], safeVersions: [], instances: [], firstPatched: null, ...extra });

    it('re-tests the audit the run started from against the new lockfile', () => {
      const vulns = new Map([
        ['qs', flagged('<=6.16.0', { safeVersions: ['6.16.1'], firstPatched: '6.16.1' })],
        ['co-body', flagged('<6.0.0')],
        ['editorconfig', flagged('<=3.0.2')],
      ]);

      const { stillVulnerable } = checkInstall(tree({ qs: '6.17.1' }), overrides, pins, vulns);

      assert.deepEqual(stillVulnerable.map((v) => [v.name, v.versions, v.reason]), [['editorconfig', ['3.0.2'], 'unpatched']]);
    });

    it("doesn't repeat a copy already reported as not applied", () => {
      const vulns = new Map([['qs', flagged('<=6.16.0', { safeVersions: ['6.16.1'], firstPatched: '6.16.1' })]]);

      assert.deepEqual(checkInstall(tree(), overrides, pins, vulns).stillVulnerable, []);
    });

    it('says whether a safe version fits what the dependents declare', () => {
      const vulns = new Map([
        ['qs', flagged('<=6.16.0', { safeVersions: ['6.16.1'], firstPatched: '6.16.1' })],
        ['minimatch', flagged('>=7.0.0 <11.0.1', { safeVersions: ['11.0.1'], firstPatched: '11.0.1' })],
      ]);

      const { stillVulnerable } = checkInstall(tree(), {}, [], vulns);

      assert.deepEqual(stillVulnerable.map((v) => [v.name, v.reason, v.firstPatched]), [
        ['qs', 'in-range', '6.16.1'],
        ['minimatch', 'outside', '11.0.1'],
      ]);
    });
  });

  it('reads an npm-generated lockfile', async () => {
    const lock = JSON.parse(await readFile(new URL('../fixtures/unapplied-override-toplevel/lock.json', import.meta.url), 'utf8'));
    const manifest = JSON.parse(await readFile(new URL('../fixtures/unapplied-override-toplevel/manifest.json', import.meta.url), 'utf8'));

    const { notLanded } = checkInstall(lock.packages, manifest.overrides, [{ name: 'brace-expansion', to: '1.1.16' }], null);

    assert.deepEqual(notLanded.map((g) => [g.name, g.copies.map((c) => c.version), g.inRange]), [['brace-expansion', ['1.1.11'], true]]);
  });

  it('returns empty lists without a lockfile', () => {
    assert.deepEqual(checkInstall(null, overrides, pins, null), { notLanded: [], unmatched: [], stale: [], stillVulnerable: [] });
  });

  // A pin keyed to a parent version the same run upgraded away pins nothing, and
  // no edge exists for `unappliedOverrides` to compare.
  describe('a pin under a parent@version key no installed parent matches', () => {
    /** @param {string} coBody */
    const upgraded = (coBody) => /** @type {LockPackages} */ ({
      '': { dependencies: { 'co-body': coBody } },
      'node_modules/co-body': { version: coBody, dependencies: { qs: '^6.5.2' } },
      'node_modules/qs': { version: '6.17.1' },
    });

    it('is reported as unmatched', () => {
      const pin = { name: 'qs', to: '6.17.1', parent: 'co-body@6.2.0' };
      const { unmatched, notLanded } = checkInstall(upgraded('6.3.0'), { 'co-body@6.2.0': { qs: '6.17.1' } }, [pin], null);

      assert.deepEqual(unmatched, [{ name: 'qs', parent: 'co-body@6.2.0', pin: '6.17.1' }]);
      assert.deepEqual(notLanded, []);
    });

    it('is quiet when a parent at that version, or in that range, still declares the package', () => {
      const exact = { name: 'qs', to: '6.17.1', parent: 'co-body@6.2.0' };
      const range = { name: 'qs', to: '6.17.1', parent: 'co-body@^6.0.0' };

      assert.deepEqual(checkInstall(upgraded('6.2.0'), { 'co-body@6.2.0': { qs: '6.17.1' } }, [exact], null).unmatched, []);
      assert.deepEqual(checkInstall(upgraded('6.3.0'), { 'co-body@^6.0.0': { qs: '6.17.1' } }, [range], null).unmatched, []);
    });

    it('leaves a bare parent key alone', () => {
      const pin = { name: 'qs', to: '6.17.1', parent: 'co-body' };

      assert.deepEqual(checkInstall(upgraded('6.3.0'), { 'co-body': { qs: '6.17.1' } }, [pin], null).unmatched, []);
    });
  });
});

// The 2026-11-04 field report's second run (F5): `o` on qs offered 6.16.1 first,
// and accepting it rewrote the user's 6.17.1 pin downward.
describe('computeVulnerabilities — the global picker never starts below your pin', () => {
  const installed = treeWith({
    versions: new Map([['qs', new Set(['6.16.0'])]]),
    packages: {
      '': {},
      'node_modules/co-body': { version: '6.2.0', dependencies: { qs: '^6.5.2' } },
      'node_modules/qs': { version: '6.16.0' },
    },
  });
  const registry = stubRegistry({
    meta: { qs: { versions: ['6.16.0', '6.16.1', '6.16.2', '6.17.1'], distTags: {} } },
    advisories: { qs: [advisory({ vulnerable_versions: '<=6.16.0', severity: 'moderate' })] },
  });
  /** @param {Overrides} overrides */
  const qs = async (overrides) =>
    present((await computeVulnerabilities({ installed, overrides }, registry)).vulns.get('qs'), 'qs row');

  it('starts at an existing safe top-level pin', async () => {
    const v = await qs({ qs: '6.17.1' });

    assert.deepEqual(v.safeVersions, ['6.17.1']);
    assert.equal(defaultOverrideSelection(v), '6.17.1', 'so accepting it finds the pin already present');
    assert.equal(v.firstPatched, '6.16.1', "the row's fixed-in column is unchanged");
  });

  it('reads a self-pin under "."', async () => {
    assert.deepEqual((await qs({ qs: { '.': '6.16.2' } })).safeVersions, ['6.16.2', '6.17.1']);
  });

  it('ignores a pin that is itself vulnerable, or not a version', async () => {
    assert.deepEqual((await qs({ qs: '6.16.0' })).safeVersions, ['6.16.1', '6.16.2', '6.17.1']);
    assert.deepEqual((await qs({ qs: '^6.16.0' })).safeVersions, ['6.16.1', '6.16.2', '6.17.1']);
  });

  it('leaves the list alone without a pin', async () => {
    assert.deepEqual((await qs({})).safeVersions, ['6.16.1', '6.16.2', '6.17.1']);
  });
});

describe('staleOverrides and staleOverridesApplied', () => {
  // The 2026-11-04 field report's vue pin, cut down: the root pins vue 3.5.43
  // while the lockfile has 3.5.44, and this run writes a pin for qs.
  /** @param {LockPackages} [extra] */
  const tree = (extra = {}) => /** @type {LockPackages} */ ({
    '': {},
    'packages/a': { name: '@acme/a', version: '1.0.0', dependencies: { vue: '^3.5.0', 'co-body': '6.2.0' } },
    'node_modules/@acme/a': { link: true },
    'node_modules/vue': { version: '3.5.44' },
    'node_modules/co-body': { version: '6.2.0', dependencies: { qs: '^6.5.2' } },
    'node_modules/qs': { version: '6.16.0' },
    ...extra,
  });
  const overrides = { vue: '3.5.43', qs: '6.17.1' };
  const pins = [{ name: 'qs', to: '6.17.1' }];

  it("lists the older overrides not in effect, leaving out this run's own pins", () => {
    assert.deepEqual(staleOverrides(tree(), overrides, pins), [{ name: 'vue', parent: null, pin: '3.5.43', installed: ['3.5.44'] }]);
  });

  // npm 11.19.1 and later nested the old pin under workspaces (spike, section 5).
  it('names a stale override the install acted on, with its copies before and after', () => {
    const before = tree();
    const after = tree({ 'packages/a/node_modules/vue': { version: '3.5.43' } });

    assert.deepEqual(staleOverridesApplied(staleOverrides(before, overrides, pins), before, after), [
      { name: 'vue', parent: null, pin: '3.5.43', installed: ['3.5.44'], before: 0, after: 1 },
    ]);
  });

  it('says nothing when the install left them alone', () => {
    const before = tree();

    assert.deepEqual(staleOverridesApplied(staleOverrides(before, overrides, pins), before, tree()), []);
  });
});

// npm 11.13.0 rejects an override of a package the root lists in
// optionalDependencies or peerDependencies, as for dependencies, but the writer
// only bumps dependencies and devDependencies in place.
describe('computeVulnerabilities — a root optional or peer dependency', () => {
  /** @param {Record<string, any>} root */
  async function minimistUnder(root) {
    const installed = {
      versions: new Map([['minimist', new Set(['1.2.0'])]]),
      packages: { '': root, 'node_modules/minimist': { version: '1.2.0' } },
    };
    const registry = stubRegistry({
      meta: { minimist: { versions: ['1.2.0', '1.2.6'], distTags: {} } },
      advisories: { minimist: [advisory({ vulnerable_versions: '<1.2.6', severity: 'critical' })] },
    });
    const { vulns } = await computeVulnerabilities({ installed }, registry);
    return present(vulns.get('minimist'));
  }

  for (const field of ['optionalDependencies', 'peerDependencies']) {
    it(`refuses the pin when the root lists it only in ${field}`, async () => {
      const v = await minimistUnder({ [field]: { minimist: '1.2.0' } });

      assert.equal(isPinBlocked(v), true);
      assert.equal(defaultOverrideSelection(v), null);
      assert.equal(
        pinBlockedReason(v, 'minimist'),
        `npm rejects an override of minimist, which your package.json lists in ${field} (1.2.0) (EOVERRIDE); edit that range by hand`
      );
    });
  }

  it('offers the pin when the root also lists it in dependencies, which the writer bumps', async () => {
    const v = await minimistUnder({ dependencies: { minimist: '1.2.0' }, optionalDependencies: { minimist: '1.2.0' } });

    assert.equal(isPinBlocked(v), false);
    assert.equal(defaultOverrideSelection(v), '1.2.6');
  });
});

// An advisory's severity comes off the network as any string.
describe('toSeverity', () => {
  it('reads a level whatever its case', () => {
    assert.equal(toSeverity('critical'), 'critical');
    assert.equal(toSeverity('Moderate'), 'moderate');
  });

  it("reads a level it doesn't know as low, and none as null", () => {
    assert.equal(toSeverity('info'), 'low');
    assert.equal(toSeverity(undefined), null);
    assert.equal(toSeverity(''), null);
    assert.equal(toSeverity(3), null);
  });

  it('never reads an Object.prototype key as a level', () => {
    assert.equal(toSeverity('constructor'), 'low');
  });
});
