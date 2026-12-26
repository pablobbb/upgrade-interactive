# Plan: a live terminal on the site, running the real TUI

Status: **built** on `feature/site-live-terminal` (2026-12-25), not yet
committed or released. Verified with:

- unit tests (703) and integration tests (39, plus 1 Windows-only skip);
- `npm run typecheck` and `npm audit` (0);
- `npm run check:sensitive` over the new files;
- `npm run check:site`;
- a scratch CDP script that drives the built page in headless Chrome
  (25 checks: the swap, every key, picker, summary, restart, Tab, 375px touch,
  light and dark, and the Agent view not loading the demo).

Safari, Firefox and a real phone are still to check by hand.

## What changed during the build

- **The screenshot is a real frame**, not reordered tuples. `fixture.mjs` renders
  the real `App` on the demo session and presses `OPENING_KEYS`, so the image and
  the demo's first frame are one screen by construction. No tuples to keep in
  step, and nothing to assert between them.
- **The advisories are real and accurate.** `GHSA-wf5p-g6vw-rhxx` is moderate,
  not the high the old screenshot showed. The demo uses one real advisory each
  for axios 0.21.1 (`GHSA-cph5-m8f7-6c5x`, high), vitest 1.6.0
  (`GHSA-9crc-q9x8-hgqq`, critical) and minimist 1.2.5 (`GHSA-xvch-5gv4-984h`,
  critical), with their real ranges. The real CLI's `--json` on the same project
  agrees on the packages, the vulnerable set and the unused override.
- **The minimist row shows "or run npm update minimist (no pin needed)".** That
  is what the tool says for this tree. The old composed screenshot never showed
  it.
- **`typeKeys` re-sends a key that left the frame unchanged.** Ink re-subscribes
  `useInput` after each commit, so a key arriving in between goes to a stale
  handler and is lost. It is safe because every opening key changes the frame.
- **`check-site.mjs` drives Chrome over CDP in real time.** Under `--dump-dom` with
  `--virtual-time-budget`, the opening keys stalled every time against its own
  server.
- **The CSS lives in `index.html`**, not in a `demo.css`: the page is one file
  with its tokens there. The terminal colours come from `ansi.js` as CSS
  variables.
- **The loader starts 400px before the screenshot is on screen.** On a phone the
  screenshot is below the fold, so the demo loads as you scroll to it.
- **Box-drawing characters aren't boxed one per cell**, because they showed seams.
- **`es-toolkit` 1.49.0 → 1.54.0 in the lockfile**, for a new high advisory
  (`GHSA-mc5p-3gj7-h877`) that `main` has too. It is within Ink's range, and
  published installs already resolve the fixed version.

## Follow-up: the Agent / CI demo (same branch, 2026-12-25)

You asked for the same for agent mode and chose runnable steps on this branch.
The Agent / CI view's three commands each get a Run button. `--json` writes
plan.json into an editor, with buttons for sample edits; `--apply --dry-run`
and `--apply` read it back. A `--json` toggle adds the flag to both apply steps,
and Reset restores the project. The static command block stays in the HTML for
agents and readers without JS.

- **`src/agent.js`:** `fail`, `runReport` and `runApply` moved out of
  `cli.js` unchanged. They take an `AgentIo` (stdout, stderr, cwd, env, stdin)
  and `ReportDeps`, and return the exit code. `cli.js` passes the process. The
  demo passes the in-memory project, so what it prints is what the CLI prints.
  `installText` moved to `summary.js`, where its parts are. No behaviour
  change: the headless integration tests spawn the CLI.
- **Browser shims.** `shims/fs.js` is an in-memory file system, which replaced
  the throw-only fs stubs. `shims/crypto.js` is a synchronous SHA-256 for the
  plan's fingerprint. `shims/buffer.js` is a real `Buffer`, injected as the
  global, which `plan.js` and `report.js` use. The fingerprint in the browser
  equals Node's for the same files, so the stale-plan refusal is the real one.
- **What the demo can't do:** npm can't run in a browser. The plan's `"npm"` is
  null, as wherever npm can't be run, and the last step runs with
  `NUI_INSTALL=0` (shown in the command) and prints a diff of package.json.
- **Size:** `agent-demo.js` is 36 KB gzipped, and loads only when the Agent /
  CI view is shown.
- **Verified with** `test/unit/agent-demo.test.mjs` (the round trip under Node,
  plus SHA-256 and `Buffer` parity with Node), `check-site.mjs` (now also runs
  `--json` and `--apply --dry-run` in the page), and an 18-check scratch CDP run:
  - every step, each sample edit and the `--json` toggle;
  - the not-offered refusal, the stale-plan refusal and the invalid-JSON
    refusal;
  - `--apply` before `--json` (the real ENOENT error);
  - Reset, 375px, light and dark.

