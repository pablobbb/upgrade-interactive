// Unit tests for the CLI's post-submit output and project-shape helpers.
//
// The point of these is regression protection for the *single-package* path:
// workspace support re-keyed the pipeline from bare name to a composite id, and
// nothing else asserts that a standalone project still prints what it always
// printed. Byte-exact assertions, deliberately — that is the whole claim.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import {
  formatSummary,
  formatIgnoredConfigNote,
  ignoredConfigText,
  headlessConfigKeys,
  formatUnreachableNote,
  formatInstallFailure,
  stdinPlanHint,
  STDIN_PLAN_HINT,
  formatInstallCheck,
  formatStaleApplied,
  installRouteText,
  isMonorepoProject,
  manifestPathsOf,
} from '../../src/summary.js';

/** @import { DependencyField, InstalledCopy } from '../../src/types.js' */

/**
 * @param {string} name
 * @param {DependencyField} field
 * @param {string} from
 * @param {string} to
 * @param {string | null} [workspace]
 */
const up = (name, field, from, to, workspace = null) => ({ name, field, from, to, workspace });

describe('formatSummary — standalone output', () => {
  it('prints field headers flush-left with no workspace heading', () => {
    const out = formatSummary({
      applied: [up('chalk', 'dependencies', '^4.0.0', '^5.0.0'), up('eslint', 'devDependencies', '^7.0.0', '^8.0.0')],
      isMonorepo: false,
    });

    assert.equal(out, 'dependencies\n  chalk  ^4.0.0 → ^5.0.0\ndevDependencies\n  eslint  ^7.0.0 → ^8.0.0\n');
  });

  it('keeps dependencies before devDependencies regardless of applied order', () => {
    const out = formatSummary({
      applied: [up('eslint', 'devDependencies', '^7.0.0', '^8.0.0'), up('chalk', 'dependencies', '^4.0.0', '^5.0.0')],
      isMonorepo: false,
    });

    assert.equal(out.indexOf('dependencies\n'), 0, 'dependencies heading comes first');
    assert.ok(out.indexOf('  chalk') < out.indexOf('devDependencies'), 'its rows come before the dev section');
  });

  it('omits a field with no changes', () => {
    const out = formatSummary({ applied: [up('chalk', 'dependencies', '^4.0.0', '^5.0.0')], isMonorepo: false });

    assert.equal(out, 'dependencies\n  chalk  ^4.0.0 → ^5.0.0\n');
    assert.ok(!out.includes('devDependencies'));
  });

  it('renders overrides and removals under one flush-left heading', () => {
    const out = formatSummary({
      overrides: [{ name: 'lodash', to: '4.17.21' }, { name: 'minimist', to: '1.2.6', parent: 'pkg-a' }],
      removed: [{ name: 'left-pad' }],
      isMonorepo: false,
    });

    assert.equal(
      out,
      'overrides\n  lodash  → 4.17.21\n  pkg-a › minimist  → 1.2.6\n  left-pad  removed\n'
    );
  });

  it('returns an empty string when nothing changed', () => {
    assert.equal(formatSummary({}), '');
    assert.equal(formatSummary(), '');
  });
});

describe('formatSummary — monorepo output', () => {
  it('adds a per-workspace heading and indents everything beneath it', () => {
    const out = formatSummary({
      applied: [
        up('chalk', 'dependencies', '^4.0.0', '^5.0.0'),
        up('lodash', 'dependencies', '^4.17.0', '^4.17.21', '@acme/a'),
      ],
      isMonorepo: true,
    });

    assert.equal(
      out,
      'root\n  dependencies\n    chalk  ^4.0.0 → ^5.0.0\n' +
        '@acme/a\n  dependencies\n    lodash  ^4.17.0 → ^4.17.21\n'
    );
  });

  it('leaves the overrides block flush-left — overrides are always root-level', () => {
    const out = formatSummary({ overrides: [{ name: 'lodash', to: '4.17.21' }], isMonorepo: true });

    assert.equal(out, 'overrides\n  lodash  → 4.17.21\n');
  });

  // npm allows a workspace with no `name` (it infers one from the directory) and
  // writes it into the lockfile like any other. Labelling it 'root' would file
  // its upgrades under a manifest they were not written to, and would contradict
  // the TUI, whose WorkspaceHeader shows the path in exactly this case.
  it('labels a nameless workspace by its path, not as root', () => {
    const out = formatSummary({
      applied: [
        { name: 'chalk', field: 'dependencies', from: '^4.0.0', to: '^5.0.0', workspace: null, relPath: '.' },
        {
          name: 'lodash',
          field: 'dependencies',
          from: '^4.17.0',
          to: '^4.17.21',
          workspace: null,
          relPath: 'packages/api',
        },
      ],
      isMonorepo: true,
    });

    assert.equal(
      out,
      'root\n  dependencies\n    chalk  ^4.0.0 → ^5.0.0\n' +
        'packages/api\n  dependencies\n    lodash  ^4.17.0 → ^4.17.21\n'
    );
  });
});

