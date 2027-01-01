# upgrade-interactive

Interactive dependency upgrader for npm projects (Ink/React TUI), inspired by
`yarn upgrade-interactive`, with vulnerability warnings and npm `overrides`
support. Source lives in `src/`, unit tests in `test/unit/` (`npm run test:unit`),
integration tests in `test/integration/` plus the TUI smoke test
`test/app.test.mjs` (`npm run test:integration`), and end-to-end tests that run
the real binary in a real terminal in `test/e2e/` (`npm run test:e2e`, Node 20+,
helpers in `test/terminal.mjs`). `npm test` runs all three.

Types are JSDoc in the `.js` sources, checked by `tsc` under `strict` with no
build step (`npm run typecheck`, also a CI job). Shapes shared between modules
live in `src/types.d.ts`. Keep the check at zero errors. A partial test fixture
goes through a helper in `test/typed-fixtures.mjs` rather than a cast.

`test/app.test.mjs` drives the real TUI, and parts of it hit the live registry.
Never gate an assertion on a fixed `wait(ms)` there — poll with `waitForFrame` /
`rowsLoaded`, and inject `loadSuggestions` / `runAudit` when the *ordering* of
those two is what's under test. The same goes for `test/e2e/`: wait with a
locator's `expect`/`wait`, `waitForScreen` or `exitCodeOf`.

## Keep the README in sync — every change

**Before finishing any change, re-read `README.md` and update it to match.**
This applies to every task, not just "feature work". Concretely:

- New/changed/removed behavior, flags, env vars (`NUI_*`), keybindings, or
  `package.json` config options → update the matching README section
  (**Flags**, **Controls**, **What it does**, **Workspaces**, **Scripts and AI
  agents**).
- Changes to version-suggestion logic (`src/semver-suggest.js`) or
  audit/override behavior → update **What it does**.
- The README is the front door, and agents read it from the installed package,
  so it must say clearly how the tool works, the plan round trip above all.
  Exhaustive detail (every plan field, refusal and warning) belongs in `--help`,
  which always matches the installed version: the README points there rather
  than repeating it. Never move something agents rely on to the site alone.
- Write down only what the tool can't tell the user itself. A reason the row or
  the post-install report already shows needs no README line, and neither does
  unfinished work.
- The CLI `--help` text in `src/cli.js` and the README must never disagree —
  if you touch one, check the other. `test/unit/docs-sync.test.mjs` checks their
  flags and exit codes.
- `site/index.html` (the GitHub Pages landing page) summarizes the README: the
  install command, Node floor, supported OSes, keybindings and what each key
  does. If a change touches any of those, update the page too. Keep it a
  summary that links to the README, never a second copy of Flags or Workspaces.
- If a change genuinely has no user-visible effect (pure refactor,
  test-only), state that explicitly in your summary instead of silently
  skipping the README check.

Where each fact lives, and the copies that must match it:

| Fact | Source of truth | Copies that must match |
| --- | --- | --- |
| Flags, `NUI_*` env vars, config block | `--help` (`src/cli.js`) | README **Flags**, **Workspaces** |
| Plan fields, refusals, warnings, exit codes | `--help` | README **Scripts and AI agents**; site Agent / CI view |
| Keybindings | README **Controls** | `--help` Controls; site **How it works** |
| Install command, Node floor, OSes | `package.json` `engines`, the CI matrix | README **Quick start**; site hero |
| Tagline | README intro | `--help` first line; site hero, meta tags |
| yarn: a credit only, no comparisons | README intro | `--help` first line; `package.json` description. Not on the site |
| npm search terms | `package.json` `description`, `keywords` | Keep in step with **What it does**; no `yarn` keyword, since it doesn't work with yarn projects |

Do not end a task with the README describing behavior the code no longer has.

## Update the site — every release

Whenever something ships (a version bump, tag or `npm publish`), re-read
`site/index.html` against the README and the release's `CHANGELOG.md` entry,
and update the page in the same release, before tagging. The page deploys from
`main`, so a release that leaves it stale publishes a stale page. If the release
changes nothing the page says, state that in your summary instead of silently
skipping the check.

The page's live demos are real code bundled from `src/` by
`scripts/build-site.mjs` with browser shims (`site/demo/shims/`, including an
in-memory file system), running on `site/demo/project.json` and `registry.json`
through `site/demo/data.js`: the TUI demo is `App` (`site/demo/main.js`), the
Agent / CI demo is `src/agent.js`'s `runReport` / `runApply`, the same functions
`--json` and `--apply` run (`site/demo/agent.js`). Pages rebuilds them on each
release's `package.json` bump, not on `src/` changes. A change to `App`'s props,
the `loadSuggestions` / `runAudit` injection points, `src/agent.js`, or anything
`data.js` calls must keep the demos working. `test/unit/demo-fixture.test.mjs`,
`test/unit/agent-demo.test.mjs` and the CI `site` job (`npm run build:site`,
then `npm run check:site`) catch it. The README screenshot is drawn from the same
project and opening keys (generate-screenshot skill), so when the demo's first
frame changes, regenerate it in the same commit.

## Naming docs in `docs/`

`docs/` holds point-in-time records — spikes, field reports — each true of the
versions it measured and never revised afterwards. Name them
`YYYY-MM-DD-<kind>-<subject>.md`, date first, so the directory sorts into a
chronological log as they accumulate:

```
docs/2026-08-11-field-report.md
docs/2026-08-26-spike-reresolve.md
```

The date is when the work was *measured*, not when the file was last touched.
State the tool versions involved (`npm 11.13.0`) in the doc itself — a reader
needs both to know whether a finding still holds.

These docs are cited from code comments, the README and `CHANGELOG.md`, and
`CHANGELOG.md` ships in the npm tarball (`files`), so a published path cannot be
corrected. Renaming one means updating every reference in the same commit; check
with `grep -rn '<old-name>' --include='*.js' --include='*.mjs' --include='*.md' .`
and do it before tagging a release, never after.

## Never name other projects

Field reports, spikes and fixtures come from runs against real projects. Never
write the name of a project the tool was run against, or of any other repository,
anywhere in this one. That covers docs, plans, code comments, tests and fixtures,
`CHANGELOG.md`, file names, branch names, commit messages and PR text. This repo
is public, and `CHANGELOG.md` ships in the npm tarball.

`npm run check:sensitive` and the pre-push hook enforce this, along with secrets
and personal data (CONTRIBUTING.md, "Keep private data out"). They check the
names listed in `.git/info/sensitive-terms`, which stays outside the repo.

- Describe the project by its shape instead: "a static Astro 5 site", "a
  standalone Electron 41 + Vue 3 app".
- Name a run's documents and branch by date: `docs/2026-10-17-field-report.md`,
  `PLAN_2026-10-17_fixes.md`, `bugfix/field-report-2026-10-17`.
- `capture-run.sh` names its output directory after the project. Refer to it as
  `<project>-nui-run-<stamp>/`.

npm packages in the dependency tree (`electron-builder`, `minimatch`) are not
project names, since findings need them. Neither are made-up examples
(`@acme/web`).