## Context

You asked whether the site could have a terminal people can play with, "like the
real version". It can, and it can run the real `App`, not an imitation:

- `test/app.test.mjs` already drives the real `App` without a terminal.
  `ink-testing-library` passes Ink fake `stdout` / `stdin` objects and
  `debug: true`. In debug mode Ink writes each **complete frame** to stdout
  (`node_modules/ink/build/ink.js` line 104). So the browser needs no terminal
  emulator: take the latest frame, convert its ANSI codes to HTML, and put it
  in a `<pre>`.
- `App` (`src/components/App.js`) takes `descriptors` and `onSubmit` / `onAbort`,
  and both network calls (`loadSuggestions`, `runAudit`) can be injected. One
  level down, `fetchSuggestions(d, { fetchPackageMeta })` and
  `computeVulnerabilities(p, { fetchPackageMeta, fetchBulkAdvisories })` take
  their fetchers as arguments. So the real Range/Latest and audit logic runs in
  the browser on fixture data. Only the HTTP calls are replaced.
- `applyProject(..., { write: false })` plus `formatSummary` gives the same
  summary the CLI prints after Enter.

Your choices: a **canned demo project**, and the terminal **replaces the
screenshot** when the page loads. The `<img>` stays in the static HTML for
visitors without JS, for agents and for `og:image`.

## Devil's-advocate review: what changed from the first draft, and why

| First draft | Challenge | Now |
| --- | --- | --- |
| xterm.js terminal emulator | Ink's debug mode already emits whole frames, so an emulator solves a problem we don't have. xterm costs about 70 KB gzipped plus a width addon, and its character-width tables can disagree with Ink's `string-width`. Its hidden textarea opens the phone's soft keyboard. Screen readers get a canvas. And Tab has to be un-trapped by hand. | A `<pre>` with real text: selectable, readable by screen readers, Tab works natively, no soft keyboard. |
| A new ANSI renderer and theme | `make-screenshot.mjs` already parses ANSI (`parseLine`) and holds the palette and geometry (9px cell, 20px line, 100 columns). | Extract them into `site/demo/ansi.js`, which both the screenshot generator and the demo import. Same renderer, palette and geometry, so the swap from the image looks seamless. |
| `scripts/record-demo.mjs` recording the live registry | Recorded data shows *today's* latest versions, not the screenshot's, so every visitor would see the screen change at the swap. It also brings a network-dependent script and a "recorded on" date that goes stale. | A hand-written minimal fixture: a few real versions per package, chosen so that real `fetchSuggestions` produces exactly the screenshot's columns. No script, no network. |
| "Same project as the screenshot" | The screenshot isn't a real frame. Its rows are hand-ordered (chalk, react, axios), but `loadManifest` sorts them alphabetically (axios, chalk, react). | Reorder `fixture.mjs` alphabetically and regenerate the screenshot (the README image then shows the real order). At start-up the demo feeds the keystrokes that reach the screenshot's focus and selections through the real `App`. |
| Nothing guarded the build | `src/**` is deliberately not a Pages trigger. The stubs can break at **load time**, because `npm.js` runs `promisify(execFile)` and `report.js` runs `fileURLToPath(import.meta.url)` when imported. A broken bundle would only show up at the next release deploy, as a failed Pages run or a silent fallback to the screenshot. | A CI job builds the site and checks, in headless Chrome, that the demo actually mounted, on every PR. |
| `data.js` importing JSON | CI runs Node 18–26. Node 18 needs `assert { type: 'json' }`, newer versions need `with`, and no single syntax works on both. | `data.js` takes parsed objects. The browser entry imports the JSON through esbuild, and the test reads it with `readFile`. |
| A 100-column grid with horizontal scroll on phones | The screenshot is already 100 columns scaled down on a phone. A live view at the same scale is no worse than today, and pinch-zoom works on both. | Scale exactly like the image (CSS container units). A touch key bar for coarse pointers. |
| — | React bundled in development mode is larger and slower. | esbuild defines `process.env.NODE_ENV="production"`. |
| — | In the Agent / CI view the figure is hidden, so loading the demo there is wasted. | Load when the Human figure is displayed, which is at page load in the default view, or on the switch. |
| — | `applyProject` changes `manifest.json` in memory. | Every run, restarts included, builds the project from a fresh copy of the fixture. |

What the demo honestly can't show: `npm install` and the install check after
Enter. The output says so in one dim line. The data is fixed, and the page
labels it "demo project". Measured, not assumed: bundle size, Safari's handling
of yoga-layout's top-level-await wasm loader, and icon glyph widths in browser
fonts. Step 1 covers all three.

## Where and when

- Branch: suggested `feature/site-live-terminal`, off `main` after the 2.4.0
  release PR merges. **Ask before creating it.** Save this plan as
  `PLAN_2026-12-25_site-live-terminal.md` in the repo root.
