# Plan: every OS, how npm behaves, and agent mode (2.x)

Status: **Phase 0 done** on `bugfix/cross-platform-ci`, apart from 0.5 (deferred). Phase 1 is next.
Written 2026-12-16 and rescoped the same day: 2.x carries everything except the new TUI experience, which
is v3 (last section).
Evidence: `docs/2026-12-16-spike-npm-releases.md` (the spike).
Line references are to `main` @ `ec49666` (2.3.1).
Related: `PLAN_2026-12-16_agent-mode.md`, the agent mode plan. Phase 4 takes in the logic of
`PLAN_2026-10-17_fixes.md` Phase B and the additions in `PLAN_2026-11-04_fixes.md` Phase B.

## Scope

1. **Every OS.** CI runs only on Ubuntu, and the install step very likely fails on Windows. Run CI on
   Windows and macOS, fix what fails, and only then say in the README where the tool works.
2. **npm release differences.**
   - The README says "npm 11" where the spike found 11.2.0–11.13.0, plus 11.15.0–11.17.0 on some trees.
   - CI never runs a release that ignores pins.
   - The tool doesn't know which npm it ran.
3. **Agent mode**, in its own plan.
4. **Predicting the install before writing**: run the project's own npm, lockfile only, on a copy of the
   project (spike, section 5).
5. **Stale pins settled before anything else** (spike, section 3).
6. **Follow-ups the tool runs:**
   - `npm update` instead of a pin for in-range fixes;
   - `npm update` for pins that didn't land;
   - a re-install, only as a previewed option;
   - a check after every step (spike, sections 2 to 4).

**The line between 2.x and v3.**
- In 2.x, everything new works through agent mode and flags.
- The TUI shows it as text where it already prints text: the confirm prompt, and the summary after the
  install. No new screens, no new keys, and `o` keeps writing pins.
- Acting on it from the TUI is v3's new UX.

## Release order

| Release | Contents |
| --- | --- |
| 2.4.0 | Phases 0 and 1: CI on Windows and macOS with the fixes it needs, CI on npm 11.13.0 and 12.2.3, the npm wording, the npm release named, advice worded by release, stale pins listed before the install |
| 2.5.0 | Agent mode |
| 2.6.0 | Phase 2: the preview engine |
| 2.7.0 | Phases 3 and 4: settling stale pins, and the follow-ups the tool runs |
| 3.0.0 | The new UX only (last section) |

- **Phases 0 and 1 ship together.** They share `src/npm.js`, the CI jobs that test them, and the README
  passage and post-install text they change, so one release means one capture run (CONTRIBUTING,
  "Releasing") and one README pass. If the first Windows run confirms the install step is broken, ship
  that one fix as 2.3.2 first.
- **Agent mode comes before the engine phases,** because they surface through it: `preview` in its
  result, an `action` on stale pins and `follow` on routes in its plan. Each adds fields to `plan@1` and
  `result@1`; none changes an existing one.
- **Phase 4 depends on Phase 2,** because it previews every follow-up before running it.

## Decisions (proposed; flip any)

1. **Observe, don't model.**
   - A preview runs, on a copy, the npm the real install will run.
   - The release table explains results and words advice. It never skips a preview, a check or a route.
   - A release the spike didn't measure is "unknown", never "applies".
2. **Check after every real step**: `checkInstall`, plus a re-audit of the packages that changed. A
   preview is a forecast.
3. **Claims follow CI.** The README names an operating system only once CI runs it green.
4. **Stale pins first**, as "bump or delete" (2026-11-04 decision 4). On every release that applies pins,
   the follow-ups apply them too, and on 11.19.1 and later the run's own install does (spike, sections 3
   and 5).
5. **A re-install is a route to preview, never default advice.** On the field report's tree it crashes npm
   10, changes about 600 entries, and brings in an advisory through `nx` (spike, section 4).
