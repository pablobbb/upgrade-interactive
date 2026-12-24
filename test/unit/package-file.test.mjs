// Unit tests for manifest loading and the upgrade/override write-back logic.
//
// These use real temp files (no network, no shared state): each test gets a
// fresh throwaway project directory, cleaned up afterwards.

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadManifest, applyUpgrades, loadProject, applyProject } from '../../src/package-file.js';

/** @import { OverrideSpec, PackageJson } from '../../src/types.js' */

/** @type {string[]} */
const tmpDirs = [];
afterEach(async () => {
  for (const dir of tmpDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** @param {Record<string, string>} files */
async function project(files) {
  const dir = await mkdtemp(path.join(tmpdir(), 'nui-pkg-'));
  tmpDirs.push(dir);
  for (const [name, content] of Object.entries(files)) {
    await writeFile(path.join(dir, name), content, 'utf8');
  }
  return dir;
}

/**
 * @param {PackageJson} obj
 * @param {number | string} [indent]
 * @param {boolean} [trailingNewline]
 */
const pkg = (obj, indent = 2, trailingNewline = true) =>
  JSON.stringify(obj, null, indent) + (trailingNewline ? '\n' : '');

/** @param {string} dir */
async function readJson(dir) {
  return JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8'));
}
/** @param {string} dir */
async function readRaw(dir) {
  return readFile(path.join(dir, 'package.json'), 'utf8');
}

// --- loadManifest ------------------------------------------------------------

describe('loadManifest', () => {
  it('extracts and alphabetically sorts descriptors across both fields', async () => {
    const dir = await project({
      'package.json': pkg({ dependencies: { chalk: '^5.0.0', axios: '^1.0.0' }, devDependencies: { zod: '^3.0.0' } }),
    });

    const m = await loadManifest(dir);

    assert.deepEqual(m.descriptors.map((d) => d.name), ['axios', 'chalk', 'zod']);
    assert.equal(m.descriptors.find((d) => d.name === 'zod')?.field, 'devDependencies');
  });

  it('detects the tab indentation used by the manifest', async () => {
    const dir = await project({ 'package.json': pkg({ dependencies: { a: '1.0.0' } }, '\t') });

    const m = await loadManifest(dir);

    assert.equal(m.indent, '\t');
  });

  it('records whether the manifest ended with a trailing newline', async () => {
    const withNl = await project({ 'package.json': '{}\n' });
    const withoutNl = await project({ 'package.json': '{}' });

    assert.equal((await loadManifest(withNl)).trailingNewline, true);
    assert.equal((await loadManifest(withoutNl)).trailingNewline, false);
  });

  it('records whether the manifest uses CRLF line endings', async () => {
    const crlf = await project({ 'package.json': '{\r\n  "name": "a"\r\n}\r\n' });
    const lf = await project({ 'package.json': '{\n  "name": "a"\n}\n' });
    const oneLine = await project({ 'package.json': '{}' });

    assert.equal((await loadManifest(crlf)).eol, '\r\n');
    assert.equal((await loadManifest(lf)).eol, '\n');
    assert.equal((await loadManifest(oneLine)).eol, '\n');
  });

  it('throws a helpful error when package.json is missing', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'nui-pkg-'));
    tmpDirs.push(dir);

    await assert.rejects(() => loadManifest(dir), /No package\.json found/);
  });

  it('throws when package.json is not valid JSON', async () => {
    const dir = await project({ 'package.json': '{ not json' });

    await assert.rejects(() => loadManifest(dir), /Could not parse/);
  });
});

// --- applyUpgrades -----------------------------------------------------------

