// Unit tests for the default override-selection helper — the single source of
// truth the interactive pickers and the fixture harness share for "what does
// pressing `o` then <enter> stage?". Locking it down here keeps the pickers and
// the harness from silently drifting apart.

import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import {
  isPinnableInstance,
  pinnableInstances,
  defaultScopedChoiceIndex,
  shouldScope,
  defaultOverrideSelection,
  scopedOverrideSelection,
  crossedDependents,
  narrowerKey,
  movedCopies,
  noPinRoute,
  pinBlockedReason,
} from '../../src/override-select.js';
import { pinBlockedNote } from '../../src/components/Row.js';
import { INFO } from '../../src/icons.js';
import { instanceFixture, vulnFixture } from '../typed-fixtures.mjs';
import { FIXTURES_DIR, readJson, stageFixture, auditFixture } from '../fixture-helpers.mjs';
import { present } from '../narrow.mjs';

// A vuln instance as computeVulnerabilities emits it (only the fields the
// selector reads).
/**
 * @param {{ parentName?: string | null, parentVersion?: string | null, vulnerable?: boolean, safeCandidates?: string[] }} fields
 */
function instance({ parentName, parentVersion, vulnerable = true, safeCandidates = [] }) {
  return instanceFixture({ parentName, parentVersion, vulnerable, safeCandidates });
}

describe('isPinnableInstance', () => {
  it('is true only for a vulnerable instance with an in-range safe candidate', () => {
    assert.equal(isPinnableInstance(instance({ vulnerable: true, safeCandidates: ['1.2.3'] })), true);
    assert.equal(isPinnableInstance(instance({ vulnerable: false, safeCandidates: ['1.2.3'] })), false);
    assert.equal(isPinnableInstance(instance({ vulnerable: true, safeCandidates: [] })), false);
  });

  it('is false when an existing override would shadow the pin', () => {
    assert.equal(isPinnableInstance({ ...instance({ safeCandidates: ['1.2.3'] }), pinRefusal: { kind: 'shadowed', by: 'parent' } }), false);
  });

  it('is false for nullish or malformed instances', () => {
    assert.equal(isPinnableInstance(null), false);
    assert.equal(isPinnableInstance(undefined), false);
    // @ts-expect-error a malformed instance, on purpose
    assert.equal(isPinnableInstance({ vulnerable: true, safeCandidates: 'nope' }), false);
  });
});

describe('defaultScopedChoiceIndex', () => {
  it('points at the newest in-range safe version (last candidate)', () => {
    assert.equal(defaultScopedChoiceIndex(instanceFixture({ safeCandidates: ['1.1.16', '1.1.17', '1.1.18'] })), 2);
    // Must equal what vulnerabilities.js records as bestSafeInRange for the same
    // list, so the picker default and the audit's summary agree.
    const safeCandidates = ['2.0.2', '2.1.2'];
    assert.equal(safeCandidates[defaultScopedChoiceIndex(instanceFixture({ safeCandidates }))], '2.1.2');
  });
});

describe('shouldScope', () => {
  it('scopes a multi-version package with at least one fixable instance', () => {
    const vuln = vulnFixture({
      pinStrategy: 'scoped',
      instances: [instance({ parentName: 'a', safeCandidates: ['1.1.16'] })],
    });
    assert.equal(shouldScope(vuln), true);
  });

  it('does not scope when the strategy is global', () => {
    const vuln = vulnFixture({
      pinStrategy: 'global',
      instances: [instance({ parentName: 'a', safeCandidates: ['1.1.16'] })],
    });
    assert.equal(shouldScope(vuln), false);
  });

  it('does not scope when no instance is pinnable', () => {
    const vuln = vulnFixture({
      pinStrategy: 'scoped',
      instances: [instance({ parentName: 'a', vulnerable: true, safeCandidates: [] })],
    });
    assert.equal(shouldScope(vuln), false);
  });
});

