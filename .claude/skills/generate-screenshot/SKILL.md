---
name: generate-screenshot
description: Regenerate assets/screenshot.png, the terminal-window image at the top of the README and the project site. Invoke when the TUI's appearance changes — icons, colours, column widths, section layout, prompt text — or when the screenshot no longer matches what the tool renders. Also covers changing which packages the demo screen shows, which is the site's live demo project too.
---

# Regenerate the README screenshot

`assets/screenshot.png` is the first thing anyone sees. It is **not** a terminal
capture: it is a frame of the real `App`, rendered on the site's demo project,
so it cannot drift from what the tool renders, and it comes out byte-stable
regardless of the machine, terminal or installed fonts. It is also the first
frame of the live demo on the project site, which swaps in for it, so the two
must stay the same screen.

## Run it

```sh
node .claude/skills/generate-screenshot/make-screenshot.mjs
```

That overwrites `assets/screenshot.png` in place. Then **look at the result**
before committing — read the PNG back and compare it against what you changed.

Options:

| flag | effect |
| --- | --- |
| `--check` | print the rendered text frame and the dimensions, write nothing |
| `--out PATH` | write the PNG somewhere else |
| `--svg PATH` | also keep the intermediate SVG |

Use `--check` first when you've edited the fixture — it shows the layout as text,
which is far quicker to iterate on than looking at images.

## How it works

1. `fixture.mjs` renders the real `App` through `ink-testing-library` on the
   demo project in `site/demo/` (`project.json` and `registry.json`, wired up by
   `data.js`, the same session the live demo runs). It waits for the list and
   the audit to load, then presses `OPENING_KEYS` from `data.js`, as the live
   demo does. Rows, sections, version-diff colours and audit lines are all what
   the tool prints.
2. `FORCE_COLOR=1` (the script sets it) gives 16-colour ANSI. The script also
   marks stdout as a TTY, so advisory links render as OSC 8 (text only, as a
   terminal shows them) however the script is run.
3. `make-screenshot.mjs` parses that ANSI into styled spans and emits an SVG
   "terminal window". The palette, the **9px character cell and 20px line**, the
   935px width and the parser live in `site/demo/ansi.js`, shared with the live
   demo. Inverted spans become a filled rect with the background colour punched
   out of it.
4. Chrome (headless, `--force-device-scale-factor=2`) rasterizes the SVG. The
   committed image is 1870×1224, exactly 2× the 935×612 SVG. If the height
   changes, update the `<img>` `width`/`height` and `aspect-ratio` in
   `site/index.html` to match.

Chrome is found automatically on macOS and common Linux paths; override with
`CHROME=/path/to/chrome`.

## Changing what it shows

Change the demo project, which changes the live demo too:

- `site/demo/project.json`: the package.json and a minimal lockfile. The lockfile
  decides the audit sections (a transitive vulnerable package lands in "Override
  to a safe version", an override nothing depends on in "Unused overrides").
- `site/demo/registry.json`: the versions each package has and its advisories.
  Use real published versions and real advisories, with their real severity and
  range: the image is public.
- `OPENING_KEYS` in `site/demo/data.js`: the selections and the focused row.

`npm run test:unit` fails if the registry fixture lacks an answer the code asks
for (`test/unit/demo-fixture.test.mjs`). Keep the package set stable unless
there's a reason to change it — swapping the example packages every time makes
the README look churny.

The height follows the line count automatically, so adding rows is safe. The
width is fixed at 100 columns, which is what `ink-testing-library` reports and
what the layout is tuned for.

## Gotchas

- **Every glyph must be one column wide.** The SVG places text on a 9px grid, so
  a two-column glyph lands at the wrong x here exactly as it would in a real
  terminal. This is the same invariant `src/icons.js` documents and
  `test/unit/icons.test.mjs` enforces — if you added an icon, run the unit tests
  before regenerating.
- **The screenshot goes stale silently.** Nothing fails when the image no longer
  matches the code. It has drifted twice already. If a change alters the TUI's
  appearance, regenerate in the same commit.
- **Don't hand-edit the PNG or the SVG.** Change the demo project or the
  components and re-run; the whole point is that the image is derived.
- The image renders the tool's *current* icons and layout. If `README.md`
  describes an icon in prose (there's a `▲` on the vulnerability line), check
  the two agree.
