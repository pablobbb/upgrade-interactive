# Changelog

## 2.4.1 — 2027-01-01

### Added

- **The project site's screenshot is now a live terminal.** It runs the real
  TUI in the browser on a demo project, with the same suggestion and audit code
  as the CLI, on fixed registry answers. ↑ ↓ ← →, `c` `r` `l`, `o`, `x`, Enter
  and Esc work as in a terminal, with a key bar on touchscreens. Enter prints
  the summary the CLI would, then stops short of writing anything. Without
  JavaScript, or until the demo has loaded, the page shows the screenshot.
- **The site's Agent / CI view runs the round trip too.** Each of its three
  commands has a Run button: `--json` writes plan.json into an editor, and
  `--apply` reads your edits back, with the CLI's own checks, refusals and
  result documents (`--json` optional). The last step writes package.json with
  npm install off, since a browser can't run npm, and shows the diff.

### Changed

- **The README is shorter.** It explains the `--json` / `--apply` round
  trip with the fields to edit and a table of exit codes, adds "Why not npm's own
  commands?", and leaves every plan field, refusal and warning to `nui --help`,
  which always matches the installed version. Notes is gone: what the picker
  already says on the row isn't repeated.
- **The override picker shows the entry to write** when a narrower key would
  spare already-safe copies: `add "minimatch@>=7": "11.0.4" to overrides by
  hand`, instead of pointing at the README.
- `--help` and the npm description credit yarn upgrade-interactive as the
  inspiration, without comparing the two, and the site no longer mentions it.
  The npm keywords drop `yarn` and `package-manager`, which suggested support
  the tool doesn't have, and add workspaces, CI and AI agents.
- **The README screenshot is a real frame of the TUI.** It used to be put
  together from the components by hand, which listed rows in an order the tool
  doesn't use, and labelled a moderate axios advisory as high. It is now drawn
  from the live demo's project after the same opening keys, with real
  advisories for axios, vitest and minimist.
- **An end-to-end suite runs `nui` in a real terminal** (`@microsoft/tui-test`)
  on CI, on Node 20 and newer. It covers the TUI's keys, what it writes, the
  install, the exit codes and the terminal it leaves behind, and agent mode run
  from a terminal, including `o` then Enter writing exactly what `--apply` writes
  for the same fix.

### Fixed

- **`--apply -` stops reading on Ctrl+Z then Enter on Windows**, as its hint
  says. A Windows console passes Ctrl+Z through as a character, so the run
  waited for the plan forever.
- **Enter submits right after the override picker closes on Windows.** Ink
  took the console out of raw mode and back between the picker and the list,
  and the next key was lost, so the list ignored Enter.
- **Ctrl+C aborts from inside the override picker too**, as Controls says. It
  did nothing until Esc had closed the picker.

## 2.4.0 — 2026-12-24

### Added

- **Agent mode: `--json`, `--apply` and `--dry-run`.** The tool needed a
  terminal for every run, so a script or an AI agent couldn't use it at all.
  `nui --json` now prints a plan: every upgrade, vulnerability and fix the
  picker offers, with what the picker shows about each (every advisory range,
  every copy a global pin moves, the route that needs no pin), and one editable
  field per item. `nui --apply <file>` (or `-` for stdin, which in a terminal
  says how to end the plan) recomputes the plan, accepts only choices the picker
  would offer, writes them with the same writer, runs `npm install`, and reads
  the lockfile back. It refuses a plan made against a different `package.json`
  or lockfile, an upgrade and a pin on one package, an upgrade an existing
  override cancels, and a scoped pin under a `parent@version` key when the plan
  upgrades that parent or pins it off that version, and writes nothing when it
  does. On a root dependency, any override other than `"$name"` cancels an
  upgrade, and a pin, which bumps the range, since npm rejects one that differs
  from the range. A pin already in `package.json` is installed and checked like
  a written one. It exits 3 when a pin didn't land or matched nothing, and 4
  when `npm install` failed. Under `--json` every result and error is a JSON
  document on stdout, with npm's output on stderr. The plan names the packages
  whose registry lookup failed (`unreachable`), so a missing package isn't read
  as "nothing new", nor a fix that couldn't be checked as "none". A plan with a
  byte-order mark, or in UTF-16 as Windows PowerShell 5.1 writes it, is read as
  well, and `--json` writes non-ASCII as `\u` escapes so the console's code page
  can't mangle it. In a workspace, a `"$name"` override counts as the root's
  range. A field of the other kind of fix (`version` on a scoped one,
  `dependents` on a global one) is refused rather than ignored. When npm leaves
  no `package-lock.json` to read, the result says nothing was checked
  (`install.checked` is false).
