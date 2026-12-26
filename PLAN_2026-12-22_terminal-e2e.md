# Plan: end-to-end tests that drive `nui` in a real terminal

Status: **built** on `feature/terminal-e2e` (2026-12-26), on `main` @ `daaac99`
(2.4.0), after agent mode and its follow-ups merged in #42. Section 5 was built
earlier, on `bugfix/agent-mode-follow-ups` (2026-12-23). Rebased on 2026-12-27
onto `main` @ `debc76e`, after the site's live terminal merged (#45). That moved
`runReport` and `runApply` from `src/cli.js` into `src/agent.js` (`runApply` at
`:89`). The suites drive the binary, so none of them changed. Line references
below are to `main` @ `debc76e`. Where the build differs from the text below:
- **Exit codes come from a wrapper, not a shell.** tui-test's shell sessions
  source the user's rc files (its zsh integration sources `.zshrc`), and its
  `Profile` option sets only scrollback and colours, so there is no clean
  shell. `test/nui-exit.mjs` runs `nui` on the same terminal and prints
  `[nui exited: <code>]`, which `exitCodeOf` reads. It ignores SIGINT, so a
  Ctrl+C reaching the terminal's whole group still gets reported. No pwsh
  quoting is needed.
- The helper also has `waitForScreen` (a polling wait, like `waitForFrame`) and
  `lastLineIndex`, since `findLastIndex` is past the typecheck's es2022 lib.
  `test/fixture-helpers.mjs` gains `stageProject` for a project built from a
  manifest.
- **`closeTerminals`** prints every terminal's screen when a test fails, and
  closes the session with `failed`. That writes tui-test's trace (HTML report,
  SVG screen, asciicast recording, timeline) to `test-results/`.
- **`npm_config_loglevel` is set to `notice` in the terminal.** `npm test -s`
  exports `silent`, which muted the install output that two cases read.
- **The agent suite runs at 250 columns.** tui-test reads a soft-wrapped line
  back as two lines and doesn't expose wrap flags. A plan's widest line is 224
  columns, and the failure messages wrapped at 100.
- **Agent case 6's fixture pin is out of date.** `unapplied-override-toplevel`
  pins `brace-expansion` to 1.1.16, which today's advisory (`<1.1.17`) covers,
  so the plan offers 1.1.21 and applying it writes. The test sets the manifest's
  pin to the version the plan offers, then plans again. The message is "These
  **pins** were already in package.json", not "overrides".
- **Agent case 7's `--json` half** reads the result as text and doesn't parse
  it. The terminal echoes Ctrl+D as `^D` plus two backspaces, and the
  document's `{` lands on that line (`{D`), as it would after `cat`.
- **The in-process parity test in `headless.test.mjs` stays.** It runs on Node
  18, where the terminal suites skip. Only the shared helpers moved.
- The resize case passed as written: ink redraws cleanly at 60 columns.
- Verified locally on Node 24.16.0 and 22.17.0, 20 of 20 three runs in a row.
  On Node 22, nvm's bin has to come first on PATH, because asdf's `npm` shim
  reads the staged project's `.tool-versions`, which names a Node asdf doesn't
  have. No Node 18 was installed locally. The skip path was checked by raising
  the threshold, and CI's three Node 18 jobs confirm it. A mutation of each
  behaviour (exit 4 as 1, abort as 0, no stdin hint, a failure that claims a
  write, `install` named on a dry run, no ignored-config note) failed its case.

## Context

`test/app.test.mjs` renders `<App>` through ink-testing-library. The TUI half of
`src/cli.js` (lines 221–342) therefore never runs under test:
- the TTY gate, `loadProject`, and the `NUI_*`/config toggles;
- the ignored-config note printed after the TUI;
- `applyProject`, the summary, and `npm install` with inherited stdio;
- the exit codes;
- Ctrl+C and Esc with `exitOnCtrlC: false`, and terminal cleanup.

Agent mode (`test/integration/headless.test.mjs`) is only ever spawned with
pipes. Nothing checks what a person sees, or what an agent harness that opens a
PTY sees.

`PLAN_2026-12-16_agent-mode.md` also leaves two gaps:
- Its verification step 5 ("run `nui` once in a real terminal") is still open.
- Its "writes exactly what o then Enter writes" test computes the TUI side
  in-process, so nothing ever presses `o`.

### Tool choice (measured 2026-12-22, macOS, Node 24.16.0)

**`@microsoft/tui-test` 0.1.2** is a Playwright-style terminal library:
- Locators such as `getByText(…).expect()` wait on their own.
- It has cursor, colour and mode assertions, resize, traces and recordings.
- Its Rust engine ships prebuilt binaries for macOS, Linux (gnu and musl) and
  Windows, on x64 and arm64, with ConPTY bundled. Nothing compiles.