// Agent mode's CLI text: what --json and --apply print around the documents.

describe('headlessConfigKeys', () => {
  // A note naming a setting the run doesn't use would claim something was lost.
  it('names the audit setting for --json, the install setting for --apply, and none on a dry run', () => {
    assert.deepEqual(headlessConfigKeys('report'), ['audit']);
    assert.deepEqual(headlessConfigKeys('apply'), ['install']);
    assert.deepEqual(headlessConfigKeys('apply', true), []);
  });
});

describe('formatUnreachableNote', () => {
  it('says nothing when every lookup worked', () => {
    assert.equal(formatUnreachableNote([]), '');
  });

  // A flagged package whose lookup failed is in the plan, with fix "none", so
  // the note can't call every one missing.
  it('names each package and both ways it shows in the plan', () => {
    assert.equal(
      formatUnreachableNote(['is-odd', 'qs']),
      'ⓘ the registry lookup failed for is-odd, qs: missing from packages, fix "none" because no version could be checked, or an override left out of unusedOverrides (unreachable); try again\n'
    );
  });
});

describe('formatInstallFailure', () => {
  it("gives npm's code, and says package.json was written when it was", () => {
    assert.equal(
      formatInstallFailure(1, true),
      'npm install failed with exit code 1. package.json was written, so run it again once the error is fixed.\n'
    );
    assert.equal(
      formatInstallFailure(null, true),
      'Failed to run npm install. package.json was written, so run it manually to finish updating your lockfile.\n'
    );
  });

  // A plan whose pins were all already present installs without writing.
  it("doesn't claim a write when the install ran for pins already present", () => {
    assert.equal(formatInstallFailure(1, false), 'npm install failed with exit code 1. Run it again once the error is fixed.\n');
    assert.equal(formatInstallFailure(null, false), 'Failed to run npm install. Run it manually to finish updating your lockfile.\n');
  });
});

describe('stdinPlanHint', () => {
  // Reading a terminal would otherwise wait silently for the end of input.
  it('tells a terminal how to end the plan, and stays quiet for a pipe or a file', () => {
    assert.equal(stdinPlanHint('-', true), `${STDIN_PLAN_HINT}\n`);
    assert.equal(stdinPlanHint('-', false), '');
    assert.equal(stdinPlanHint('-', undefined), '');
    assert.equal(stdinPlanHint('plan.json', true), '');
  });
});