- **The report after `npm install` names a pin that matches nothing**: one under
  a `parent@version` key when no installed copy of the parent is at that version,
  as happens when the same run upgrades the parent. It used to go unreported.

- **The report after `npm install` names your npm release, and words the route
  by it.** For a pin npm didn't apply that lies outside what its dependents
  declare:
  - on a release whose `npm update` applies such a pin (10.8.2 to 10.9, 11.0 to
    11.1, 11.14, 11.18 to 11.21, 12.2), it says to run `npm update`;
  - on 11.2 to 11.13, whose `npm update` doesn't, it gives only the reinstall;
  - on 11.15 to 11.17, where it depends on the tree, and on any release not
    measured, it keeps the old "try `npm update`" wording.
- **In a workspace repo, the report says when the install applied an older
  override of yours** that wasn't in effect before, with how many copies moved to
  it. On npm 11.19.1 and later, an install can do that to a stale pin and leave
  two versions of the same package side by side.

### Fixed

- **An `npm install` killed by a signal counted as a success.** An out-of-memory
  kill or a CI timeout now fails the run, with 128 + the signal's number.
- **A vulnerable package the root lists only in `optionalDependencies` or
  `peerDependencies` gets no pin.** The tool wrote a top-level override, which
  npm rejects for a direct dependency (`EOVERRIDE`), so every later install
  failed. The row now says to edit that range by hand.
- **A pin on a root dependency no longer claims to move other copies.** It's
  written as a bump of the root's range, which moves only the root's copy, so
  the picker no longer warns about the other copies crossing a major, or offers
  a narrower key to spare them.
- **A pin whose range is already in `package.json` is installed and checked.**
  After a run with the install off, choosing the fix again wrote nothing and
  installed nothing. It's now listed as already present, like an override.
- **A chosen pin that is already an override survives a removal of the same
  override** in the same run. With a stale lockfile, the audit can call it unused
  and offer it as the fix at once; the removal used to win.
- `-w ""` (an unset variable) is an error, like `-w` with no value. It used to
  cover every workspace.
- **Windows: the tool couldn't start `npm install`.** It spawned `npm.cmd`
  directly, which Node has refused without a shell since its April 2024 security
  releases (18.20.2, 20.12.2 and 22). It now runs the `npm-cli.js` beside the
  first `npm.cmd` on `PATH`, so the npm your terminal runs, and goes through
  `cmd.exe` only when that `npm.cmd` is a shim with nothing beside it.
- **A CRLF `package.json` stays CRLF.** The tool kept a manifest's indentation
  and trailing newline but wrote every line ending as LF, so every line of a CRLF
  file changed.
- **The README blamed all of npm 11** for leaving a new override unapplied on a
  dependency the same install adds. Measured on every npm 11 minor, that's 11.2
  to 11.17, apart from 11.14.

### Changed

- **An unknown option, a stray argument, `-w` without a value, or `--dry-run`
  without `--apply` is now an error.** They used to be ignored, so a typo such
  as `--dryrun` could have written for real. `-h` still shows the help whatever
  else is on the line.
- **With no terminal, the error names `--json` and `--apply`.**
- The README and the site say what Range offers for an exact version: what `^`
  would allow, as yarn does, so for `0.2.3` the newest `0.2.x`. They used to
  say "the newest version your range allows".
- CI also runs on Windows and macOS, and on npm 11.13.0 and 12.2.3.
- The package's homepage on npm is now the project site,
  https://pablobbb.github.io/upgrade-interactive/, instead of the GitHub README.
- **The project site has a Human / Agent·CI switch.** The agent view shows the
  `--json` / `--apply` round trip and what each step does. Both views are in
  the page's HTML, so an agent reading it without running scripts sees both.

## 2.3.1 — 2026-12-15

### Fixed

