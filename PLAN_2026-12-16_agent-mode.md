# Plan: make upgrade-interactive usable by AI agents

Status: **built** on `feature/agent-mode` (2026-12-21). The capture replay and
the repeated agent trial ran the same day (see "Capture replay and agent trials,
2026-12-21"). Verification step 5, a TUI run in a real terminal, is covered by
`test/e2e/tui.test.mjs` (`PLAN_2026-12-22_terminal-e2e.md`).
Reviewed, and trialled with two agents, on 2026-12-16 (see "Review" and "Agent
trials"). Where the build differs from the text below:
- A pin under a `parent@version` key that matches nothing is a separate list,
  `install.unmatched`, not part of `notLanded`, which carries copies and routes
  that don't apply to it. It also exits 3.
- The result document also carries `npm` and `install.staleApplied` (the older
  overrides the install applied, from the os-and-npm plan's Phase 1.4, merged
  first).
- `moves` and `untouched` entries start with `path`. `moves` lists every copy a
  global pin governs, including one already on that version, which the picker's
  existing count includes too.
- A route's removal deletes a held pin only while its value still matches.
- `npmVersion` and `runNpm`'s `output` came from the os-and-npm plan's Phase 1,
  merged before this; `runNpm` has no timeout, since an install can be long.
- The result document also has `notes`: on a dry run, that only the install
  shows whether npm applies the pins, the same line text mode prints.
- The headless integration test's dry run and its comparison with the TUI's
  writes apply only the fix each fixture was built around (`brace-expansion`),
  not every `apply`. Against today's registry `stale-transitive-minimatch` also
  flags `minimatch`, and its top-level pin beside `brace-expansion`'s pins under
  `minimatch@3.1.5` is a layout the writer refuses, as the TUI would. Applying
  every fix on every fixture is covered offline, by the parity test in
  `test/unit/plan.test.mjs`.
- `npm install` failing exits 4, not with npm's code: npm
  usually fails with 1, which already means "refused, nothing written". npm's
  code is in `install.code`. (Code review, 2026-12-22.)
- Rule 6 on a root dependency refuses any upgrade while a top-level override
  other than `"$name"` holds it: npm 11.13.0 fails the install with EOVERRIDE
  unless the override is the identical string, so "the pin falls inside the new
  range" isn't enough there. A route removing only a child pin under the same
  key doesn't clear it. (Code review, 2026-12-22.)
Line references are to `main` @ `ec49666` (2.3.1).

## Context

An agent's shell has no TTY, and `src/cli.js:105` exits with "requires an
interactive terminal" before doing anything. Past that point, every decision is
a keypress. The logic doesn't depend on Ink, though: `fetchSuggestions`,
`computeVulnerabilities`, `defaultOverrideSelection` / `scopedOverrideSelection`,
`crossedDependents` / `narrowerKey`, `bulkColumn`, `applyProject` and
`checkInstall`. `test/fixture-helpers.mjs` already drives it without the TUI. So
the work is mostly wiring existing functions behind a non-interactive surface and
keeping stdout machine-clean.

Goal: an agent can (1) get a structured report of upgrades, vulnerabilities and
fixes, and (2) apply a chosen subset through the **same writer and the same
choices the pickers offer**, and (3) learn what the install actually did. An
agent must never hand-write `overrides` and bypass the EOVERRIDE / scoped-pin
guards, and must never mistake writing a pin for fixing a vulnerability.

Decisions (from the user):
- Report **and** apply.
- Targeting is a **plan-file round trip**: `--json` emits a plan, the agent
  edits its choice fields, and `--apply` validates and writes it.
- No MCP server (dropped 2026-12-16).

Branch: we're on `main`, so create `feature/agent-mode` before the first
commit. Commit only when asked.

---

## Non-interactive CLI

### CLI surface (`src/cli.js`, `src/flags.js`)

| Invocation | Behaviour |
| --- | --- |
| `nui --json` | Load, fetch suggestions, audit, then print the plan (below) to stdout. Writes nothing. Needs no TTY. Honours `-w`, `--no-workspaces`, `--no-audit`. |
| `nui --apply <file>` (or `-` for stdin) | Recompute the report using the **plan's** scope, validate the plan against it, write via `applyProject`, then run `npm install` per the usual `--install` toggle, then read the lockfile back (`checkInstall`). Prints the `formatSummary` and `formatInstallCheck` text the TUI path prints, or the result JSON (below) with `--json`. |
| `nui --apply <file> --dry-run` | Full validation, including the writer's `assertParentKeysApply` / `assertOverridesLanded`, with nothing written and no install. It can't say whether npm will apply the pins; only the install shows that, and the output says so. From 2.6.0 it also returns the predicted install as `preview` (`PLAN_2026-12-16_os-and-npm.md`, Phase 2). |
| `nui` (no TTY) | Same error as today, plus a line naming `--json` and `--apply`. |

- **Strict argument parsing**, in all modes. An unknown option, a stray
  positional, or `-w` with no value is an error ("Unknown option: --dryrun. Run
  nui --help"), exit 1. Without it, `--apply plan.json --dryrun` would really
  write. Add `parseCliArgs(args)` to `flags.js`, returning
  `{ command: 'tui'|'report'|'apply'|'help'|'version', applyFile, dryRun, json }`
  and throwing on bad input. Leave `resolveToggles` / `parseWorkspaceOptions`
  as they are.
- **Invalid combinations are errors**: `--dry-run` without `--apply`, and
  `--apply` together with `-w`, `--no-workspaces` or `--[no-]audit`, since the
  scope comes from the plan.
- **Stdout discipline under `--json`**: only the JSON document goes to stdout,
  **errors included**. A usage or load error prints
  `{ "schema": "upgrade-interactive/result@1", "ok": false, "error": "…" }`, and a
  refused plan prints `{ …, "ok": false, "problems": ["…"] }`, so an agent never
  has to parse prose. Notes go to stderr, and `npm install`'s output goes to
  stderr (`stdio: ['ignore', 2, 2]`).
- **Exit codes**:

  | Code | Meaning |
  | --- | --- |
  | 0 | The report printed, or the plan applied and every pin this run wrote or found present landed (or no install ran). |
  | 1 | A usage error, a load error, or an invalid or stale plan. Nothing written. |
  | 3 | The plan applied and `npm install` succeeded, but a pin didn't land: `checkInstall`'s `notLanded` is non-empty. |
  | npm's | `npm install` failed after writing (as today). The result JSON still prints. |

  `--json` exits 0 whatever the report contains, including fixable
  vulnerabilities and `"audit": "offline"`. A pipeline gates by reading the plan
  (see Docs, the gate recipes).

### The plan document (`--json` output, `--apply` input)

The report is the plan: every actionable item carries an editable field that
defaults to "no change", so applying an unedited report writes nothing.

**Layout: one record per line, identifier first.** Each package is one line that
starts with `id` and `choice`. Each unused override is one line that starts with
`name` and `remove`. Each vulnerability opens with `name`, `apply` and `version`
on its first line, with one scoped dependent per line, starting with `path` and
`version`. It's still valid JSON for `jq` and `JSON.parse`, and every editable
line is unique, so a text-matching edit tool can target any of them. On the
2026-11-04 field report's project (today's registry), the pretty-printed plan is
98 KB and 3,735 lines, too long for one default Read, and `"choice": "current"`
repeats 78 times word for word. Laid out this way it's 61 KB and 571 lines.

**Order.** Every list is sorted (packages by `id`, vulnerabilities by `name`,
dependents by `path`, overrides by key), so the same project gives the same JSON.
Today the audit fills its map in completion order (`src/vulnerabilities.js:1090`
→ `:1173`), which would make the order change from run to run.

```jsonc
{
  "schema": "upgrade-interactive/plan@1",
  "tool": "2.x.y",
  "npm": "11.13.0",                  // the npm release the install will run (os-and-npm plan, Phase 1)
  "scope": { "workspaces": true, "filter": [], "audit": true },  // replayed by --apply
  "fingerprint": "sha256:…",          // every manifest's relPath+raw, plus package-lock.json raw
  "audit": "ok" | "offline" | "skipped",   // offline ≠ clean
  "packages": [
    { "id": ". dependencies react", "choice": "current", "name": "react", "field": "dependencies", "workspace": null, "path": ".", "options": { "current": "^18.2.0", "range": "^18.3.1", "latest": "^19.1.0" }, "override": null }
  ],                                        // choice: EDITABLE. options: null = not offered. override: an existing top-level pin for this name
  "vulnerabilities": [
    { "name": "minimatch", "apply": false, "version": "11.0.1",       // apply, version (global rows): EDITABLE
      "severity": "moderate",
      "advisories": [{ "id": "GHSA-g3hv-75wg-m249", "severity": "moderate", "url": "…",
                       "ranges": [">=7.0.0 <11.0.1"] }],          // every vulnerable range, by advisory
      "installed": "10.2.6", "firstPatched": "11.0.1", "inRangeFix": false, "heldBy": [],
      "route": null,                        // { "removeOverrides": [{ "key", "pin" }], "run": "npm update <name>", "remove": false }: a fix with no pin. remove: EDITABLE
      "fix": "global" | "scoped" | "blocked" | "none",
      "reason": "…",                        // blocked/none: pinBlockedReason text
      "versions": [                         // global rows: the picker's list, with every copy each version changes
        { "version": "11.0.1", "moves": [{ "parent": "eslint-plugin-react", "declared": "^3.1.2", "installed": "3.1.5",
                                          "alreadySafe": true, "crossesMajor": true, "lowers": false }] }
      ],
      "narrowerKey": "minimatch@>=7",       // a version moves already-safe copies; write this key by hand instead
      "dependents": [                       // scoped rows: exactly the vulnerable copies the fix pins
        { "path": "node_modules/glob", "version": "3.1.2", "parent": "glob", "parentVersion": "7.2.0",
          "installed": "3.0.4", "candidates": ["3.0.5", "3.1.2"], "advisoryRange": "<3.0.5" }   // version: EDITABLE
      ],
      "untouched": [{ "parent": "…", "installed": "…", "why": "already safe" }]                  // a scoped fix never changes these
    }
  ],
  "unusedOverrides": [
    { "name": "…", "remove": false, "pin": "…", "reason": "dead" | "redundant" }               // remove: EDITABLE
  ],
  "overridesNotInEffect": [{ "key": "…", "name": "…", "mandated": "…", "installed": "…", "parent": null }],
  "notes": ["…"]                            // ignored-config note, etc. (no icon)
}
```

The example mixes a global row's fields and a scoped row's for brevity; a real
row has one set or the other. The defaults equal the TUI's defaults: `version` =
`defaultOverrideSelection`, and `dependents[].version` = `defaultScopedChoiceIndex`.
`overridesNotInEffect` gets the same gating as App, so workspace projects only
(`manifestPaths.length > 1`).

What the picker shows, the plan carries, and the agent trials showed what else
it needs:
- **`advisories`** lists every vulnerable range, grouped by advisory. One
  advisory can cover several release lines: GHSA-rfgr-cjwv-66j6 covers `semver`
  `>=7.0.0 <7.8.6` and `>=6.0.0 <6.3.2`. A single `affectedRange` made
  `semver` 6.3.1 look safe, and one trial agent skipped real fixes because of it.
  Each scoped dependent carries `advisoryRange`, the range its copy falls in.
- **`dependents`** are exactly the vulnerable copies a scoped fix pins, and
  **`untouched`** the others, each with why. A scoped fix never changes an
  untouched copy.
- **`versions[].moves`** lists every installed copy a global pin to that version
  changes: whether it's already safe, whether it leaves the major its dependent
  declares, and whether the pin lowers it. `crossedDependents` covers only the
  copies that leave their major, but a global pin also moves copies within it,
  and can lower them. In the field report, a global `minimatch` pin moved
  `eslint-plugin-react`'s safe 3.x copy and broke five of its rules.
- **`narrowerKey`** is `narrowerKey(name, vuln, version)`, null when it doesn't
  apply.
- **`route`** is set when a fix needs no pin, as the TUI's hints say: the row hint
  when every dependent's range already reaches a safe version (`vulnRowHint`), and
  the blocked-row note when the user's own override holds the package
  (`pinBlockedNote`). It's
  `{ "removeOverrides": [{ "key": "minimatch@9.0.9", "pin": "2.1.4" }], "run": "npm update brace-expansion", "remove": false }`.
  `removeOverrides` lists the user's own pins that hold the package (`heldBy`),
  often a child under a scoped key. They're in effect, so they never appear in
  `unusedOverrides`. **`apply` never follows a route**: it only writes a pin. To
  follow one, leave `apply` false, set the route's `remove` to true when it lists
  pins (`--apply` deletes exactly those), and run the command after `--apply`. The
  trial agents split on this until it was spelled out. In the field report's run,
  7 of the 12 pins written needed no override.
- **`packages[].override`** is the pin a top-level override already holds for
  that name, so an agent sees an upgrade the override would cancel (rule 6).
- **`options.range` on an exact version** is the newest version in its major,
  written exact (`src/semver-suggest.js:126`), as yarn does.

### The result document (`--apply --json` output)

```jsonc
{
  "schema": "upgrade-interactive/result@1",
  "ok": true,
  "dryRun": false,
  "applied": [{ "name": "nuxt", "field": "dependencies", "from": "^4.6.2", "to": "^4.6.4", "workspace": "@acme/demo-nuxt", "path": "apps/demo-nuxt" }],
  "overrides": [{ "name": "glob", "to": "14.0.2" }],           // WrittenOverride
  "removed": [{ "name": "fast-uri" }],
  "alreadyPresent": [],
  "warnings": ["@nuxt/vite-builder: its dependent nuxt is upgraded by this plan, which may fix it; see the two-pass recipe"],
  "install": null | {                       // null: --dry-run, --no-install, or nothing written
    "code": 0,
    "notLanded": [{ "name": "glob", "parent": null, "pin": "14.0.2", "inRange": false,
                    "copies": [{ "path": "node_modules/glob", "version": "13.0.6",
                                 "dependents": [{ "name": "@vercel/nft", "range": "^13.0.0" }] }],
                    "route": "…" }],          // the formatInstallCheck route, as text
    "stale": [{ "name": "devalue", "parent": null, "pin": "5.9.4", "installed": ["6.0.3"] }],
    "stillVulnerable": [{ "name": "deepmerge", "versions": ["4.3.1"], "reason": "unpatched", "firstPatched": null }]
  }
}
```

`install` is `checkInstall`'s result, computed with the vulnerabilities from the
apply's own audit. In the field report's run, 5 of 12 pins never reached the
lockfile and the run ended as if it had worked; this is what stops an agent or a
pipeline from repeating that. `checkInstall` also reports a pin this run wrote
under a `parent@version` key that matches no installed parent; today such a pin
is invisible (`unappliedOverrides` skips it).

**`--apply` validation.** It collects every problem and reports them all at once,
like the `-w` "No workspace matches" error. If anything fails, nothing is written.
1. The file parses as JSON, `schema` matches, and `fingerprint` equals the current
   project's. Otherwise: "project changed since the plan was made; re-run --json".
2. Each `choice ≠ current`: the id exists, the option is offered, and the
   recomputed value equals the plan's `options[choice]`. This catches a registry
   that moved between the two runs, and the problem names both values:
   "apps/demo-nuxt dependencies nuxt: range was ^4.6.4 in the plan, now ^4.6.5".
3. Each `apply: true`: the vuln still exists and is `global`/`scoped`. The
   version is in the recomputed `safeVersions`, or each dependent's version is in
   its instance's `safeCandidates` (matched by `path` = `parentPath`). The spec is
   built by `scopedOverrideSelection(instances, choices)`, which is the picker's
   own code path. Opting out of a single dependent isn't possible, matching the
   picker.
4. Each `remove: true` on an unused override is in the recomputed
   `removableOverrides`, and each route's `remove: true` matches the recomputed
   route's `removeOverrides`.
5. **No upgrade and pin on one package.** A package with `choice ≠ current` in
   any manifest, and a vulnerability of the same name with `apply: true`, is
   refused: "pick either the upgrade or the pin". In the root manifest the writer
   applies the chosen range first (`src/package-file.js:459`), then `pinDirect`
   overwrites it with the pin's exact version (`:494`), so the pin silently wins.
   In a workspace the pin becomes a root-level override, which npm rejects with
   EOVERRIDE once it falls outside the workspace's new range (`applyProject`'s own
   comment, `:561`), so the install fails.
6. **No upgrade that an existing override cancels.** A package with
   `choice ≠ current` whose new range excludes the pin a top-level override holds
   for that name is refused: "overrides pins vue 3.5.43, outside ^3.5.47; bump or
   remove the override first". In the trial plan, three `vue` rows hit this.
7. **No scoped pin keyed to a parent version the plan replaces.** A scoped pin
   whose key is `parent@version`, for a parent the plan upgrades, is refused: the
   upgrade replaces that version, and the pin would silently match nothing. A bare
   parent key is fine.

**Warnings**, reported in the result's `warnings` (`--dry-run` included) without
refusing:
- A pin on a package whose dependents include a package the plan upgrades. The
  upgrade may fix it on its own: `nuxt`'s did for `@nuxt/*` in the field report
  (F4), and one trial agent pinned them anyway. The warning points to the
  two-pass recipe.
- `apply` and `remove` on the same override key. Apply wins and the override is
  rewritten, the writer's existing order (`src/package-file.js:506`). Both trial
  agents had to guess this.

### Modules

- **`src/report.js` (new, no React).**
  - `runAudit`, moved from `App.js` `defaultRunAudit` (`src/components/App.js:73`).
    App imports it as its default, and stays injectable.
  - `buildReport({ cwd, workspaces, filter, audit }, deps)` returns
    `{ project, rootDir, manifestPaths, entries, auditResult, fingerprint }`.
    It reuses `loadProject`, `manifestPathsOf`, `fetchSuggestions` via
    `mapWithConcurrency` (concurrency 8, as App does) and `runAudit`. An audit
    that throws becomes `offline`, mirroring App's catch.
  - `reportToPlan(report)` converts the Maps to the JSON above, sorted: `advisories`
    grouped by id from `vuln.advisories` (`src/vulnerabilities.js:1174`), `moves`,
    `narrowerKey` and `route` from the shared helpers, and `override` from the
    root's `overrides`.
  - `stringifyPlan(plan)` writes the one-record-per-line layout.
- **`src/plan.js` (new).**
  - `resolvePlan(plan, report)` returns `{ selections, overrides, removals, warnings }`,
    or throws a `PlanError` carrying `problems: string[]`.
  - `applyPlan(plan, { cwd, dryRun, install, installOutput }, deps)` does:
    buildReport, then resolvePlan, then `applyProject(…, { write: !dryRun })`,
    then the optional install, then `checkInstall` on the new lockfile. It returns
    the ApplyResult, `warnings` and `install` (the result document above).
- **`src/override-select.js`.**
  - Move `pinBlockedNote`'s body, with `heldText` / `listText`, out of
    `components/Row.js` (`:107`, `:84`, `:75`) into `pinBlockedReason(vuln, name)`,
    without the icon. `Row.js`'s `pinBlockedNote` becomes
    `` `${INFO} ${pinBlockedReason(…)}` ``. Output is unchanged, so
    `test/unit/override-safety.test.mjs` keeps passing.
  - `noPinRoute(vuln, name)`, returning `{ removeOverrides, run }` or null: the
    no-pin case of `vulnRowHint` (`Row.js:136`) and the remove-then-update case of
    `pinBlockedNote`. The row hints, the blocked note and the plan's `route` then
    can't disagree.
  - `movedCopies(vuln, version)`: every instance a global pin to `version` changes,
    with `alreadySafe`, `crossesMajor` and `lowers`. `crossedDependents` (`:141`)
    becomes a filter over it.
- **`src/package-file.js`.** `applyUpgrades(…, { write = true } = {})` and
  `applyProject(…, options)`. Only the `writeFile` is skipped, and the asserts
  still run. A removal also takes a held pin, `{ key, name }`: it deletes the
  child under a scoped key, then the key once it's empty. Today a removal drops
  only a top-level entry (`:500`).
- **`src/npm.js` (shared with `PLAN_2026-12-16_os-and-npm.md`, which creates
  it in Phase 0.4 so npm starts on Windows).** `runNpmInstall` moves
  from `cli.js` (`:240`) into `runNpm(args, { cwd, output })`. The interactive
  path uses `output: 'inherit'`, and `--json` uses `'stderr'`. If that plan's
  Phase 0 ships first, agent mode uses the module as is. The headless
  integration test runs on Windows and macOS too, in that phase's CI matrix.
- **`src/vulnerabilities.js`.** `checkInstall` reports a pin this run wrote under
  a `parent@version` key that matches no installed parent.
- **`src/cli.js`.** Dispatch on `parseCliArgs`. The TTY check guards only the
  TUI. Print the `formatIgnoredConfigNote` note to stderr in every mode.
  `reportInstall` (`:229`) serves both the TUI path and text-mode `--apply`.
- **`src/types.d.ts`.** `PlanDocument`, `PlanPackage`, `PlanVulnerability`,
  `PlanAdvisory`, `PlanVersion`, `PlanMove`, `PlanRoute`, `PlanDependent`,
  `PlanUnusedOverride`, `PlanScope`, `ResultDocument`.

---

## Docs (CLAUDE.md: README, `--help` and CHANGELOG in the same change)

- **README.**
  - **Install / run**: the picker needs a TTY, and scripts and agents use the
    new section.
  - New **Scripts and AI agents** section, before Notes and about 30 lines.
    Contents:
    - the round trip: `nui --json > plan.json`, edit, `--apply plan.json --dry-run`, `--apply plan.json`;
    - **the two-pass order**: apply the upgrades, install, run `--json` again, then
      choose the fixes, so no pin is written for something an upgrade already fixed;
    - the six editable fields, and what informs them (`advisories`, `moves`,
      `narrowerKey`, `route`, `override`);
    - that `apply` never runs a `route`: leave it false, set the route's `remove`
      when it lists pins, and run the command;
    - what apply refuses (a changed project, a moved registry value, a fix that
      wasn't offered, an upgrade and a pin on one package, an upgrade an override
      cancels, a scoped pin under a parent being upgraded), and what it warns about;
    - what apply reports, and exit 3 when a pin didn't land;
    - `--json` keeps npm output on stderr, and errors stay JSON;
    - recipes, each tested: every Range (what `r` stages: `bulkColumn` falls back
      to Current), every Latest (what `l` stages: Latest, else Range, else
      Current), every offered fix (what `o` then Enter stages on each row), and
      two gates (the audit ran; no fixable vulnerability left).
  - **What it does**: for an exact version, Range is the newest in its major, as
    yarn does. The current text ("the newest version your range allows") is wrong
    for an exact version today, so this fix stands on its own.
  - **Flags**: `--json`, `--apply <file>`, `--dry-run`, and "an unknown option
    is an error".
  - No `docs/` links.
- **`--help` (`cli.js` HELP).** Add the same options, the exit codes, the editable
  fields, the two-pass order, and a "Scripts and AI agents" block. An agent reads
  `--help` first, so it must describe the round trip on its own. The trials used a
  draft of this text, and their questions are now answered in it.
- **CHANGELOG `## Unreleased`.**
  - **Added**: `--json` / `--apply` / `--dry-run`.
  - **Changed**: unknown options, and `-w` without a value, are now errors.

---

## Tests

- **`test/unit/flags.test.mjs`**: `parseCliArgs` modes, `--apply=` and
  `--apply -`, unknown options, `-w` with no value, and the invalid combinations.
- **`test/unit/report.test.mjs`** (new): `reportToPlan` from injected
  `loadSuggestions` / `runAudit` (partials via `test/typed-fixtures.mjs`, never
  casts). Cover:
  - the offline and skipped audit, blocked vulns with their reason, the scoped
    dependents and their defaults, and a stable fingerprint;
  - `advisories` for one advisory with two ranges, and `advisoryRange` on a copy
    in the second;
  - `moves` on the `global-pin-moves-safe-copies` fixture (`glob@7.2.3` already
    safe and crossing its major), plus a same-major copy and a lowered one;
    `narrowerKey` `"minimatch@>=7"`;
  - `route` exactly where `vulnRowHint` or the remove-then-update note shows it;
  - `override` on a package a top-level override pins;
  - the same JSON when the injected audit resolves in a different order.
- **`test/unit/plan-format.test.mjs`** (new): `stringifyPlan` round-trips through
  `JSON.parse`, and on every fixture's plan each editable line is unique.
- **`test/unit/plan.test.mjs`** (new):
  - an unedited plan resolves to no changes;
  - each validation rule rejects, and all problems are reported together;
  - a moved registry value names both values;
  - rules 5, 6 and 7, each on a root and a workspace package where it applies;
  - both warnings;
  - a route's `remove` on `held-by-scoped-pins` deletes exactly the held pins,
    and runs nothing;
  - a scoped version choice resolves to the spec `scopedOverrideSelection`
    gives.
  - **Parity with the TUI**: for every `test/fixtures/*`, `apply: true` on all
    fixable vulns resolves to exactly `overridesFromVulns(vulns)`, the helper
    the fixture harness already uses.
- **`test/unit/package-file.test.mjs`**: `{ write: false }` leaves the file
  untouched, returns the same result, and still throws on an unappliable key. A
  held-pin removal keeps the key's other children. Staged with a scoped pin under
  the same key, it's tested in both orders (CONTRIBUTING, "Tests").
- **`test/integration/headless.test.mjs`** (new, live registry). Spawn
  `node src/cli.js` in a staged fixture (`stageFixture`) with no TTY:
  - `--json` parses and matches the schema, and stdout is pure JSON, errors
    included;
  - an unedited `--apply` writes nothing;
  - flipping every `apply` and running `--dry-run` leaves `package.json`
    byte-identical;
  - `--apply --no-install` writes the overrides that an in-process
    `overridesFromVulns` gives for the same live audit;
  - **a pin that doesn't land exits 3**: the workspace shape from
    `test/integration/install-check.test.mjs` (`co-body` → `qs`, locked before
    its fix). On every npm measured (10.8.2 to 12.2.3) `npm install` leaves that
    copy alone, so this assertion needs no release guard;
  - the README's recipes, run with `jq` when it's installed, give the same
    choices as `bulkColumn` and `defaultOverrideSelection`.
- The existing suites stay green. `test/app.test.mjs` is unaffected apart from
  App's `runAudit` import moving.

## Verification

1. Run `npm run typecheck`, `npm run test:unit` and `npm run test:integration`.
   All green, and the typecheck reports zero errors.
2. Manual, in a scratch copy of a fixture:
   - `node src/cli.js --json | jq .`;
   - edit the plan, then `--apply plan.json --dry-run`, then `--apply plan.json --no-install`,
     and diff `package.json`;
   - `echo | node src/cli.js` shows the new hint;
   - `node src/cli.js --dryrun` is rejected, as JSON under `--json`.
3. Replay the 2026-11-04 capture (`scripts/rebuild-capture.mjs`, `pre` with
   `--manifests post`):
   - `--json` shows `minimatch` moving 18 dependents, 5 already safe, with
     `narrowerKey` `"minimatch@>=7"`, and a `route` on `fast-uri`, `node-forge`,
     `qs` and `undici`;
   - applying that run's choices exits 3, with the report's 5 pins and 6 copies in
     `notLanded`.
4. **Repeat the agent trial** against the real `--json` and `--help`: the same
   task, two models, scored by script against a ground truth. The bar is no wrong
   choice and no question the help text leaves open.
5. Run `nui` once in a real terminal to confirm the TUI is unchanged.
6. Re-read the README against the final flags and `--help`.

---

## Review (2026-12-16)

A devil's advocate pass on the plan above, before it had the changes now folded
in. Each objection was checked against the code on `main` @ `ec49666`, and
against what the 2026-11-04 field report's run did.

| Objection | Evidence | Verdict |
| --- | --- | --- |
| `--apply` would report success when pins don't land | That run: 5 of 12 pins never reached the lockfile. The first draft's `nextSteps` copied hint text from code removed in 2.3.0; `reportInstall` (`cli.js:229`) has `checkInstall`'s result | **Changed**: the result document carries it; exit 3 |
| The plan hides the picker's warning | An agent setting `apply: true` on `minimatch` repeats the `eslint-plugin-react` break | **Changed**: `versions[].moves`, `narrowerKey` |
| An upgrade and a pin on one package collide | Root: range written at `package-file.js:459`, overwritten by `pinDirect` at `:494`. Workspace: a root-level override outside the new range, which npm rejects (`:561`) | **Changed**: validation rule 5. The TUI has the same gap (follow-up) |
| The JSON isn't stable from run to run | The audit fills its map in completion order (`vulnerabilities.js:1090` → `:1173`) | **Changed**: every list sorted |
| Errors print prose under `--json` | Nothing specified for a refused plan or failed install | **Changed**: errors stay JSON |
| No route for fixes that need no pin | 7 of that run's 12 pins needed no override | **Changed**: `route` |
| "Every Range" needs `bulkColumn`'s fallback | The plan rejects a column that isn't offered; `r` falls back to Current | **Changed**: tested recipes in the README |
| `--json` exits 0 with fixable vulnerabilities, or offline | By design: it's a report | Holds; gates documented |
| `--dry-run` can't tell whether pins land | Only the install shows it | **Changed**: the output says so |
| A registry that moves between the runs makes apply fail | Correct, but the error didn't say what moved | **Changed**: the problem names both values |
| A flag-based interface instead of a plan file | Validating every choice against what the picker offered is the safety property | Holds |
| Recomputing everything on apply doubles the network calls | Correctness over speed | Holds |
| Replaying the scope from the plan, refusing `-w` with `--apply` | Keeps the fingerprint meaningful | Holds |
| Loading the TUI's modules without a terminal | `src/components/App.js` imports cleanly with no TTY | Holds |
| Strict argument parsing as a "Changed" entry | Nothing could script `nui` before (TTY required) | Holds |

The two questions the review left open were then measured: how agents edit a
plan (next section), and which npm CI runners have ("Related findings").

## Agent trials (2026-12-16)

Two agents, starting cold with only a prototype plan for the 2026-11-04 field
report's project (built with the repo's own functions on today's registry: 78
packages, 23 vulnerabilities, 7 unused overrides) and a draft of the help text,
carried out this request: "Upgrade every package to the newest version its current
range allows. Fix the vulnerabilities nui can fix, but don't take a fix that would
move copies that are already safe. Remove the overrides nui says are unused."
Their output was scored by script against a ground truth.