describe('applyUpgrades', () => {
  it('applies a changed selection and writes it back to disk', async () => {
    const dir = await project({ 'package.json': pkg({ dependencies: { chalk: '^4.0.0' } }) });
    const m = await loadManifest(dir);

    const res = await applyUpgrades(m, new Map([['chalk', '^5.0.0']]));

    assert.deepEqual(res.applied, [{ name: 'chalk', field: 'dependencies', from: '^4.0.0', to: '^5.0.0' }]);
    assert.equal((await readJson(dir)).dependencies.chalk, '^5.0.0');
  });

  it('does not apply (or write) a selection equal to the current range', async () => {
    const original = pkg({ dependencies: { chalk: '^4.0.0' } });
    const dir = await project({ 'package.json': original });
    const m = await loadManifest(dir);

    const res = await applyUpgrades(m, new Map([['chalk', '^4.0.0']]));

    assert.equal(res.applied.length, 0);
    assert.equal(await readRaw(dir), original, 'file should be left untouched');
  });

  it('keeps a CRLF manifest CRLF, so only the changed lines differ', async () => {
    const original = pkg({ dependencies: { chalk: '^4.0.0', zod: '^3.0.0' } }).replace(/\n/g, '\r\n');
    const dir = await project({ 'package.json': original });

    await applyUpgrades(await loadManifest(dir), new Map([['chalk', '^5.0.0']]), { minimist: '1.2.6' });

    const raw = await readRaw(dir);
    assert.equal(JSON.parse(raw).dependencies.chalk, '^5.0.0');
    assert.doesNotMatch(raw, /[^\r]\n/, 'no bare LF');
    assert.ok(raw.endsWith('}\r\n'), 'keeps the trailing CRLF');
    assert.ok(raw.includes('"zod": "^3.0.0"\r\n'), 'an untouched line is unchanged');
  });

  it('adds a new npm override, creating the overrides block', async () => {
    const dir = await project({ 'package.json': pkg({ dependencies: { a: '1.0.0' } }) });
    const m = await loadManifest(dir);

    const res = await applyUpgrades(m, new Map(), { minimist: '1.2.6' });

    assert.deepEqual(res.overrides, [{ name: 'minimist', to: '1.2.6' }]);
    assert.deepEqual((await readJson(dir)).overrides, { minimist: '1.2.6' });
  });

  it('writes scoped pins as nested per-parent overrides', async () => {
    const dir = await project({ 'package.json': pkg({ dependencies: { a: '1.0.0' } }) });
    const m = await loadManifest(dir);

    const res = await applyUpgrades(m, new Map(), {
      'dependency-a': {
        scoped: [
          { parentName: 'pkg-a', version: '1.3.0' },
          { parentName: 'pkg-b', version: '0.4.2' },
        ],
      },
    });

    assert.deepEqual(res.overrides, [
      { name: 'dependency-a', to: '1.3.0', parent: 'pkg-a' },
      { name: 'dependency-a', to: '0.4.2', parent: 'pkg-b' },
    ]);
    assert.deepEqual((await readJson(dir)).overrides, {
      'pkg-a': { 'dependency-a': '1.3.0' },
      'pkg-b': { 'dependency-a': '0.4.2' },
    });
  });

  it('qualifies keys with parent@version when one parent needs different child pins', async () => {
    const dir = await project({ 'package.json': pkg({ dependencies: { a: '1.0.0' } }) });
    const m = await loadManifest(dir);

    const res = await applyUpgrades(m, new Map(), {
      'dependency-a': {
        scoped: [
          { parentName: 'pkg-a', parentVersion: '1.0.0', version: '1.3.0' },
          { parentName: 'pkg-a', parentVersion: '2.0.0', version: '2.5.0' },
        ],
      },
    });

    assert.deepEqual((await readJson(dir)).overrides, {
      'pkg-a@1.0.0': { 'dependency-a': '1.3.0' },
      'pkg-a@2.0.0': { 'dependency-a': '2.5.0' },
    });
    assert.deepEqual(res.overrides, [
      { name: 'dependency-a', to: '1.3.0', parent: 'pkg-a@1.0.0' },
      { name: 'dependency-a', to: '2.5.0', parent: 'pkg-a@2.0.0' },
    ]);
  });

  it('keeps a bare parent key when the same parent maps to a single target', async () => {
    const dir = await project({ 'package.json': pkg({ dependencies: { a: '1.0.0' } }) });
    const m = await loadManifest(dir);

    await applyUpgrades(m, new Map(), {
      'dependency-a': {
        scoped: [
          { parentName: 'pkg-a', parentVersion: '1.0.0', version: '1.3.0' },
          { parentName: 'pkg-a', parentVersion: '1.0.1', version: '1.3.0' },
        ],
      },
    });

    assert.deepEqual((await readJson(dir)).overrides, { 'pkg-a': { 'dependency-a': '1.3.0' } });
  });

  it('refuses to add a qualified key beside a pre-existing bare parent override', async () => {
    // npm applies only one of "pkg-a" and "pkg-a@1.0.0", so writing both would
    // report pins that never take effect. The audit normally refuses these pins
    // first (pinRefusal); this is the writer's own backstop.
    const original = pkg({ overrides: { 'pkg-a': { other: '2.0.0' } } });
    const dir = await project({ 'package.json': original });
    const m = await loadManifest(dir);

    await assert.rejects(
      () =>
        applyUpgrades(m, new Map(), {
          'dependency-a': {
            scoped: [
              { parentName: 'pkg-a', parentVersion: '1.0.0', version: '1.3.0' },
              { parentName: 'pkg-a', parentVersion: '2.0.0', version: '2.5.0' },
            ],
          },
        }),
      /"pkg-a" and "pkg-a@1\.0\.0" side by side.*Nothing was written/
    );
    assert.equal(await readRaw(dir), original);
  });

  it('refuses two pins in one run that would put a bare and a qualified key for one parent side by side', async () => {
    // Each pin is fine alone; the mix only exists between them, so the audit
    // can't see it.
    const original = pkg({});
    const dir = await project({ 'package.json': original });
    const m = await loadManifest(dir);

    await assert.rejects(
      () =>
        applyUpgrades(m, new Map(), {
          inflight: { scoped: [{ parentName: 'glob', parentVersion: '7.2.3', version: '1.0.6' }] },
          minimatch: {
            scoped: [{ parentName: 'glob', parentVersion: '7.2.3', parentSelector: 'glob@7.2.3', version: '3.1.5' }],
          },
        }),
      /"glob" and "glob@7\.2\.3" side by side/
    );
    assert.equal(await readRaw(dir), original);
  });

  it('leaves a bare and qualified mix already in the file alone when the run touches neither', async () => {
    const dir = await project({
      'package.json': pkg({ overrides: { glob: { inflight: '1.0.6' }, 'glob@7.2.3': { minimatch: '3.1.5' } } }),
    });
    const m = await loadManifest(dir);

    await applyUpgrades(m, new Map(), { minimist: '1.2.6' });

    assert.equal((await readJson(dir)).overrides.minimist, '1.2.6');
  });

  it('refuses two parent@version keys that pin the same package to the same version', async () => {
    // npm keeps both keys' pins only when they pin some package to versions
    // that don't overlap; otherwise it drops the hoisted copy's pins.
    const original = pkg({});
    const dir = await project({ 'package.json': original });
    const m = await loadManifest(dir);
    /** @param {string} parentVersion */
    const pin = (parentVersion) => ({
      parentName: 'pkg-a', parentVersion, parentSelector: `pkg-a@${parentVersion}`, version: '1.3.0',
    });

    await assert.rejects(
      () => applyUpgrades(m, new Map(), { 'dependency-a': { scoped: [pin('1.0.0'), pin('1.1.0')] } }),
      /"pkg-a@1\.0\.0" and "pkg-a@1\.1\.0" side by side.*don't overlap.*Nothing was written/
    );
    assert.equal(await readRaw(dir), original);
  });

  it('refuses a parent@version key beside an existing one that pins a different package', async () => {
    const original = pkg({ overrides: { 'pkg-a@2.0.0': { other: '1.0.0' } } });
    const dir = await project({ 'package.json': original });
    const m = await loadManifest(dir);

    await assert.rejects(
      () =>
        applyUpgrades(m, new Map(), {
          'dependency-a': {
            scoped: [{ parentName: 'pkg-a', parentVersion: '1.0.0', parentSelector: 'pkg-a@1.0.0', version: '1.3.0' }],
          },
        }),
      /"pkg-a@2\.0\.0" and "pkg-a@1\.0\.0" side by side/
    );
    assert.equal(await readRaw(dir), original);
  });

  it('refuses a parent@version key npm would reject against the root dependency (EOVERRIDE)', async () => {
    const original = pkg({ dependencies: { 'pkg-a': '^1.0.0' } });
    const dir = await project({ 'package.json': original });
    const m = await loadManifest(dir);

    await assert.rejects(
      () =>
        applyUpgrades(m, new Map(), {
          'dependency-a': {
            scoped: [{ parentName: 'pkg-a', parentVersion: '1.0.0', parentSelector: 'pkg-a@1.0.0', version: '1.3.0' }],
          },
        }),
      /"pkg-a@1\.0\.0": the root declares pkg-a \^1\.0\.0.*EOVERRIDE/
    );
    assert.equal(await readRaw(dir), original);
  });

  it('writes a parent@version key when the root declares exactly that version', async () => {
    const dir = await project({ 'package.json': pkg({ dependencies: { 'pkg-a': '1.0.0' } }) });
    const m = await loadManifest(dir);

    await applyUpgrades(m, new Map(), {
      'dependency-a': {
        scoped: [{ parentName: 'pkg-a', parentVersion: '1.0.0', parentSelector: 'pkg-a@1.0.0', version: '1.3.0' }],
      },
    });

    assert.deepEqual((await readJson(dir)).overrides, { 'pkg-a@1.0.0': { 'dependency-a': '1.3.0' } });
  });

  it('qualifies a scoped-package parent name correctly', async () => {
    const dir = await project({ 'package.json': pkg({}) });
    const m = await loadManifest(dir);

    await applyUpgrades(m, new Map(), {
      'dependency-a': {
        scoped: [
          { parentName: '@scope/pkg', parentVersion: '1.0.0', version: '1.3.0' },
          { parentName: '@scope/pkg', parentVersion: '2.0.0', version: '2.5.0' },
        ],
      },
    });

    assert.deepEqual((await readJson(dir)).overrides, {
      '@scope/pkg@1.0.0': { 'dependency-a': '1.3.0' },
      '@scope/pkg@2.0.0': { 'dependency-a': '2.5.0' },
    });
  });

  it('falls back to a bare key when a colliding parent has no recorded version', async () => {
    const dir = await project({ 'package.json': pkg({}) });
    const m = await loadManifest(dir);

    await applyUpgrades(m, new Map(), {
      'dependency-a': {
        scoped: [
          { parentName: 'pkg-a', parentVersion: null, version: '1.3.0' },
          { parentName: 'pkg-a', parentVersion: null, version: '2.5.0' },
        ],
      },
    });

    // Can't disambiguate without versions — one bare key, last write wins.
    assert.deepEqual((await readJson(dir)).overrides, { 'pkg-a': { 'dependency-a': '2.5.0' } });
  });

  it('merges a scoped pin into a parent that already has overrides', async () => {
    const dir = await project({ 'package.json': pkg({ overrides: { 'pkg-a': { other: '2.0.0' } } }) });
    const m = await loadManifest(dir);

    await applyUpgrades(m, new Map(), {
      'dependency-a': { scoped: [{ parentName: 'pkg-a', version: '1.3.0' }] },
    });

    assert.deepEqual((await readJson(dir)).overrides, {
      'pkg-a': { other: '2.0.0', 'dependency-a': '1.3.0' },
    });
  });

  it('preserves an existing parent-self pin under "." when nesting a child pin', async () => {
    const dir = await project({ 'package.json': pkg({ overrides: { 'pkg-a': '1.5.0' } }) });
    const m = await loadManifest(dir);

    await applyUpgrades(m, new Map(), {
      'dependency-a': { scoped: [{ parentName: 'pkg-a', version: '1.3.0' }] },
    });

    assert.deepEqual((await readJson(dir)).overrides, {
      'pkg-a': { '.': '1.5.0', 'dependency-a': '1.3.0' },
    });
  });

  // A scoped pin under parent P and a top-level pin on P itself both address
  // `overrides.P`. Whichever pass runs second used to decide whether the other's
  // write survived, so both orders are tested and must agree.
  const splitKeyPins = {
    scopedFirst: {
      picomatch: { scoped: [{ parentName: 'vite', version: '4.0.5' }] },
      vite: '7.3.6',
    },
    topLevelFirst: {
      vite: '7.3.6',
      picomatch: { scoped: [{ parentName: 'vite', version: '4.0.5' }] },
    },
  };

  for (const [order, overrides] of Object.entries(splitKeyPins)) {
    it(`keeps both a child pin and a self pin on the same parent key (${order})`, async () => {
      const dir = await project({ 'package.json': pkg({ dependencies: { a: '1.0.0' } }) });
      const m = await loadManifest(dir);

      const res = await applyUpgrades(m, new Map(), overrides);

      assert.deepEqual(
        (await readJson(dir)).overrides,
        { vite: { '.': '7.3.6', picomatch: '4.0.5' } },
        'the self pin goes under "." so neither write clobbers the other'
      );
      // Same two records regardless of which pass ran first, and every one of
      // them is in the file above — the summary describes the outcome.
      assert.deepEqual(
        [...res.overrides].sort((x, y) => x.name.localeCompare(y.name)),
        [
          { name: 'picomatch', to: '4.0.5', parent: 'vite' },
          { name: 'vite', to: '7.3.6' },
        ]
      );
    });
  }

  it('reports one override per slot when two indistinguishable pins collide', async () => {
    // Same key, same name, no parent version to tell the copies apart: the file
    // can only hold the last write, so the summary must not claim the first.
    const dir = await project({ 'package.json': pkg({}) });
    const m = await loadManifest(dir);

    const res = await applyUpgrades(m, new Map(), {
      'dependency-a': {
        scoped: [
          { parentName: 'pkg-a', parentVersion: null, version: '1.3.0' },
          { parentName: 'pkg-a', parentVersion: null, version: '2.5.0' },
        ],
      },
    });

    assert.deepEqual((await readJson(dir)).overrides, { 'pkg-a': { 'dependency-a': '2.5.0' } });
    assert.deepEqual(res.overrides, [{ name: 'dependency-a', to: '2.5.0', parent: 'pkg-a' }]);
  });

  it('removes only the self pin when a scoped child was nested under the same key', async () => {
    // The user dropped the unused `pkg-a` pin and staged a scoped pin under
    // `pkg-a` in the same pass. Deleting the whole key would take the new child
    // pin with it.
    const dir = await project({ 'package.json': pkg({ overrides: { 'pkg-a': '1.5.0' } }) });
    const m = await loadManifest(dir);

    const res = await applyUpgrades(
      m,
      new Map(),
      { 'dependency-a': { scoped: [{ parentName: 'pkg-a', version: '1.3.0' }] } },
      ['pkg-a']
    );

    assert.deepEqual((await readJson(dir)).overrides, { 'pkg-a': { 'dependency-a': '1.3.0' } });
    assert.deepEqual(res.removed, [{ name: 'pkg-a' }]);
    assert.deepEqual(res.overrides, [{ name: 'dependency-a', to: '1.3.0', parent: 'pkg-a' }]);
  });

  it('refuses to write when a staged override did not land in the manifest', async () => {
    // Backstop for the whole class of bug above: a write that silently goes
    // nowhere must not be reported as applied. The swallowing proxy stands in
    // for a future writer bug — no real input reaches this state.
    const original = pkg({ dependencies: { a: '1.0.0' } });
    const dir = await project({ 'package.json': original });
    const m = await loadManifest(dir);
    m.json.overrides = new Proxy({}, { set: () => true });

    await assert.rejects(
      () => applyUpgrades(m, new Map(), { minimist: '1.2.6' }),
      /Internal error: override minimist → 1\.2\.6 is missing from/
    );
    assert.equal(await readRaw(dir), original, 'nothing is written when the check fails');
  });

  it('writes a null-parent pin as a top-level override when the package is not a direct dep', async () => {
    // Fallback path: a null parent normally means the root project (a direct
    // dependency), but if the name isn't actually in dependencies there is no
    // range to bump, so it degrades to a top-level pin.
    const dir = await project({ 'package.json': pkg({ dependencies: { a: '1.0.0' } }) });
    const m = await loadManifest(dir);

    await applyUpgrades(m, new Map(), {
      'dependency-a': { scoped: [{ parentName: null, version: '1.3.0' }] },
    });

    assert.deepEqual((await readJson(dir)).overrides, { 'dependency-a': '1.3.0' });
  });

  it('bumps a direct dependency range instead of writing a conflicting top-level override', async () => {
    // npm rejects a top-level override for a package you directly depend on
    // (EOVERRIDE), so the pin must land as a dependency-range bump instead.
    const dir = await project({ 'package.json': pkg({ dependencies: { 'brace-expansion': '^1.1.0' } }) });
    const m = await loadManifest(dir);

    const res = await applyUpgrades(m, new Map(), { 'brace-expansion': '1.1.16' });

    const json = await readJson(dir);
    assert.equal(json.dependencies['brace-expansion'], '1.1.16', 'the direct dependency range is bumped');
    assert.equal(json.overrides, undefined, 'no overrides block is created');
    assert.deepEqual(res.applied, [
      { name: 'brace-expansion', field: 'dependencies', from: '^1.1.0', to: '1.1.16' },
    ]);
    assert.deepEqual(res.overrides, [], 'the change is reported as an upgrade, not an override');
  });

  // A name in both fields is malformed but happens. npm resolves the
  // `dependencies` edge, so bumping devDependencies would leave the runtime
  // dependency sitting on the vulnerable range.
  it('bumps the dependencies entry when a direct dep is declared in both fields', async () => {
    const dir = await project({
      'package.json': pkg({
        dependencies: { 'brace-expansion': '^1.1.0' },
        devDependencies: { 'brace-expansion': '^1.1.0' },
      }),
    });
    const m = await loadManifest(dir);

    const res = await applyUpgrades(m, new Map(), { 'brace-expansion': '1.1.16' });

    const json = await readJson(dir);
    assert.equal(json.dependencies['brace-expansion'], '1.1.16', 'the runtime edge is pinned');
    assert.equal(json.devDependencies['brace-expansion'], '^1.1.0', 'the dev entry is left alone');
    assert.deepEqual(res.applied, [
      { name: 'brace-expansion', field: 'dependencies', from: '^1.1.0', to: '1.1.16' },
    ]);
  });

  it('routes a null-parent scoped pin to a range bump while keeping nested pins as overrides', async () => {
    const dir = await project({ 'package.json': pkg({ devDependencies: { 'dependency-a': '^1.0.0' } }) });
    const m = await loadManifest(dir);

    await applyUpgrades(m, new Map(), {
      'dependency-a': {
        scoped: [
          { parentName: null, version: '1.3.0' },
          { parentName: 'pkg-b', parentVersion: '2.0.0', version: '2.5.0' },
        ],
      },
    });

    const json = await readJson(dir);
    assert.equal(json.devDependencies['dependency-a'], '1.3.0', 'the direct (null-parent) instance bumps the devDependency');
    assert.deepEqual(json.overrides, { 'pkg-b': { 'dependency-a': '2.5.0' } }, 'the nested instance is still written as an override');
  });

  it('does not re-add an override that is already at the requested version', async () => {
    const original = pkg({ overrides: { minimist: '1.2.6' } });
    const dir = await project({ 'package.json': original });
    const m = await loadManifest(dir);

    const res = await applyUpgrades(m, new Map(), { minimist: '1.2.6' });

    assert.equal(res.overrides.length, 0);
    assert.equal(await readRaw(dir), original, 'file should be left untouched');
  });

  it('removes a named override and drops the block when it becomes empty', async () => {
    const dir = await project({ 'package.json': pkg({ dependencies: { a: '1.0.0' }, overrides: { leftpad: '1.3.0' } }) });
    const m = await loadManifest(dir);

    const res = await applyUpgrades(m, new Map(), {}, ['leftpad']);

    assert.deepEqual(res.removed, [{ name: 'leftpad' }]);
    assert.equal('overrides' in (await readJson(dir)), false);
  });

  it('lets an added override win over a removal targeting the same name', async () => {
    // The user accepted both "override dep1 to 5.0.8" and "drop the unused dep1
    // override (5.0.7)". The addition must survive — not be clobbered by the
    // removal that runs in the same pass.
    const dir = await project({ 'package.json': pkg({ overrides: { dep1: '5.0.7' } }) });
    const m = await loadManifest(dir);

    const res = await applyUpgrades(m, new Map(), { dep1: '5.0.8' }, ['dep1']);

    assert.deepEqual((await readJson(dir)).overrides, { dep1: '5.0.8' });
    assert.deepEqual(res.overrides, [{ name: 'dep1', to: '5.0.8' }]);
    assert.equal(res.removed.length, 0);
  });

  // With a stale lockfile, the audit can call an override unused (nothing
  // installed uses it yet) and offer the same pin as a fix.
  it('lets a chosen pin that is already in the file win over a removal of it', async () => {
    const dir = await project({ 'package.json': pkg({ overrides: { minimist: '1.2.6' } }) });
    const m = await loadManifest(dir);

    const res = await applyUpgrades(m, new Map(), { minimist: '1.2.6' }, ['minimist']);

    assert.deepEqual((await readJson(dir)).overrides, { minimist: '1.2.6' });
    assert.deepEqual(res.alreadyPresent, [{ name: 'minimist', to: '1.2.6' }]);
    assert.deepEqual(res.removed, []);
  });

  it('still removes a top-level override when the same-name addition is scoped under a parent', async () => {
    // The scoped addition writes `pkg-a › dep1`, a different key than the
    // top-level `dep1` pin the removal targets — so the removal must still run,
    // dropping the stale top-level pin rather than being shielded by name.
    const dir = await project({ 'package.json': pkg({ overrides: { dep1: '5.0.7' } }) });
    const m = await loadManifest(dir);

    const res = await applyUpgrades(
      m,
      new Map(),
      { dep1: { scoped: [{ parentName: 'pkg-a', version: '5.0.8' }] } },
      ['dep1'],
    );

    assert.deepEqual((await readJson(dir)).overrides, { 'pkg-a': { dep1: '5.0.8' } });
    assert.deepEqual(res.removed, [{ name: 'dep1' }]);
  });

  it('shields only the colliding name, still removing the other staged removals', async () => {
    const dir = await project({
      'package.json': pkg({ overrides: { dep1: '5.0.7', leftpad: '1.3.0' } }),
    });
    const m = await loadManifest(dir);

    const res = await applyUpgrades(m, new Map(), { dep1: '5.0.8' }, ['dep1', 'leftpad']);

    assert.deepEqual((await readJson(dir)).overrides, { dep1: '5.0.8' });
    assert.deepEqual(res.removed, [{ name: 'leftpad' }]);
  });

  it('keeps sibling overrides when removing one', async () => {
    const dir = await project({ 'package.json': pkg({ overrides: { leftpad: '1.3.0', minimist: '1.2.6' } }) });
    const m = await loadManifest(dir);

    await applyUpgrades(m, new Map(), {}, ['leftpad']);

    assert.deepEqual((await readJson(dir)).overrides, { minimist: '1.2.6' });
  });

  it('treats a removal as a no-op when the manifest has no overrides block at all', async () => {
    const original = pkg({ dependencies: { a: '1.0.0' } });
    const dir = await project({ 'package.json': original });
    const m = await loadManifest(dir);

    const res = await applyUpgrades(m, new Map(), {}, ['leftpad']);

    assert.equal(res.removed.length, 0);
    assert.equal(await readRaw(dir), original, 'file should be left untouched');
  });

  it('ignores a malformed override spec (neither a version string nor {scoped})', async () => {
    const original = pkg({ dependencies: { a: '1.0.0' } });
    const dir = await project({ 'package.json': original });
    const m = await loadManifest(dir);

    // @ts-expect-error a malformed spec, on purpose
    const res = await applyUpgrades(m, new Map(), { 'dependency-a': { bogus: true } });

    assert.equal(res.overrides.length, 0);
    assert.equal(await readRaw(dir), original, 'file should be left untouched');
  });

  it('ignores (and does not write for) a removal of an override that is not present', async () => {
    const original = pkg({ overrides: { minimist: '1.2.6' } });
    const dir = await project({ 'package.json': original });
    const m = await loadManifest(dir);

    const res = await applyUpgrades(m, new Map(), {}, ['ghost']);

    assert.equal(res.removed.length, 0);
    assert.equal(await readRaw(dir), original, 'file should be left untouched');
  });

  it('preserves the original indentation and trailing-newline style when writing', async () => {
    const dir = await project({ 'package.json': pkg({ dependencies: { a: '1.0.0' } }, '\t', false) });
    const m = await loadManifest(dir);

    await applyUpgrades(m, new Map([['a', '2.0.0']]));

    const raw = await readRaw(dir);
    assert.ok(raw.includes('\n\t"dependencies"'), 'should keep tab indentation');
    assert.equal(raw.endsWith('\n'), false, 'should not add a trailing newline');
  });
});