- **`ws` is past GHSA-37g9-w4hg-h9qr, but a locked install needs
  `npm update ws`.** `ws` 8.0.0–8.22.2, which `ink` depends on, can be made to
  exhaust memory through unbounded automatic pong responses (high severity).
  `ink` accepts `ws ^8.18.0`, which already takes the fixed 8.23.0, so this
  release adds no override. One here wouldn't reach you anyway, since npm applies
  only the root project's `overrides`. Which `ws` you have depends on how you
  installed:
  - `npm i -g` resolves afresh, so installing this release gets a fixed `ws`. So
    does reinstalling any 2.x, and installs made since 2026-11-12 already have one.
  - As a dependency of a project with a lockfile, an older `ws` stays where it
    is when you upgrade to 2.3.1, because the range it has to satisfy hasn't
    changed. Run `npm update ws` in that project.

  Measured on npm 11.13.0.

### Changed

- **`semver` 7.8.6 or later is required**, up from 7.8.5. It picks up 7.8.6's
  rewrite of how whitespace inside a range is trimmed, which now uses a scanner
  rather than a regular expression.

## 2.3.0 — 2026-11-29

### Added

- **After `npm install`, the run says what didn't land.** The tool used to run
  `npm install` and stop. In a workspace project npm can leave a pin it was just
  given unapplied, and the run ended as if it had worked: in one real run, 5 of 12
  new pins never reached the lockfile, and the user found out from a separate
  `npm audit` (`docs/2026-11-04-field-report.md`, F1). The tool now reads the
  lockfile npm wrote and names:
  - each pin with copies still below it, and what their dependents declare;
  - the way to land it: for a pin inside those ranges, delete it and run
    `npm update <pkg>`; outside them, try `npm update`, which applies it on some
    npm releases, and otherwise a full reinstall;
  - older overrides not in effect, which both of those can also apply. On that
    run, a reinstall would have moved `devalue` back a major;
  - what the run's audit flagged that the lockfile still has, and why it's left.

  Measured on npm 10.9.9, 11.9.0, 11.13.0 and 12.2.0. Which pins land depends on
  the release, so the tool reads what happened rather than predicting it. A copy
  that lands *above* its pin, as `npm update` does on npm 11, isn't reported.
  Nothing new is run. The same report replaces the fixed
  `rm -rf node_modules package-lock.json && npm install` hint that a workspace
  project got when every accepted pin was already in `package.json`.
- **A row that needs no pin says so.** When every dependent's newest in-range
  version is already safe, the row's hint adds `or run npm update <pkg>`. In that
  run, 7 of the 12 pins written needed no override, and the next run called 4 of
  them unneeded (F4). The hint is left out while one of your own overrides holds
  the package. `o` still writes a pin; staging the update instead is planned for v3.

### Changed

- **The override picker never starts below your own pin.** On a row still
  flagged after a run, `o` offered the oldest safe version first, so accepting it
  rewrote a safe pin downward: in one real run's next step, `qs` 6.17.1 would have
  become 6.16.1, and npm still left 6.16.0 in place
  (`docs/2026-11-04-field-report.md`, F5). The global picker now offers nothing
  below an existing top-level pin that is verified safe. Accepting the default on
  such a row finds the pin already present, and the run says what lands it. This
  changes what `o` writes on that row. The row's "fixed in" column is unchanged.
- **Latest no longer offers a downgrade.** npm's `latest` dist-tag can be older
  than what a declared range already allows, for example when a newer release
  line is published under another tag, as `electron-builder`'s `v26` was. The
  Latest column showed that older version, and `l` would write it. yarn behaves
  the same way, so this is a deliberate divergence. A package with nothing newer
  now drops out of the list, as the README already said it would.

### Fixed

- **Every "Overrides not in effect" row can be scrolled to.** Those rows can't
  take focus, and the list only scrolled with focus, so on a short terminal the
  ones below the window never rendered. At 24 rows, one real run's next session
  would have shown 4 of 12, and none of the pins that run wrote
  (`docs/2026-11-04-field-report.md`, F6). From the last row focus can reach, `↓`
  now scrolls the rest into view and `↑` scrolls back.
- **A global pin that leaves dependents' majors now says so.** When no
  dependent could be pinned in its own range, `o` fell through to a global pin
  and offered it as a plain list of versions. In one real run, a pin to
  `minimatch` 11 moved `eslint`'s `minimatch@3`, which the advisory doesn't
  affect, and five `eslint-plugin-react` rules then threw when configured
  (`docs/2026-11-04-field-report.md`, F3). The global picker now warns for the
  version under the cursor:
  - how many dependents it takes past the major they declare;
  - which of them are already safe and would move too;
  - for those, a narrower key to write by hand, such as `"minimatch@>=7"`.

  The staged row keeps the count. What `o` writes doesn't change: on that run the
  pin also fixed ten vulnerable copies, so it's still offered.
