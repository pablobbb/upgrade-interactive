# upgrade-interactive

[![npm version](https://img.shields.io/npm/v/upgrade-interactive.svg)](https://www.npmjs.com/package/upgrade-interactive)
[![npm downloads](https://img.shields.io/npm/dm/upgrade-interactive.svg)](https://www.npmjs.com/package/upgrade-interactive)
[![node](https://img.shields.io/node/v/upgrade-interactive.svg)](https://www.npmjs.com/package/upgrade-interactive)
[![license](https://img.shields.io/npm/l/upgrade-interactive.svg)](./LICENSE)

An interactive dependency upgrader for npm projects, inspired by `yarn
upgrade-interactive`. A three-column Current/Range/Latest picker, plus built-in
**vulnerability warnings** and one-key npm **`overrides`**.

<p align="center">
  <img src="https://raw.githubusercontent.com/pablobbb/upgrade-interactive/main/assets/screenshot.png" alt="upgrade-interactive showing the three-column Current/Range/Latest picker, with version-diff coloring, vulnerability warnings, and override sections" width="100%">
</p>

**[Try it in your browser](https://pablobbb.github.io/upgrade-interactive/):** the
project site runs the real picker, and the `--json` / `--apply` round trip for
scripts and agents, on a demo project.

## Install / run

```sh
npx upgrade-interactive
# or install globally:
npm install -g upgrade-interactive
nui
```

Requires Node 18+. The picker needs an interactive terminal; scripts and AI
agents use [the plan round trip](#scripts-and-ai-agents) instead. Tested on
Linux, macOS and Windows.

## What it does

- **Pick upgrades** per package — Current, Range (the newest version your range
  allows; for an exact version, the newest a `^` range would allow, as yarn
  does) or Latest
  — keeping your `^` / `~` / exact modifier. Packages with nothing new are left
  out.
- **See vulnerabilities** in direct and transitive dependencies: severity, CVE
  link, affected range and first fixed version.
- **Fix them with `o`**: pins a safe version via npm `overrides` — per dependent
  when the package is installed at several versions, or a range bump when it's
  one of your direct dependencies. When no pin can be written, the row says why.
  If your own overrides hold the vulnerable version, it names them and the
  `npm update <pkg>` that fixes it once they're removed. When a version would
  take dependents past the major they declare, the picker names them first, and
  it never offers one below a safe pin you already have. A row whose fix every
  dependent's range already allows says so: `npm update <pkg>` lands it with no
  pin.
- **Clean up with `x`**: removes an override that's no longer needed.
- In a workspace repo, **see overrides npm never applied** (see [Notes](#notes)).

On `Enter` it writes your choices to `package.json` and runs `npm install`. It
then reads the lockfile npm wrote, and names any pin npm didn't apply, with the
command that lands it on your npm release, any pin under a `parent@version` key
that no installed copy of the parent matches, and anything still vulnerable. In a
workspace repo it also says when the install applied an older override of yours
that wasn't in effect before.

## Controls

| Key               | Action                                                                     |
| ----------------- | -------------------------------------------------------------------------- |
| `↑` / `↓`         | Move between packages; past the last, scroll the read-only rows below it   |
| `←` / `→`         | Move between Current / Range / Latest, skipping columns a package lacks    |
| `c` / `r` / `l`   | Select that column for every package; one that lacks it falls back lower   |
| `o`               | Pin the focused vulnerable package to a safe version                       |
| `x`               | Remove the focused override that's no longer needed                        |
| `Enter`           | Apply, then run `npm install`                                              |
| `Esc` / `Ctrl+C`  | Abort — nothing is written                                                 |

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
`-v, --version`. An unknown option is an error, and so are an argument that isn't
an option, `-w` without a value (or with an empty one), `--dry-run` without
`--apply` and `--apply` given twice, so a typo can't change what a run writes.

The vulnerability check needs network access; offline, the tool says so and
upgrades still work.

## Workspaces

In an npm workspaces repo, run it from anywhere in the tree — including inside a
workspace — and it covers the whole repo. Each workspace gets its own section
(root first, kept under `--no-section`), and its edits go to its own
`package.json`. `overrides`, `npm install` and the config block belong to the
root; a workspace's own config block is ignored, with a note when that changes
the run.

```console
$ nui -w packages/api      # limit to a workspace by path…
$ nui -w @acme/web         # …or by package name; repeatable
$ nui --no-workspaces      # the root package.json only
```

npm honours `overrides` only at the root, so a vulnerable package whose
workspaces declare *different* ranges can't be fixed by one override. Those rows
offer no pin — upgrade each workspace's row instead. This holds under
`--no-workspaces` too.

The `workspaces` field supports literal paths, `*` within a path segment, a
trailing `**` and `!` exclusions — not `?`, `[a-z]`, `{a,b}` or a non-trailing
`**`. Unlike npm, `*` also matches directories starting with a dot.

## Scripts and AI agents

Without a terminal, `nui` is a round trip: `--json` prints a plan and writes
nothing, you or an agent edit it, and `--apply` writes it.

```sh
nui --json > plan.json             # every upgrade, vulnerability and fix
nui --apply plan.json --dry-run    # check the edits: nothing written or installed
nui --apply plan.json              # write, npm install, read the lockfile back
```

`--apply -` reads the plan from stdin; in a terminal it says how to end it
(Ctrl+D, or Ctrl+Z then Enter on Windows). A plan with a byte-order mark, or in
UTF-16 as Windows PowerShell 5.1's `>` writes it, is read as well, and `--json`
writes non-ASCII as `\u` escapes, which the console's code page can't mangle.
The plan records the run's scope, so `--apply` takes `-w`, `--no-workspaces` and
`--audit` from it and refuses them on the command line.

An unedited plan writes nothing. The editable fields are a package's `choice`
(`current`, `range` or `latest`), a vulnerability's `apply` with its `version`
(a global fix) or each `dependents[].version` (a scoped one; setting the other
kind's field is refused), a `route`'s `remove`, and an unused override's
`remove`. The rest is what the picker shows: every advisory range, every copy a
global pin moves (`moves`), a `narrowerKey` to write by hand, and any pin an
override already holds (`override`). `unreachable` names the packages whose
registry lookup failed: missing from `packages` for that run, flagged with fix
`none` because no version could be checked, or an override of yours left out of
`unusedOverrides` because it couldn't be judged. `apply` only writes a pin. A
`route` is a fix that needs none: set its `remove` to delete the overrides it
lists, then run its command after `--apply`. That command is `npm update`, which
moves every copy within its range, already-safe ones too.

A scoped fix pins every dependent it lists; only their versions can change. The
plan removes no override besides unused ones and a route's: edit others by hand.

`--apply` recomputes everything, and writes nothing if the project changed since
`--json`, a chosen version moved, a choice isn't one the picker offers, or the
audit can't run for a plan with fixes or removals. It also refuses an upgrade
and a pin on one package, an upgrade an override cancels (in effect or not), and
a scoped pin under a `parent@version` key when the plan upgrades that parent, or
pins it off that version. On a root dependency, any override other than
`"$name"` cancels an upgrade, and a pin too, which bumps the range; so does a
key such as `foo@^1` that covers the new range, since npm rejects one that
differs from the range (`EOVERRIDE`). In a workspace, a `"$name"` value counts
as the root's range, which a workspace's upgrade alone doesn't change. It warns
about a pin an upgrade or another pin in the plan may make unneeded, and about a
pin and a removal on one override (the pin wins). So apply upgrades first, then
run `--json` again before choosing fixes. A dry run can't tell whether npm will
apply a pin; the install shows that.

A pin you choose that's already in `package.json`, as an override or as a root
dependency's range, is installed and checked like a written one. When it's the
only change, the picker doesn't install: it tells you to run `npm install`, or
in a workspace repo reads the lockfile.

`--apply` exits 0 when every pin landed, or when the install is off
(`--no-install`, `NUI_INSTALL` or the config block; `install` is null), or when
npm left no `package-lock.json` to read (`install.checked` is false), so nothing
was checked; 1 when it refused the plan and wrote nothing, 3 when a pin didn't
land or matched no installed package, and 4 when `npm install` failed or was
killed. With `--json` it prints a result document, errors included, and npm's
output goes to stderr. `--json` alone exits 0 whatever the plan holds: gate on
the plan's contents, as below.

Recipes, each on `plan.json`:

```sh
# every Range, as r selects it; every Latest, as l does; every fix o offers
jq '.packages |= map(.choice = if .options.range then "range" else "current" end)' plan.json > edited.json
jq '.packages |= map(.choice = if .options.latest then "latest" elif .options.range then "range" else "current" end)' plan.json > edited.json
jq '.vulnerabilities |= map(.apply = (.fix == "global" or .fix == "scoped"))' plan.json > edited.json
# gates: the audit ran and every package was looked up; nothing is left that nui can fix
jq -e '.audit == "ok" and (.unreachable | length == 0)' plan.json
jq -e '[.vulnerabilities[] | select(.fix == "global" or .fix == "scoped" or .route)] | length == 0' plan.json
```

## Notes

- **Compound ranges** (`>=1.0.0 <2.0.0`, `1.x || 2.x`) have no single modifier to
  re-apply, so they collapse to a caret. Protocol ranges (git/file/link/workspace,
  npm aliases) are skipped.
- Unlike yarn, **Latest** isn't offered when npm's `latest` tag is older than
  what your range already allows, since that would be a downgrade.
- Only `dependencies` and `devDependencies` are scanned. A vulnerable package
  the root lists only in `optionalDependencies` or `peerDependencies` gets no
  pin, since npm rejects an override of it (`EOVERRIDE`): edit that range by
  hand.
- Pinning a package **and** something under it share one entry, using npm's
  `"."` key: `"vite": { ".": "7.3.6", "picomatch": "4.0.5" }`.
- **Some override pins are refused** — ones npm would ignore, reject
  (`EOVERRIDE`), or apply to copies of a package you didn't target. The picker
  says why. Two cases aren't guarded yet: npm 11.1 and earlier can drop one of
  two `parent@version` pins when the root also depends on that parent, and on a
  fresh install a `parent@version` key also pins the parent itself to that
  version, which can downgrade it.
- **A global pin can move copies an advisory doesn't affect**, when a package is
  installed at several majors and only the newer ones are vulnerable. The picker
  names the copies that are already safe. To leave them alone, write a key that
  starts where the advisory does, such as `"minimatch@>=7": "11.0.4"`, by hand;
  the tool doesn't write one yet. npm applies it like any other override. A pin
  on one of your own dependencies moves no other copy: it's a bump of your range.
- **In a workspace repo, npm often doesn't apply a new override.** A package
  already in the lockfile that only a workspace depends on keeps its version, and
  on npm 11.2 to 11.17, apart from 11.14, so does one the same install adds. A
  standalone project applies overrides on its next `npm install`. After
  installing, the tool says which pins didn't land, and on which npm release. One
  inside what its dependents declare needs no pin: delete it and run
  `npm update <pkg>`. One outside lands with `npm update` on most npm releases,
  but not on 11.2 to 11.13, where only
  `rm -rf node_modules package-lock.json && npm install` applies it, re-resolving
  every dependency. The tool words the route for your release, and hedges on one
  it hasn't been measured on. Both routes, and the install itself, can also apply
  your older overrides that weren't in effect: the tool names those first, and
  says which ones the install did apply. It reports all of this rather than
  running it.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, tests, and capturing a run
against a real project.
Report vulnerabilities privately, as [SECURITY.md](SECURITY.md) describes.

## License

MIT