| | Default model | Smaller model |
| --- | --- | --- |
| Read the plan with | `jq` queries only | Read (stopped at line 2,162), then `node` |
| Edited it with | one `jq` program: 66 one-line changes | a `node` script on the parsed JSON |
| Checked it with | a diff and 11 `jq` checks | a structural diff and self-checks |
| Changed only editable fields | yes | yes |
| Wrong choices | 0 (5 defensible judgment calls) | 2 (`semver`, `ws` left vulnerable), plus 7 defensible calls |

Neither used a text-matching edit tool on the JSON: both treated the plan as data
and diffed the result. Both read the major-crossing data, skipped `minimatch`, and
resolved the `next` / `nuxt` upgrade-or-pin conflict. What they tripped on, each
confirmed against the plan and the code:

| Finding | Verdict |
| --- | --- |
| `affectedRange` shows one range; GHSA-rfgr-cjwv-66j6 also covers `semver` 6.x | **Changed**: `advisories`, `advisoryRange` |
| `route` versus `apply` undefined: the two models split on six rows | **Changed**: `route` object; `apply` never follows it |
| An upgrade an existing override cancels: three `vue` rows | **Changed**: rule 6, `packages[].override` |
| Pins an upgrade in the same plan makes redundant (`@nuxt/*`, F4) | **Changed**: warning, two-pass recipe |
| `apply` and `remove` on one override (`serialize-javascript`) | **Changed**: documented order, warning |
| "Already safe" covered only copies leaving their major | **Changed**: `versions[].moves` |
| Range on an exact version undefined | **Changed**: documented; README fix |
| A `parent@version` scoped key under a parent being upgraded | **Changed**: rule 7; `checkInstall` reports it |
| Too long to read, and editable lines repeat | **Changed**: one-record-per-line layout |

