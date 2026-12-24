// The one place the tool starts npm.
//
// On Windows `npm` is `npm.cmd`, a batch file, and since Node's April 2024
// security releases (18.20.2, 20.12.2, 22.0; CVE-2024-27980) spawning a batch
// file without a shell throws EINVAL. So on Windows this runs the npm the user's
// terminal would run, the `npm-cli.js` beside the first `npm.cmd` on PATH, with
// this Node. Only when that `npm.cmd` has nothing beside it (a version manager's
// shim, say) does it go through cmd.exe, and then only with arguments cmd can't
// misread. Elsewhere `npm` is an executable script and is spawned as it is.

import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { constants } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import semver from 'semver';

/** @import { ChildProcess } from 'node:child_process' */

/**
 * A finished npm's exit code. Killed by a signal (the out-of-memory killer, a
 * CI timeout), it has none: that's a failure, given the shell's 128 + signal
 * number, never a success.
 *
 * @param {number | null} code
 * @param {NodeJS.Signals | null} signal
 * @returns {number}
 */
export function childExitCode(code, signal) {
  if (code !== null) return code;
  const number = signal ? constants.signals[signal] : undefined;
  return number ? 128 + number : 1;
}

/**
 * @typedef {object} NpmCommand
 * @property {string} command
 * @property {string[]} args
 * @property {boolean} windowsVerbatimArguments Set for cmd.exe, which takes its command line as written.
 */

/**
 * @typedef {object} NpmContext
 * @property {string} [platform]
 * @property {NodeJS.ProcessEnv} [env]
 * @property {string} [execPath]
 * @property {(file: string) => boolean} [exists]
 */

// What may reach cmd.exe: subcommands, flags (`--before=2026-11-05T00:00:00Z`),
// package names and versions. Anything else is refused rather than quoted.
const CMD_SAFE = /^[A-Za-z0-9@+./:=_~-]+$/;

const execFileAsync = promisify(execFile);

/**
 * Windows environment names are case-insensitive. `process.env` handles that
 * itself; a plain object, such as a copied or test environment, doesn't.
 *
 * @param {NodeJS.ProcessEnv} env
 * @param {string} name
 */
function envValue(env, name) {
  const key = Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase());
  return key === undefined ? undefined : env[key];
}

/**
 * `npm-cli.js` beside the first `npm.cmd` on PATH: the npm that `npm` starts in
 * the user's terminal, including one upgraded with `npm install -g npm`, which
 * lands outside Node's own folder. Null when there's no `npm.cmd` on PATH, or
 * the first one has no `npm-cli.js` beside it.
 *
 * @param {NodeJS.ProcessEnv} env
 * @param {(file: string) => boolean} exists
 * @returns {string | null}
 */
function npmCliBesideNpmCmd(env, exists) {
  for (const entry of (envValue(env, 'PATH') ?? '').split(';')) {
    const dir = entry.trim().replace(/^"(.*)"$/, '$1');
    if (!dir || !exists(path.win32.join(dir, 'npm.cmd'))) continue;
    const cli = path.win32.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js');
    return exists(cli) ? cli : null;
  }
  return null;
}

/**
 * How to start npm with `args` on this platform.
 *
 * @param {string[]} args
 * @param {NpmContext} [context] Overrides for tests; defaults to this process.
 * @returns {NpmCommand}
 */
export function npmCommand(args, context = {}) {
  const platform = context.platform ?? process.platform;
  if (platform !== 'win32') return { command: 'npm', args, windowsVerbatimArguments: false };

  const env = context.env ?? process.env;
  const cli = npmCliBesideNpmCmd(env, context.exists ?? existsSync);
  if (cli) return { command: context.execPath ?? process.execPath, args: [cli, ...args], windowsVerbatimArguments: false };

  const unsafe = args.find((a) => !CMD_SAFE.test(a));
  if (unsafe !== undefined) throw new Error(`Can't pass ${JSON.stringify(unsafe)} to npm through cmd.exe`);
  // What `shell: true` would run, built here because Node doesn't escape an
  // argument list passed along with `shell: true` (DEP0190).
  return {
    command: envValue(env, 'ComSpec') ?? 'cmd.exe',
    args: ['/d', '/s', '/c', `"npm ${args.join(' ')}"`],
    windowsVerbatimArguments: true,
  };
}