6. **The tool never adds `--allow-remote=all` on its own** (npm 12, spike section 4).
7. **Windows and macOS run at the two ends of the Node range,** with every version on Ubuntu. macOS
   stays in the PR checks even though GitHub's macOS arm64 runners were short of capacity on
   2026-12-16, cancelling jobs before they started. Re-run a cancelled job.
8. **Node 18 stays the floor.**
   - Every dependency supports it today, and nothing the tool does needs a newer Node.
   - The floor rises only when something forces it. Ink 6 needs Node 20, and Ink 7 and 8 need 22, so if
     v3's new UX moves to a newer Ink, the floor rises there, in a major.

---

## Phase 0: record, correct, test everywhere (2.4.0)

- **0.1** `docs/2026-12-16-spike-npm-releases.md`, written with this plan.
- **0.2 Name the releases, not "npm 11".**
  - `README.md:130` (Notes, "In a workspace repo…") says "on npm 11 so does one the same install adds".
    The releases are 11.2.0–11.13.0, plus 11.15.0–11.17.0 on some trees. Plain words, no doc link.
  - Fix the same wording in the comments at `src/vulnerabilities.js:401` and `:531` and
    `src/summary.js:195`, citing the spike.
- **0.3 CI on the npm releases that differ.** The matrix gets 10.8.2, 10.9.9, 11.19.1 and 11.20.0, and none
  of them ignores a pin. Add a separate job on Ubuntu running `npm test` on Node 24, once with npm 11.13.0
  (the field report's) and once with npm 12.2.3 (new defaults, such as `allow-remote`). Pin both exactly.
  The later phases and agent mode test against them.
- **0.4 CI on Windows and macOS, so the README can say where the tool works.** GitHub's hosted runners
  for both are free for a public repo.
  - **The matrix.** Keep every Node version on Ubuntu, and add Windows and macOS at the two ends of the
    supported range. Bugs that depend on the OS come from paths, line endings and starting processes, not
    from a Node minor, so the ends are enough: four more jobs (decision 7).

    ```yaml
    test:
      runs-on: ${{ matrix.os }}
      strategy:
        fail-fast: false
        matrix:
          os: [ubuntu-latest]
          node-version: [18, 20, 22, 24, 26]
          include:
            - { os: windows-latest, node-version: 18 }
            - { os: windows-latest, node-version: 26 }
            - { os: macos-latest, node-version: 18 }
            - { os: macos-latest, node-version: 26 }
    ```

    The npm jobs from 0.3 stay a separate job. An `include` entry with an `npm` key would merge into the
    Ubuntu Node 24 job instead of adding one. The typecheck and sensitive-data jobs stay on Ubuntu only,
    since neither depends on the OS.
  - **What fails on Windows today**, read from the code at `ec49666`. Each needs fixing before the job can
    pass:
    1. **The install step.** `runNpmInstall` spawns `npm.cmd` without a shell (`src/cli.js:242`–`243`).
       Node has refused that with `EINVAL` since its April 2024 security releases (18.20.2, 20.12.2, 22.0).
       Move it into a new `src/npm.js` as `runNpm`. On Windows it runs the `npm-cli.js` beside the first
       `npm.cmd` on `PATH`, with this Node. That's the npm the user's terminal runs, even one upgraded with
       `npm install -g npm`, which lands outside Node's own folder. When that `npm.cmd` is a shim with
       nothing beside it, it goes through `cmd.exe`, passing only arguments cmd can't misread. The later
       phases and agent mode build on this module.
    2. **The tests' own npm calls.** `override-safety`, `install-check`, `roundtrip` and `local-path-deps`
       in `test/integration/` call `execFile('npm', …)`, which can't find `npm.cmd` on Windows. They switch
       to `execNpm`, the module's twin of `runNpm` that collects the output.
    3. **Finding the test files.** `test:unit` and `test:integration` pass `test/unit/*.test.mjs` and rely
       on the shell to expand it (86cc7b5, done for Node 18 and 20). npm runs scripts with `cmd.exe` on
       Windows, which doesn't expand globs, and `node --test` only expands them itself from Node 21. Add a
       small `test/run.mjs` that lists the files and passes them on.
    4. **Line endings.** There's no `.gitattributes`, and Git on Windows runners converts text files to
       CRLF on checkout by default (`core.autocrlf`). The fixtures the tests read would then differ from
       what's committed. Add `* text=auto eol=lf`.
  - **A Windows bug CI wouldn't catch: CRLF manifests.** The writer keeps a manifest's indent and trailing
    newline, but always writes LF (`src/package-file.js:52`, `:544`). A CRLF `package.json` comes back with
    every line changed. Detect `\r\n` when loading, and write the file back the same way. A unit test with
    a CRLF fixture covers it on every OS.
  - **Then measure.** Paths are already normalised for Windows (`src/workspaces.js:16`, `:177`, `:196`;
    `src/package-file.js:25`), but that code has never run there. The first green run is the evidence, and
    anything it finds gets fixed in this phase. Windows installs are slow, so give the job a
    `timeout-minutes`.
  - **What the first Windows run found:** the same 4 of 536 unit tests on Node 18 and 26, all about path
    separators. Three tests built expected ids and paths with `path.join`, while the code uses `/`
    everywhere. Two more passed on Windows only because their selection matched nothing; they now also
    assert the write. One was a real bug: `formatIgnoredConfigNote` printed `packages\api/package.json`.
    The npm start-up fix itself passed first time.
  - **Docs:**
    - **With the change:** CONTRIBUTING, "Getting set up", lists what CI runs, and says
      `scripts/capture-run.sh` needs a POSIX shell (Git Bash or WSL on Windows).
    - **Once every job is green:** README **Install / run** says "Requires Node 18+ and an interactive
      terminal. Tested on Linux, macOS and Windows." Not before: the README-sync rule applies to claims
      too.
- **0.5 Deferred, not dropped: keep the spike's scorer.** Left out of the Phase 0 PR on 2026-12-16, to
  ship later. Commit it as `scripts/score-capture.mjs`. It scores direct
  advisories by the capture's own audit data, pins by node's lookup, the lockfile diff, and edges outside
  their range. The next field report then scores routes the same way. Add it to CONTRIBUTING, "Analyzing
  one".
- CHANGELOG `## Unreleased`, **Fixed**: the README's npm wording (0.2), and the install step on Windows
  and CRLF manifests (0.4). **Changed**: CI covers Windows and macOS.

## Phase 1: name the npm release, word the advice by it (2.4.0)

- **1.1 `src/npm.js` (from 0.4) learns the release.**
  - `runNpm` gains `output: 'inherit' | 'stderr'`, for agent mode's `--json`, and both helpers gain a
    timeout. Agent mode and Phase 2 use the same module.
  - `npmVersion(cwd)` runs `npm --version` through `execNpm`, cached per run. It returns null when npm
    can't start, and the tool carries on.
  - `npmTraits(version)` returns `{ updateAppliesPins, newEdgesApplyPins }`, each
    `'yes' | 'no' | 'tree' | 'unknown'`, from the spike:

    | Releases | Value |
    | --- | --- |
    | 10.8.2–10.9.x, 11.0–11.1, 11.14, 11.18–11.21, 12.2 | yes |
    | 11.2–11.13 | no |
    | 11.15–11.17 | tree |
    | anything unmeasured, newer releases included | unknown |

    A comment cites the spike for each edge.
- **1.2 Name the release** in the post-install text: "npm 11.13.0 didn't apply these pins…"
  (`formatInstallCheck` gets `npm`).
- **1.3 Word the advice by release.** In `formatInstallCheck`'s "Outside their declared ranges" text
  (`src/summary.js:248`):
  - **yes:** "run `npm update <names>`", without "some npm releases".
  - **no:** say that this release's `npm update` doesn't apply pins, then give the reinstall with its cost,
    as today.
  - **tree or unknown:** today's text.
  - The in-range text doesn't change, since deleting the pin and updating works on every release (C6).
- **1.4 List stale pins before the install, not only after.**
  - In a workspace project, when the run writes anything and overrides are not in effect, the confirm
    prompt (`Prompt.js`) lists them, says "the install may apply these", and says how to settle them by
    hand. On 11.19.1 and later, the run's own install did apply them (spike, section 5).
  - Only workspace projects, for the reason at `src/components/App.js:222`: a standalone project applies
    them on its next install by design.
  - The after-install list ("Older overrides also not in effect") stays.
- **Docs:**
  - README **What it does**: the check after the install names the npm release, and its advice depends on
    it.
  - CHANGELOG **Added** and **Changed**. `--help` doesn't change.
- **Tests:**
  - `npmTraits` at every boundary the spike measured.
  - `formatInstallCheck` once per trait value.
  - `runNpm` with a fake npm, including one that can't start.
  - The confirm prompt listing stale pins in `test/app.test.mjs`: poll with `waitForFrame`, and inject
    `runAudit`.

## Agent mode (2.5.0)

Planned in `PLAN_2026-12-16_agent-mode.md`. It shares with this plan:
- `src/npm.js`, from Phase 0.4;
- the `npm` field in its plan document, from Phase 1.1;
- Phase 0's CI matrix, so its headless test runs on all three operating systems and on npm 11.13.0 and
  12.2.3.

It's also where Phases 2 to 4 surface: each adds fields to `plan@1` and `result@1`, listed in those phases.

## Phase 2: the preview engine (2.6.0)

- **2.1 `src/preview.js` (new, no React).**
  `previewInstall({ project, selections, overrides, removals, steps }, deps)` returns a `Preview`.
  - **The copy.** A `mkdtemp` directory under the OS temp dir, mode `0700`. Windows ignores the mode,
    but its temp dir is already per user. The copy holds:
    - the root `package.json`;
    - each workspace manifest at its `relPath`;
    - `package-lock.json` (or `npm-shrinkwrap.json`);
    - the root `.npmrc`.

    Nothing else.
  - **The same writes.** Load the copy with `loadProject` and write the staged changes with
    `applyProject`, so the preview writes exactly what the run will.
  - **The steps.** `install`, `update <names>`, or `fresh` (the copy's lockfile dropped, then `install`).
    Each runs through `runNpm` with:
    - `--package-lock-only --ignore-scripts --no-audit --no-fund`;
    - the user's environment, so user config and auth apply;
    - a timeout.
  - **The result.**
    - `checkInstall` on the copy's lockfile: `notLanded`, `stale`, `stillVulnerable`.
    - A diff against the current lockfile: entries added, removed or changed; downgrades; packages that
      gain a second version; edges outside their declared range, before and after.
    - New advisories, from auditing the changed packages with the same request `runAudit` makes. This is
      what catches `nx` bringing in `undici` 7.29.0.
  - **Failures are results, never crashes.** npm's exit code and first error line make that step
    `{ ok: false, error }`. The spike met `edgesOut` on npm 10 and `EALLOWREMOTE` on npm 12, and `ERESOLVE`
    is the usual one.
  - **For `EALLOWREMOTE`**, say a real install isn't affected, and offer one retry with
    `--allow-remote=all`, for the preview only, if the user agrees.
  - Remove the copy in `finally`.
- **2.2 Where it shows in 2.x.**
  - **Agent mode:** `--apply --dry-run` returns it as `preview` in `result@1`.
  - **TUI, opt-in with `--preview`:** the forecast appears as text in the existing confirm prompt, before
    anything is written. It shows:
    - what will land and what won't;
    - the stale pins the install would apply;
    - entries changed, downgrades and second versions;
    - new advisories.

    A screen of its own, and preview by default, are v3.
- **2.3 Forecast against outcome.** After the real install, `checkInstall` runs as today. When it disagrees
  with the preview, the tool says so. `capture-run.sh` records both, so field runs measure the engine.
- **Costs (spike).**
  - Time, warm cache, 2,026-entry tree: 4–35 s with a lockfile, 15–68 s for a fresh resolve.
  - Network: metadata only, except packages that bundle dependencies, which npm unpacks.
- **Safety.**
  - The copy holds the project's `.npmrc`, which may contain a token, and is removed afterwards.
  - Always `--ignore-scripts`, and never `--allow-remote=all` without consent.
- **Tests:**
  - **Unit:** an injected runner that writes a prepared lockfile. Cover the copy's layout in a workspace
    project, the diff, error mapping, and cleanup after an error. Partial fixtures go through
    `test/typed-fixtures.mjs`.
  - **Integration, real npm:** the field report's workspace shape (`co-body` → `qs`), the C3 shape and a
    standalone control. The preview's `checkInstall` must equal the real install's on every CI job, all
    three operating systems and both npm jobs included.
- **Docs:**
  - README **Flags** (`--preview`), **What it does**, and **Notes** (the preview runs npm on a copy, needs
    the network, and is a forecast).
  - `--help`; CHANGELOG **Added**.

## Phase 3: stale pins first (2.7.0)

- **3.1 Writer.** Bump an override's value, top-level or a child. Deleting uses the child-pin removal that
  ships with agent mode (today `src/package-file.js:500` removes only top-level entries). Test both
  insertion orders (CONTRIBUTING, "Tests").
- **3.2 Agent mode.** `overridesNotInEffect[].action` (`keep | bump | delete`, default `keep`) is additive
  to `plan@1`. `--apply` checks a bump target against the installed versions, writes these changes first,
  and includes them in the preview under `--dry-run`.
- **3.3 Routes name the stale pins they'd apply**, from the preview, and offer settling them first.
- **3.4 TUI in 2.x:** Phase 1.4's list in the confirm prompt stays the only change. Settling them with a
  key is v3.
- **Evidence (spike, 3):**
  - **Settled first,** the targeted route on releases that apply pins leaves 3 advisories, changes 75
    entries, and downgrades nothing.
  - **Unsettled,** it adds a second `vue`, and puts `devalue` below `nuxt`'s range.
  - **Watch `esbuild`:** with two versions installed, a bump to 0.28.2 landed on most releases, but as a
    new nested copy on 11.13.0 and 11.17.0. The preview shows which.

## Phase 4: follow-ups the tool runs (2.7.0)

This takes in the logic of `PLAN_2026-10-17_fixes.md` Phase B (B1–B5) and the additions in
`PLAN_2026-11-04_fixes.md` Phase B. Only the TUI's use of it, starting with what `o` does, waits for v3.

- **4.1 Updates instead of pins for in-range fixes** (2026-10-17 B2).
  - The spec is `{ update: true, drop: <heldBy keys> }`. The writer drops the held pins, and the tool runs
    `npm update <names>` after the install. Deleting the pin and updating lands on every release measured
    (C6).
  - In agent mode, a route's `follow: true` stages it; `remove` already covers the held pins. In the TUI,
    `o` keeps writing a pin until v3.
  - B1: one predicate for "fixable in range", with the invariant test that nothing the tool writes comes
    back as unneeded.
  - B3: unused overrides found child by child in scoped entries.
  - B5: mixed packages.
- **4.2 Pins that didn't land.** For each, three routes, each previewed on the user's tree with the user's
  npm:
  - a. `npm update <names>`, after the stale pins are settled;
  - b. a re-install, with the costs the preview found;
  - c. keep the pin and report it.

  In agent mode the plan chooses one; its exact fields are designed when this phase starts. In the TUI,
  the summary after the install keeps giving the commands (Phase 1), with the forecast when `--preview` is
  on.
- **4.3 Check after every real step**: `checkInstall`, plus a re-audit of the changed packages (2026-10-17
  B4).
- **4.4 `--no-install`** prints the commands instead of running them.
- **Measured on the field report's tree (spike, 3 and 4).**
  - On releases that apply pins, route a after settling beats route b: 3 left against 4, 75 entries against
    about 600, no downgrades, and no `nx` advisory.
  - Route b wins only on 11.2–11.13, for pins outside the declared range, and pays its cost there.
- **Docs:**
  - README **What it does** (the tool can run `npm update` after the install) and **Flags**.
  - **Notes**: running follow-up commands when asked diverges from yarn and from plain npm.
  - `--help`; CHANGELOG.

## Verification

Replays use `scripts/rebuild-capture.mjs` on the 2026-11-04 capture: `pre` with `--manifests post` for the
run's own install.

| Release | Must hold |
| --- | --- |
| 2.4.0 | **CI:** every job is green: Ubuntu on Node 18 to 26, Windows and macOS on Node 18 and 26, npm 11.13.0 and 12.2.3. A CRLF manifest stays CRLF after a write. Only then do the README and CONTRIBUTING name the three operating systems. The npm sentence matches the spike. **Replay with npm 11.13.0:** the post-install text names the release, and doesn't suggest `npm update` for `glob` and `minimatch`; with 11.19.1 it does. The stale pins are listed before the install. |
| 2.5.0 | The agent plan's own verification. |
| 2.6.0 | **Previews of the replay:** 11.13.0 predicts the 5 pins and 6 copies; 11.19.1 predicts `glob` and `minimatch` landing, plus the second `vue` and `devalue` 5.9.4; 10.9.9 predicts `nuxt` still vulnerable. **Re-install previews:** on 10.9.9, npm's crash shows as an unavailable route; on 12.2.3, the preview reports `EALLOWREMOTE` and asks. **CI fixtures:** the preview's `checkInstall` equals the real one. |
| 2.7.0 | On 11.19.1 and 12.2.3, settling and then updating leaves 3, with no downgrade (spike, 3). The re-install preview shows about 600 entries and the `nx` advisory. After each follow-up, the check reports what changed. |

Every release: `npm run typecheck` (zero errors), `npm run test:unit` and `npm run test:integration`
green; README, `--help` and CHANGELOG re-read against the change; a capture run against a real project
(CONTRIBUTING, "Releasing").

## Open questions

1. **On releases that ignore pins (11.2–11.13), should the advice also suggest
   `npx npm@11.21.3 update <names>`?**
   - **For:** on the field report's tree, every later release's `npm update` landed the pins in a
     lockfile 11.13.0 wrote.
   - **Against:** it writes the lockfile with another npm, and a project's `devEngines.packageManager` can
     refuse it.
2. **The `EALLOWREMOTE` retry**: ask each time, or a setting?
3. **The TUI's `--preview` in 2.6.0**: text in the confirm prompt as planned, or nothing in the TUI until
   v3's screen?

## v3: the new UX only (not in this plan)

Each item needs the 2.x engine, and changes what the user sees or what a key does:
- the TUI flow in two passes: upgrades, install, then the fixes, re-audited;
- screens for the preview, for settling stale pins, for choosing a route, and for progress on npm steps,
  which Esc cancels;
- the npm release in the header;
- `o` staging `npm update` for in-range fixes by default;
- the preview on by default, with `--no-preview`;
- `App` restructured into stages over the 2.x pipeline, plus the rendering library if that ever changes;
- where the flow offers a re-install. The 2026-10-11 v3 flow led with one ("fresh lock first"). From 2.7.0
  it's a previewed route, and where v3 puts it is a UX decision (spike, section 4).
