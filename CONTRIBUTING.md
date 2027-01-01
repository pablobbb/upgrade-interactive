# Contributing

Thanks for helping out. This is a small project; the sections below cover the
few things that are easy to get wrong.

Everyone taking part agrees to the [code of conduct](CODE_OF_CONDUCT.md). To
report a vulnerability, follow [SECURITY.md](SECURITY.md) rather than opening an
issue.

## Getting set up

```sh
npm ci
git config core.hooksPath .githooks   # once per clone: the pre-push check below
npm test              # unit + integration + end to end
npm run test:unit     # test/unit/*.test.mjs
npm run test:integration
npm run test:e2e      # test/e2e/*.test.mjs, in a real terminal (Node 20+)
npm run typecheck     # JSDoc types, checked by tsc
npm run check:sensitive   # secrets and personal data in tracked files
```

CI runs `npm test` on Node 18, 20, 22, 24 and 26 on Linux, on Node 18 and 26 on
Windows and macOS, and on npm 11.13.0 and 12.2.3, which behave differently from
the npm releases Node ships (`docs/2026-12-16-spike-npm-releases.md`). The package declares
`engines.node >= 18`, so don't reach for syntax or APIs newer than that. Start npm
through `src/npm.js`, never with `spawn('npm')`: on Windows that fails. Build
expected paths and workspace ids with `/`, not `path.join`: the tool uses `/` on
every platform, and `path.join` gives `\` on Windows. A macOS job is sometimes
cancelled before it starts, when GitHub has no runner free; re-run it.

Types are JSDoc in the `.js` sources, checked by `tsc` under `strict`. There is
no build step: the package ships `src/` as written. Shapes shared between
modules live in `src/types.d.ts`, and a test fixture that sets only some fields
wraps them in a helper from `test/typed-fixtures.mjs`, which checks the fields it
sets and fills in nothing. The Node types are pinned to 18, so an API newer than
that fails the check. CI runs it once, in its own job.

## Keep private data out

This repo is public, and so are its CI logs. `scripts/check-sensitive.mjs` looks
for what must never reach it:
- secrets: tokens, private keys, `_authToken`;
- personal data: email addresses, home-directory and temp paths, and commit
  authors or committers that aren't a GitHub noreply address;
- private infrastructure: lockfile URLs off the public registry, private hosts;
- other projects' names (see CLAUDE.md).

It masks what it finds, so its own output leaks nothing.

- **Before a push**, the `.githooks/pre-push` hook scans the commits being pushed,
  once `core.hooksPath` is set as above. `git push --no-verify` skips it; only do
  that knowingly.
- **In CI**, the `sensitive-data` job scans the tracked files and a pull
  request's own commits.
- **Other projects' names** can't be listed in the repo itself. Put them, one
  per line, in `.git/info/sensitive-terms`, which stays on your machine. CI reads
  the same list from the `NUI_SENSITIVE_TERMS` secret.
- **A real example that must stay** can carry `sensitive-check: allow` on its
  line.
- **Merging in GitHub's web UI** records your account's email on the merge
  commit unless "Keep my email addresses private" is on in your GitHub email
  settings. No hook can see that commit, since GitHub makes it.

## Keep the README in sync — every change

This is the project's one hard rule, and it is not limited to feature work. See
[CLAUDE.md](CLAUDE.md) for the full statement. In short:

- New/changed/removed behavior, flags, env vars (`NUI_*`), keybindings, or
  `package.json` config options → update the matching README section
  (**Flags**, **Controls**, **What it does**, **Workspaces**, **Scripts and AI
  agents**).
- The CLI `--help` text in `src/cli.js` and the README must never disagree.
  `--help` holds every detail of the plan; the README explains the round trip
  and points there.
- Write down only what the tool can't tell the user itself: a reason the row or
  the post-install report already shows needs no README line.
- If a change genuinely has no user-visible effect, say so explicitly in the PR
  description rather than skipping the check silently.

CLAUDE.md has a table of where each fact lives and which copies must match it.

## Tests

Unit tests are the default. `test/app.test.mjs` drives the real TUI and parts of
it hit the live registry — **never gate an assertion there on a fixed
`wait(ms)`**. Poll with `waitForFrame` / `rowsLoaded`, and inject
`loadSuggestions` / `runAudit` when the *ordering* of those two is what's under
test.

`test/e2e/` runs the real `nui` binary in a real terminal, through
[`@microsoft/tui-test`](https://github.com/microsoft/tui-test): a pseudo-terminal
and an emulator, so a test presses keys and reads the screen a person sees.
`tui.test.mjs` covers the TUI's journeys: writing, `npm install`, aborting, the
exit codes and the terminal left behind. `agent.test.mjs` covers agent mode run
from a terminal. Each is a short story built on the helpers in
`test/terminal.mjs`:

```js
const t = await startNui(dir, ['--no-install']);
await rowsLoaded(t, 'left-pad');            // suggestions and the audit are in
await t.press('Right');
await t.getByText('● 1.3.0').wait();        // the pick is drawn before Enter
await t.press('Enter');
assert.equal(await exitCodeOf(t), 0);
assert.match(await screenOf(t), /Updated package\.json/);
```

- The same rule as `app.test.mjs`: wait on the screen (a locator's
  `expect`/`wait`, `waitForScreen`, `exitCodeOf`), never on a fixed `wait(ms)`.
- tui-test is pinned to an exact version: 0.1 rewrote its API and nightlies
  ship daily. Upgrade it in a change of its own, after reading its release notes.
- It needs Node 20 or newer, so on Node 18 the suites report themselves skipped.
- Exit codes come from `test/nui-exit.mjs`, which runs `nui` in the same
  terminal and prints its code. tui-test only tracks one through a shell, and a
  shell would load your rc files.
- A failed test prints each terminal's screen, and leaves tui-test's trace (an
  HTML report, a screen image and a recording) in `test-results/`, which CI
  uploads as an artifact.

When fixing a bug in the manifest writer, test **both insertion orders**. A
scoped pin and a top-level pin on the same package are written by separate
passes, and a shipped release lost one to the other because no test ever staged
the two together in both directions.

### Fixtures

`test/fixtures/*` holds real manifest + lockfile pairs, driven through the whole
load → audit → write pipeline by `test/unit/fixtures.test.mjs` (offline, asserting
what we write) and `test/integration/roundtrip.test.mjs` (network, asserting npm
accepts it). The registry is frozen per fixture in `registry.snapshot.json`, so
the lockfile stays real while the test stays deterministic.

**A fixture's `lock.json` must be npm's own output**, never hand-edited. That is
the entire point: these catch divergence between our model of npm's shapes and
what npm actually produces, and a hand-written lockfile can only confirm our
model back to us. To stage a state npm won't produce in one step, drive npm
through the sequence that produces it — the unapplied-override fixtures resolve
*with* one pin and then change the pin without re-resolving, which is how the
state arises in the wild.

Each fixture carries a `NOTES.md` saying how it was built and what outcome it
pins. Beyond `expected-overrides.json`, a fixture may add
`expected-dependencies.json`, `expected-unapplied.json`,
`expected-already-present.json` (all offline) and `expected-reresolved.json`
(what npm's re-resolution produced). Each is optional — except that a fixture
with no `expected-unapplied.json` asserts nothing is unapplied, which keeps the
older fixtures honest as that path grows.

## Real-world runs

The test suite covers synthetic trees. It does not cover what npm actually does
with a real dependency graph, and the gap between those two is where the
interesting bugs live.

`scripts/capture-run.sh` snapshots a run against a real project. It needs a POSIX
shell (on Windows, Git Bash or WSL). Run it **from the target project**, not from
this repo:

```sh
/path/to/capture-run.sh pre                        # before the run
nui | tee /tmp/nui-session.txt                     # run the tool, keep its output
/path/to/capture-run.sh post --session /tmp/nui-session.txt
```

It produces one directory containing `package.json` + `package-lock.json` +
`npm audit --json` for both sides, the tool's own output, the post-upgrade build
log, and a `meta.txt` with tool/node/npm versions.

The `audit.json` on each side is the artifact that matters most: advisory
databases drift, so re-auditing a lockfile weeks later does **not** reproduce
what the tool saw at the time.

### Analyzing one

Write down your method and your limits alongside the findings — a capture is
only worth as much as the reader's ability to tell a defect from an artifact of
one project's dependency graph. The method in brief:

1. **Never trust the tool's own summary.** Diff it against the written
   `package.json` and the resulting lockfile. That discrepancy is how the
   writer's one known write-loss bug was found; an analysis that starts from the
   summary cannot see it.
2. Re-audit both lockfiles rather than trusting reported counts, and compare
   **direct advisories**: packages whose `vulnerabilities[*].via` holds an
   advisory object, which is what `capture-run.sh` prints. npm's
   `metadata.vulnerabilities` totals also count packages flagged only through a
   vulnerable dependency, and they have moved from 21 to 34 on an unchanged
   lockfile.
3. Look for advisories the run *introduced*, not only ones it fixed.
4. Check every written override against its dependents' declared ranges, to
   catch forced majors.
5. When advisories remain, build the counterfactual tree — what would a
   different set of choices have cost?
6. Then argue against yourself: for each finding, is it a defect, or an artifact
   of that project's dependency topology? One run is one sample.

Two scripts help with steps 1 and 5. `scripts/rebuild-capture.mjs` rebuilds the
project from one side of a capture: the lockfile records every workspace's
manifest, so npm can resolve it again, and `pre` with `--manifests post` replays
the run's own install. `scripts/probe-audit.mjs` prints the tool's verdicts for a
project without the TUI, for this checkout or another one given with `--tool`.

Record findings as a dated report under `docs/`. Don't treat a previous report's
findings as a checklist — that biases the next run toward confirming them
instead of finding what's actually there.

## Releasing

The first real-world run found a silent write-loss bug that had already shipped
in v2.1.0, because no unit test staged the two override kinds together. Field
runs catch a class of bug the suite structurally can't, so:

- [ ] `npm test` green on the CI matrix
- [ ] README, `src/cli.js --help`, and actual behavior all agree
- [ ] `CHANGELOG.md` updated
- [ ] **One capture run against a real project**, with `audit.json` inspected on
      both sides and the post-upgrade build passing
- [ ] Anything surprising from that run either fixed, or written down in `docs/`
      before tagging
- [ ] Version bumped, tagged, published

## Pull requests

Branch names use conventional prefixes: `feature/*`, `bugfix/*`, `hotfix/*`,
`chore/*`, `refactor/*`.

Keep PRs to one concern. If a change alters what the tool writes to
`package.json`, say so explicitly in the description — that is the surface where
mistakes are silent and permanent.