// --- loadProject / applyProject (workspaces) --------------------------------

// Write a package.json into `dir/rel`, creating directories as needed.
/**
 * @param {string} dir
 * @param {string} rel
 * @param {PackageJson} obj
 */
async function writePkg(dir, rel, obj) {
  const target = path.join(dir, rel);
  await mkdir(target, { recursive: true });
  await writeFile(path.join(target, 'package.json'), pkg(obj), 'utf8');
}
/**
 * @param {string} dir
 * @param {string} rel
 */
async function readJsonAt(dir, rel) {
  return JSON.parse(await readFile(path.join(dir, rel, 'package.json'), 'utf8'));
}
/**
 * @param {string} dir
 * @param {string} rel
 */
async function readRawAt(dir, rel) {
  return readFile(path.join(dir, rel, 'package.json'), 'utf8');
}

// A minimal monorepo: root with two workspaces under packages/.
async function monorepo() {
  const dir = await mkdtemp(path.join(tmpdir(), 'nui-proj-'));
  tmpDirs.push(dir);
  await writePkg(dir, '.', {
    name: 'root',
    workspaces: ['packages/*'],
    dependencies: { chalk: '^4.0.0' },
  });
  await writePkg(dir, 'packages/a', { name: '@acme/a', dependencies: { chalk: '^4.0.0', lodash: '^4.17.0' } });
  await writePkg(dir, 'packages/b', { name: '@acme/b', devDependencies: { chalk: '^4.0.0' } });
  return dir;
}

