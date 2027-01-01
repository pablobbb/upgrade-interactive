// Drives the real `nui` in a real terminal, through @microsoft/tui-test: a
// pseudo-terminal and a terminal emulator, so a test reads the screen a person
// would see. The test/e2e/ suites use it.
//
// tui-test needs Node 20 or newer. On Node 18 the suites skip (E2E_SKIP), and
// this module never loads it: the import is dynamic, inside startNui.
//
// Wait on the screen, never on the clock: a locator's expect/wait, or
// exitCodeOf. Suggestions and the audit come from the live registry.

import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

/** @import { TuiTest } from '@microsoft/tui-test' */

const RUNNER = fileURLToPath(new URL('./nui-exit.mjs', import.meta.url));
const RESULTS = fileURLToPath(new URL('../test-results/', import.meta.url));

/** What test/nui-exit.mjs prints after nui exits, followed by the code and `]`. */
export const EXIT_MARK = '[nui exited: ';
const EXIT_LINE = new RegExp(`${EXIT_MARK.replace(/[[\]()]/g, '\\$&')}(\\S+?)\\]`);

export const E2E_SKIP = Number(process.versions.node.split('.')[0]) < 20 ? 'tui-test needs Node 20 or newer' : false;

/** Long enough for the registry, the audit, and npm install on a CI runner. */
export const LIVE = 120000;

/** End of input for a program reading a terminal's stdin. */
export const EOF = process.platform === 'win32' ? ['Control+z', 'Enter'] : ['Control+d'];

/** @type {TuiTest[]} */
const sessions = [];

/**
 * Start nui in a new terminal. The session is closed by closeTerminals.
 *
 * @param {string} cwd
 * @param {string[]} [args]
 * @param {{ cols?: number, rows?: number, env?: Record<string, string> }} [options]
 * @returns {Promise<TuiTest>}
 */
export async function startNui(cwd, args = [], { cols = 100, rows = 40, env = {} } = {}) {
  const { TuiTest } = await import('@microsoft/tui-test');
  await mkdir(RESULTS, { recursive: true });
  const terminal = TuiTest.ephemeral('nui-e2e', { trace: { mode: 'on-failure', directory: RESULTS } });
  sessions.push(terminal);
  // The terminal's environment is this process's plus `env`. The .tool-versions
  // a staged project carries needs ASDF_NODEJS_VERSION to find npm under asdf.
  // `npm test -s` exports npm_config_loglevel=silent, which would mute the
  // install's output these tests read: put npm's default back. CI runners set
  // CI, and Ink then draws nothing until the app exits (is-in-ci): CI=false
  // gives the TUI the terminal a person would run it in.
  await terminal.run(process.execPath, [RUNNER, ...args], {
    cwd,
    cols,
    rows,
    env: {
      ASDF_NODEJS_VERSION: process.versions.node,
      npm_config_loglevel: 'notice',
      CI: 'false',
      ...env,
    },
  });
  return terminal;
}

/**
 * Close every terminal the test started; for afterEach. A failed test prints
 * each screen, scrollback included, and keeps its trace in test-results/.
 * `passed` is node:test's (Node 20.12 and later), missing from @types/node 18.
 *
 * @param {{ name: string, passed?: boolean }} context
 */
export async function closeTerminals(context) {
  const failed = context.passed === false;
  for (const terminal of sessions.splice(0)) {
    if (failed) {
      const text = await terminal.text({ full: true }).catch((err) => `(no screen: ${err.message})`);
      console.error(`--- terminal of "${context.name}" ---\n${text.trimEnd()}\n---`);
    }
    await terminal.close({ failed }).catch(() => terminal.closeQuiet());
  }
}

/**
 * The whole screen as text, scrollback included, without trailing blanks.
 *
 * @param {TuiTest} terminal
 */
export async function screenOf(terminal) {
  return (await terminal.text({ full: true }))
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .trimEnd();
}

