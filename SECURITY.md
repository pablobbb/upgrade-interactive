# Security policy

## Supported versions

Fixes land in the latest release only. Before reporting, check that the problem
still happens with the newest version on npm (`npx upgrade-interactive@latest`).

## Reporting a vulnerability

Report it privately through GitHub's
[private vulnerability reporting](https://github.com/pablobbb/upgrade-interactive/security/advisories/new)
(**Security** tab → **Report a vulnerability**). Please don't open a public
issue, discussion or pull request for it.

Include the version (`nui --version`, `node -v`, `npm -v`), what an attacker
controls, and the smallest steps that reproduce it. As with bug reports, don't
attach a whole lockfile: a dependency graph exposes internal package names and
private registry URLs, so redact freely.

## What counts

This tool reads your `package.json` and `package-lock.json`, queries the public
npm registry and its advisories endpoint (the one `npm audit` uses), writes the
versions you pick and any `overrides` back to `package.json`, and runs
`npm install`. Report privately anything that lets someone outside your control
abuse that, for example:

- registry or advisory data that makes the tool run commands, write outside the
  project, or write something other than the version you picked;
- a manifest or lockfile that does the same when the tool opens it;
- the tool exposing credentials, such as the tokens in your `.npmrc` that
  `npm install` reads.

These are ordinary bugs, so file them with the
[bug report template](https://github.com/pablobbb/upgrade-interactive/issues/new/choose):

- **A wrong verdict.** The tool reports an advisory as fixed when it isn't, or
  writes a pin npm doesn't apply. That leaves you exposed, but the advisory is
  already public, so a public report gives nothing away.
- **An advisory in your own project's dependencies.** Showing those is what the
  tool is for; report them to the affected package.