describe('loadProject', () => {
  it('presents a standalone package as a one-manifest project (workspace: null)', async () => {
    const dir = await project({ 'package.json': pkg({ dependencies: { chalk: '^4.0.0' } }) });

    const proj = await loadProject(dir);

    assert.equal(proj.manifests.length, 1);
    assert.equal(proj.workspaces, null);
    assert.deepEqual(
      proj.descriptors.map((d) => ({ name: d.name, workspace: d.workspace, id: d.id })),
      [{ name: 'chalk', workspace: null, id: '. dependencies chalk' }]
    );
  });

  it('loads the root first, then each workspace, keeping duplicate names as distinct rows', async () => {
    const dir = await monorepo();

    const proj = await loadProject(dir);

    assert.deepEqual(proj.manifests.map((m) => m.workspace), [null, '@acme/a', '@acme/b']);
    // chalk appears in all three manifests — three distinct descriptors, not one.
    const chalk = proj.descriptors.filter((d) => d.name === 'chalk');
    assert.equal(chalk.length, 3);
    // Ids and relPaths use POSIX separators on every platform (toPosix in src/workspaces.js).
    assert.deepEqual(chalk.map((d) => d.id).sort(), [
      '. dependencies chalk',
      'packages/a dependencies chalk',
      'packages/b devDependencies chalk',
    ]);
    assert.deepEqual(new Set(proj.descriptors.map((d) => d.id)).size, proj.descriptors.length, 'ids are unique');
  });

  it('with { workspaces: false } loads only the root manifest (--no-workspaces)', async () => {
    const dir = await monorepo();

    const proj = await loadProject(dir, { workspaces: false });

    assert.equal(proj.manifests.length, 1);
    assert.equal(proj.workspaces, null);
    assert.deepEqual(proj.descriptors.map((d) => d.name), ['chalk']); // only the root's own dep
  });

  // --no-workspaces narrows what the user edits; it does not change what is
  // installed. The audit reads `discovered` so it can still tell a workspace
  // from a `file:` dependency — reading the nulled `workspaces` instead would
  // silently switch off the cross-manifest override conflict check.
  it('still reports the real tree under { workspaces: false }', async () => {
    const dir = await monorepo();

    const proj = await loadProject(dir, { workspaces: false });

    assert.equal(proj.workspaces, null, 'the display scope is narrowed');
    assert.ok(proj.discovered);
    assert.deepEqual(
      proj.discovered.map((w) => w.relPath),
      ['.', 'packages/a', 'packages/b'],
      'the discovered tree is untouched'
    );
  });

  it('reports discovered as null for a genuinely standalone project', async () => {
    const dir = await project({ 'package.json': pkg({ dependencies: { chalk: '^4.0.0' } }) });

    const proj = await loadProject(dir);

    assert.equal(proj.discovered, null);
  });

  it('with a filter shows only matching workspaces but keeps every manifest loaded', async () => {
    const dir = await monorepo();

    const proj = await loadProject(dir, { filter: ['packages/a'] });

    // All three manifests stay loaded (root must remain writable for overrides)...
    assert.equal(proj.manifests.length, 3);
    // ...but only workspace a contributes rows.
    assert.deepEqual([...new Set(proj.descriptors.map((d) => d.relPath))], ['packages/a']);
  });

  it('filters by package name as well as by path', async () => {
    const dir = await monorepo();

    const proj = await loadProject(dir, { filter: ['@acme/b'] });

    assert.deepEqual([...new Set(proj.descriptors.map((d) => d.workspace))], ['@acme/b']);
  });

  // A path the user typed (or their shell completed) shouldn't have to match the
  // internal spelling character for character — on Windows `packages\a` is the
  // natural form, and a trailing slash is what tab-completion leaves behind.
  for (const [label, value] of [
    ['a backslash separator', 'packages\\a'],
    ['a trailing slash', 'packages/a/'],
  ]) {
    it(`accepts a path filter written with ${label}`, async () => {
      const dir = await monorepo();

      const proj = await loadProject(dir, { filter: [value] });

      assert.deepEqual([...new Set(proj.descriptors.map((d) => d.relPath))], ['packages/a']);
    });
  }

  it('quotes an unmatched filter back exactly as the user typed it', async () => {
    const dir = await monorepo();

    await assert.rejects(
      () => loadProject(dir, { filter: ['packages\\typo'] }),
      /No workspace matches: packages\\typo/
    );
  });

  // npm treats a name declared in both fields as a mistake, but it happens, and
  // the id-keyed rows make the two independently selectable — so the writer must
  // address the slot, not just the name.
  it('keeps dependencies and devDependencies entries of the same name apart', async () => {
    const dir = await project({
      'package.json': pkg({
        dependencies: { chalk: '^4.0.0' },
        devDependencies: { chalk: '^4.0.0' },
      }),
    });

    const proj = await loadProject(dir);
    const dev = proj.descriptors.find((d) => d.field === 'devDependencies');
    assert.ok(dev);
    await applyProject(proj, new Map([[dev.id, '^5.0.0']]));

    const json = await readJsonAt(dir, '.');
    assert.equal(json.devDependencies.chalk, '^5.0.0', 'the selected row is written');
    assert.equal(json.dependencies.chalk, '^4.0.0', 'the other field is left alone');
  });

  it('matches the root by its "." path', async () => {
    const dir = await monorepo();

    const proj = await loadProject(dir, { filter: ['.'] });

    assert.deepEqual([...new Set(proj.descriptors.map((d) => d.relPath))], ['.']);
  });

  it('rejects a filter value that matches no workspace', async () => {
    const dir = await monorepo();

    await assert.rejects(
      () => loadProject(dir, { filter: ['packages/typo'] }),
      /No workspace matches: packages\/typo/
    );
  });

  it('names every unmatched filter value, not just the first', async () => {
    const dir = await monorepo();

    await assert.rejects(
      () => loadProject(dir, { filter: ['@acme/a', 'nope-one', 'nope-two'] }),
      /No workspace matches: nope-one, nope-two/
    );
  });

  it('rejects a filter in a project with no workspaces at all', async () => {
    const dir = await project({ 'package.json': pkg({ dependencies: { chalk: '^4.0.0' } }) });

    await assert.rejects(() => loadProject(dir, { filter: ['packages/a'] }), /No workspace matches/);
  });

  it('rejects --no-workspaces combined with a filter', async () => {
    const dir = await monorepo();

    await assert.rejects(
      () => loadProject(dir, { workspaces: false, filter: ['packages/a'] }),
      /--no-workspaces cannot be combined with -w/
    );
  });

  it('skips internal cross-workspace dependencies', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'nui-proj-'));
    tmpDirs.push(dir);
    await writePkg(dir, '.', { name: 'root', workspaces: ['packages/*'] });
    await writePkg(dir, 'packages/a', { name: '@acme/a', dependencies: { lodash: '^4.0.0' } });
    // b depends on its sibling @acme/a — should not appear as an upgradable row.
    await writePkg(dir, 'packages/b', { name: '@acme/b', dependencies: { '@acme/a': '^1.0.0', chalk: '^4.0.0' } });

    const proj = await loadProject(dir);

    assert.ok(!proj.descriptors.some((d) => d.name === '@acme/a'), 'sibling dep is excluded');
    assert.deepEqual(proj.descriptors.map((d) => d.name).sort(), ['chalk', 'lodash']);
  });
});

