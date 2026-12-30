# upgrade-interactive

[![npm version](https://img.shields.io/npm/v/upgrade-interactive.svg)](https://www.npmjs.com/package/upgrade-interactive)
[![npm downloads](https://img.shields.io/npm/dm/upgrade-interactive.svg)](https://www.npmjs.com/package/upgrade-interactive)
[![node](https://img.shields.io/node/v/upgrade-interactive.svg)](https://www.npmjs.com/package/upgrade-interactive)
[![license](https://img.shields.io/npm/l/upgrade-interactive.svg)](./LICENSE)

**Upgrade npm dependencies without leaving the keyboard, or from a script, an
agent or CI.** Pick a version for each package from a Current / Range / Latest
table, see which dependencies are vulnerable, and pin a safe version with one
key. Inspired by `yarn upgrade-interactive`.

<p align="center">
  <img src="https://raw.githubusercontent.com/pablobbb/upgrade-interactive/main/assets/screenshot.png" alt="upgrade-interactive showing the three-column Current/Range/Latest picker, with version-diff coloring, vulnerability warnings, and override sections" width="100%">
</p>

**[Try it in your browser](https://pablobbb.github.io/upgrade-interactive/):**
the real picker, and the `--json` / `--apply` round trip, on a demo project.

## Quick start

```sh
npx upgrade-interactive
# or install it, then run nui:
npm install -g upgrade-interactive
```

Node 18+, on Linux, macOS and Windows. Without a terminal, use
[the plan round trip](#scripts-and-ai-agents).

## Controls

| Key              | Action                                                                   |
| ---------------- | ------------------------------------------------------------------------ |
| `↑` / `↓`        | Move between packages; past the last, scroll the read-only rows below it |
| `←` / `→`        | Choose Current, Range or Latest, skipping columns a package lacks        |
| `c` / `r` / `l`  | Choose that column for every package; one that lacks it falls back lower |
| `o`              | Pin the focused vulnerable package to a safe version                     |
| `x`              | Remove the focused override that's no longer needed                      |
| `Enter`          | Write `package.json`, run `npm install`, check the result                |
| `Esc` / `Ctrl+C` | Quit; nothing is written                                                 |

## What it does

- **Upgrades** `dependencies` and `devDependencies` to Current, Range (the newest
  version your range allows; for an exact version, the newest a `^` range would
  allow) or Latest, keeping your `^` / `~` / exact style. A compound range such
  as `>=1.0.0 <2.0.0` becomes a caret. Packages with nothing new, and protocol
  ranges (git, file, alias…), are left out.
- **Shows vulnerabilities** in direct and transitive dependencies: severity, CVE
  link, affected range and first fixed version.
- **Fixes them with `o`**: an npm `override` (per dependent when the package is
  installed at several versions), or a range bump for a direct dependency. It
  warns before a pin takes dependents past the major they declare, and when no
  pin can be written, the row says why.
- **Cleans up with `x`**: removes an override nothing needs any more.
- **Checks that npm did it.** After `npm install` it reads the lockfile back and
  names any pin npm didn't apply, with the command that lands it, and anything
  still vulnerable.

## Why not npm's own commands?

- `npm update` stays inside your ranges. Here you pick Range or Latest for each
  package on one screen, and your `^` / `~` stays.
- `npm audit fix` can't fix a vulnerable sub-dependency whose fix is outside its
  parent's range, short of `--force`, which can move your direct dependencies to
  a new major. `o` pins just that package with an npm `override`.
- npm doesn't always apply an override. After installing, this reads the
  lockfile back and names any pin that didn't land, with the command that lands
  it.

## Scripts and AI agents

Without a terminal, `nui` is a round trip: `--json` prints a plan and writes
nothing, you or an agent edit it, and `--apply` writes it.

```sh
nui --json > plan.json             # every upgrade, vulnerability and fix
nui --apply plan.json --dry-run    # check the edits: nothing written or installed
nui --apply plan.json              # write, npm install, read the lockfile back
```

In between, set a package's `choice` (`current`, `range` or `latest`), a
vulnerability's `apply`, or an unused override's `remove`. Every field starts at
"change nothing".

- **Two passes.** Apply the upgrades, then run `--json` again before choosing
  fixes, so no pin is written for something an upgrade already fixed.
- **A route** is a fix that needs no pin: set its `remove`, then run its `run`
  command (`npm update …`) yourself after `--apply`.
- **`--apply` recomputes everything** and writes nothing if the project changed
  since `--json`, a chosen version moved, or the plan asks for something the
  picker wouldn't do. The error says why.
- The plan records its scope: `--apply` takes `-w`, `--no-workspaces` and
  `--audit` from it. `--apply -` reads the plan from stdin.
- **`nui --help` lists every field, refusal and warning** for the version you
  have installed.

| `--apply` exits | When                                                                             |
| --------------- | -------------------------------------------------------------------------------- |
| 0               | Written, and every pin landed (or the install was off, or no lockfile to check) |
| 1               | Refused or failed; nothing written                                               |
| 3               | Installed, but a pin didn't land or matched no installed package                 |
| 4               | `npm install` failed, was killed or couldn't start                               |

With `--json`, `--apply` prints a result document, errors included, and npm's
output goes to stderr. `--json` alone always exits 0, so gate on the plan's
contents. Recipes, each on `plan.json`:

```sh
# every Range, as r selects it; every Latest, as l does; every fix o offers
jq '.packages |= map(.choice = if .options.range then "range" else "current" end)' plan.json > edited.json
jq '.packages |= map(.choice = if .options.latest then "latest" elif .options.range then "range" else "current" end)' plan.json > edited.json
jq '.vulnerabilities |= map(.apply = (.fix == "global" or .fix == "scoped"))' plan.json > edited.json
# gates: the audit ran and every package was looked up; nothing is left that nui can fix
jq -e '.audit == "ok" and (.unreachable | length == 0)' plan.json
jq -e '[.vulnerabilities[] | select(.fix == "global" or .fix == "scoped" or .route)] | length == 0' plan.json
```

## Flags

| Setting                         | Flag                         | Env var       | Config key | Default |
| ------------------------------- | ---------------------------- | ------------- | ---------- | ------- |
| Run `npm install` after writing | `--install` / `--no-install` | `NUI_INSTALL` | `install`  | on      |
| Vulnerability check             | `--audit` / `--no-audit`     | `NUI_AUDIT`   | `audit`    | on      |
| Group the list into sections    | `--section` / `--no-section` | `NUI_SECTION` | `section`  | on      |

A flag beats the env var (`0`, `false`, `no` or `off` turns it off), which beats
the config block in `package.json`:

```json
"upgrade-interactive": { "install": false, "audit": false, "section": true }
```

Also `-w, --workspace <name>` and `--no-workspaces` (see
[Workspaces](#workspaces)), `--json`, `--apply <file>` and `--dry-run` (see
[Scripts and AI agents](#scripts-and-ai-agents)), `-h, --help` and
`-v, --version`. The vulnerability check needs network access; offline, the tool
says so and upgrades still work.

## Workspaces

Run it from anywhere in an npm workspaces repo and it covers the whole repo. Each
workspace gets its own section, and its edits go to its own `package.json`.
`overrides`, `npm install` and the config block belong to the root.

```console
$ nui -w packages/api      # limit to a workspace by path…
$ nui -w @acme/web         # …or by package name; repeatable
$ nui --no-workspaces      # the root package.json only
```

The `workspaces` field supports literal paths, `*` within a path segment
(dot-directories included), a trailing `**` and `!` exclusions.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, tests, and capturing a run
against a real project.
Report vulnerabilities privately, as [SECURITY.md](SECURITY.md) describes.

## License

MIT
