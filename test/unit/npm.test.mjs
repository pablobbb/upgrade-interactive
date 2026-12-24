// How the tool starts npm. Windows refuses to spawn npm.cmd without a shell since
// Node's April 2024 security releases, so there the tool runs the npm-cli.js
// beside the first npm.cmd on PATH, and cmd.exe only as a last resort. The
// platform cases run everywhere; the last two start the real npm on this machine,
// which on a Windows runner is the path the install step takes.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { npmCommand, execNpm, runNpm, npmVersion, npmUpdateAppliesPins, childExitCode } from '../../src/npm.js';

const NODE = 'C:\\nodejs\\node.exe';

/**
 * @param {string[]} files
 * @returns {(file: string) => boolean}
 */
const existing = (files) => (file) => files.includes(file);

describe('npmCommand', () => {
  it('spawns npm by name outside Windows', () => {
    for (const platform of ['linux', 'darwin']) {
      assert.deepEqual(npmCommand(['install'], { platform }), {
        command: 'npm',
        args: ['install'],
        windowsVerbatimArguments: false,
      });
    }
  });

  it('on Windows, runs the npm-cli.js beside the first npm.cmd on PATH with this Node', () => {
    // An npm upgraded with `npm install -g npm` sits ahead of Node's own copy.
    const env = { Path: 'C:\\Windows\\system32;C:\\npm-global;C:\\nodejs' };
    const exists = existing([
      'C:\\npm-global\\npm.cmd',
      'C:\\npm-global\\node_modules\\npm\\bin\\npm-cli.js',
      'C:\\nodejs\\npm.cmd',
      'C:\\nodejs\\node_modules\\npm\\bin\\npm-cli.js',
    ]);

    assert.deepEqual(npmCommand(['install', '--no-audit'], { platform: 'win32', env, exists, execPath: NODE }), {
      command: NODE,
      args: ['C:\\npm-global\\node_modules\\npm\\bin\\npm-cli.js', 'install', '--no-audit'],
      windowsVerbatimArguments: false,
    });
  });

  it('reads PATH under any capitalisation, and unquotes its entries', () => {
    const env = { PATH: '"C:\\Program Files\\nodejs"' };
    const exists = existing([
      'C:\\Program Files\\nodejs\\npm.cmd',
      'C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js',
    ]);

    const how = npmCommand(['--version'], { platform: 'win32', env, exists, execPath: NODE });

    assert.equal(how.args[0], 'C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js');
  });

  it('falls back to cmd.exe when the first npm.cmd has no npm-cli.js beside it', () => {
    // A version manager's shim comes first; the npm it starts isn't the one in C:\nodejs.
    const env = { Path: 'C:\\shims;C:\\nodejs', ComSpec: 'C:\\Windows\\system32\\cmd.exe' };
    const exists = existing([
      'C:\\shims\\npm.cmd',
      'C:\\nodejs\\npm.cmd',
      'C:\\nodejs\\node_modules\\npm\\bin\\npm-cli.js',
    ]);

    assert.deepEqual(npmCommand(['install', '--before=2026-11-05T00:00:00Z'], { platform: 'win32', env, exists }), {
      command: 'C:\\Windows\\system32\\cmd.exe',
      args: ['/d', '/s', '/c', '"npm install --before=2026-11-05T00:00:00Z"'],
      windowsVerbatimArguments: true,
    });
  });

  it('uses cmd.exe by name when ComSpec is unset', () => {
    assert.equal(npmCommand(['ci'], { platform: 'win32', env: {}, exists: () => false }).command, 'cmd.exe');
  });

  it('refuses an argument cmd.exe could misread rather than quoting it', () => {
    for (const arg of ['a&b', 'two words', '%PATH%', '"quoted"', 'a|b', 'a^b', '(a)', 'a>b']) {
      assert.throws(
        () => npmCommand(['update', arg], { platform: 'win32', env: {}, exists: () => false }),
        /through cmd\.exe/,
        arg
      );
    }
  });
});

describe('the npm on this machine', () => {
  it('execNpm collects its output', async () => {
    const { stdout } = await execNpm(['--version']);

    assert.match(stdout.trim(), /^\d+\.\d+\.\d+/);
  });

  it('runNpm resolves with its exit code', async () => {
    assert.equal(await runNpm(['--version'], { cwd: process.cwd() }), 0);
  });
});

describe('npmVersion', () => {
  it('reads the version of the npm on this machine', async () => {
    assert.match((await npmVersion()) ?? '', /^\d+\.\d+\.\d+/);
  });
});

// The releases measured in docs/2026-12-16-spike-npm-releases.md, sections 1 and 2.
describe('npmUpdateAppliesPins', () => {
  it('follows every boundary the spike measured', () => {
    /** @type {Record<string, string>} */
    const expected = {
      '10.8.2': 'yes',
      '10.9.9': 'yes',
      '11.0.0': 'yes',
      '11.1.0': 'yes',
      '11.2.0': 'no',
      '11.13.0': 'no',
      '11.14.0': 'yes',
      '11.14.1': 'yes',
      '11.15.0': 'tree',
      '11.17.0': 'tree',
      '11.18.0': 'yes',
      '11.21.3': 'yes',
      '12.2.0': 'yes',
      '12.2.3': 'yes',
    };
    for (const [version, want] of Object.entries(expected)) assert.equal(npmUpdateAppliesPins(version), want, version);
  });

  it('calls anything unmeasured unknown, never "applies"', () => {
    for (const version of ['10.8.1', '11.22.0', '12.1.0', '12.3.0', '13.0.0', '11.20.0-pre.1', 'not a version', '', null, undefined]) {
      assert.equal(npmUpdateAppliesPins(version), 'unknown', String(version));
    }
  });
});

describe('childExitCode', () => {
  it('passes an exit code through', () => {
    assert.equal(childExitCode(0, null), 0);
    assert.equal(childExitCode(1, null), 1);
  });

  // An npm killed by a signal has no code; it used to count as 0.
  it('fails an npm killed by a signal, as 128 + its number', () => {
    assert.equal(childExitCode(null, 'SIGKILL'), 137);
    assert.equal(childExitCode(null, 'SIGTERM'), 143);
    assert.equal(childExitCode(null, null), 1);
  });
});