describe('applyProject', () => {
  it('reproduces standalone applyUpgrades behavior byte-for-byte', async () => {
    const original = pkg({ dependencies: { chalk: '^4.0.0', lodash: '^4.17.0' } });
    // Two identical projects: one driven through applyUpgrades, one through applyProject.
    const a = await project({ 'package.json': original });
    const b = await project({ 'package.json': original });

    await applyUpgrades(await loadManifest(a), new Map([['chalk', '^5.0.0']]));
    const proj = await loadProject(b);
    await applyProject(proj, new Map([['. dependencies chalk', '^5.0.0']]));

    assert.equal(await readRaw(a), await readRaw(b), 'same bytes on disk');
  });

  // Workspace support re-keyed the whole pipeline from bare name to a composite
  // id. These cases are the guarantee that a single-package project still lands
  // on exactly the bytes the pre-workspaces writer produced, across every kind
  // of edit and every formatting variant the writer preserves.
  /**
   * @type {{
   *   what: string,
   *   json: PackageJson,
   *   indent?: number | string,
   *   trailingNewline?: boolean,
   *   legacy?: Map<string, string>,
   *   project?: Map<string, string>,
   *   overrides?: Record<string, OverrideSpec>,
   *   removals?: string[],
   * }[]}
   */
  const standaloneCases = [
    {
      what: 'a devDependencies selection',
      json: { dependencies: { chalk: '^4.0.0' }, devDependencies: { eslint: '^7.0.0' } },
      legacy: new Map([['eslint', '^8.0.0']]),
      project: new Map([['. devDependencies eslint', '^8.0.0']]),
    },
    {
      what: 'selections in both fields at once',
      json: { dependencies: { chalk: '^4.0.0' }, devDependencies: { eslint: '^7.0.0' } },
      legacy: new Map([['chalk', '^5.0.0'], ['eslint', '^8.0.0']]),
      project: new Map([['. dependencies chalk', '^5.0.0'], ['. devDependencies eslint', '^8.0.0']]),
    },
    {
      what: 'a top-level override on a transitive package',
      json: { dependencies: { chalk: '^4.0.0' } },
      overrides: { minimist: '1.2.6' },
    },
    {
      what: 'a scoped override nested under a parent',
      json: { dependencies: { chalk: '^4.0.0' } },
      overrides: { minimist: { scoped: [{ parentName: 'pkg-a', parentVersion: '1.0.0', version: '1.2.6' }] } },
    },
    {
      what: 'an override that becomes a direct range bump',
      json: { dependencies: { chalk: '^4.0.0' } },
      overrides: { chalk: '4.1.2' },
    },
    {
      what: 'an override removal',
      json: { dependencies: { chalk: '^4.0.0' }, overrides: { 'left-pad': '1.3.0' } },
      removals: ['left-pad'],
    },
    {
      what: 'a removal that empties the overrides block',
      json: { dependencies: { chalk: '^4.0.0' }, overrides: { 'left-pad': '1.3.0' } },
      removals: ['left-pad'],
    },
    {
      what: 'tab indentation',
      json: { dependencies: { chalk: '^4.0.0' } },
      indent: '\t',
      legacy: new Map([['chalk', '^5.0.0']]),
      project: new Map([['. dependencies chalk', '^5.0.0']]),
    },
    {
      what: 'a file with no trailing newline',
      json: { dependencies: { chalk: '^4.0.0' } },
      trailingNewline: false,
      legacy: new Map([['chalk', '^5.0.0']]),
      project: new Map([['. dependencies chalk', '^5.0.0']]),
    },
    {
      what: 'a no-op selection (same range)',
      json: { dependencies: { chalk: '^4.0.0' } },
      legacy: new Map([['chalk', '^4.0.0']]),
      project: new Map([['. dependencies chalk', '^4.0.0']]),
    },
  ];

  for (const c of standaloneCases) {
    it(`matches applyUpgrades byte-for-byte: ${c.what}`, async () => {
      const original = pkg(c.json, c.indent ?? 2, c.trailingNewline ?? true);
      const a = await project({ 'package.json': original });
      const b = await project({ 'package.json': original });

      const legacyRes = await applyUpgrades(
        await loadManifest(a),
        c.legacy ?? new Map(),
        c.overrides ?? {},
        c.removals ?? []
      );
      const projectRes = await applyProject(
        await loadProject(b),
        c.project ?? new Map(),
        c.overrides ?? {},
        c.removals ?? []
      );

      assert.equal(await readRaw(a), await readRaw(b), 'same bytes on disk');
      // The reported changes must match too — they drive the printed summary.
      // applyProject additionally tags each entry with the manifest it came from
      // (the root, here), which the single-file writer has no notion of.
      assert.deepEqual(
        projectRes.applied.map(({ workspace, relPath, ...rest }) => rest),
        legacyRes.applied,
        'same applied list'
      );
      assert.deepEqual(projectRes.overrides, legacyRes.overrides, 'same overrides list');
      assert.deepEqual(projectRes.removed, legacyRes.removed, 'same removed list');
      assert.ok(
        projectRes.applied.every((a2) => a2.workspace === null),
        'a standalone project reports no workspace'
      );
    });
  }

  it('writes each selection to only its own workspace manifest', async () => {
    const dir = await monorepo();
    const proj = await loadProject(dir);

    // Upgrade chalk only in workspace a.
    const res = await applyProject(proj, new Map([['packages/a dependencies chalk', '^5.0.0']]));

    assert.equal((await readJsonAt(dir, 'packages/a')).dependencies.chalk, '^5.0.0');
    assert.equal((await readJsonAt(dir, '.')).dependencies.chalk, '^4.0.0', 'root untouched');
    assert.equal((await readJsonAt(dir, 'packages/b')).devDependencies.chalk, '^4.0.0', 'workspace b untouched');
    assert.deepEqual(res.applied, [
      {
        name: 'chalk',
        field: 'dependencies',
        from: '^4.0.0',
        to: '^5.0.0',
        workspace: '@acme/a',
        relPath: 'packages/a',
      },
    ]);
  });

  it('does not rewrite manifests that have no selected changes', async () => {
    const dir = await monorepo();
    const proj = await loadProject(dir);
    const before = await readRawAt(dir, 'packages/b');

    await applyProject(proj, new Map([['packages/a dependencies lodash', '^4.18.0']]));

    assert.equal((await readJsonAt(dir, 'packages/a')).dependencies.lodash, '^4.18.0', 'the selection was written');
    assert.equal(await readRawAt(dir, 'packages/b'), before, 'unchanged manifest is left byte-identical');
  });

  it('routes overrides to the root manifest only, even for a child-workspace dependency', async () => {
    const dir = await monorepo();
    const proj = await loadProject(dir);

    // lodash is a direct dep of workspace a, not the root — the override still
    // lands as a top-level pin on the ROOT manifest (npm honors overrides there).
    const res = await applyProject(proj, new Map(), { lodash: '4.17.21' });

    assert.deepEqual((await readJsonAt(dir, '.')).overrides, { lodash: '4.17.21' });
    assert.equal('overrides' in (await readJsonAt(dir, 'packages/a')), false, 'no overrides in the child');
    assert.deepEqual(res.overrides, [{ name: 'lodash', to: '4.17.21' }]);
  });

  it('preserves each manifest\'s own formatting when several change', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'nui-proj-'));
    tmpDirs.push(dir);
    await mkdir(path.join(dir, 'packages/a'), { recursive: true });
    // Root uses tabs + no trailing newline; workspace uses 2 spaces + newline.
    await writeFile(path.join(dir, 'package.json'), pkg({ name: 'root', workspaces: ['packages/*'], dependencies: { chalk: '^4.0.0' } }, '\t', false), 'utf8');
    await writeFile(path.join(dir, 'packages/a/package.json'), pkg({ name: 'a', dependencies: { lodash: '^4.0.0' } }, 2, true), 'utf8');

    const proj = await loadProject(dir);
    await applyProject(proj, new Map([
      ['. dependencies chalk', '^5.0.0'],
      ['packages/a dependencies lodash', '^4.18.0'],
    ]));

    const rootRaw = await readRawAt(dir, '.');
    const wsRaw = await readRawAt(dir, 'packages/a');
    assert.equal(JSON.parse(wsRaw).dependencies.lodash, '^4.18.0', 'the workspace was rewritten');
    assert.ok(rootRaw.includes('\n\t"'), 'root keeps tabs');
    assert.equal(rootRaw.endsWith('\n'), false, 'root keeps no trailing newline');
    assert.ok(wsRaw.includes('\n  "'), 'workspace keeps 2-space indent');
    assert.equal(wsRaw.endsWith('\n'), true, 'workspace keeps trailing newline');
  });
});