describe('formatIgnoredConfigNote', () => {
  // A project as loadProject returns it: manifests[0] is the root, and `root` is
  // that same object (identity is what separates root from workspace here).
  /** @param {...ReturnType<typeof ws>} workspaces */
  const project = (...workspaces) => {
    const root = { relPath: '.', json: {} };
    return { root, manifests: [root, ...workspaces] };
  };
  /**
   * @param {string} relPath
   * @param {Record<string, unknown>} [config]
   */
  const ws = (relPath, config) => ({
    relPath,
    json: config ? { 'upgrade-interactive': config } : {},
  });
  const ON = { install: true, audit: true, section: true };

  it('says nothing when no workspace carries a config block', () => {
    assert.equal(formatIgnoredConfigNote(project(ws('packages/api')), ON), '');
  });

  it('says nothing for a standalone project, which has only a root manifest', () => {
    assert.equal(formatIgnoredConfigNote(project(), ON), '');
  });

  it('names the file and the key when one workspace overrides a setting', () => {
    const p = project(ws('packages/api', { install: false }));

    assert.equal(
      formatIgnoredConfigNote(p, ON),
      'ⓘ ignoring "upgrade-interactive" in packages/api/package.json (install) — settings come from the root package.json\n'
    );
  });

  // The whole point of naming keys: "config is ignored" sends you to open the
  // file to learn what you lost.
  it('lists every differing key in flag order, not object order', () => {
    const p = project(ws('packages/api', { section: false, install: false }));

    assert.match(formatIgnoredConfigNote(p, ON), /\(install, section\)/);
  });

  it('drops the "/package.json" suffix once several manifests are listed', () => {
    const p = project(ws('packages/api', { install: false }), ws('packages/web', { audit: false }));

    assert.equal(
      formatIgnoredConfigNote(p, ON),
      'ⓘ ignoring "upgrade-interactive" in packages/api (install), packages/web (audit) — ' +
        'settings come from the root package.json\n'
    );
  });

  // Suppression: the note claims something was lost, so it must not fire when
  // the run already resolved to the value the workspace asked for — whether that
  // came from the root block, an env var or a flag.
  it('stays silent when the workspace value matches what the run resolved to', () => {
    const p = project(ws('packages/api', { install: false }));

    assert.equal(formatIgnoredConfigNote(p, { ...ON, install: false }), '');
  });

  it('reports only the keys that differ, not the whole block', () => {
    const p = project(ws('packages/api', { install: false, audit: false }));

    assert.match(formatIgnoredConfigNote(p, { ...ON, audit: false }), /packages\/api\/package\.json \(install\)/);
  });

  // Agent mode: --json installs and renders nothing, and --apply takes its audit
  // from the plan, so a workspace's value for those changes nothing.
  it('considers only the keys the run uses, when given', () => {
    const p = project(ws('packages/api', { install: false, audit: false, section: false }));

    assert.match(formatIgnoredConfigNote(p, ON, ['audit']), /packages\/api\/package\.json \(audit\)/);
    assert.equal(formatIgnoredConfigNote(project(ws('packages/api', { audit: false, section: false })), ON, ['install']), '');
  });

  // The plan's notes[] carries this text, so it must not depend on the icon.
  it('gives the same note as plain text, without the icon or newline', () => {
    const p = project(ws('packages/api', { install: false }));

    assert.equal(
      ignoredConfigText(p, ON),
      'ignoring "upgrade-interactive" in packages/api/package.json (install) — settings come from the root package.json'
    );
    assert.equal(ignoredConfigText(project(), ON), '');
  });

  it('ignores non-boolean values, which resolveToggle would not honor either', () => {
    const p = project(ws('packages/api', { install: 'false', extra: 1 }));

    assert.equal(formatIgnoredConfigNote(p, ON), '');
  });

  it('normalizes the path to POSIX separators', () => {
    const p = project(ws(['packages', 'api'].join(path.sep), { install: false }));

    assert.match(formatIgnoredConfigNote(p, ON), /packages\/api\/package\.json/);
  });

  // The root's own block is the one being honored — reporting it as ignored
  // would be exactly backwards.
  it('never reports the root manifest', () => {
    const root = { relPath: '.', json: { 'upgrade-interactive': { install: false } } };

    assert.equal(formatIgnoredConfigNote({ root, manifests: [root] }, ON), '');
  });
});

describe('isMonorepoProject', () => {
  /**
   * @param {string} relPath
   * @param {string | null} workspace
   */
  const d = (relPath, workspace) => ({ name: 'chalk', field: 'dependencies', relPath, workspace });

  it('is false for a standalone project', () => {
    assert.equal(isMonorepoProject({ descriptors: [d('.', null)] }), false);
  });

  it('is false when a workspaces field expands to no workspaces', () => {
    // `project.workspaces` is non-null here (discovery ran and found the root),
    // which is exactly the case the old `project.workspaces != null` check got
    // wrong: it printed a "root" heading for a TUI that showed no header.
    const project = { descriptors: [d('.', null)], workspaces: [{ dir: '/x', name: 'root', relPath: '.' }] };

    assert.equal(isMonorepoProject(project), false);
  });

  it('is true once a descriptor comes from a workspace', () => {
    assert.equal(isMonorepoProject({ descriptors: [d('.', null), d('packages/a', '@acme/a')] }), true);
  });
});

