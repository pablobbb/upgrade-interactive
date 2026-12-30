<!--
One concern per PR. CI runs the tests, the type check and the sensitive-data
scan; the boxes below cover what it can't. See CONTRIBUTING.md.
-->

## What and why



## Does this change what the tool writes to `package.json`?

<!-- No / Yes: what changes. Mistakes there are silent and permanent. -->



## Checklist

- [ ] README matches the new behavior (**Flags**, **Controls**, **What it does**, **Workspaces**, **Scripts and AI agents**), and `src/cli.js --help` agrees with it. If nothing user-visible changed, say so here.
- [ ] `CHANGELOG.md` updated, if anything user-visible changed.
- [ ] A change to the manifest writer is tested with both insertion orders (scoped pin first, and top-level pin first).
- [ ] No other project's name anywhere: code, docs, tests, fixtures, commit messages, this description.