// A pin the user accepted that was already in the manifest. Writing nothing is
// correct; reporting nothing is what makes the tool answer "no changes" to
// someone who just accepted a fix. See docs/2026-08-26-spike-reresolve.md.
describe('applyUpgrades — overrides already present', () => {
  it('reports a scoped pin that was already in the manifest instead of dropping it', async () => {
    const dir = await project({
      'package.json': pkg({
        name: 'app',
        dependencies: { jsdom: '^29.1.1' },
        overrides: { jsdom: { undici: '7.29.0' } },
      }),
    });
    const manifest = await loadManifest(dir);
    const before = await readFile(path.join(dir, 'package.json'), 'utf8');

    const res = await applyUpgrades(manifest, new Map(), {
      undici: { scoped: [{ parentName: 'jsdom', parentVersion: '29.1.1', version: '7.29.0' }] },
    });

    assert.deepEqual(res.overrides, []);
    assert.deepEqual(res.alreadyPresent, [{ name: 'undici', to: '7.29.0', parent: 'jsdom' }]);
    // Still a no-op on disk — the point is to describe it, not to write it.
    assert.equal(await readFile(path.join(dir, 'package.json'), 'utf8'), before);
  });

  it('reports a top-level pin that was already in the manifest', async () => {
    const dir = await project({
      'package.json': pkg({ name: 'app', overrides: { undici: '7.29.0' } }),
    });
    const manifest = await loadManifest(dir);

    const res = await applyUpgrades(manifest, new Map(), { undici: '7.29.0' });

    assert.deepEqual(res.overrides, []);
    assert.deepEqual(res.alreadyPresent, [{ name: 'undici', to: '7.29.0' }]);
  });

  it('reports nothing as already-present when the pin actually changes', async () => {
    const dir = await project({
      'package.json': pkg({ name: 'app', overrides: { undici: '7.28.0' } }),
    });
    const manifest = await loadManifest(dir);

    const res = await applyUpgrades(manifest, new Map(), { undici: '7.29.0' });

    assert.deepEqual(res.overrides, [{ name: 'undici', to: '7.29.0' }]);
    assert.deepEqual(res.alreadyPresent, []);
    assert.deepEqual((await readJson(dir)).overrides, { undici: '7.29.0' });
  });
});