A spike drove `src/cli.js` with it:
- `Right` then `Enter` rewrote `package.json`.
- `Escape` aborted with exit 1, and the cursor was visible again.
- **Exit codes are tracked only through a shell session**: `open({ shell: 'bash' })`,
  `submit(cmd)`, `waitCommand()`, `expectExitCode(1)`. With `run()`,
  `getExitCode()` returns `null`.

node-pty 1.1.0 with @xterm/headless 6.0.0 also worked. It has no Linux
prebuilds, though, so it compiles on 7 of the 11 CI jobs. Its macOS
`spawn-helper` also ships without an execute bit (`posix_spawnp failed`) until
it is `chmod`ded.

Decisions (2026-12-22):
- **tui-test, pinned exactly.** 0.1.0 (October 2026) was a rewrite of the
  earlier API, and nightlies publish daily.
- **Skipped on Node <20**, which is its engines floor. The three Node 18 jobs
  still run the unit and integration suites.
- **`nui --apply -` in a terminal prints a hint.** Built on
  `bugfix/agent-mode-follow-ups` in `741fc35` (`stdinPlanHint` in
  `src/summary.js`): see section 5.

## Branch

`feature/terminal-e2e`, cut from `main` @ `0b44454` carrying only this plan.
It was rebased onto `main` @ `daaac99` once `feature/agent-mode` and
`bugfix/agent-mode-follow-ups` had merged (#42), then built, then rebased onto
`main` @ `debc76e` once `feature/site-live-terminal` had merged (#45).

## 1. Dependency and scripts — `package.json`, `package-lock.json`

- `npm install -D --save-exact @microsoft/tui-test@0.1.2`.
  - Its platform binaries are optionalDependencies, which `npm ci` keeps.
  - On Node 18, npm only warns about engines (EBADENGINE), and nothing loads there.
  - The package's own `engines` is unchanged.
- Scripts:
  - `"test:e2e": "node test/run.mjs e2e"`. `test/run.mjs` already takes a directory name.
  - `"test": "npm run test:unit && npm run test:integration && npm run test:e2e"`.
- `.gitignore`: add `test-results/`, where failing runs leave their traces.

## 2. Terminal helper — `test/terminal.mjs` (new; beside `narrow.mjs`, `fixture-helpers.mjs`)

- **`E2E_SKIP`**: `'tui-test needs Node 20 or newer'` when the Node major is
  below 20, else `false`. Suites pass it as `describe(…, { skip: E2E_SKIP })`.
  The helper loads `@microsoft/tui-test` with a dynamic `import()`, never at top
  level, so Node 18 skips instead of crashing on load.
- **`startNui(cwd, args, { cols = 100, rows = 30, env } = {})`**:
  - Calls `TuiTest.ephemeral()` and `open({ shell, cwd, cols, rows, env })`,
    with shell `'pwsh'` on win32 and `'bash'` elsewhere.
  - Submits `process.execPath src/cli.js …args`, quoted per shell by a small
    `commandLine(shell, argv)`: single quotes for bash; `& '…'` with doubled `'`
    for pwsh.
  - Adds `ASDF_NODEJS_VERSION: process.versions.node` to the env, as
    `headless.test.mjs` does.
  - Registers the session with `trackTerminal`.
  - At implementation, confirm the `profile` option that gives a clean shell
    without the user's rc files, so local runs match CI.
- **`exitCode(t)`**: `waitCommand({ timeout })`, then `getExitCode()`.
- **`rowsLoaded(t)`**: waits until no `Loading...` remains by polling
  `getByText('Loading...').count()`, mirroring `rowsLoaded` in `app.test.mjs`.
  Press keys only after it: in the spike, `Enter` went in while the audit
  sections were still loading.
- **`selectRow(t, name)`**: presses `Down` until the `❯` line contains `name`.
  It gives up after the row count and fails with `t.text({ full: true })`.
- **`EOF`**: `'Control+d'`; on win32, `'Control+z'` then `'Enter'`.
- **`afterEach`** runs `closeAllTracked()`, so a failing test can't leave a TUI
  running. On failure it keeps the session's trace or recording under
  `test-results/`. Confirm the `trace`/`artifacts` option names against 0.1.2's
  types at implementation.
- **Waiting**: only locator `expect`/`wait`, `waitCommand`, or polling. Never a
  fixed `wait(ms)` (CLAUDE.md).

## 3. TUI journeys — `test/e2e/tui.test.mjs` (new, live registry)

Projects are staged in `mkdtemp` with a `.tool-versions`, or with
`stageFixture` for the audit cases. The upgrade project pins `left-pad` at
`1.0.0`. Its last release, 1.3.0, dates from 2018, so Range is stable.

1. **Upgrade with `--no-install`**. Keys: `Right`, `Enter`. Then:
   - `left-pad  1.0.0 → 1.3.0` and "Updated package.json. Run npm install to apply." are visible;
   - exit 0;
   - the file holds `1.3.0` and keeps its indentation.
2. **Upgrade with the install (default)**:
   - "Running npm install..." appears, then npm's own output in the same terminal;
   - exit 0;
   - `package-lock.json` resolves `left-pad` to 1.3.0.
3. **Abort**, once with `Control+c` and once with `Escape`:
   - "Aborted. No changes were made." and exit 1;
   - `package.json` is byte-identical;
   - `expectCursor({ visible: true })` passes.
4. **Enter with nothing changed**: "No changes selected.", exit 0, file untouched.
5. **Override pick: TUI ↔ agent parity.** Stage `stale-transitive-minimatch` and
   `single-version-global` twice each:
   - Twin A: `selectRow('brace-expansion')`, `o`, `Enter` (picker), `Enter`, with `--no-install`.
   - Twin B: `--json`, then `applyFix`, then `--apply - --no-install` through pipes.
   - The two `package.json` files must be byte-identical.

   This replaces the in-process stand-in with real keypresses. Move these from
   `headless.test.mjs` into `test/fixture-helpers.mjs` so both suites share them:
   `FIXED`/`applyFix`, the piped `nui()` runner, and the `co-body` → `qs`
   workspace scaffold.
6. **The ignored-config note is seen** (`formatIgnoredConfigNote`, cli.js:271).
   Use a workspace whose own `"upgrade-interactive"` block would change the run,
   then abort. In `text({ full: true })`, the note's line must sit below the
   TUI's last row.
7. **Resize**: open at 100 columns, `resize(60, 30)`, wait for the re-render.
   The viewport then has exactly one "Pick the packages" line, and no line is
   wider than 60 columns. If ink leaves artefacts, record that as a finding.
   Don't loosen the assertion.

## 4. Agent mode from a terminal — `test/e2e/agent.test.mjs` (new, live registry)

In a terminal, stdout and stderr share the screen, so use projects with no
stderr notes.

1. **`--json` with a TTY stays agent mode**:
   - "Pick the packages" never appears;
   - the screen text parses as one JSON plan (`text({ full: true })` once the
     command finishes; `cols: 200` so no line wraps);
   - its `packages` (name, choice) equal those of a piped `--json` run on the same project;
   - exit 0.
2. **`--apply plan.json --dry-run` (text)**:
   - the summary and "Only the install shows whether npm applies the pins" are visible;
   - `package.json` is byte-identical;
   - exit 0.
3. **`--apply plan.json` (text, with install)**: npm's output, then the summary; exit 0.
4. **Exit 3 in text mode**, on the shared `co-body` → `qs` scaffold. The pin
   that didn't land and `npm update qs` are visible; exit 3.
5. **Exit 4 in text mode**:
   - The child env sets `npm_config_registry=http://127.0.0.1:9`,
     `npm_config_fetch_retries=0` and `npm_config_fetch_timeout=2000`, and
     `npm_config_cache` to an empty temp directory, so a cached tarball can't
     let the install succeed.
   - `src/registry.js` hardcodes registry.npmjs.org, so the plan still
     recomputes while npm's install fails.
   - "npm install failed with exit code …" and "package.json was written, so run
     it again" are visible (`formatInstallFailure`); exit 4.
6. **Exit 4 when nothing was written** (the same env as case 5). Stage
   `unapplied-override-toplevel`, whose global fix is already in
   `package.json`, and apply that fix:
   - "These overrides were already in package.json, so nothing was written." is
     visible, then npm's failure;
   - the failure line says "Run it again" and never "package.json was written";
   - `package.json` is byte-identical; exit 4.
7. **`--apply -` hint** (section 5):
   - "Reading the plan from stdin: paste it, then press Ctrl+D (Ctrl+Z then Enter
     on Windows)." is visible (`STDIN_PLAN_HINT`), with `--json` too, since it
     goes to stderr;
   - typing the pretty-printed plan line by line, then `EOF`, applies it, with exit 0;
   - each plan line stays under canonical mode's 1024-byte line limit.
8. **The ignored-config note names only the settings the run uses**
   (`headlessConfigKeys`). A workspace project: the root has no config block,
   and `packages/a` has `"upgrade-interactive": { "install": false, "audit":
   false, "section": false }`. Stage its lockfile with `npm install
   --package-lock-only`.
   - `--json`: the note names `packages/a/package.json (audit)` and nothing
     else; exit 0.
   - `--apply plan.json` on that unedited plan: the note names `(install)` only;
     exit 0.
   - `--apply plan.json --dry-run`: no "ignoring" line at all; exit 0.

Left to the unit and integration suites, with no terminal case:
- The `--json` note on failed registry lookups (`formatUnreachableNote`):
  `src/registry.js` hardcodes registry.npmjs.org, so a test can't make a lookup
  fail without changing the code under test.
- `-h` beside a bad argument, and `--apply` given twice: `parseCliArgs` is
  unit-tested, and dispatch on its result is one line.
- The plan refusals (EOVERRIDE, qualified keys, the audit offline, duplicates):
  `resolvePlan` decides them before anything reaches the terminal.

## 5. `--apply -` hint — done

Built on `bugfix/agent-mode-follow-ups` in `741fc35`. `runApply` writes
`stdinPlanHint(file, process.stdin.isTTY)` to stderr before `readStdin()`, so
stdout stays pure JSON under `--json`:

> Reading the plan from stdin: paste it, then press Ctrl+D (Ctrl+Z then Enter on Windows).

The same commit has its unit test, the `--help` line for `--apply <file>`, and
README **Scripts and AI agents**. Where it differs from this plan: `--apply` is
still unreleased, so the CHANGELOG has no "used to wait silently" line. The hint
joined the agent-mode entry under Added instead.

## 6. CI and docs

- **`.github/workflows/ci.yml`**: the matrix is unchanged. The Node 18 jobs
  report the e2e suite as skipped. Add an `actions/upload-artifact` step with
  `if: failure()` that uploads `test-results/`, to the `test` and `npm-releases` jobs.
- **`CHANGELOG.md`** Unreleased → Changed: "An end-to-end suite runs `nui` in a
  real terminal (`@microsoft/tui-test`) on CI, on Node 20 and newer. It covers
  the TUI's keys, writes, install and exit codes, and agent mode run from a terminal."
- **`CONTRIBUTING.md`**:
  - Getting set up: add `npm run test:e2e`, which needs Node ≥20 locally and skips below that.
  - Tests: what `test/e2e/` covers, how to write a journey with `test/terminal.mjs`, and why the version is pinned exactly.
  - The polling rule now covers locator `expect` too.
- **`CLAUDE.md`**: the test-layout sentence gains `test/e2e/` (`npm run test:e2e`,
  part of `npm test`, Node ≥20), and the no-fixed-`wait` rule names the e2e helpers.
- **`PLAN_2026-12-16_agent-mode.md`** status: `test/e2e/tui.test.mjs` now covers
  verification step 5.
- **`README.md`** and `site/index.html`: unchanged. The hint's README line
  landed with section 5, and the install command, Node floor, OSes and keys are
  all the same.
- Name no other projects anywhere. Fixtures use npm package names only. Run
  `npm run check:sensitive`.

## Commits (on `feature/terminal-e2e`)

1. `docs: plan end-to-end tests in a real terminal`: this file.
2. `test: drive nui in a real terminal with tui-test`. It contains:
   - the dependency, `test/terminal.mjs` and `test/e2e/tui.test.mjs`;
   - the shared helpers and the scripts;
   - the CI artifact step;
   - CONTRIBUTING, CLAUDE.md and the agent-mode plan's status.
3. `test: run agent mode from a terminal`: `test/e2e/agent.test.mjs`. The
   hint it checks is already built (section 5).

## Risks to watch in the first CI run

- **Windows**: `pwsh` quoting, the Ctrl+Z EOF, and whether `Control+c` reaches
  the raw-mode app. If it doesn't, keep only the `Escape` abort test on win32
  and say why in a comment.
- **tui-test churn**: the exact pin holds the version. Upgrading is its own
  change, made after reading the release notes.
- **Node 18**: confirm `npm ci` only warns about the engine, and that the suite
  shows as skipped, not passed.

## Verification

1. `npm ci`, `npm run typecheck` (zero errors), then `npm test`: all green on Node 24 locally.
2. `npm run test:e2e` three times in a row: no flakes, no fixed waits.
3. Under Node 18 locally, `npm test` passes and the e2e suite shows as skipped, with its reason.
4. Break things on purpose:
   - `runApply` exiting 1 instead of 4 → agent case 5 fails;
   - `formatInstallFailure` claiming a write for pins already present → agent case 6 fails;
   - dropping the abort exit code → TUI case 3 fails;
   - removing the hint → agent case 7 fails;
   - `headlessConfigKeys` naming `install` on a dry run → agent case 8 fails.
5. On CI: all 11 jobs green, including Windows, macOS and npm 12.2.3. A
   deliberately failing run uploads its trace.
6. Re-read the README, `--help` and `site/index.html` against the final behaviour.
