import { test } from 'node:test';
import assert from 'node:assert/strict';

import { resolveToggle, resolveToggles, parseWorkspaceOptions, parseCliArgs, TOGGLES } from '../../src/flags.js';

/** @import { ToggleName, ToggleSpec } from '../../src/flags.js' */

// [ ['install', {onFlag,...}], ... ]. Object.entries types every key as a plain string.
const specs = /** @type {[ToggleName, ToggleSpec][]} */ (Object.entries(TOGGLES));

// ---------------------------------------------------------------------------
// resolveToggle — run the same precedence suite against EVERY toggle spec, so
// --install / --audit / --section are all proven to behave identically.
// ---------------------------------------------------------------------------
for (const [name, spec] of specs) {
  /**
   * @param {string[]} args
   * @param {Record<string, string>} [env]
   * @param {Record<string, unknown> | null} [config]
   */
  const toggle = (args, env = {}, config = null) =>
    resolveToggle({ args, env, config, ...spec });

  test(`resolveToggle (${name}) — precedence`, async (t) => {
    await t.test('defaults to true with no signals', () => {
      assert.equal(toggle([]), true);
    });

    await t.test(`${spec.onFlag} returns true`, () => {
      assert.equal(toggle([spec.onFlag]), true);
    });

    await t.test(`${spec.offFlag} returns false`, () => {
      assert.equal(toggle([spec.offFlag]), false);
    });

    await t.test('off-flag wins when both flags are present', () => {
      assert.equal(toggle([spec.onFlag, spec.offFlag]), false);
    });

    await t.test('on-flag overrides an env var that would disable it', () => {
      assert.equal(toggle([spec.onFlag], { [spec.envVar]: '0' }), true);
    });

    await t.test('off-flag overrides an env var that would enable it', () => {
      assert.equal(toggle([spec.offFlag], { [spec.envVar]: '1' }), false);
    });

    await t.test('on-flag overrides a config value that would disable it', () => {
      assert.equal(toggle([spec.onFlag], {}, { [spec.configKey]: false }), true);
    });
  });

  test(`resolveToggle (${name}) — environment variable`, async (t) => {
    for (const falsey of ['0', 'false', 'no', 'off', 'FALSE', 'Off', ' no ']) {
      await t.test(`${spec.envVar}=${JSON.stringify(falsey)} disables`, () => {
        assert.equal(toggle([], { [spec.envVar]: falsey }), false);
      });
    }

    for (const truthy of ['1', 'true', 'yes', 'on', 'anything']) {
      await t.test(`${spec.envVar}=${JSON.stringify(truthy)} enables`, () => {
        assert.equal(toggle([], { [spec.envVar]: truthy }), true);
      });
    }

    await t.test('empty-string env var is ignored, falls through to config/default', () => {
      assert.equal(toggle([], { [spec.envVar]: '' }), true);
      assert.equal(toggle([], { [spec.envVar]: '' }, { [spec.configKey]: false }), false);
    });

    await t.test('whitespace-only env var counts as present and enables', () => {
      assert.equal(toggle([], { [spec.envVar]: '   ' }, { [spec.configKey]: false }), true);
    });

    await t.test('env var beats config', () => {
      assert.equal(toggle([], { [spec.envVar]: '0' }, { [spec.configKey]: true }), false);
      assert.equal(toggle([], { [spec.envVar]: '1' }, { [spec.configKey]: false }), true);
    });
  });

  test(`resolveToggle (${name}) — package.json config`, async (t) => {
    await t.test('config false disables', () => {
      assert.equal(toggle([], {}, { [spec.configKey]: false }), false);
    });

    await t.test('config true enables', () => {
      assert.equal(toggle([], {}, { [spec.configKey]: true }), true);
    });

    await t.test('non-boolean config is ignored, falls through to default', () => {
      assert.equal(toggle([], {}, { [spec.configKey]: 'yes' }), true);
      assert.equal(toggle([], {}, { [spec.configKey]: 0 }), true);
      assert.equal(toggle([], {}, {}), true);
    });
  });
}

// ---------------------------------------------------------------------------
// resolveToggles — the batch helper the CLI actually calls. Verifies every
// toggle is wired to its own flag / env var / config key with no cross-talk.
// ---------------------------------------------------------------------------
test('resolveToggles — wiring', async (t) => {
  await t.test('returns exactly the known toggles, all defaulting to true', () => {
    const out = resolveToggles({ args: [], env: {}, config: null });
    assert.deepEqual(out, { install: true, audit: true, section: true });
  });

  await t.test('each off-flag disables only its own toggle', () => {
    for (const [name, spec] of specs) {
      const out = resolveToggles({ args: [spec.offFlag], env: {}, config: null });
      for (const [other] of specs) {
        assert.equal(out[other], other !== name, `${spec.offFlag} should only affect ${name}`);
      }
    }
  });

  await t.test('each env var disables only its own toggle', () => {
    for (const [name, spec] of specs) {
      const out = resolveToggles({ args: [], env: { [spec.envVar]: '0' }, config: null });
      for (const [other] of specs) {
        assert.equal(out[other], other !== name, `${spec.envVar} should only affect ${name}`);
      }
    }
  });

  await t.test('each config key disables only its own toggle', () => {
    for (const [name, spec] of specs) {
      const out = resolveToggles({ args: [], env: {}, config: { [spec.configKey]: false } });
      for (const [other] of specs) {
        assert.equal(out[other], other !== name, `config.${spec.configKey} should only affect ${name}`);
      }
    }
  });

  await t.test('mixed sources resolve independently and per-toggle precedence holds', () => {
    const out = resolveToggles({
      args: ['--no-section'],                 // section off via flag
      env: { NUI_AUDIT: '0', NUI_INSTALL: '1' }, // audit off via env, install on via env
      config: { install: false, audit: true }, // overridden by the env vars above
    });
    assert.deepEqual(out, { install: true, audit: false, section: false });
  });
});