describe('defaultOverrideSelection', () => {
  it('returns a scoped spec pinning each fixable dependent to its newest safe version', () => {
    const vuln = vulnFixture({
      pinStrategy: 'scoped',
      instances: [
        instance({ parentName: 'minimatch', parentVersion: '3.1.5', safeCandidates: ['1.1.15', '1.1.16'] }),
        instance({ parentName: 'minimatch', parentVersion: '9.0.9', safeCandidates: ['2.0.2', '2.1.2'] }),
        // already-safe instance: not vulnerable, so it's left alone
        instance({ parentName: 'other', vulnerable: false, safeCandidates: ['9.9.9'] }),
      ],
    });
    assert.deepEqual(defaultOverrideSelection(vuln), {
      scoped: [
        { parentName: 'minimatch', parentVersion: '3.1.5', parentSelector: 'minimatch@3.1.5', version: '1.1.16' },
        { parentName: 'minimatch', parentVersion: '9.0.9', parentSelector: 'minimatch@9.0.9', version: '2.1.2' },
      ],
    });
  });

  it('returns the lowest safe version string for a global vuln', () => {
    const vuln = vulnFixture({ pinStrategy: 'global', safeVersions: ['1.2.6', '1.2.7', '1.2.8'] });
    assert.equal(defaultOverrideSelection(vuln), '1.2.6');
  });

  it('returns null when there is no safe fix to offer', () => {
    assert.equal(defaultOverrideSelection(vulnFixture({ pinStrategy: 'global', safeVersions: [] })), null);
    assert.equal(defaultOverrideSelection(vulnFixture({ pinStrategy: 'global' })), null);
  });

  it('falls back to a global pin when a scoped vuln has no pinnable instance', () => {
    const vuln = vulnFixture({
      pinStrategy: 'scoped',
      instances: [instance({ parentName: 'a', vulnerable: true, safeCandidates: [] })],
      safeVersions: ['3.0.0', '3.0.1'],
    });
    assert.equal(defaultOverrideSelection(vuln), '3.0.0');
  });
});

describe('scopedOverrideSelection', () => {
  it('preserves scope and a user-selected version when other parent versions are not pinnable', () => {
    const instances = [
      instance({ parentName: '@scope/parent', parentVersion: '2.0.0', vulnerable: false, safeCandidates: ['2.1.0'] }),
      instance({ parentName: '@scope/parent', parentVersion: '1.0.0', safeCandidates: ['1.1.0', '1.2.0'] }),
      instance({ parentName: '@scope/parent', parentVersion: '3.0.0', safeCandidates: [] }),
    ];
    assert.deepEqual(scopedOverrideSelection(instances, [0]), {
      scoped: [{ parentName: '@scope/parent', parentVersion: '1.0.0', parentSelector: '@scope/parent@1.0.0', version: '1.1.0' }],
    });
  });

  it('keeps distinct selectors even when two parent versions choose the same target', () => {
    // A bare key would also pin the safe parent@2.0.0. In the real flow the audit
    // refuses this pair before selection (npm drops one of two same-version
    // keys); the writer refuses it too if the picker produces it.
    const spec = scopedOverrideSelection([
      instance({ parentName: 'parent', parentVersion: '1.0.0', safeCandidates: ['1.2.0'] }),
      instance({ parentName: 'parent', parentVersion: '1.1.0', safeCandidates: ['1.2.0'] }),
      instance({ parentName: 'parent', parentVersion: '2.0.0', vulnerable: false, safeCandidates: ['2.0.0'] }),
    ]);
    assert.deepEqual(spec.scoped.map((p) => p.parentSelector), ['parent@1.0.0', 'parent@1.1.0']);
  });
});

describe('pinnableInstances', () => {
  it('keeps only the vulnerable, fixable instances and tolerates a missing list', () => {
    const vuln = vulnFixture({
      instances: [
        instance({ parentName: 'a', vulnerable: true, safeCandidates: ['1.0.0'] }),
        instance({ parentName: 'b', vulnerable: false, safeCandidates: ['1.0.0'] }),
      ],
    });
    assert.deepEqual(pinnableInstances(vuln).map((i) => i.parentName), ['a']);
    assert.deepEqual(pinnableInstances({}), []);
  });
});

