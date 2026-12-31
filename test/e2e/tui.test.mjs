// The TUI end to end: the real `nui` in a real terminal, driven by keys, as a
// person runs it. test/app.test.mjs renders <App> alone; this covers what lies
// around it in src/cli.js: the TTY gate, loading the project, writing, npm
// install, the exit codes and the terminal left behind. Needs the registry.

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import path from 'node:path';

import { E2E_SKIP, LIVE, startNui, closeTerminals, screenOf, exitCodeOf, rowsLoaded, selectRow, waitForScreen, lastLineIndex } from '../terminal.mjs';
import { FIXTURES_DIR, FIXED, stageFixture, stageProject, nui, planOf, applyFix } from '../fixture-helpers.mjs';

/** @type {string[]} */
const dirs = [];
afterEach(async (context) => {
  await closeTerminals(context);
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

// left-pad's last release, 1.3.0, is from 2018, so Range on 1.0.0 stays put.
const LEFT_PAD = { name: 'e2e', version: '1.0.0', private: true, dependencies: { 'left-pad': '1.0.0' } };

/**
 * @param {Record<string, unknown>} manifest
 * @param {Record<string, string>} [files]
 */
async function project(manifest, files) {
  const dir = await stageProject(manifest, files);
  dirs.push(dir);
  return dir;
}

/** @param {string} name */
async function staged(name) {
  const dir = await stageFixture(path.join(FIXTURES_DIR, name));
  dirs.push(dir);
  return dir;
}

const readManifest = (/** @type {string} */ dir) => readFile(path.join(dir, 'package.json'), 'utf8');

describe('the TUI in a terminal', { skip: E2E_SKIP }, () => {
  it('writes the picked version with --no-install', async () => {
    const dir = await project(LEFT_PAD);
    const t = await startNui(dir, ['--no-install']);
    await rowsLoaded(t, 'left-pad');

    await t.press('Right');
    await t.getByText('● 1.3.0').wait();
    await t.press('Enter');

    assert.equal(await exitCodeOf(t), 0);
    const screen = await screenOf(t);
    assert.match(screen, /left-pad {2}1\.0\.0 → 1\.3\.0/);
    assert.match(screen, /Updated package\.json\. Run npm install to apply\./);
    assert.equal(await readManifest(dir), `${JSON.stringify({ ...LEFT_PAD, dependencies: { 'left-pad': '1.3.0' } }, null, 2)}\n`);
  });

  it('runs npm install in the same terminal', async () => {
    const dir = await project(LEFT_PAD);
    const t = await startNui(dir);
    await rowsLoaded(t, 'left-pad');

    await t.press('Right');
    await t.getByText('● 1.3.0').wait();
    await t.press('Enter');

    assert.equal(await exitCodeOf(t, LIVE), 0);
    const screen = await screenOf(t);
    assert.match(screen, /Running npm install\.\.\.\n[\s\S]*(added|up to date)/);
    const lock = JSON.parse(await readFile(path.join(dir, 'package-lock.json'), 'utf8'));
    assert.equal(lock.packages['node_modules/left-pad'].version, '1.3.0');
  });

  for (const key of ['Control+c', 'Escape']) {
    it(`aborts on ${key}, writes nothing, and shows the cursor again`, async () => {
      const dir = await project(LEFT_PAD);
      const before = await readManifest(dir);
      const t = await startNui(dir, ['--no-install']);
      await rowsLoaded(t, 'left-pad');

      await t.press('Right');
      await t.getByText('● 1.3.0').wait();
      await t.press(key);

      assert.equal(await exitCodeOf(t), 1);
      assert.match(await screenOf(t), /Aborted\. No changes were made\./);
      assert.equal(await readManifest(dir), before);
      await t.expectCursor({ visible: true });
    });
  }

  it('changes nothing when Enter is pressed with nothing picked', async () => {
    const dir = await project(LEFT_PAD);
    const before = await readManifest(dir);
    const t = await startNui(dir, ['--no-install']);
    await rowsLoaded(t, 'left-pad');

    await t.press('Enter');

    assert.equal(await exitCodeOf(t), 0);
    assert.match(await screenOf(t), /No changes selected\./);
    assert.equal(await readManifest(dir), before);
  });

  // Agent mode's parity with the picker, through the real keys: `o` and Enter
  // on a fixture's fix write what --apply writes for the same fix in its plan.
  for (const name of ['stale-transitive-minimatch', 'single-version-global']) {
    it(`writes with o then Enter what --apply writes for the same fix (${name})`, async () => {
      const viaKeys = await staged(name);
      const viaPlan = await staged(name);
      const t = await startNui(viaKeys, ['--no-install']);
      await rowsLoaded(t, FIXED);

      await selectRow(t, FIXED);
      // A global fix opens "Override … to a safe version", a scoped one "Pin …
      // per dependent"; both pickers end in this line.
      await t.press('o');
      await t.getByText('<enter> apply').wait();
      await t.press('Enter');
      await t.getByText('<enter> apply').wait({ state: 'hidden' });
      await t.press('Enter');
      assert.equal(await exitCodeOf(t), 0);

      const { code, stderr } = await nui(viaPlan, ['--apply', '-', '--no-install'], JSON.stringify(applyFix(await planOf(viaPlan))));
      assert.equal(code, 0, stderr);
      assert.equal(await readManifest(viaKeys), await readManifest(viaPlan));
    });
  }

  // The note's whole job is to be seen, so it's printed once the TUI has gone,
  // never before it, where the interface would scroll it away (src/cli.js).
  it('prints the ignored-config note below the TUI', async () => {
    const dir = await project(
      { name: 'e2e-workspaces', private: true, workspaces: ['packages/*'] },
      {
        'packages/a/package.json': `${JSON.stringify(
          { name: 'a', version: '1.0.0', dependencies: { 'left-pad': '1.0.0' }, 'upgrade-interactive': { section: false } },
          null,
          2
        )}\n`,
      }
    );
    const t = await startNui(dir, ['--no-install', '--no-audit']);
    await rowsLoaded(t, 'left-pad');

    await t.press('Escape');

    assert.equal(await exitCodeOf(t), 1);
    const lines = (await screenOf(t)).split('\n');
    const note = lines.findIndex((l) => l.includes('ignoring "upgrade-interactive" in packages/a/package.json (section)'));
    const lastRow = lastLineIndex(lines, (l) => l.includes('left-pad'));
    const aborted = lines.findIndex((l) => l.includes('Aborted. No changes were made.'));
    assert.ok(note > lastRow, `the note (line ${note}) should follow the TUI's last row (line ${lastRow})`);
    assert.ok(note < aborted, `the note (line ${note}) should precede "Aborted" (line ${aborted})`);
  });

  it('redraws to fit when the terminal narrows', async () => {
    const dir = await project(LEFT_PAD);
    const t = await startNui(dir, ['--no-install'], { cols: 100, rows: 30 });
    await rowsLoaded(t, 'left-pad');

    await t.resize(60, 30);

    // One header: a redraw that misjudged what the narrower terminal rewrapped
    // leaves stale copies behind. (Line length can't show it: tui-test reads a
    // wrapped line back as rows of at most the terminal's width.)
    const lines = await waitForScreen(t, (ls) => ls.filter((l) => l.includes('Pick the packages')).length === 1, {
      label: 'a clean redraw at 60 columns',
    });
    assert.ok(lines.some((l) => l.includes('left-pad')), lines.join('\n'));
  });
});