describe('applyUpgrades — write: false', () => {
  it('returns the same result and leaves the file untouched', async () => {
    const original = pkg({ dependencies: { chalk: '^4.0.0' }, overrides: { minimist: '1.2.5' } });
    const dir = await project({ 'package.json': original });

    const res = await applyUpgrades(await loadManifest(dir), new Map([['chalk', '^5.0.0']]), { qs: '6.14.1' }, ['minimist'], { write: false });

    assert.deepEqual(res.applied, [{ name: 'chalk', field: 'dependencies', from: '^4.0.0', to: '^5.0.0' }]);
    assert.deepEqual(res.overrides, [{ name: 'qs', to: '6.14.1' }]);
    assert.deepEqual(res.removed, [{ name: 'minimist' }]);
    assert.equal(await readRaw(dir), original);
  });

  it('still refuses a layout npm would ignore', async () => {
    const original = pkg({ dependencies: {}, overrides: { vite: { picomatch: '4.0.5' } } });
    const dir = await project({ 'package.json': original });
    /** @type {OverrideSpec} */
    const spec = { scoped: [{ parentName: 'vite', parentVersion: '5.0.0', version: '4.0.6', parentSelector: 'vite@5.0.0' }] };

    await assert.rejects(applyUpgrades(await loadManifest(dir), new Map(), { picomatch: spec }, [], { write: false }), /side by side/);
    assert.equal(await readRaw(dir), original);
  });
});