describe('manifestPathsOf', () => {
  const ROOT = path.join(path.sep, 'repo');
  // `relPath` arrives already POSIX from expandWorkspaces (asserted there), so
  // these fixtures spell it the way discovery really produces it on every
  // platform, rather than rebuilding it with path.join.
  const tree = [
    { dir: ROOT, relPath: '.', name: 'root' },
    { dir: path.join(ROOT, 'packages', 'a'), relPath: 'packages/a', name: '@acme/a' },
    { dir: path.join(ROOT, 'packages', 'b'), relPath: 'packages/b', name: '@acme/b' },
  ];

  it('is the lockfile root alone for a standalone project', () => {
    assert.deepEqual(manifestPathsOf({ discovered: null }, ROOT), ['']);
  });

  it('lists the root plus each workspace, dropping the root entry', () => {
    assert.deepEqual(manifestPathsOf({ discovered: tree }, ROOT), ['', 'packages/a', 'packages/b']);
  });

  // --no-workspaces nulls `workspaces` (what is displayed and written) but not
  // `discovered` (what is installed). Reading the former would tell the audit
  // there is one manifest and silently switch off the cross-manifest override
  // conflict check for the very repo that needs it.
  it('reads the real tree even when the display scope is narrowed', () => {
    const project = { workspaces: null, discovered: tree };

    assert.deepEqual(manifestPathsOf(project, ROOT), ['', 'packages/a', 'packages/b']);
  });

  // Under --no-workspaces from inside a workspace, the lockfile being read is
  // that workspace's own directory; paths relative to the monorepo root would
  // describe a different tree.
  it('ignores a tree rooted somewhere other than the lockfile directory', () => {
    const project = { workspaces: null, discovered: tree };

    assert.deepEqual(manifestPathsOf(project, path.join(ROOT, 'packages', 'a')), ['']);
  });
});

