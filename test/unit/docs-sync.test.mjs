// The README and `nui --help` must never disagree (CLAUDE.md). --help is the
// source of truth for the flags and the plan, since it ships with the binary and
// so always matches the installed version; the README explains them and points
// there. These check the facts both state: the long options, and the exit codes
// of --apply.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../../src/cli.js', import.meta.url));
const help = execFileSync(process.execPath, [CLI, '--help'], { encoding: 'utf8' });
const readme = await readFile(new URL('../../README.md', import.meta.url), 'utf8');

/**
 * The README's `## <title>` section, up to the next one.
 * @param {string} title
 */
function section(title) {
  const start = readme.indexOf(`\n## ${title}\n`);
  assert.notEqual(start, -1, `README has no "## ${title}" section`);
  const end = readme.indexOf('\n## ', start + 1);
  return readme.slice(start, end === -1 ? undefined : end);
}

/** @param {string} text */
const longFlags = (text) => new Set(text.match(/--[a-z][a-z-]*/g) ?? []);

describe('the README and --help', () => {
  it('name the same long options', () => {
    const from = help.indexOf('\nOptions\n');
    const options = help.slice(from, help.indexOf('\n\n', from + 1));
    // "Why not npm's own commands?" quotes npm's flags, so only these sections count.
    const documented = ['Flags', 'Workspaces', 'Scripts and AI agents'].map(section).join('\n');

    const missing = [...longFlags(options)].filter((flag) => !longFlags(documented).has(flag));
    assert.deepEqual(missing, [], 'in --help but not in the README');
    const unknown = [...longFlags(documented)].filter((flag) => !longFlags(help).has(flag));
    assert.deepEqual(unknown, [], 'in the README but not in --help');
  });

  it('list the same --apply exit codes', () => {
    const from = help.indexOf('Exit codes for --apply:');
    assert.notEqual(from, -1, '--help has no "Exit codes for --apply:" paragraph');
    const paragraph = help.slice(from, help.indexOf('--json exits 0', from));
    const inHelp = [...paragraph.matchAll(/[:;]\s+(\d)\s+[a-z]/g)].map((m) => Number(m[1]));
    const inReadme = [...section('Scripts and AI agents').matchAll(/^\| (\d) +\|/gm)].map((m) => Number(m[1]));

    assert.deepEqual(inHelp, [0, 1, 3, 4]);
    assert.deepEqual(inReadme, inHelp);
  });
});