// ---------------------------------------------------------------------------
// parseWorkspaceOptions — workspace scoping flags.
// ---------------------------------------------------------------------------
test('parseWorkspaceOptions', async (t) => {
  await t.test('defaults to workspaces on, no filter', () => {
    assert.deepEqual(parseWorkspaceOptions([]), { workspaces: true, filter: [] });
  });

  await t.test('--no-workspaces turns workspaces off', () => {
    assert.deepEqual(parseWorkspaceOptions(['--no-workspaces']), { workspaces: false, filter: [] });
  });

  await t.test('collects repeatable -w / --workspace values (space form)', () => {
    const out = parseWorkspaceOptions(['-w', 'packages/a', '--workspace', '@acme/b']);
    assert.deepEqual(out.filter, ['packages/a', '@acme/b']);
  });

  await t.test('accepts the = form', () => {
    const out = parseWorkspaceOptions(['-w=packages/a', '--workspace=@acme/b']);
    assert.deepEqual(out.filter, ['packages/a', '@acme/b']);
  });

  await t.test('does not swallow a following flag as a -w value', () => {
    const out = parseWorkspaceOptions(['-w', '--no-audit']);
    assert.deepEqual(out.filter, []);
  });

  await t.test('combines with --no-workspaces independently', () => {
    const out = parseWorkspaceOptions(['--no-workspaces', '-w', 'packages/a']);
    assert.equal(out.workspaces, false);
    assert.deepEqual(out.filter, ['packages/a']);
  });
});

test('parseCliArgs', async (t) => {
  await t.test('picks the command', () => {
    assert.equal(parseCliArgs([]).command, 'tui');
    assert.equal(parseCliArgs(['--no-install', '-w', 'packages/a']).command, 'tui');
    assert.equal(parseCliArgs(['--json']).command, 'report');
    assert.equal(parseCliArgs(['--apply', 'plan.json']).command, 'apply');
    assert.equal(parseCliArgs(['--json', '--help']).command, 'help');
    assert.equal(parseCliArgs(['-v']).command, 'version');
  });

  await t.test('reads the plan file in both forms, and - for stdin', () => {
    assert.equal(parseCliArgs(['--apply', 'plan.json']).applyFile, 'plan.json');
    assert.equal(parseCliArgs(['--apply=plan.json']).applyFile, 'plan.json');
    assert.equal(parseCliArgs(['--apply', '-', '--json']).applyFile, '-');
  });

  await t.test('carries --json and --dry-run', () => {
    assert.deepEqual(parseCliArgs(['--apply', 'p.json', '--dry-run', '--json']), {
      command: 'apply',
      applyFile: 'p.json',
      dryRun: true,
      json: true,
    });
  });

  await t.test('refuses an unknown option, so a typo never writes', () => {
    assert.throws(() => parseCliArgs(['--apply', 'p.json', '--dryrun']), /^Error: Unknown option: --dryrun$/);
    assert.throws(() => parseCliArgs(['-x']), /Unknown option: -x/);
  });

  await t.test('refuses a stray argument', () => {
    assert.throws(() => parseCliArgs(['react']), /Unexpected argument: react/);
  });

  await t.test('refuses an option missing its value', () => {
    assert.throws(() => parseCliArgs(['-w']), /-w needs a workspace name or path/);
    assert.throws(() => parseCliArgs(['--workspace', '--json']), /--workspace needs/);
    assert.throws(() => parseCliArgs(['-w=']), /-w needs/);
    assert.throws(() => parseCliArgs(['--json', '-w', '']), /-w needs a workspace name or path/);
    assert.throws(() => parseCliArgs(['--workspace', '']), /--workspace needs/);
    assert.throws(() => parseCliArgs(['--apply']), /--apply needs a plan file/);
    assert.throws(() => parseCliArgs(['--apply', '--json']), /--apply needs a plan file/);
    assert.throws(() => parseCliArgs(['--apply=']), /--apply needs a plan file/);
  });

  // Asking for help is never an error, whatever else is on the line.
  await t.test('shows the help beside an argument that would be refused', () => {
    assert.equal(parseCliArgs(['--foo', '-h']).command, 'help');
    assert.equal(parseCliArgs(['--apply', '--help']).command, 'help');
    assert.equal(parseCliArgs(['--json', '--dry-run', '-h']).command, 'help');
  });

  // Keeping the last plan would hide the slip.
  await t.test('refuses --apply given twice', () => {
    assert.throws(() => parseCliArgs(['--apply', 'plan.json', '--apply', 'old.json']), /--apply was given twice; pass one plan/);
    assert.throws(() => parseCliArgs(['--apply=plan.json', '--apply', '-']), /--apply was given twice/);
  });

  await t.test('refuses --dry-run without --apply', () => {
    assert.throws(() => parseCliArgs(['--json', '--dry-run']), /--dry-run needs --apply/);
  });

  await t.test('refuses scope flags with --apply, which takes its scope from the plan', () => {
    for (const extra of [['-w', 'packages/a'], ['--workspace=packages/a'], ['--no-workspaces'], ['--audit'], ['--no-audit']]) {
      assert.throws(() => parseCliArgs(['--apply', 'p.json', ...extra]), /takes -w, --no-workspaces and --audit from the plan/, extra.join(' '));
    }
  });

  await t.test('accepts the install and section toggles with --apply', () => {
    assert.equal(parseCliArgs(['--apply', 'p.json', '--no-install', '--section']).command, 'apply');
  });
});