**Limits:** two trials, both Claude models. Other agents' editing tools are
documented, not observed: Claude Code's Edit and Gemini CLI's `replace` need
exactly one match, Anthropic's text editor tool needs an exact match, Codex's
`apply_patch` anchors on surrounding lines, and Aider falls back to whole-file
rewrites for weaker models. The layout above serves all of them.

## Capture replay and agent trials (2026-12-21)

Run on the built `feature/agent-mode`, npm 11.13.0, against today's registry.

**Capture replay.** The 2026-11-04 capture, rebuilt with `scripts/rebuild-capture.mjs`.
- `--json` on `pre`: 568 lines (184 KB; the trials' prototype was 61 KB, since
  `versions[].moves` repeats every copy for each offered version). `minimatch`'s
  default pin moves 18 dependents, 5 of them already safe, with `narrowerKey`
  `"minimatch@>=7"`. Routes on `fast-uri`, `node-forge`, `qs` and `undici`, as
  expected, and on `cross-spawn`, `next`, `terser`, `vite` and `ws` too.
- The run's own pins, applied to the `post` manifests with the root's overrides
  as in `pre`: `--apply --dry-run` refuses `minimatch` 11.0.4, `glob` 14.0.3 and
  `node-forge` 1.4.3, which advisories published since then cover, listing the
  versions offered instead. With those three on their lowest offered version,
  `--apply --json` (npm lockfile-only, no scripts, via `npm_config_*`) exits 3:
  5 pins and 6 copies in `notLanded` (`glob` 13.0.6; `minimatch` 10.2.5 and
  10.2.6; `node-forge` 1.4.0; `qs` 6.16.0; `jsdom` › `undici` 7.30.0), each with
  npm 11.13.0's route.