- **A blocked row names the overrides that hold the vulnerable version, and the
  way out.** When the tool refused to write new per-dependent pins (npm keeps
  only one of two identical `parent@version` pins), the row said no fix could be
  written. That held even when the cause was the user's own overrides pinning the
  vulnerable version, and a safe version sat inside every dependent's range. The
  row now names those overrides and says to remove them, then run
  `npm update <pkg>`. With nothing to remove, it suggests `npm update <pkg>`
  directly. Both steps are needed: measured on npm 10.9.9 and 11.13.0,
  `npm update` honours the pins it is left with, and `npm install` alone keeps
  the locked version. The tool still writes nothing for these rows
  (`docs/2026-10-17-field-report.md`, F1).
- **A refused pin's reason names the right key.** `npm would ignore a pin beside
  "minimatch@5.1.9"` read as if an existing key were in the way, when the clash
  was between two pins the tool itself was proposing and no such key existed.
  Such a refusal now names both proposed pins and the version they share. An
  existing key is called "your override".
- **A partial fix shows as partial.** Per-dependent pins covering only some of
  the vulnerable dependents read `→ 2 scoped pins`, like a full fix. The row now
  adds how many dependents are still vulnerable.

## 2.2.0 — 2026-10-12

### Added

- **Overrides that aren't in effect are now detected and reported.** npm applies
  `overrides` at resolution time, so a pin added after its lockfile entry was
  resolved can sit in `package.json` doing nothing — the installed version still
  satisfies its dependent's range, and npm never revisits it. The audit read the
  un-overridden version, flagged it, and then wrote nothing when the user
  accepted the fix, because the pin was already there. That combination reported
  "no effective changes" to someone who had just accepted a security fix and was
  still vulnerable.

  Such overrides now appear read-only under **Overrides not in effect**, showing
  the pin against what the lockfile actually has, and accepting an
  already-present pin now says so explicitly instead of reporting nothing. They
  are also never offered for removal any more: the "is this override still
  needed?" analysis reads the installed tree, and for an unapplied override that
  tree reflects a resolution the pin had no part in — so both `dead` and
  `redundant` were unsound verdicts.

  Only workspace projects are warned. Measured against npm 11.13.0
  (`docs/2026-08-26-spike-reresolve.md`): a standalone project applies the new
  mandate on its next `npm install`, which the tool runs itself whenever the run
  writes anything. A workspace project reports `up to date` and keeps the old
  version, and neither `npm update <pkg>` nor `npm audit fix` fixes that — both
  resolve to the newest version in range and ignore what the override mandates.
  The tool reports the state rather than acting, because the only reliable fix
  (`rm -rf node_modules package-lock.json && npm install`) re-resolves every
  dependency in the project.

  Known gap: version-scoped override keys (`"brace-expansion@2"`) are not parsed
  yet, so an unapplied pin written that way is not detected. Tracked separately.

### Fixed

- **Scoped pins no longer change a dependent's already-safe copies.** When a
  dependent was installed at several versions and only one of them needed a fix,
  the pin was written under the bare dependent name, which npm applies to every
  version of it. In the measured case, `"minimatch": { "brace-expansion":
  "1.1.12" }` also moved `minimatch@9.0.9` — which declares `^2.0.2` and already
  had a safe `2.1.4` — down to `1.1.12`. Pins are now keyed `minimatch@3.1.5`
  whenever the dependent has several installed versions.

  Such a key has a side effect that isn't guarded yet: on a fresh resolve (no
  lockfile, or the `rm -rf node_modules package-lock.json` reinstall above), npm
  also pins the dependent itself to the key's version wherever a declared range
  admits it. On every npm measured, a `minimatch@3.0.4` key moved `glob`'s
  `minimatch` from 3.1.5 down to 3.0.4
  (`docs/2026-10-11-spike-override-keys.md`).

  **If you accepted a scoped pin with 2.1.0 or earlier**, check `overrides` for
  bare dependent keys like the one above. This release doesn't flag pins written
  that way, because the tree they produce no longer looks vulnerable. Replace the
  key with `"<dependent>@<version>"` for the copy that needed the fix, then run
  `npm install`.

- **Safe versions are checked against their own advisories.** A version that
  fixed the reported advisory was offered even when a different advisory
  affected it, because the audit only looked up advisories for installed
  versions. Candidate versions are now audited too. If that check can't
  complete, the package stays listed with the network warning and no pins are
  offered rather than unverified ones.

- **Version-qualified overrides are no longer offered for removal.** A key such
  as `"concat-map@0.0.1"` was looked up as a package name, found nowhere in the
  tree, and flagged as unused — even while npm was actively applying it. Only
  bare top-level keys are judged now; qualified ones are left alone.

- **Pins that npm would ignore are refused.** npm doesn't pick the more specific
  of a bare `"glob"` key and a `"glob@7.2.3"` key: it applies one and ignores the
  other. Measured on npm 9.9 through 12.2, a `glob@7.2.3` pin written after an
  existing `glob` override changed nothing — yet the tool reported it applied
  and, on the next run, said `npm install` would fix it.
  Such pins are no longer offered; the picker lists the dependent as left alone,
  and `o` is refused with a note when no other dependent can be pinned. If pins
  staged in one run would create the mix between themselves, nothing is written
  and the error says which keys collide.

- **Scoped pins that npm would reject are refused.** A `glob@7.2.3` key also
  pins `glob` itself, so `npm install` fails with `EOVERRIDE` when the root
  declares `glob` as `^7.2.0` — a common setup the tool wrote such keys for
  (measured on npm 9.9 through 12.2). These pins are now refused like the
  bare/qualified clash above, and the picker says why.

- **Scoped pins that npm would drop are refused.** Since npm 11.12, two
  `parent@version` keys for one parent both take effect only when they pin some
  shared package to versions that don't overlap; otherwise npm silently drops
  the hoisted copy's pins. On npm 11.13, two `minimatch` copies pinned to
  `brace-expansion@2.1.7` left one on the vulnerable `2.0.1`, and a pin beside
  another key for a different package was dropped the same way. Such pins are
  now refused too — also on older npm, where they happen to apply, since a
  lockfile may be regenerated by any npm. Older releases have a gap of their
  own that isn't guarded yet: npm 11.1 and earlier drop the hoisted copy's pin
  when two keys pin *different* versions and the parent is also a root
  dependency (`docs/2026-10-11-spike-override-keys.md`).

- **Pins no longer silently change another copy of the parent.** npm matches a
  `parent@version` key against the range each dependent declares, not the
  version it resolved to. Measured on npm 11.13 through 12.2, a
  `minimatch@3.0.4` pin also changed `glob@7.1.6`'s own `minimatch@3.1.2`,
  which glob reaches through `^3.0.4` — a downgrade whenever the chosen fix is
  older than what that copy had. The picker now offers only fixes that are
  harmless for every copy a pin reaches (inside that copy's range, and no
  downgrade), and refuses the pin when none are.

- **A scoped pin and a top-level pin on the same package no longer overwrite
  each other.** Pinning `picomatch` under `vite` and pinning `vite` itself both
  write to `overrides.vite`, and the second pass replaced the first's work
  whenever the scoped pin was written first — which is the order the audit
  displays them in. The package's own pin now goes under npm's `"."` key beside
  its scoped children, so both survive. Removing an unused override that has
  since gained a scoped child drops only the override itself, for the same
  reason.

- **The post-run summary can no longer report an override the file does not
  have.** It was built from what the writer intended rather than from the
  result, so a lost write was reported as applied. The two are now reconciled
  before `package.json` is written, and a mismatch fails the run instead of
  being reported as a success.

- **Status icons no longer overlap the text next to them.** Ink advances one
  column for a Basic-Multilingual-Plane emoji, so on a terminal whose font
  substitutes emoji for `⚠`, `✔` and `ℹ` — drawing them two columns wide — each
  bled into the cell beside it and the row read as stretched. Terminals that
  honour those characters' default text presentation drew them narrow and showed
  no problem, which is why the fault appeared on some machines and not others.

- **The `Current` / `Range` / `Latest` headings line up with the versions under
  them.** The heading row reserved 50 columns before its first cell where a row
  spends 49 reaching its first version, so every label sat one column to the
  right of its data. The extra column also made the header 101 columns wide
  against a row's 98, so on a 100-column terminal the header alone was shrunk to
  fit and the gaps between headings went uneven as well.

### Changed

- **The status icons are now plain text symbols — `▲`, `✓` and `ⓘ`.** Emoji can
  be laid out correctly by pinning them with a `U+FE0F` variation selector, but
  the result is a fixed-colour glyph that ignores the row's colour and outweighs
  the text it annotates. The text symbols are one column, measured correctly, and
  take the `color` prop, so a warning is red or yellow with its severity instead
  of a constant yellow lozenge.
- **Every glyph the TUI draws is defined in `src/icons.js`** — the cursor,
  column markers, arrows and separators as well as the status icons, each named
  for its role rather than repeated as a literal across components.
  `test/unit/icons.test.mjs` asserts the whole set is single-code-point,
  one-column and non-emoji, so the class of bug above cannot come back unnoticed.

## 2.1.0 — 2026-08-09

### Added

- **The override pickers scroll.** Both overlays rendered every row
  unconditionally. The candidate list is every published version at or above the
  current one, so a long-lived package pushed its versions past the bottom of the
  screen with no way to reach them; the scoped picker had the same problem across
  its list of dependents. Both now window like the main list and report what is
  hidden above and below. An open overlay also gives its height back to the list
  behind it — on a 30-row terminal, opening a picker used to take the frame from
  28 lines to 64, scrolling its own title off the screen.

### Fixed

- **`←` / `→` no longer park the marker on a column the package doesn't offer.**
  From Range on a row with no Latest, `→` moved the marker into the empty cell;
  on `Enter` the row was then dropped, silently losing the Range pick. The arrows
  now stop at the last column that exists.
- **Bulk `r` no longer stages a major on a row that offers no Range.** It set the
  Range column unconditionally. The bulk keys now fall back *downwards* — `l`
  takes Range when there is no Latest, and `r` leaves a package on Current rather
  than staging a major it never offered.
- **A package an override already pins to a safe version is no longer flagged
  again.** The versions its dependents would fall back to if the pin were removed
  were being fed into the same set that decides which packages are vulnerable, so
  a correctly-pinned package reappeared under "Override to a safe version",
  labelled with a version installed nowhere in the tree. Those fallback versions
  are still computed, but only to decide whether the pin is still needed.

## 2.0.1 — 2026-08-08

### Fixed

- **`workspaces` patterns with a `*` inside a path segment now expand.**
  `packages/*-api` or `apps/web-*` were treated as literal directory names, so
  they matched nothing — and because a `workspaces` field that expands to no
  workspaces is indistinguishable from not having one, the tool silently ran as
  a single-manifest project instead of saying so. A bare `packages/*` was
  unaffected.
- **`-w <path>` now matches on Windows.** The filter was compared against
  `path.relative`'s output, which uses `\` there, so the documented
  `-w packages/api` exited with `No workspace matches`. Workspace paths are now
  POSIX-separated everywhere they are used as an identity or shown on screen,
  and a `-w` value is matched regardless of separator or a trailing slash.

### Notes

- The `--help` text now carries `-w` examples for both the path and the
  package-name form, matching the README.

## 2.0.0 — 2026-08-07

npm workspaces support. **The version is a major because the default set of files
the tool reads and writes changed** — read [Breaking](#breaking) before upgrading
if you use it in a monorepo.

A repository with no `workspaces` field is unaffected by everything below. It
loads exactly one `package.json`, renders no workspace headings, and behaves
exactly as 1.4.1 did.

### Breaking

- **Workspace manifests are now in scope by default.** In a repo whose root
  `package.json` has a `workspaces` field, the tool reads and writes the root
  *and every workspace* manifest. 1.4.1 only ever touched the single
  `package.json` in the current directory. Pass `--no-workspaces` for the old
  behavior.
- **Running from inside a workspace now operates on the whole repo.** From
  `packages/api`, 1.4.1 read `packages/api/package.json` and nothing else; 2.0.0
  walks up to the project root and treats the run as covering the repo. This is
  the same change as above seen from a different directory.
- **The `upgrade-interactive` config block is read from the root manifest only.**
  A workspace's own block is ignored. Each setting it holds (`install`, `audit`,
  `section`) describes the run, and one run does one install, one audit and one
  rendering — a per-workspace value has nothing to apply to. When an ignored
  block would have changed the run, the tool now names it:

  ```
  ⓘ ignoring "upgrade-interactive" in packages/api/package.json (install) — settings come from the root package.json
  ```

- **`npm install` runs at the project root**, not the current directory. npm
  workspaces share the root lockfile, so a per-workspace install was wrong.

### Added

- `-w, --workspace <name>` — limit the run to matching workspaces; repeatable,
  matches package name or path. A value matching nothing is an error rather than
  an empty list, and it cannot be combined with `--no-workspaces`.
- `--no-workspaces` — load only the root `package.json`, ignoring any
  `workspaces` field.
- Each workspace gets its own section in the list (root first) and its own group
  in the post-run summary. `--no-section` still collapses the inner field
  grouping.
- Vulnerability rows carry provenance across workspaces: a package used by
  several workspaces is staged as an override once, from one row, and the other
  rows say where it lives.
- Audit-derived override sections show a loading state instead of appearing
  fully-formed once the audit resolves.

### Notes

- `overrides` are always written to the root manifest, because that is the only
  place npm honors them.
- A vulnerable package whose workspaces declare *different* ranges cannot be
  fixed by any single `overrides` entry — npm keys overrides by position in the
  dependency graph, and there is no key meaning "this workspace only". Those rows
  refuse the pin and explain why; upgrade each workspace's own row instead. This
  holds under `--no-workspaces` too, since narrowing what you edit doesn't change
  what's installed.
- The `workspaces` glob supports literal paths, `*`, trailing `**` and `!`
  exclusions — a subset of npm's patterns.
- No bug fixes are listed for this release: every fix on the way to it was to
  code that ships here for the first time, so nothing that worked in 1.4.1 was
  broken and repaired.

## 1.4.1 — 2026-07-24

### Added

- `--install` as an explicit on-switch, so every toggle can now be forced either
  way from the command line rather than only turned off.
- `NUI_INSTALL`, completing the environment-variable set, and `install` as a
  `package.json` config key.

### Changed

- All three toggles resolve through one shared implementation
  ([`src/flags.js`](src/flags.js)), so `--install`, `--audit` and `--section`
  follow identical precedence: flag → env var → `package.json` config → default.
  `--install` previously had no on-switch, no env var and no config key.

## 1.4.0 — 2026-07-23

### Fixed

- Pinning a *direct* dependency now bumps its declared range instead of writing
  an `overrides` entry npm rejects (`EOVERRIDE`, "conflicts with direct
  dependency"). The written manifest could fail to install.
- An override staged for addition is no longer clobbered by a removal staged for
  the same package name in the same run.

## 1.3.0 — 2026-07-04

### Added

- Compound ranges (`>=1.0.0 <2.0.0`, `1.x || 2.x`, `1.0.0 - 2.0.0`) are now
  offered upgrades, collapsed to a caret — they have no single modifier to
  re-apply. They were previously skipped.

## 1.2.1 — 2026-07-03

### Fixed

- `bin` paths normalized (`npm pkg fix`).

## 1.2.0 — 2026-07-03

### Added

- Per-parent scoped override pins: when copies of a vulnerable package need
  different safe versions, each is pinned under its own parent rather than
  forcing one global version on the whole tree.
- Override keys disambiguated by `parent@version` when one parent name needs
  different child versions for different installed copies of itself.
- Overrides split into their own list section, with a current → fixed column.

## 1.1.0 — 2026-07-02

### Added

- Vulnerability warnings from `npm audit`: affected rows show severity and a CVE
  link, and `o` pins the package to a safe version via npm `overrides`.
- `x` stages removal of an override no longer needed because the dependency
  tree moved past it.
- `--audit` / `--no-audit` and `--section` / `--no-section`, the `NUI_AUDIT` /
  `NUI_SECTION` environment variables, and the `upgrade-interactive`
  `package.json` config block.

### Fixed

- The audit effect no longer re-runs in an unbounded loop.

## 1.0.0 — 2026-07-01

Initial release: the interactive TUI over `dependencies` and `devDependencies`,
offering a **Range** and a **Latest** candidate per package (both re-formatted
with your existing `^` / `~` / exact modifier), per-package selection, `c` / `r` /
`l` to select a column for every package at once, version diffs colorized by bump
size, and `--no-install` to write `package.json` without installing.

---

Entries for 1.0.0 – 1.4.1 were reconstructed from the git history after the fact.
1.0.0 landed as a single squashed commit, so its entry describes the code at that
tag rather than a commit-by-commit record.