- **Which code the demo runs:**
  - `pages.yml` bundles from the deployed commit.
  - Triggers gain `package.json`, `package-lock.json` and
    `scripts/build-site.mjs`. The version bump in each release redeploys the
    demo.
  - Not `src/**`, so an unreleased TUI change doesn't go live when it merges.
- Trade-off: a `site/**` or devDependency change between releases rebuilds from
  `main`. That is the same exposure the page text already has.

## Design

### Page (`site/index.html`)

- **Static HTML** stays as it is. A non-blocking module script (`demo.js`)
  builds the frame off-screen and swaps it in for the `<img>` once the first
  frame has rendered. On any error the screenshot stays.
- **Frame:** the screenshot's window (title bar, background, padding) in CSS.
  The grid is 100 columns, its rows match the screenshot's height, and the font
  size scales with the container (`cqw`), so the box keeps the image's size and
  shape.
- **Glyph widths:** non-ASCII glyphs render in `inline-block; width: 1ch` spans,
  so a fallback font can't push the columns out of line. This is the
  one-column invariant `src/icons.js` documents.
- **Keyboard:**
  - the `<pre>` wrapper is focusable (`tabindex="0"`, with an accessible name
    and a key legend under the figure);
  - `keydown` maps arrows, Enter, Esc and `o x c r l` to their byte sequences
    and calls `preventDefault` for those keys only;
  - Tab and every other key behave normally;
  - a small corner badge, "Click to try it", shows while the frame isn't
    focused.
- **Touch:** under `(pointer: coarse)`, a key bar below the frame:
  `↑ ↓ ← →`, `o`, `x`, `c r l`, `Enter`, `Esc`. These are the TUI's keys
  (`App.js` around lines 381–395).
- **Links:** OSC 8 sequences become `<a target="_blank" rel="noopener">`.
  `hyperlink()` emits them because the `process` shim reports `stdout.isTTY`.
- **End of a run:**
  - Enter: the `formatSummary` output, then "Demo: the real run writes
    package.json and runs npm install."
  - Esc: `ABORTED_TEXT`.
  - Nothing selected: `NO_CHANGES_TEXT`.
  - Then "Press Enter to run it again", which unmounts and starts fresh.

### Demo data

- **`site/demo/project.json`:** `{ packageJson: "<raw text>", lockfile: {...} }`
  for the screenshot's set (`axios`, `chalk`, `react`, `eslint`, `vitest`, a
  transitive `minimist@1.2.5`, an unused `glob-parent` override).
  - Deliberately **not** named `package.json` or `package-lock.json`: a
    committed lockfile with vulnerable versions would raise GitHub
    dependency-graph and Dependabot alerts. The tests follow the same rule
    (temp dirs, no committed nested manifests).
- **`site/demo/registry.json`:** hand-written `PackageMeta` (`versions`,
  `distTags`) and bulk-advisory responses. The advisories are the screenshot's
  real IDs: axios `GHSA-wf5p-g6vw-rhxx` `<0.28.0` and minimist
  `GHSA-xvch-5gv4-984h` `<1.2.6`.
- **Replay fetchers** throw on a name that isn't in the fixture, so a missing
  entry fails the test rather than silently dropping a row.
- **`site/demo/data.js`** has no DOM and no JSON imports.
  `demoSession(project, registry)` returns:
  - `descriptors`;
  - `loadSuggestions`, `runAudit`: the real functions with the replay fetchers;
  - `finish(selections, overrides, removals)`: `applyProject(..., { write: false })`
    followed by `formatSummary`.

### Harness and build

- **`site/demo/main.js`:**
  - fake `stdout` (`columns` = 100, `rows`, `write` keeps the latest frame and
    schedules a redraw for the next animation frame);
  - fake `stdin` copied from `ink-testing-library`'s `Stdin`;
  - `render(e(App, {...}), { stdout, stdin, stderr, debug: true, exitOnCtrlC: false, patchConsole: false })`.
- **`scripts/build-site.mjs`** (`npm run build:site`):
  - assembles `_site/` (`index.html`, `screenshot.png`, `demo.js`, `demo.css`)
    with esbuild (`format: esm`, `platform: browser`, minified, `NODE_ENV`
    defined);
  - `pages.yml` and CI both call it;
  - `_site/` goes in `.gitignore`.