describe('formatInstallCheck', () => {
  /**
   * @param {string} version
   * @param {[string, string][]} dependents
   * @returns {InstalledCopy}
   */
  const copy = (version, dependents) => ({
    path: 'node_modules/x',
    version,
    dependents: dependents.map(([name, range]) => ({ name, range })),
  });

  it('says nothing when everything landed and nothing is left', () => {
    assert.equal(formatInstallCheck({ notLanded: [], stale: [], stillVulnerable: [] }), '');
  });

  // The 2026-11-04 field report's run, as the CLI would now end it.
  it('names what did not land, the older pins a fix would apply, both routes, and what is left', () => {
    const out = formatInstallCheck({
      notLanded: [
        { name: 'qs', parent: null, pin: '6.17.1', copies: [copy('6.16.0', [['co-body', '^6.5.2']])], inRange: true },
        { name: 'undici', parent: 'jsdom', pin: '7.30.1', copies: [copy('7.30.0', [['jsdom', '^7.25.0']])], inRange: true },
        {
          name: 'glob',
          parent: null,
          pin: '14.0.3',
          copies: [copy('13.0.6', [['@vercel/nft', '^13.0.0'], ['js-beautify', '^13.0.6']])],
          inRange: false,
        },
        {
          name: 'minimatch',
          parent: null,
          pin: '11.0.4',
          copies: [copy('10.2.5', [['editorconfig', '~10.2.4']]), copy('10.2.6', [['readdir-glob', '^10.2.2']])],
          inRange: false,
        },
      ],
      stale: [
        { name: 'vue', parent: null, pin: '3.5.43', installed: ['3.5.44'] },
        { name: 'devalue', parent: null, pin: '5.9.4', installed: ['6.0.3'] },
      ],
      stillVulnerable: [
        {
          name: 'zod',
          versions: ['3.25.76'],
          copies: [copy('3.25.76', [['chromium-bidi', '^3.24.1']])],
          reason: 'outside',
          firstPatched: '4.6.6',
        },
        { name: 'deepmerge', versions: ['4.3.1'], copies: [copy('4.3.1', [['@web/dev-server', '^4.2.2']])], reason: 'unpatched', firstPatched: null },
      ],
    });

    assert.equal(
      out,
      'Not applied: these pins are in package.json, but the lockfile has older versions.\n' +
        '  qs  pins 6.17.1, lockfile has 6.16.0 (co-body declares ^6.5.2)\n' +
        '  jsdom › undici  pins 7.30.1, lockfile has 7.30.0 (jsdom declares ^7.25.0)\n' +
        '  glob  pins 14.0.3, lockfile has 13.0.6 (@vercel/nft declares ^13.0.0, js-beautify ^13.0.6)\n' +
        '  minimatch  pins 11.0.4, lockfile has 10.2.5 (editorconfig declares ~10.2.4), 10.2.6 (readdir-glob declares ^10.2.2)\n' +
        '\n' +
        'Older overrides also not in effect, which the steps below can apply:\n' +
        '  vue  3.5.44 → 3.5.43\n' +
        '  devalue  6.0.3 → 5.9.4 (another major)\n' +
        'Bump or delete those first.\n' +
        '\n' +
        'Inside their declared ranges: delete those pins from package.json, then run\n' +
        '  npm update qs undici\n' +
        'This also moves other copies within their ranges.\n' +
        '\n' +
        'Outside their declared ranges: try\n' +
        '  npm update glob minimatch\n' +
        'Some npm releases apply the pins this way. If the lockfile still has the older versions,\n' +
        'only a full reinstall applies them:\n' +
        '  rm -rf node_modules package-lock.json && npm install\n' +
        'That re-resolves every dependency and can add new advisories.\n' +
        '\n' +
        'Also still vulnerable:\n' +
        '  zod 3.25.76 (chromium-bidi declares ^3.24.1; the first safe version is 4.6.6)\n' +
        '  deepmerge 4.3.1 (no patched version)\n'
    );
  });

  it('gives the in-range route alone, and the update for what is still vulnerable', () => {
    const out = formatInstallCheck({
      notLanded: [{ name: 'qs', parent: null, pin: '6.17.1', copies: [copy('6.16.0', [['co-body', '^6.5.2']])], inRange: true }],
      stale: [],
      stillVulnerable: [
        { name: 'fast-uri', versions: ['3.1.8'], copies: [copy('3.1.8', [['ajv', '^3.0.1']])], reason: 'in-range', firstPatched: '3.1.9' },
      ],
    });

    assert.equal(
      out,
      'Not applied: these pins are in package.json, but the lockfile has older versions.\n' +
        '  qs  pins 6.17.1, lockfile has 6.16.0 (co-body declares ^6.5.2)\n' +
        '\n' +
        'Inside their declared ranges: delete that pin from package.json, then run\n' +
        '  npm update qs\n' +
        'This also moves other copies within their ranges.\n' +
        '\n' +
        'Also still vulnerable:\n' +
        '  fast-uri 3.1.8 (a fix is in range: npm update fast-uri)\n'
    );
  });

  it('heads the list "Still vulnerable" when every pin landed', () => {
    const out = formatInstallCheck({
      notLanded: [],
      stale: [],
      stillVulnerable: [{ name: 'deepmerge', versions: ['4.3.1'], copies: [], reason: 'unpatched', firstPatched: null }],
    });

    assert.equal(out, 'Still vulnerable:\n  deepmerge 4.3.1 (no patched version)\n');
  });
});

