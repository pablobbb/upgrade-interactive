# Field report: the 2.4.1 release check, replayed on two captures (2027-01-01)

**Tool:** `upgrade-interactive` packed from `main` @ `2f13b1a` and installed from the
tarball. `src/` is what 2.4.1 ships. Compared with 2.4.0 from the registry. ·
**npm** 11.13.0 · **Node** v24.16.0 · macOS (Darwin 24.6.0 arm64)

**Target projects**, each rebuilt from the `pre` side of an earlier capture with
`scripts/rebuild-capture.mjs`:

- **A:** the standalone Electron 41 + Vue 3 app of `docs/2026-10-17-field-report.md`.
- **B:** the npm workspaces monorepo of `docs/2026-11-04-field-report.md`.

**In short:** 2.4.1 behaves as 2.4.0 does. On A, applying every fix the plan offers
is refused, because some of the pins can't be written together (F1). Nothing is
written when that happens. 2.4.0 does the same, and 2.4.1 ships with it.

## Method and limits

Agent mode, in the two passes the README describes: every Range upgrade, then
`--json` again and every fix, using the README's `jq` recipes.

- **Not a full capture run.** The captures don't hold the projects' source, so no
  post-upgrade build was run.
- Installs ran with `package-lock-only` and `ignore-scripts`, since these are other
  people's dependency trees. There was never a `node_modules`.
- Only agent mode was driven, not the TUI.
- Advisory counts are direct advisories from a separate `npm audit --json`, as of
  2027-01-01.

## Outcome

| | A | B |
| --- | --- | --- |
| Every Range upgrade | exit 0, 20 applied | exit 1, refused: `overrides` pins `vue` outside the new range |
| Every fix | exit 1, refused (F1) | exit 3, 58 overrides written, 34 pins not landed |
| Direct advisories | 20 → 12 after the upgrades | 32 → 26 |
| Advisories introduced | none | none |

Both exits on B are documented behaviour: an upgrade an existing override cancels is
refused, and a pin npm doesn't apply is named with its route.

The plans, and the result documents, `package.json` and lockfile after each step in
the table, were byte-identical between the two versions.

## F1. A plan can offer pins that can't be written together

A's second plan offers 12 fixes. With all of them on, `--apply` refuses. Turning off
the pin it names and retrying gives the next refusal, three in all:

1. `brace-expansion: the pin under "minimatch@3.1.5" would match nothing once this
   plan's pin moves minimatch off 3.1.5`
2. With `brace-expansion` off: `Cannot write overrides "minimatch" and
   "minimatch@3.1.5" side by side`
3. With `minimatch` off instead: `Cannot write overrides "@electron/get" and
   "@electron/get@5.0.0" side by side`

Dry runs of single fixes and combinations:

| Fixes turned on | Result |
| --- | --- |
| `minimatch` | refused |
| `brace-expansion` | accepted |
| `semver` | accepted |
| `undici` | accepted |
| `semver` and `undici` | refused |
| all but `minimatch` and `undici` | accepted |
| all but `minimatch` and `semver` | accepted |

There are two causes:

- **A global pin the project's own keys rule out.** `package.json` already has four
  `minimatch@<version>` keys, and npm doesn't combine a bare key with a qualified one.
  So the `minimatch` pin can never be written here, yet the plan offers it as
  `fix: "global"`. `markPinRefusals` (`src/vulnerabilities.js`) checks only scoped
  pins against the existing keys.
- **Two fixes that key one parent differently.** Two copies of `@electron/get` are
  installed. Both depend on `semver` and one needs the pin, so that fix writes under
  `@electron/get@5.0.0`. The `undici` fix writes under bare `@electron/get`. Each
  package's fix is checked against the existing overrides and its own pins, never
  against another package's.

The refusal itself is right: npm would apply only one of each pair. What falls short
is that the plan doesn't warn of it, and that each run reports one clash.

**Way out today:** leave out the fix the error names. With `minimatch` and `undici`
off, A's apply wrote 20 pins, 19 landed, and direct advisories went from 12 to 4
(`brace-expansion`, `minimatch`, `semver`, `undici`). It exited 3 and named the pin
that didn't land, `brace-expansion` 5.1.6 under `minimatch@10.2.5`, with its route.

**Not new in 2.4.1.** 2.4.0 gave the same first refusal. The later ones were run on
the new build only, but the checks behind them are unchanged since 2.4.0.

**Possible fixes, none built:**

- Mark a global pin `blocked`, with the reason, when a qualified key for that package
  exists.
- Report every clash in a plan at once, as `problems`.
- Use one key form per parent across all the fixes in a run. Whether npm then applies
  both pins has to be measured first.