- **Aliases:** each a few lines, with the exact list from the spike.
  - **`process`:** an injected shim. `env` has no `CI`, because `is-in-ci`
    changes Ink's output path. `cwd()` returns `'/demo'`, `on` / `off` are
    no-ops, `stdout.isTTY` is true, and `nextTick` maps to `queueMicrotask`.
  - **`node:stream`, `node:buffer`, `events`:** minimal stubs.
  - **`fs/promises`, `child_process`, `os`, `crypto`:** stubs that throw if
    called. They are only imported, never called, on the demo's path.
  - **`node:util`:** `promisify` must return a function.
  - **`node:path` and `node:url`:** must work when `report.js` loads.
  - **Ink's devtools import:** an empty module, which keeps out `ws` and
    `react-devtools-core`.
  - **chalk's `#supports-color`:** fixed at level 1, as in the screenshot.
    chalk's browser build returns level 0 in Firefox and Safari; verified in
    `node_modules/chalk/source/vendor/supports-color/browser.js`.
- **devDependencies:** `esbuild`, and nothing more unless the spike proves it's
  needed. `dependencies` and the tarball are unchanged, and `npm audit` must
  stay at zero.

### Small `src/` refactors (no user-visible change)

- `package-file.js`: `parseManifest(raw, filePath)` extracted from
  `loadManifest` (lines 42–73).
- `lockfile.js`: `parseLockfile(raw)` extracted from `loadInstalledVersions`.
- `summary.js`: export `ABORTED_TEXT` and `NO_CHANGES_TEXT`. `cli.js` uses them
  at lines 273 and 285.

## Steps

1. **Spike** (scratchpad, throwaway): bundle `App` with the stubs and render the
   frame into a `<pre>`, in headless Chrome. Record the gzipped size, then check
   Safari and Firefox (colours, top-level await, glyphs). **Stop and report** if
   Ink won't run or the bundle is over about 250 KB gzipped.
2. `src/` refactors. Existing tests pass and `npm run typecheck` stays at zero.
3. `site/demo/ansi.js` extracted from `make-screenshot.mjs`. Reorder
   `fixture.mjs` alphabetically and export its tuples, then regenerate
   `assets/screenshot.png` with the generate-screenshot skill and look at it.
4. `project.json`, `registry.json`, `data.js`, and
   `test/unit/demo-fixture.test.mjs`.
5. `main.js`, `build-site.mjs`, `esbuild`, `.gitignore`.
6. `index.html` integration. CSS uses the existing tokens and works in light
   and dark.
7. CI and Pages:
   - `pages.yml`: `setup-node`, `npm ci`, `npm run build:site`, upload `_site/`;
   - `ci.yml`: a `site` job (ubuntu, Node 26) that runs `npm run build:site`,
     then headless Chrome (preinstalled on ubuntu-latest) with
     `--dump-dom --virtual-time-budget` on the built page, and asserts the
     `data-demo="ready"` marker the harness sets after the swap.
8. Docs, then `npm run check:sensitive`.

## Docs

- `README.md`: one line under the screenshot, "Try it in your browser", linking
  the site. No behaviour, flag or key changes. Re-read it and say so.
- `CHANGELOG.md`, Unreleased › Added: the site's screenshot is now a live
  terminal running the real TUI on a demo project. Under Changed: the README
  screenshot shows rows in the tool's real alphabetical order.
- `CLAUDE.md`, "Update the site": the demo is bundled from `src/` at deploy time,
  and a release's `package.json` bump redeploys it. Changing `App` props or the
  injection points means keeping `site/demo/data.js` working (the demo-fixture
  test and the CI `site` job catch it). The demo project mirrors the screenshot
  fixture.
- Generate-screenshot skill: the renderer and palette now live in
  `site/demo/ansi.js`, shared with the live demo, and the package set is
  mirrored in `site/demo/project.json`.

## Verification

- **`npm test` and `npm run typecheck`.** `demo-fixture.test.mjs` runs
  `data.js` in Node and checks that:
  - every descriptor's suggestions equal `fixture.mjs`'s exported tuples (the
    screenshot and the demo can't drift apart);
  - axios is flagged inline;
  - minimist is under "Override to a safe version";
  - glob-parent is removable;
  - `finish()` with all-Latest selections returns the expected summary.
- **Real CLI on the same project:** write `project.json` to a temp dir and run
  `node src/cli.js --json` there. Its sections should agree with the demo's
  (live versions differ, as expected).
- **Browser:** `npm run build:site`, serve `_site/`, and drive headless Chrome
  over CDP from a scratch script (Node's built-in WebSocket). Check:
  - the swap causes no layout shift, and the first frame matches the screenshot;
  - arrows, `l`, `o`, `x`, Enter and Esc give the expected frames, read from the
    `<pre>` text;
  - restart works;
  - Tab moves focus on;
  - the page doesn't scroll while the frame is unfocused;
  - at 375px: no page-level horizontal scroll, and the key bar works;
  - light and dark;
  - JS off: the screenshot shows;
  - Agent view: `demo.js` doesn't load until the switch.
- **Manual (you):** Safari, Firefox and a real phone.
- `npm run check:sensitive` and `npm audit` (zero) before pushing.
