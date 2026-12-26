// The `process` global and node:process for the browser bundle.
//
// - `env` is empty on purpose. Ink's `is-in-ci` reads CI from it, and in CI mode
//   Ink stops drawing frames.
// - It has no `reallyExit`, `kill` or `pid`, so signal-exit sees no usable
//   process and turns itself into a no-op.
// - `stdout.isTTY` is what src/links.js checks before printing an OSC 8
//   hyperlink, which the demo turns into a link.
// - `cwd()` is only a starting point for path.resolve; the demo passes its own.
import { EventEmitter } from './events.js';

const proc = Object.assign(new EventEmitter(), {
  env: {},
  argv: [],
  platform: 'linux',
  version: 'v22.0.0',
  versions: {},
  exitCode: undefined,
  cwd: () => '/demo',
  nextTick: (fn, ...args) => queueMicrotask(() => fn(...args)),
  stdout: { isTTY: true, columns: 100, rows: 24, write() {} },
  stderr: { isTTY: true, write() {} },
  stdin: { isTTY: false },
});

export default proc;
export const { env, cwd, platform, nextTick, stdout, stderr, stdin } = proc;