describe('formatInstallCheck, by npm release', () => {
  /** @param {boolean} inRange */
  const check = (inRange) => ({
    notLanded: [
      {
        name: 'glob',
        parent: null,
        pin: '14.0.3',
        copies: [{ path: 'node_modules/glob', version: '13.0.6', dependents: [{ name: '@vercel/nft', range: '^13.0.0' }] }],
        inRange,
      },
    ],
    stale: [],
    stillVulnerable: [],
  });

  it('names the release, and says to run npm update where it applies such a pin', () => {
    const out = formatInstallCheck(check(false), { npm: '11.19.1' });

    assert.match(out, /^Not applied by npm 11\.19\.1: these pins are in package\.json/);
    assert.match(out, /Outside their declared ranges: run\n {2}npm update glob\nnpm 11\.19\.1 applies such a pin this way\./);
  });

  it("gives only the reinstall where the release's npm update doesn't apply it", () => {
    const out = formatInstallCheck(check(false), { npm: '11.13.0' });

    assert.match(out, /npm 11\.13\.0's npm update doesn't apply such a pin,\nso only a full reinstall applies it:\n {2}rm -rf node_modules/);
    assert.doesNotMatch(out, /npm update glob/);
  });

  it('keeps the hedged wording where it depends on the tree, or was never measured', () => {
    for (const npm of ['11.16.0', '13.0.0', null]) {
      assert.match(
        formatInstallCheck(check(false), { npm }),
        /Outside their declared ranges: try\n {2}npm update glob\nSome npm releases apply the pin this way\./,
        String(npm)
      );
    }
  });

  it('words the in-range route the same on every release', () => {
    for (const npm of ['11.13.0', '11.19.1']) {
      assert.match(
        formatInstallCheck(check(true), { npm }),
        /Inside their declared ranges: delete that pin from package\.json, then run\n {2}npm update glob\n/,
        npm
      );
    }
  });
});

describe('formatStaleApplied', () => {
  it('says nothing when the install applied none', () => {
    assert.equal(formatStaleApplied([]), '');
  });

  it('names each older override the install acted on, with its copies before and after', () => {
    assert.equal(
      formatStaleApplied([
        { name: 'vue', parent: null, pin: '3.5.43', installed: ['3.5.44'], before: 0, after: 4 },
        { name: 'zod', parent: 'eslint-plugin-react-hooks', pin: '4.6.7', installed: ['4.6.5'], before: 1, after: 2 },
      ]),
      'This install also applied older overrides that were not in effect before:\n' +
        '  vue  pins 3.5.43: on 4 copies now, 0 before\n' +
        '  eslint-plugin-react-hooks › zod  pins 4.6.7: on 2 copies now, 1 before\n' +
        "If that's not what you want, bump or delete those pins in package.json.\n"
    );
  });
});

describe('formatSummary — a removed held pin', () => {
  it('names the key it sat under', () => {
    assert.equal(
      formatSummary({ removed: [{ name: 'brace-expansion', parent: 'minimatch@9.0.9' }] }),
      'overrides\n  minimatch@9.0.9 › brace-expansion  removed\n'
    );
  });
});

describe('formatInstallCheck — pins that matched nothing', () => {
  it('names them and says how to fix them', () => {
    const out = formatInstallCheck({
      notLanded: [],
      unmatched: [{ name: 'qs', parent: 'co-body@6.2.0', pin: '6.17.1' }],
      stale: [],
      stillVulnerable: [{ name: 'qs', versions: ['6.16.0'], copies: [], reason: 'unpatched', firstPatched: null }],
    });

    assert.equal(
      out,
      'Matched nothing: no installed package is at the version these keys name, so these pins do nothing.\n' +
        '  co-body@6.2.0 › qs  pins 6.17.1\n' +
        'Re-key it to the version installed now, or delete it.\n' +
        '\n' +
        'Also still vulnerable:\n' +
        '  qs 6.16.0 (no patched version)\n'
    );
  });
});

// The result document's one-line route per pin: the advice formatInstallCheck
// gives, worded by the release that ran.
describe('installRouteText', () => {
  const reinstall = 'rm -rf node_modules package-lock.json && npm install';

  it('deletes an in-range pin and updates, on any release', () => {
    assert.equal(installRouteText({ name: 'qs', inRange: true }, '11.13.0'), 'delete the pin from package.json, then run npm update qs');
  });

  it('words a pin outside its range by what the release does', () => {
    const gap = { name: 'minimatch', inRange: false };

    assert.equal(installRouteText(gap, '11.13.0'), `npm 11.13.0's npm update doesn't apply this pin; only a full reinstall does: ${reinstall}`);
    assert.equal(
      installRouteText(gap, '11.19.1'),
      `run npm update minimatch; if the lockfile still has the older version, only a full reinstall applies it: ${reinstall}`
    );
    assert.equal(
      installRouteText(gap, null),
      `try npm update minimatch; if the lockfile still has the older version, only a full reinstall applies it: ${reinstall}`
    );
  });
});