// The global picker's warning (the 2026-11-04 field report, F3): a pin to 11
// moved eslint's minimatch@3, which the advisory doesn't affect, and nothing said so.
describe('crossedDependents', () => {
  /**
   * @param {string} declaredRange
   * @param {string | null} installedVersion
   * @param {boolean} [vulnerable]
   * @param {string} [parentName]
   */
  const dep = (declaredRange, installedVersion, vulnerable = true, parentName = 'p') =>
    instanceFixture({ parentName, declaredRange, installedVersion, vulnerable });
  /**
   * @param {ReturnType<typeof dep>[]} instances
   * @param {string} version
   */
  const crossed = (instances, version) => {
    const { crossed: c, alreadySafe } = crossedDependents(vulnFixture({ instances }), version);
    return { crossed: c.map((i) => i.declaredRange), alreadySafe: alreadySafe.map((i) => i.declaredRange) };
  };

  it('names a dependent the pin takes to another major', () => {
    assert.deepEqual(crossed([dep('^10.2.2', '10.2.6')], '11.0.4').crossed, ['^10.2.2']);
  });

  // follow-redirects in the field report: nx declares exact 1.16.0.
  it('stays quiet for a patch past an exact version', () => {
    assert.deepEqual(crossed([dep('1.16.0', '1.16.1')], '1.16.2').crossed, []);
  });

  it('treats a 0.x minor as a major', () => {
    assert.deepEqual(crossed([dep('^0.8.8', '0.8.9')], '0.9.0').crossed, ['^0.8.8']);
    assert.deepEqual(crossed([dep('~0.8.8', '0.8.9')], '0.8.10').crossed, [], 'in range');
  });

  it('stays quiet when the version is inside the range', () => {
    assert.deepEqual(crossed([dep('^3.25.0 || ^4.0.0', '4.5.4')], '4.6.7').crossed, []);
    assert.deepEqual(crossed([dep('^1.0.0-rc.1', '1.0.0-rc.1')], '1.0.0').crossed, []);
  });

  it('skips a range it cannot read', () => {
    assert.deepEqual(crossed([dep('github:user/repo', '1.0.0')], '2.0.0').crossed, []);
  });

  it('marks the already-safe dependents the pin would move', () => {
    const result = crossed([dep('^3.1.2', '3.1.5', false), dep('^10.2.2', '10.2.6')], '11.0.4');

    assert.deepEqual(result, { crossed: ['^3.1.2', '^10.2.2'], alreadySafe: ['^3.1.2'] });
  });

  // The second run: the pin already moved them, so it moves nothing now. They're
  // still outside their declared major, so they're still named.
  it("doesn't count a safe dependent already on the pin's line, or one with no version", () => {
    const result = crossed([dep('^3.1.2', '11.0.4', false), dep('^3.1.2', null, false)], '11.0.4');

    assert.deepEqual(result, { crossed: ['^3.1.2', '^3.1.2'], alreadySafe: [] });
  });
});

describe('narrowerKey', () => {
  /**
   * @param {string[]} ranges  one advisory per range
   * @param {[string, boolean][]} copies  installed version, vulnerable
   */
  const vuln = (ranges, copies) =>
    vulnFixture({
      advisories: ranges.map((vulnerable_versions) => ({ vulnerable_versions })),
      instances: copies.map(([installedVersion, vulnerable]) => ({ installedVersion, vulnerable })),
    });

  it('starts the key where the advisory does, leaving older copies alone', () => {
    assert.equal(narrowerKey('minimatch', vuln(['>=7.0.0 <11.0.1'], [['3.1.5', false], ['10.2.6', true]]), '11.0.1'), 'minimatch@>=7');
  });

  it('keeps a lower bound that is not a major boundary', () => {
    assert.equal(narrowerKey('pkg', vuln(['>=2.3.0 <2.5.0'], [['2.1.0', false], ['2.4.0', true]]), '2.5.0'), 'pkg@>=2.3.0');
  });

  it('offers none without a safe copy below the advisory', () => {
    assert.equal(narrowerKey('glob', vuln(['>=9.0.0 <=14.0.1'], [['10.5.0', true], ['13.0.6', true]]), '14.0.2'), null);
  });

  it('offers none when an advisory has no lower bound', () => {
    assert.equal(narrowerKey('pkg', vuln(['<2.0.0'], [['0.5.0', false], ['1.0.0', true]]), '2.0.0'), null);
  });

  // The key would catch a newer, already-safe copy and lower it to the pin.
  it('offers none when the key would catch a newer copy', () => {
    assert.equal(narrowerKey('pkg', vuln(['>=7.0.0 <11.0.1'], [['3.1.5', false], ['10.2.6', true], ['12.0.0', false]]), '11.0.1'), null);
  });
});

