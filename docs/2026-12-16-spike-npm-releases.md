# Spike: npm releases, follow-up routes and install previews

**Date:** 2026-12-16 · **npm** 10.8.2, 10.9.9, 11.0.0–11.21.3 (one release per minor, plus 11.14.0 and
11.14.1), 12.2.3 · **Node** v24.16.0 for every npm · macOS
**Context:** which npm releases users and CI run, Phase B2 of `PLAN_2026-11-04_fixes.md` ("bisect the
flips"), and whether a re-install, or a preview of the install, would help the tool. What the tool does
with it is planned in `PLAN_2026-12-16_os-and-npm.md`.

On a small workspace fixture, npm's handling of a new pin flips four times inside npm 11. On the
2026-11-04 field report's tree, two of those boundaries move, so no table keyed on the npm release
predicts what an install will do there. Running the project's own npm on a copy of the project does: a
lockfile-only install in a scratch directory reproduced that run's lockfile. On every release that
applies pins, the follow-up routes also apply the project's stale pins unless those are settled first. A
full re-install lands every pin where it completes, but on this tree it crashes npm 10, needs a
non-default setting on npm 12 when run lockfile-only, changes about 600 entries and brings in a new
advisory.

## Method

**Small fixture.** The 2026-11-04 field report's: workspace `a` depends on `co-body@6.2.0`, which declares
`qs ^6.5.2`. Locked with `--before=2026-10-01`, so `qs` is 6.16.0. Every later step used the live registry
of 2026-12-16, where the newest `qs` in range is 6.17.2. Real installs, with `--ignore-scripts`. The pins
are 6.16.1 (in range, below the newest) and 5.2.1 (another major), so a pin that applies can't be mistaken
for npm picking the newest version.

**Real tree.** The 2026-11-04 field report's project, an npm workspaces monorepo with 11 workspaces,
rebuilt from its capture (`<project>-nui-run-20261104/`) with `scripts/rebuild-capture.mjs`: `post` for the
follow-up routes and re-installs, `pre` with `--manifests post` for the run's own install. Lockfile only:
`--package-lock-only --ignore-scripts --no-audit --no-fund --before=2026-11-05T00:00:00Z`, unless a row
says otherwise. Each result is scored offline:

- direct advisories, by the vulnerable ranges in the capture's `pre/` and `post/` `audit.json`, so by the
  run's advisory data rather than today's;
- for each override, the copies that don't hold it, found by node's lookup;
- lockfile entries added, removed or changed against `post/`;
- edges whose installed version is outside the range the dependent declares (`dependencies` and
  `optionalDependencies`).

**Checked against the report first.** `post/` scores 8 direct advisories, the run's 5 pins with 6 unmoved
copies, the 7 stale pins, and 33 edges outside their range, as the report says. Its F2 rows reproduce
exactly: deleting four pins and updating leaves 4 / 5 / 5 / 4 direct (10.9.9 / 11.9.0 / 11.13.0 / 12.2.x),
updating `glob minimatch` with the pins kept leaves 6 / 8 / 8 / 6, and a fresh resolve on 11.13.0 changes
576 entries, or 588 with the stale pins settled.

## 1. Four flips inside npm 11 (small fixture)

| Case | 10.8.2 | 10.9.9 | 11.13.0 | 11.19.1 | 11.20.0 | 11.21.3 | 12.2.3 |
|---|---|---|---|---|---|---|---|
| C1 new pin, copy locked, only the workspace reaches it | 6.16.0 | 6.16.0 | 6.16.0 | 6.16.0 | 6.16.0 | 6.16.0 | 6.16.0 |
| C2 same, and the root also depends on `co-body` | 6.16.1 | 6.16.1 | 6.16.1 | 6.16.1 | 6.16.1 | 6.16.1 | 6.16.1 |
| C3 `co-body` added in the same install as the pin | 6.16.1 | 6.16.1 | **6.17.2** | 6.16.1 | 6.16.1 | 6.16.1 | 6.16.1 |
| C4 `npm update qs`, pin 6.16.1 | 6.16.1 | 6.16.1 | **6.17.2** | 6.16.1 | 6.16.1 | 6.16.1 | 6.16.1 |
| C5 `npm update qs`, pin 5.2.1 | nested 5.2.1 | nested 5.2.1 | **6.17.2** | nested 5.2.1 | nested 5.2.1 | nested 5.2.1 | nested 5.2.1 |
| C6 pin 6.17.1 deleted, then `npm update qs` | 6.17.2 | 6.17.2 | 6.17.2 | 6.17.2 | 6.17.2 | 6.17.2 | 6.17.2 |
| C7 standalone project, new pin | 6.16.1 | 6.16.1 | 6.16.1 | 6.16.1 | 6.16.1 | 6.16.1 | 6.16.1 |
| C8 `rm -rf node_modules package-lock.json`, then install | 6.16.1 | 6.16.1 | 6.16.1 | 6.16.1 | 6.16.1 | 6.16.1 | 6.16.1 |

C3 and C4 on every npm 11 minor. The boundaries were run twice (11.1.0, 11.2.0, 11.13.0, 11.14.0, 11.14.1,
11.15.0, 11.17.0, 11.18.0), with the same results:

| npm | C3 | C4 |
|---|---|---|
| 11.0.0, 11.1.0 | applied | applied |
| 11.2.0 to 11.13.0, every minor | ignored | ignored |
| 11.14.0, 11.14.1 | applied | applied |
| 11.15.0, 11.16.0, 11.17.0 | ignored | ignored |
| 11.18.0 to 11.21.3, every minor | applied | applied |

C5 follows the same split: ignored on 11.13.0, 11.15.0, 11.16.0 and 11.17.0, nested 5.2.1 on 11.14.1,
11.18.0 and 12.2.3.

So no release applies a new pin to a locked copy that only a workspace reaches (C1). The root reaching it
(C2), a standalone project (C7) and a fresh resolve (C8) do. A dependency added in the same install, and
`npm update`, ignore the pin on 11.2.0–11.13.0 and 11.15.0–11.17.0. Deleting the pin and updating (C6)
lands the newest version in range on every release. This answers B2 of `PLAN_2026-11-04_fixes.md`.

## 2. On the real tree, the boundaries move

Follow-up routes on `post`, with every pin the run wrote kept unless a row says otherwise:

| Route | 10.8.2, 10.9.9, 11.0.0, 11.1.0 | 11.2.0, 11.9.0, 11.12.1, 11.13.0 | 11.14.0 to 12.2.3 |
|---|---|---|---|
| `npm update` the five names whose pins didn't land | all 5 land, 3 left | `glob`, `minimatch` don't land, 5 left | all 5 land, 3 left |
| `npm update glob minimatch` | both land, 6 left | nothing lands, 8 left | both land, 6 left |
| Delete the `qs`, `node-forge`, `jsdom` and `fast-uri` pins, `npm update` those packages | 4 left | 5 left | 4 left |

The last column is 11.14.0, 11.14.1, 11.15.0, 11.16.0, 11.17.0, 11.18.0, 11.19.1, 11.20.0, 11.21.3 and
12.2.3, all identical. The third route ran on 10.8.2, 10.9.9, 11.9.0, 11.13.0, 11.14.1, 11.17.0 and 11.18.0
to 12.2.3. The 3 left everywhere are `deepmerge`, `extract-zip` and `zod`, which no route here fixes (the
report's F7).

**11.15.0–11.17.0 disagree with the fixture.** On the fixture they ignore a cross-major pin in
`npm update` (C5). On this tree they land the cross-major `glob` and `minimatch` pins. A table keyed on the
release would be wrong for one of the two.

## 3. Stale pins ride along

`post` holds seven overrides that weren't in effect before the run: `vue` and four `@vue/*` packages at
3.5.43 (installed 3.5.44), `esbuild` at 0.28.1 (one copy is 0.28.2) and `devalue` at 5.9.4 (installed
6.0.3). On every release that applied the run's pins in section 2, each `npm update` route also applied
some of these:

- second copies of `vue` 3.5.43 and its `@vue/*` packages, under three workspaces and under `nuxt`, next
  to the root's 3.5.44 (10.x adds fewer entries, with the same versions);
- `nuxt`'s `devalue` moved to 5.9.4, below the `^6.0.3` it declares.

The 2026-11-04 report records the project's own note that two Vue runtimes crash its tests. On
11.2.0–11.13.0, nothing else moved.

Settling them first, as the report's F2 did (the `vue` pins bumped to 3.5.44, `esbuild` to 0.28.2, the
`devalue` pin deleted), then the same follow-ups:

| Route, stale pins settled | 10.9.9, 11.14.1, 11.19.1, 11.20.0, 11.21.3, 12.2.3 | 11.13.0 | 11.17.0 |
|---|---|---|---|
| `npm update` the five names | 3 left, 75 entries changed, no downgrade | 5 left | 3 left |
| `npm update qs node-forge undici` | 4 left (`glob`) | 5 left | 4 left |
| The four pins deleted, `npm update` those packages | 4 left (`glob`) | 5 left | 4 left |

On the first column's releases, the only changes are the pins landing, `esbuild` 0.28.1 → 0.28.2 and the
dedupes those allow. On 11.13.0 and 11.17.0, the `esbuild` bump doesn't move the locked copies: npm adds a
nested 0.28.2 under `storybook` instead, so that pin is again not in effect. Updating only
`qs node-forge undici` also moved the `minimatch` copies, so `npm update` reaches past the names it's
given.

## 4. Re-installing

**Keeping the lockfile changes nothing.** On the small fixture with an unapplied pin (C1), moving
`node_modules` aside and running `npm install`, then `npm ci`, left `qs` on 6.16.0 on 10.9.9, 11.13.0,
11.19.1 and 12.2.3. `npm ci` exits 0.

**Dropping it.** `post`'s manifests with no lockfile, then `npm install --package-lock-only`:

| npm | Result |
|---|---|
| 10.8.2, 10.9.9 | npm crashes: `Cannot read properties of null (reading 'edgesOut')`, in `#loadPeerSet` (`build-ideal-tree.js:1289` on 10.9.9). Also with every override removed, and also on today's registry. |
| 11.13.0, 11.19.1 | Every pin lands. 576 entries change, 15 of them downgrades. `vue` is 3.5.43 everywhere and `devalue` 5.9.4. 43 edges are outside their range (the report counted 44). `nx` moves from 23.2.1 to 23.3.1, which declares `undici` 7.29.0 exactly: a new high advisory. 4 left. |
| 11.20.0, 12.2.3 | The same, with 604 entries. 12.2.3 only with `--allow-remote=all`, below. |
| Any of these, stale pins settled first | 588 entries (11.13.0, 11.19.1) or 616 (11.20.0, 12.2.3), 6 downgrades, `vue` and `devalue` unchanged, 32 edges outside. Still 4 left, through `nx`. |

**npm 12.2.3 refuses a lockfile-only fresh resolve here**, with `EALLOWREMOTE` on `@parcel/watcher-wasm`
2.6.0, which bundles `napi-wasm`. To read the bundled dependencies, npm unpacks the package
(`build-ideal-tree.js:1041`, `pacote.extract`), and pacote's check for the new `allow-remote` default
(`none` as of npm 12) refuses the registry tarball. npm's own description of the setting says tarballs on
the configured registry's host are still allowed, and the public registry was the one configured. A
project with only that dependency fails the same way, at the root and in a workspace. 11.21.3 resolves it,
and a real `npm install` of it on 12.2.3 succeeds, bundled `napi-wasm` included.

The npm 10 crash happens while building the tree, which a real install also does first. It wasn't run as
a real install.

## 5. Previewing an install

**The run's own install, replayed on each release** (`pre`'s lockfile with `post`'s manifests, the state
the run's `npm install` started from):

| npm | Direct left | Run's pins that don't land | Also |
|---|---|---|---|
| 11.13.0, the run's | 8 | the report's 5 pins, 6 copies | `post/` exactly, apart from 12 entries in `@babel/*`, `electron-to-chromium` and `rollup-plugin-visualizer` |
| 11.19.1 | 6 | `qs`, `node-forge`, `jsdom > undici` | `vue` 3.5.43 next to 3.5.44, `devalue` 5.9.4, 51 edges outside |
| 11.20.0, 12.2.3 | 6 | the same | `vue` 3.5.43 only, `devalue` 5.9.4, 55 edges outside |
| 10.9.9 | 11 | `qs`, `node-forge`, `jsdom > undici`, both `minimatch` copies | `nuxt` 4.6.2 stays hoisted, with 4.6.4 nested under two workspaces; `nuxt`, two `@nuxt/*` packages and `serialize-javascript` are still vulnerable |

The same manifests give a different tree on each release, and the replay on the run's own release
reproduced the real one.

**Upgrades alone differ too.** The same replay with `pre`'s overrides, so with the run's upgrades and none
of its new pins: 11.13.0, 11.19.1 and 12.2.3 hoist `nuxt` 4.6.4. 10.9.9 keeps the vulnerable 4.6.2 hoisted
and nests 4.6.4 under two workspaces. On 11.19.1 and 12.2.3, it's the run's pins, added in the same install,
that leave `nuxt` only nested.

**npm's own dry run doesn't preview the lockfile.** `npm install --dry-run --json` lists `add`, `change`
(from and to) and `remove`, with paths, and writes nothing. But it compares against `node_modules`, so it
needs an installed tree, and 11.19.1 prints text lines ahead of the JSON. With `--package-lock-only` added,
10.9.9, 11.13.0, 11.19.1 and 12.2.3 report no change even when a dependency's version changes. The same
command without `--dry-run`, run in a copy, writes the new version and applies the pin (checked on 12.2.3).

**Time**, with a warm cache: 4–35 s for the run's install, 15–68 s for a fresh resolve (five ran at once),
about 2 s for `npm update` of five names.

## 6. Which npm users and CI run

Each Node release bundles one npm (`nodejs.org/dist/index.json`). Against section 1's split:

| Node | Bundled npm | Measured here | Section 1 |
|---|---|---|---|
| 18, 20 (latest) | 10.8.2 | 10.8.2 | applies |
| 22 | 10.5.1–10.9.9 | 10.9.9 | applies |
| 24.0–24.19 | 11.3.0–11.17.0 | every minor | ignores (11.15–11.17: see section 2) |
| 24.20 and later | 11.19.0–11.21.3 | 11.19.1, 11.20.0, 11.21.3 | applies |
| 25 | 11.6.2–11.12.1 | every minor | ignores |
| 26.0–26.5 | 11.12.1–11.17.0 | every minor | ignores (11.15–11.17: see section 2) |
| 26.6 and later | 11.18.0–11.21.3 | every minor | applies |

The 2026-11-04 run used Node 24.16.0, which bundles npm 11.13.0. npm 12 ships only with Node 27 alphas so
far, and is otherwise installed on its own.

GitHub-hosted runners, from the images' READMEs on 2026-12-16: the default is Node 22.23.5 with npm 10.9.9
on Ubuntu 24.04 (`ubuntu-latest`), Ubuntu 22.04, Windows 2025 and macOS 15 arm64. For `actions/setup-node`,
Ubuntu 24.04 caches 24.22.3 (npm 11.19.1) and 26.13.1 (11.20.0). The others cache 24.23.0 (11.21.3), and
Ubuntu 22.04 also 26.14.0 (11.21.3). `setup-node` installs Node, not npm: with `check-latest: false`, the
default, it uses the cached release, and `packageManager` or `devEngines.packageManager` only turn its
cache on. npm itself enforces `devEngines.packageManager` (`onFail` defaults to `error`, npm 10.9.9 and
later).

This repo's CI matrix (Node 18 to 26 on `ubuntu-latest`) runs npm 10.8.2, 10.9.9, 11.19.1 and 11.20.0,
none of which ignores pins.

## What this changes

- `README.md`, "on npm 11 so does one the same install adds", and the comments at
  `src/vulnerabilities.js:401` and `:531` and `src/summary.js:195`, name npm 11 as a whole. The releases
  are 11.2.0–11.13.0, plus 11.15.0–11.17.0 on some trees.
- A table keyed on the npm release can explain a result but can't predict one. A lockfile-only install of
  the user's tree, with the user's npm, did. Stale pins need settling before any follow-up. A re-install is
  a route to preview, not advice to give.
- `PLAN_2026-12-16_os-and-npm.md` plans what the tool does with this: naming the release, previewing
  installs, settling stale pins first, and offering a re-install only as a previewed route.

## Limits

- One real tree, and only lockfile-only runs on it. Real installs can re-resolve a few more edges
  (`docs/2026-10-17-field-report.md`, F3).
- On the real tree, the registry cutoff is 2026-11-05. The small fixture's steps after its lock used the
  live registry.
- Advisories are the capture's, from 2026-11-05, not today's.
- One release per npm 11 minor (two for 11.14). Patch releases between them are assumed to match. npm 12 is
  12.2.3 only.
- The edge count can differ by one from the report's method: 43 here against its 44.
- macOS only, and Node v24.16.0 ran every npm, not the Node each one ships with.
- The scripts lived in a scratch directory and aren't committed.