/**
 * Runs npm with its output on this process's terminal: all of it with `output:
 * 'inherit'`, or all of it on stderr with `'stderr'`, which keeps stdout for a
 * JSON document (agent mode's `--json`).
 *
 * @param {string[]} args
 * @param {{ cwd: string, output?: 'inherit' | 'stderr' }} options
 * @returns {Promise<number | null>} npm's exit code, or null when it couldn't be started
 */
export function runNpm(args, { cwd, output = 'inherit' }) {
  return new Promise(/** @param {(code: number | null) => void} resolve */ (resolve) => {
    /** @type {ChildProcess} */
    let child;
    try {
      const how = npmCommand(args);
      /** @type {import('node:child_process').StdioOptions} */
      const stdio = output === 'stderr' ? ['ignore', 2, 2] : 'inherit';
      child = spawn(how.command, how.args, { cwd, stdio, windowsVerbatimArguments: how.windowsVerbatimArguments });
    } catch {
      resolve(null);
      return;
    }
    child.on('exit', (code, signal) => resolve(childExitCode(code, signal)));
    child.on('error', () => resolve(null));
  });
}

/**
 * Runs npm and collects its output. Like `execFile`, it rejects when npm exits
 * non-zero or can't be started, and the error carries `code`, `stdout` and
 * `stderr`. A numeric `code` means npm ran and failed.
 *
 * @param {string[]} args
 * @param {{ cwd?: string, env?: NodeJS.ProcessEnv, timeout?: number }} [options]
 * @returns {Promise<{ stdout: string, stderr: string }>}
 */
export async function execNpm(args, options = {}) {
  const how = npmCommand(args, { env: options.env });
  return execFileAsync(how.command, how.args, {
    ...options,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    windowsVerbatimArguments: how.windowsVerbatimArguments,
  });
}

/**
 * The version of the npm the tool runs, or null when npm can't be started or
 * prints something else.
 *
 * @param {{ cwd?: string }} [options]
 * @returns {Promise<string | null>}
 */
export async function npmVersion(options = {}) {
  try {
    const { stdout } = await execNpm(['--version'], { cwd: options.cwd, timeout: 30000 });
    return semver.valid(stdout.trim());
  } catch {
    return null;
  }
}

// Whether `npm update <name>` applies an override that lies outside the range
// its dependents declare, by release. Measured on every npm 11 minor, 10.8.2,
// 10.9.9 and 12.2 (docs/2026-12-16-spike-npm-releases.md, sections 1 and 2).
// 11.15–11.17 ignored such a pin on a small workspace fixture and applied it on
// a real tree, so they depend on the tree. Anything not measured is unknown,
// never assumed to apply.
/** @type {[string, 'yes' | 'no' | 'tree'][]} */
const UPDATE_APPLIES_PINS = [
  ['>=10.8.2 <10.10.0', 'yes'],
  ['>=11.0.0 <11.2.0', 'yes'],
  ['>=11.2.0 <11.14.0', 'no'],
  ['>=11.14.0 <11.15.0', 'yes'],
  ['>=11.15.0 <11.18.0', 'tree'],
  ['>=11.18.0 <11.22.0', 'yes'],
  ['>=12.2.0 <12.3.0', 'yes'],
];

/**
 * @param {string | null | undefined} version
 * @returns {'yes' | 'no' | 'tree' | 'unknown'}
 */
export function npmUpdateAppliesPins(version) {
  if (!version || !semver.valid(version)) return 'unknown';
  const row = UPDATE_APPLIES_PINS.find(([range]) => semver.satisfies(version, range));
  return row ? row[1] : 'unknown';
}