describe('global-pin-moves-safe-copies fixture', () => {
  /** @type {string[]} */
  const dirs = [];
  after(async () => {
    for (const dir of dirs) await rm(dir, { recursive: true, force: true });
  });

  it('warns that the default pin moves the copy the advisory leaves alone', async () => {
    const fixture = path.join(FIXTURES_DIR, 'global-pin-moves-safe-copies');
    const work = await stageFixture(fixture);
    dirs.push(work);
    const { vulns } = await auditFixture(work, await readJson(path.join(fixture, 'registry.snapshot.json')));
    const vuln = present(vulns.get('minimatch'), 'minimatch row');

    const version = present(defaultOverrideSelection(vuln));
    assert.equal(version, '11.0.1');
    const { crossed, alreadySafe } = crossedDependents(vuln, /** @type {string} */ (version));

    assert.deepEqual(crossed.map((i) => `${i.parentName}@${i.parentVersion}`), ['glob@7.2.3', 'glob@11.1.0']);
    assert.deepEqual(alreadySafe.map((i) => `${i.parentName}@${i.parentVersion}`), ['glob@7.2.3']);
    assert.equal(narrowerKey('minimatch', vuln, /** @type {string} */ (version)), 'minimatch@>=7');
  });
});

// Agent mode's `moves`: every copy a global pin governs, not only the ones it
// takes past their major.
describe('movedCopies', () => {
  /**
   * @param {string} parentPath
   * @param {string} declaredRange
   * @param {string | null} installedVersion
   * @param {boolean} vulnerable
   */
  const dep = (parentPath, declaredRange, installedVersion, vulnerable) =>
    instanceFixture({ parentPath, parentName: parentPath.split('/').pop(), declaredRange, installedVersion, vulnerable });
  /**
   * @param {ReturnType<typeof dep>[]} instances
   * @param {string} version
   */
  const moves = (instances, version) =>
    movedCopies(vulnFixture({ instances }), version).map(({ instance, alreadySafe, crossesMajor, lowers }) => ({
      path: instance.parentPath,
      alreadySafe,
      crossesMajor,
      lowers,
    }));

  it('marks a safe copy it takes past its major, a vulnerable one within, and one it lowers', () => {
    const result = moves(
      [
        dep('node_modules/glob', '^3.1.1', '3.1.5', false),
        dep('node_modules/a', '^10.1.1', '10.2.6', true),
        dep('node_modules/b', '>=10', '12.0.0', false),
      ],
      '10.2.7'
    );

    assert.deepEqual(result, [
      { path: 'node_modules/glob', alreadySafe: true, crossesMajor: true, lowers: false },
      { path: 'node_modules/a', alreadySafe: false, crossesMajor: false, lowers: false },
      { path: 'node_modules/b', alreadySafe: true, crossesMajor: false, lowers: true },
    ]);
  });

  it("leaves out the root's own edge, which `o` bumps instead", () => {
    assert.deepEqual(moves([dep('', '^1.0.0', '1.0.0', true)], '2.0.0'), []);
  });

  // The writer only bumps a root dependency's range, so the transitive copies
  // stay where they are: listing them, or a narrower key to spare them, would
  // describe a pin that's never written (measured on npm 11.13.0).
  it('moves no other copy when the root depends on the package, and offers no narrower key', () => {
    const instances = [dep('', '~2.0.2', '2.0.2', true), dep('node_modules/minimatch', '^1.1.7', '1.1.16', false)];
    const vuln = vulnFixture({ instances, advisories: [{ vulnerable_versions: '>=2.0.0 <2.0.3' }] });

    assert.deepEqual(moves(instances, '2.1.2'), []);
    assert.deepEqual(crossedDependents(vuln, '2.1.2'), { crossed: [], alreadySafe: [] });
  });

  it('agrees with crossedDependents on the copies past their major', () => {
    const instances = [dep('node_modules/glob', '^3.1.1', '3.1.5', false), dep('node_modules/a', '^10.1.1', '10.2.6', true)];
    const vuln = vulnFixture({ instances });

    assert.deepEqual(
      movedCopies(vuln, '11.0.4').filter((m) => m.crossesMajor).map((m) => m.instance),
      crossedDependents(vuln, '11.0.4').crossed
    );
  });
});