describe('applyUpgrades — removing a held pin', () => {
  it('deletes the child under a scoped key and keeps its siblings', async () => {
    const dir = await project({
      'package.json': pkg({ overrides: { 'minimatch@9.0.9': { 'brace-expansion': '2.1.4', other: '1.0.0' } } }),
    });

    const res = await applyUpgrades(await loadManifest(dir), new Map(), {}, [
      { key: 'minimatch@9.0.9', name: 'brace-expansion', pin: '2.1.4' },
    ]);

    assert.deepEqual(res.removed, [{ name: 'brace-expansion', parent: 'minimatch@9.0.9' }]);
    assert.deepEqual((await readJson(dir)).overrides, { 'minimatch@9.0.9': { other: '1.0.0' } });
  });

  it('deletes the key once nothing is left under it, and the block once empty', async () => {
    const dir = await project({ 'package.json': pkg({ overrides: { 'minimatch@9.0.9': { 'brace-expansion': '2.1.4' } } }) });

    await applyUpgrades(await loadManifest(dir), new Map(), {}, [{ key: 'minimatch@9.0.9', name: 'brace-expansion', pin: '2.1.4' }]);

    assert.equal((await readJson(dir)).overrides, undefined);
  });

  it('deletes a top-level pin and a "." slot', async () => {
    const dir = await project({ 'package.json': pkg({ overrides: { qs: '6.10.0', vite: { '.': '5.0.0', picomatch: '4.0.5' } } }) });

    const res = await applyUpgrades(await loadManifest(dir), new Map(), {}, [
      { key: 'qs', name: 'qs', pin: '6.10.0' },
      { key: 'vite', name: 'vite', pin: '5.0.0' },
    ]);

    assert.deepEqual(res.removed, [{ name: 'qs' }, { name: 'vite' }]);
    assert.deepEqual((await readJson(dir)).overrides, { vite: { picomatch: '4.0.5' } });
  });

  // A qualified key is still the package's own: the removal is top-level, named
  // by its key, not a child "foo@^1 › foo".
  it('names a pin removed from a qualified key of its own by that key', async () => {
    const dir = await project({ 'package.json': pkg({ overrides: { 'qs@^6': '6.10.0', other: '1.0.0' } }) });

    const res = await applyUpgrades(await loadManifest(dir), new Map(), {}, [{ key: 'qs@^6', name: 'qs', pin: '6.10.0' }]);

    assert.deepEqual(res.removed, [{ name: 'qs@^6' }]);
    assert.deepEqual((await readJson(dir)).overrides, { other: '1.0.0' });
  });

  it('leaves a pin whose value changed since it was listed', async () => {
    const original = pkg({ overrides: { 'minimatch@9.0.9': { 'brace-expansion': '2.1.7' } } });
    const dir = await project({ 'package.json': original });

    const res = await applyUpgrades(await loadManifest(dir), new Map(), {}, [
      { key: 'minimatch@9.0.9', name: 'brace-expansion', pin: '2.1.4' },
    ]);

    assert.deepEqual(res.removed, []);
    assert.equal(await readRaw(dir), original);
  });

  // A scoped pin and a held-pin removal under one key, in both orders: staged
  // together (the pin keeps the key alive), and the removal first (it empties and
  // deletes the key, and the pin then creates it again).
  for (const order of ['together', 'removal first']) {
    it(`keeps a scoped pin under the same key (${order})`, async () => {
      const dir = await project({
        'package.json': pkg({ dependencies: {}, overrides: { 'minimatch@9.0.9': { 'brace-expansion': '2.1.4' } } }),
      });
      /** @type {Record<string, OverrideSpec>} */
      const pin = { picomatch: { scoped: [{ parentName: 'minimatch', parentVersion: '9.0.9', version: '4.0.5', parentSelector: 'minimatch@9.0.9' }] } };
      const removal = { key: 'minimatch@9.0.9', name: 'brace-expansion', pin: '2.1.4' };

      if (order === 'together') {
        const res = await applyUpgrades(await loadManifest(dir), new Map(), pin, [removal]);
        assert.deepEqual(res.removed, [{ name: 'brace-expansion', parent: 'minimatch@9.0.9' }]);
      } else {
        const res = await applyUpgrades(await loadManifest(dir), new Map(), {}, [removal]);
        assert.deepEqual(res.removed, [{ name: 'brace-expansion', parent: 'minimatch@9.0.9' }]);
        await applyUpgrades(await loadManifest(dir), new Map(), pin);
      }

      assert.deepEqual((await readJson(dir)).overrides, { 'minimatch@9.0.9': { picomatch: '4.0.5' } });
    });
  }

  it('skips a held pin this run rewrote: the write wins', async () => {
    const dir = await project({ 'package.json': pkg({ dependencies: {}, overrides: { 'minimatch@9.0.9': { 'brace-expansion': '2.1.4' } } }) });
    /** @type {Record<string, OverrideSpec>} */
    const pin = { 'brace-expansion': { scoped: [{ parentName: 'minimatch', parentVersion: '9.0.9', version: '2.1.7', parentSelector: 'minimatch@9.0.9' }] } };

    const res = await applyUpgrades(await loadManifest(dir), new Map(), pin, [
      { key: 'minimatch@9.0.9', name: 'brace-expansion', pin: '2.1.4' },
    ]);

    assert.deepEqual(res.removed, []);
    assert.deepEqual((await readJson(dir)).overrides, { 'minimatch@9.0.9': { 'brace-expansion': '2.1.7' } });
  });
});