**Agent trials.** The same task as on 2026-12-16, two agents starting cold with
only `./nui` on a copy of `pre`, dry runs allowed, scored by script against
rules derived from the fresh plan.

| | Default model | Smaller model (Haiku) |
| --- | --- | --- |
| Dry run accepted | yes | yes |
| Changed only editable fields | yes | yes |
| Wrong choices | 2: Range not taken on two exact versions | 0 |
| Defensible calls | 17 | 18 |

Both two-passed the `@nuxt/*` pins behind the `nuxt` upgrade, left in-range
fixes to their routes, skipped `minimatch` for moving safe copies, kept `vue` at
Current behind its override, and pinned `serialize-javascript` instead of
removing it. The default model read `package.json` once with `jq`, against the
rules, and said so; its sandbox refused `report.md`, so it returned the report
as text.

The two wrong choices are a help-text gap: the default model read the task's
"newest version its current range allows" literally for an exact version, and
`--help` didn't say what Range offers there; the README did. What the reports
left open, all fixed in `--help`, and in the README where it says the same:
- rule 7 read as refusing any scoped pin under an upgraded parent; it refuses
  only a `parent@version` key;
- what Range is for an exact version;
- that a scoped fix pins every listed dependent;
- that the plan removes no override other than unused ones and a route's;
- what `overridesNotInEffect`, `notes`, `dead` and `redundant` mean, and that
  `crossesMajor` also covers a copy a pin keeps past its major;