// The fix that needs no pin, shared by the row hint, the blocked note and the
// plan's `route`, so the three can't disagree.
describe('noPinRoute', () => {
  const refused = instanceFixture({
    parentName: 'p',
    vulnerable: true,
    safeCandidates: ['2.1.7'],
    pinRefusal: { kind: 'shadowed', by: 'minimatch@9.0.9' },
  });
  /** @param {Partial<import('../../src/types.js').Vuln>} fields */
  const vuln = (fields) => vulnFixture({ pinStrategy: 'global', pinConflict: false, instances: [], ...fields });

  it('offers npm update alone when every range reaches a safe version and nothing holds the package', () => {
    assert.deepEqual(noPinRoute(vuln({ inRangeFix: true, heldBy: [] }), 'qs'), { removeOverrides: [], run: 'npm update qs' });
  });

  it("offers nothing while the user's own pin holds a package that isn't blocked", () => {
    assert.equal(noPinRoute(vuln({ inRangeFix: true, heldBy: [{ key: 'qs', pin: '6.10.0' }] }), 'qs'), null);
  });

  it('names the pins to delete first when every pin is refused', () => {
    const held = [{ key: 'minimatch@9.0.9', pin: '2.1.4' }];
    const blocked = vuln({ pinStrategy: 'scoped', instances: [refused], inRangeFix: true, heldBy: held });

    assert.deepEqual(noPinRoute(blocked, 'brace-expansion'), { removeOverrides: held, run: 'npm update brace-expansion' });
  });

  it("offers nothing without an in-range fix, when overrides can't be judged, or on a cross-workspace conflict", () => {
    assert.equal(noPinRoute(vuln({ inRangeFix: false, heldBy: [] }), 'qs'), null);
    assert.equal(noPinRoute(vuln({ inRangeFix: true, heldBy: null }), 'qs'), null);
    assert.equal(noPinRoute(vuln({ inRangeFix: true, heldBy: [], pinConflict: true }), 'qs'), null);
  });
});

describe('pinBlockedReason', () => {
  it("is the blocked row's note without its icon", () => {
    const v = vulnFixture({
      pinStrategy: 'scoped',
      pinConflict: false,
      inRangeFix: true,
      heldBy: [{ key: 'minimatch@9.0.9', pin: '2.1.4' }],
      instances: [{ parentName: 'p', vulnerable: true, safeCandidates: ['2.1.7'], pinRefusal: { kind: 'shadowed', by: 'minimatch@9.0.9' } }],
    });

    assert.equal(
      pinBlockedReason(v, 'brace-expansion'),
      'your override "minimatch@9.0.9" pins brace-expansion to 2.1.4 — remove that pin, then run npm update brace-expansion'
    );
    assert.equal(pinBlockedNote(v, 'brace-expansion'), `${INFO} ${pinBlockedReason(v, 'brace-expansion')}`);
  });

  it('is null when nothing blocks the pin', () => {
    assert.equal(pinBlockedReason(vulnFixture({ pinStrategy: 'global', pinConflict: false, instances: [] }), 'qs'), null);
  });
});