/**
 * The index of the last line matching `predicate`, or -1. (`findLastIndex` is
 * past the es2022 lib the typecheck targets.)
 *
 * @param {string[]} lines
 * @param {(line: string) => boolean} predicate
 */
export function lastLineIndex(lines, predicate) {
  for (let i = lines.length - 1; i >= 0; i--) if (predicate(lines[i])) return i;
  return -1;
}

/**
 * Poll the screen until `predicate` holds, and return its lines (trailing blanks
 * trimmed); for conditions a locator can't express. Throws with the screen on
 * timeout.
 *
 * A read can catch a frame half drawn: Ink erases the old one and writes the
 * new one from the top, and on a slow runner the terminal gets it in pieces. The
 * cursor, or a row, is then missing for a moment. `settled` also waits for the
 * screen to read the same twice in a row; use it when the predicate is about
 * something being absent or different, which a half-drawn frame satisfies.
 *
 * @param {TuiTest} terminal
 * @param {(lines: string[]) => boolean} predicate
 * @param {{ timeout?: number, full?: boolean, settled?: boolean, label?: string }} [options]
 */
export async function waitForScreen(
  terminal,
  predicate,
  { timeout = 10000, full = false, settled = false, label = 'the screen' } = {}
) {
  const deadline = Date.now() + timeout;
  /** @type {string | null} */
  let previous = null;
  for (;;) {
    const text = await terminal.text({ full });
    const lines = text.split('\n').map((line) => line.trimEnd());
    if (predicate(lines) && (!settled || text === previous)) return lines;
    previous = text;
    if (Date.now() > deadline) throw new Error(`timed out after ${timeout}ms waiting for ${label}:\n${lines.join('\n')}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/**
 * Wait for nui to exit, and return its exit code (a signal's name if it was killed).
 *
 * @param {TuiTest} terminal
 * @param {number} [timeout]
 * @returns {Promise<number | string>}
 */
export async function exitCodeOf(terminal, timeout = LIVE) {
  // The whole mark, code and `]` included: its start can be drawn before the rest.
  const lines = await waitForScreen(terminal, (ls) => ls.some((line) => EXIT_LINE.test(line)), {
    timeout,
    full: true,
    label: `"${EXIT_MARK}…]"`,
  });
  let value = '';
  for (const line of lines) value = line.match(EXIT_LINE)?.[1] ?? value;
  return /^\d+$/.test(value) ? Number(value) : value;
}

/**
 * Wait until the list has loaded: suggestions and, when audited, the
 * vulnerability sections. Press keys only after this.
 *
 * @param {TuiTest} terminal
 * @param {string} firstRow  text a loaded row shows
 */
export async function rowsLoaded(terminal, firstRow) {
  await waitForScreen(
    terminal,
    (lines) => lines.some((line) => line.includes(firstRow)) && !lines.some((line) => line.includes('Loading...')),
    { timeout: LIVE, settled: true, label: `"${firstRow}" and nothing left loading` }
  );
}

/**
 * Move the cursor down to the row naming `name`.
 *
 * @param {TuiTest} terminal
 * @param {string} name
 */
export async function selectRow(terminal, name) {
  const cursorLine = (/** @type {string[]} */ lines) => lines.find((line) => line.includes('❯')) ?? '';
  // Settled, and with a cursor: taking a half-drawn frame for the cursor having
  // moved presses Down once too often, and the next key acts on the wrong row.
  const cursorAfter = async (/** @type {string} */ from, /** @type {string} */ label) =>
    cursorLine(await waitForScreen(terminal, (lines) => !['', from].includes(cursorLine(lines)), { settled: true, label }));
  let cursor = await cursorAfter('', 'the cursor');
  for (let i = 0; i < 50 && !cursor.includes(name); i++) {
    await terminal.press('Down');
    cursor = await cursorAfter(cursor, `the cursor to leave "${cursor.trim()}"`);
  }
  if (!cursor.includes(name)) throw new Error(`no row for ${name} under the cursor:\n${await screenOf(terminal)}`);
}