- what to do with one pass only: the dry run's warnings.

**Re-trial, after those fixes.** Fresh copies of `pre`, the same task, and the
same two models. This time the agents were told not to read project files
directly, and to report in their final message.

| | Default model | Smaller model (Haiku) |
| --- | --- | --- |
| Dry run accepted | yes | yes |
| Changed only editable fields | yes | yes |
| Wrong choices | 0 | 3: skipped `basic-ftp`, `css-what` and `glob` |
| Defensible calls | 17 | 15 |

The default model took Range on the exact versions this time. Haiku skipped the
three fixes whose pins cross a major, although every copy they move is
vulnerable and the task excluded only fixes that move safe copies. That's a
conservative reading of the task, not something the help left open: in the first
trial, Haiku took the same fixes. Both removed `serialize-javascript`'s
redundant override instead of pinning it, which the scorer now counts as a fix,
since `--help` defines "redundant" as leaving no known advisory.

What the reports still found, now fixed:
- a false warning: a scoped fix under `jsdom` was warned about the `nuxt`
  upgrade, because the warning looked at every dependent, including copies the
  fix leaves alone. It now looks only at the dependents a scoped fix pins;
- `--help` didn't say that `route.run` (`npm update`) moves already-safe copies
  within their ranges, that the plan's versions start at the picker's defaults,
  that a global pin rewrites an existing override of that package, or that an
  override not in effect still cancels an upgrade.

Not re-run after these: the remaining items are one bug and four sentences of
help, each covered by a test or read back by hand.

## Related findings (outside this plan)

Measured 2026-12-16 while answering the review's open questions:
- **Which npm CI runs.** Each Node release bundles one npm; `actions/setup-node`
  installs Node, not npm, and reads `packageManager` only to turn on caching. On
  GitHub's runners: no `setup-node` gives Node 22.23.5 and npm 10.9.9;
  `node-version: 24` reuses the cached 24.22.3 (npm 11.19.1); `node-version: 26`
  reuses 26.13.1 (11.20.0); Node 18 and 20 give 10.8.2.
- **The README and three comments overstate "npm 11".** On every npm from 10.8.2
  to 12.2.3, `npm install` leaves a locked copy that only a workspace reaches. But
  a dependency added in the same install, and `npm update`, ignore a pin only on
  npm 11.2.0–11.13.0 and 11.15.0–11.17.0, on a small workspace fixture (every
  npm 11 minor tested, edges twice). On the 2026-11-04 field report's tree,
  11.15.0–11.17.0 did land cross-major pins through `npm update`, so the second
  range depends on the tree's shape. `README.md:130`, `src/vulnerabilities.js:401`
  and `:531`, and `src/summary.js:195` say "npm 11". Both matrices are now in
  `docs/2026-12-16-spike-npm-releases.md`; correcting the wording is Phase 0 of
  `PLAN_2026-12-16_os-and-npm.md`.
- **CI never runs an affected npm.** This repo's matrix gets 10.8.2, 10.9.9,
  11.19.1 and 11.20.0. The field report ran 11.13.0 (Node 24.16.0). Add a job that
  installs npm 11.13.0.
- **A project can make npm enforce its version** with `devEngines.packageManager`
  (`onFail` defaults to `error`; npm 10.9.9 and later). `packageManager` alone
  isn't enforced.

## Out of scope

- An MCP server (dropped 2026-12-16).
- The TUI's own upgrade-plus-pin collision on one package: same writer order, its
  own fix and test.
- Predicting the install, settling stale pins, and running follow-ups,
  including staging `npm update` from `route`: later 2.x releases
  (`PLAN_2026-12-16_os-and-npm.md`, Phases 2 to 4). Each adds fields to
  `plan@1` and `result@1`; nothing in this plan changes for them.
