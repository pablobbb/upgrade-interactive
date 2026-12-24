#!/usr/bin/env node
import React from 'react';
import { render } from 'ink';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { App } from './components/App.js';
import { loadProject, applyProject } from './package-file.js';
import { loadInstalledVersions } from './lockfile.js';
import { resolveToggles, parseWorkspaceOptions, parseCliArgs } from './flags.js';
import { runNpm } from './npm.js';
import { asciiJson, buildReport, reportToPlan, stringifyPlan } from './report.js';
import { applyPlan, inspectInstall, exitCodeOf, decodePlanText, PlanError, RESULT_SCHEMA, UNCHECKED_NOTE } from './plan.js';
import { INFO } from './icons.js';
import {
  formatSummary, formatIgnoredConfigNote, ignoredConfigText, headlessConfigKeys, formatUnreachableNote,
  formatInstallFailure, stdinPlanHint, formatInstallCheck, formatStaleApplied, isMonorepoProject, manifestPathsOf,
} from './summary.js';

/**
 * @import {
 *   CliArgs, InstallCheck, LockPackages, OverrideSpec, Overrides, Project, ResultDocument, StaleOverrideApplied,
 *   Vuln, WrittenOverride,
 * } from './types.js'
 */

/**
 * @typedef {{
 *   type: 'submit',
 *   selections: Map<string, string>,
 *   overrides: Record<string, OverrideSpec>,
 *   removals: string[],
 *   vulns: Map<string, Vuln> | null,
 * } | { type: 'abort' }} TuiResult
 *   How the interactive session ended. `vulns` is the audit the session showed.
 */

const e = React.createElement;
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const HELP = `
upgrade-interactive (nui)

An interactive dependency upgrader for npm projects, inspired by yarn's
"upgrade-interactive" (Yarn Berry / Yarn 4).

Usage
  $ npx upgrade-interactive [options]

Options
  --install       Run "npm install" after writing changes (default: on)
  --no-install    Update package.json only, skip running "npm install" afterwards
  --audit         Flag vulnerable packages (default: on)
  --no-audit      Skip the vulnerability check (no advisory network calls)
  --section       Group the list into Dependencies / Dev dependencies / Overrides (default: on)
  --no-section    Show one flat list instead
  -w, --workspace <name>   Limit to matching workspace(s); repeatable, matches package name or path
  --no-workspaces          Only the root package.json (ignore any "workspaces" field)
  --json          Print the plan as JSON and write nothing (no terminal needed);
                  with --apply, print the result as JSON
  --apply <file>  Apply an edited plan; - reads it from stdin (no terminal needed;
                  in one, end it with Ctrl+D, or Ctrl+Z then Enter on Windows)
  --dry-run       With --apply: check everything, write nothing, install nothing
  -h, --help      Show this help message
  -v, --version   Show the version number

An unknown option is an error, and so are an argument that isn't an option, -w
without a value (or with an empty one), --dry-run without --apply and --apply
given twice, so a typo can't change what a run writes.

Install, audit and sectioning are on by default. Persist a preference either way
with the NUI_INSTALL / NUI_AUDIT / NUI_SECTION environment variables, or a
package.json config block:

  "upgrade-interactive": { "install": false, "audit": false, "section": true }

Precedence: command-line flag > environment variable > package.json config > default (on).

In an npm workspaces repo (a root "workspaces" field) the root and each workspace
are shown as their own section, and each package's range is written to its own
manifest; "overrides" are always written to the root. The config block above is
read from the root manifest only — a workspace's own block is ignored, and you
get a note when that changes the run. Use -w to focus on particular workspaces,
or --no-workspaces for the root manifest alone.

  $ npx upgrade-interactive -w packages/api      # by path
  $ npx upgrade-interactive -w @acme/web         # by package name
  $ npx upgrade-interactive -w packages/api -w @acme/web

A -w value that matches no workspace is an error listing what didn't match, as is
combining -w with --no-workspaces.

Scripts and AI agents
  $ nui --json > plan.json            # every upgrade and fix; writes nothing
  $ nui --apply plan.json --dry-run   # check the edited plan
  $ nui --apply plan.json             # write, npm install, read the lockfile

  An unedited plan writes nothing. Edit only these fields:
    packages[].choice                 "current", "range" or "latest"; an option
                                      that is null isn't offered. "range" is the
                                      newest version the range allows; for an
                                      exact version, the newest a ^ range would
                                      allow, as yarn does
    vulnerabilities[].apply           true writes the pin o would stage, with
    vulnerabilities[].version         one of versions[] (fix "global"), or
    ...dependents[].version           one of that dependent's candidates[] (fix
                                      "scoped": every listed dependent is pinned,
                                      none can be left out); "blocked" and "none"
                                      offer no pin, and say why in reason. Both
                                      start at the picker's default: the lowest
                                      safe version for a global pin, the newest
                                      candidate for each dependent. A global pin
                                      rewrites an override already pinning that
                                      package. Setting the other kind's field
                                      is refused
    vulnerabilities[].route.remove    true deletes the overrides the route lists
    unusedOverrides[].remove          true deletes that unused override ("dead":
                                      nothing depends on the package any more;
                                      "redundant": without it, what npm would
                                      install has no known advisory)
  The plan removes no other override: edit those in package.json by hand.
  The rest informs the choice: advisories[].ranges (every vulnerable range),
  versions[].moves (each copy a global pin governs: alreadySafe; crossesMajor,
  the pin takes or keeps it past the major its dependent declares; lowers),
  narrowerKey (a key to write by hand that spares safe copies), unreachable
  (packages whose registry lookup failed this run: missing from packages, fix
  "none" because no version could be checked, or an override left out of
  unusedOverrides because it couldn't be judged),
  packages[].override (a pin an override already holds), untouched[] (copies a
  scoped fix leaves alone, and why), overridesNotInEffect[] (overrides in
  package.json the lockfile doesn't reflect: not unused, and not removable
  here), notes[] (anything else the run noticed).

  apply only writes a pin. A route is a fix that needs no pin: leave apply false,
  set route.remove when route.removeOverrides lists pins, and run route.run
  yourself after --apply. --apply never runs it. route.run is npm update: it
  moves every copy of the package to the newest version its dependent declares,
  already-safe copies included, and within their ranges.

  Two passes: apply the upgrades, then run --json again before choosing fixes,
  so no pin is written for something an upgrade already fixed. With one pass
  only, --dry-run's warnings name the pins an upgrade in the plan may make
  unneeded.

  --apply recomputes the plan and refuses it, writing nothing, when package.json
  or package-lock.json changed since --json, when the audit can't run and the
  plan has a fix or a removal, when a chosen option's value moved, when a
  choice isn't offered, for an upgrade and a pin on one package, for an upgrade
  an override in package.json cancels (in effect or not: on a root dependency,
  any override other than "$name", and a key such as "foo@^1" that covers the
  new range, since npm rejects one that differs from the range; a pin there
  bumps the range, so the same goes for it; in a workspace, "$name" counts as
  the root's range), and for a scoped pin under a
  "parent@version" key when the plan upgrades that parent, or pins it off that
  version (a bare parent key is fine). It warns, and goes on, about a pin an
  upgrade or another pin in the plan may make unneeded, and about a pin and a
  removal on one override (the pin wins).
  -w, --no-workspaces and --audit come from the plan, so --apply refuses them.
  A dry run can't tell whether npm will apply a pin; only the install shows that.
  A pin already in package.json, as an override or as a root dependency's
  range, is installed and checked like a written one.
  A plan with a byte-order mark, or in UTF-16 as Windows PowerShell 5.1 writes
  it, is read as well, and --json writes non-ASCII as \\u escapes, which the
  console's code page can't mangle.

  Exit codes for --apply: 0 written, and every pin landed, or the install is
  off (install: null), or npm left no package-lock.json to read
  (install.checked: false), so nothing was checked; 1 refused or failed,
  nothing written; 3 installed, but a pin didn't land (install.notLanded, with
  each pin's route) or matched no installed package (install.unmatched); 4 npm
  install failed, was killed, or couldn't start, after writing or for pins
  already in package.json (npm's code in install.code, 128 + the signal's
  number when it was killed, null when it couldn't start).
  --json exits 0 whatever the plan holds.
  Under --json, stdout carries only the JSON document, errors included, and npm's
  output goes to stderr.

Controls (inside the interactive UI)
  <up>/<down>     select a package; past the last one, scroll the read-only
                  rows below it
  <left>/<right>  select which version to apply (Current / Range / Latest);
                  columns a package doesn't offer are skipped
  c / r / l       select all packages' Current / Range / Latest column at once;
                  a package missing that column falls back to a lower one
  o               pin a vulnerable package to a safe version (override, or a
                  range bump for a direct dependency) (audit mode)
  x               remove an existing override that's no longer needed (audit mode)
  <enter>         apply the selected upgrades (and run npm install)
  <ctrl+c> / esc  abort without changing anything
`;

async function main() {
  const args = process.argv.slice(2);

  /** @type {CliArgs} */
  let cli;
  try {
    cli = parseCliArgs(args);
  } catch (err) {
    fail(`${/** @type {Error} */ (err).message}. Run nui --help for the options.`, args.includes('--json'));
    return;
  }

  if (cli.command === 'help') {
    process.stdout.write(HELP + '\n');
    return;
  }

  if (cli.command === 'version') {
    const pkgRaw = await readFile(path.join(__dirname, '..', 'package.json'), 'utf8');
    process.stdout.write(JSON.parse(pkgRaw).version + '\n');
    return;
  }

  if (cli.command === 'report') return runReport(args);
  if (cli.command === 'apply') return runApply(args, cli);

  if (!process.stdin.isTTY) {
    process.stderr.write(
      'upgrade-interactive requires an interactive terminal (TTY).\n' +
        'For scripts and AI agents: nui --json prints a plan, and nui --apply <file> applies it. See nui --help.\n'
    );
    process.exitCode = 1;
    return;
  }

  const cwd = process.cwd();
  const { workspaces, filter } = parseWorkspaceOptions(args);
  let project;
  try {
    project = await loadProject(cwd, { workspaces, filter });
  } catch (err) {
    process.stderr.write(`${/** @type {Error} */ (err).message}\n`);
    process.exitCode = 1;
    return;
  }

  const config = project.root.json['upgrade-interactive'];
  const { install, audit, section } = resolveToggles({ args, env: process.env, config });

  // Audit against the project root: npm workspaces share the root lockfile, so
  // this also makes runs from inside a workspace subdirectory resolve correctly.
  const rootDir = path.dirname(project.root.filePath);
  const manifestPaths = manifestPathsOf(project, rootDir);

  const result = await new Promise(/** @param {(result: TuiResult) => void} resolve */ (resolve) => {
    const { waitUntilExit } = render(
      e(App, {
        descriptors: project.descriptors,
        audit,
        section,
        cwd: rootDir,
        overrides: project.root.json.overrides || {},
        manifestPaths,
        onSubmit: (selections, overrides, removals, vulns) =>
          resolve({ type: 'submit', selections, overrides, removals, vulns }),
        onAbort: () => resolve({ type: 'abort' }),
      }),
      { exitOnCtrlC: false }
    );
    waitUntilExit().catch(() => resolve({ type: 'abort' }));
  });

  // After the TUI, never before it: anything written ahead of render() scrolls
  // above the interface and is missed, and this note's whole job is to be seen.
  // Every exit path below runs through here, so an ignored setting is reported
  // whether or not the run ended in changes.
  const ignoredConfig = formatIgnoredConfigNote(project, { install, audit, section });
  if (ignoredConfig) process.stderr.write(`\n${ignoredConfig}`);

  if (result.type === 'abort') {
    process.stdout.write('\nAborted. No changes were made.\n');
    process.exitCode = 1;
    return;
  }

  const overrideSelections = result.overrides || {};
  const overrideRemovals = result.removals || [];
  if (
    result.selections.size === 0 &&
    Object.keys(overrideSelections).length === 0 &&
    overrideRemovals.length === 0
  ) {
    process.stdout.write('\nNo changes selected.\n');
    return;
  }

  const { applied, overrides, removed, alreadyPresent } = await applyProject(
    project,
    result.selections,
    overrideSelections,
    overrideRemovals
  );

  process.stdout.write('\n');
  process.stdout.write(
    formatSummary({ applied, overrides, removed, alreadyPresent, isMonorepo: isMonorepoProject(project) })
  );

  const rootOverrides = project.root.json.overrides;
  if (applied.length === 0 && overrides.length === 0 && removed.length === 0) {
    // "No effective changes" is true of package.json and misleading about the
    // project: an accepted pin that was already there means the installed tree
    // never picked it up. A standalone project applies it on its next install.
    // A workspace project may not, depending on how the root reaches the package
    // and on the npm release (docs/2026-11-04-field-report.md, F1), so say what
    // the lockfile holds and how to land it.
    if (alreadyPresent && alreadyPresent.length > 0) {
      process.stdout.write('\nThese pins were already in package.json, so nothing was written.\n');
      if (isMonorepoProject(project)) {
        await reportInstall(rootDir, rootOverrides, alreadyPresent, result.vulns);
      } else {
        process.stdout.write('The installed tree still resolves to a different version. Run npm install to apply them.\n');
      }
      return;
    }
    process.stdout.write('No effective changes.\n');
    return;
  }

  if (!install) {
    process.stdout.write('\nUpdated package.json. Run npm install to apply.\n');
    return;
  }

  // Install once, from the project root — npm workspaces share the root
  // lockfile, so a per-workspace install would be wrong. For a standalone
  // project the root dir is just cwd.
  // The lockfile as it was, so the report can tell which of the user's older,
  // unapplied overrides this install acted on. Workspace projects only, like the
  // TUI's "Overrides not in effect": a standalone project applies them by design.
  const before = isMonorepoProject(project) ? await loadInstalledVersions(rootDir) : null;
  process.stdout.write('\nRunning npm install...\n');
  const code = await runNpmInstall(rootDir);
  // npm saying it finished isn't the same as the pins landing.
  if (code === 0) {
    await reportInstall(rootDir, rootOverrides, [...overrides, ...alreadyPresent], result.vulns, before?.packages ?? null);
  }
}

/**
 * Print what the install left behind (see `inspectInstall`): pins npm didn't
 * apply, the routes that land them, and what's still vulnerable, naming the npm
 * release when the route depends on it. Given the lockfile from before the
 * install, also the older overrides the install applied. Silent when there's
 * nothing to say or no lockfile to read.
 *
 * @param {string} rootDir
 * @param {Overrides | undefined} overrides
 * @param {WrittenOverride[]} pins
 * @param {Map<string, Vuln> | null} vulns
 * @param {LockPackages | null} [before]
 */
async function reportInstall(rootDir, overrides, pins, vulns, before = null) {
  const inspection = await inspectInstall(rootDir, overrides, pins, vulns, { before });
  if (!inspection) return;
  const text = installText(inspection.check, inspection.npm, inspection.staleApplied);
  if (text) process.stdout.write(`\n${text}`);
}

/**
 * @param {Omit<InstallCheck, 'unmatched'> & Partial<Pick<InstallCheck, 'unmatched'>>} check
 * @param {string | null} npm
 * @param {StaleOverrideApplied[]} staleApplied
 */
function installText(check, npm, staleApplied) {
  return [formatInstallCheck(check, { npm }), formatStaleApplied(staleApplied)].filter(Boolean).join('\n');
}

/**
 * Report an error and fail: as a result document under `--json`, so an agent
 * never has to parse prose, else as a line on stderr.
 *
 * @param {string} message
 * @param {boolean} json
 * @param {string[]} [problems]  a refused plan's reasons
 */
function fail(message, json, problems) {
  if (json) {
    /** @type {ResultDocument} */
    const doc = problems
      ? { schema: RESULT_SCHEMA, ok: false, problems }
      : { schema: RESULT_SCHEMA, ok: false, error: message };
    process.stdout.write(asciiJson(`${JSON.stringify(doc, null, 2)}\n`));
  } else {
    process.stderr.write(problems ? `${message}\n${problems.map((p) => `  ${p}`).join('\n')}\n` : `${message}\n`);
  }
  process.exitCode = 1;
}

/**
 * `nui --json`: print the plan. Writes nothing.
 *
 * @param {string[]} args
 */
async function runReport(args) {
  const { workspaces, filter } = parseWorkspaceOptions(args);
  let project;
  try {
    project = await loadProject(process.cwd(), { workspaces, filter });
  } catch (err) {
    fail(/** @type {Error} */ (err).message, true);
    return;
  }
  const toggles = resolveToggles({ args, env: process.env, config: project.root.json['upgrade-interactive'] });
  const ignored = ignoredConfigText(project, toggles, headlessConfigKeys('report'));
  if (ignored) process.stderr.write(`${INFO} ${ignored}\n`);
  let text;
  try {
    const report = await buildReport(project, { audit: toggles.audit, scope: { workspaces, filter, audit: toggles.audit } });
    const notes = ignored ? [ignored] : [];
    const unreachable = formatUnreachableNote(report.unreachable);
    if (unreachable) process.stderr.write(unreachable);
    text = stringifyPlan(await reportToPlan(report, { notes }));
  } catch (err) {
    fail(/** @type {Error} */ (err).message, true);
    return;
  }
  process.stdout.write(text);
}

/**
 * `nui --apply <file>`: validate the plan, write it, install, and read the
 * lockfile back. Prints what the TUI path prints, or the result document with
 * `--json`.
 *
 * @param {string[]} args
 * @param {CliArgs} cli
 */
async function runApply(args, cli) {
  const { json, dryRun } = cli;
  const file = /** @type {string} */ (cli.applyFile);
  // On stderr, so stdout stays the JSON document under --json.
  const hint = stdinPlanHint(file, process.stdin.isTTY);
  if (hint) process.stderr.write(hint);
  let raw;
  try {
    raw = decodePlanText(file === '-' ? await readStdin() : await readFile(path.resolve(file)));
  } catch (err) {
    fail(`Could not read the plan ${file}: ${/** @type {Error} */ (err).message}`, json);
    return;
  }
  let plan;
  try {
    plan = JSON.parse(raw);
  } catch (err) {
    fail('The plan was refused.', json, [`It isn't valid JSON: ${/** @type {Error} */ (err).message}`]);
    return;
  }

  /** @type {Record<string, boolean>} */
  let toggles = {};
  let outcome;
  try {
    outcome = await applyPlan(plan, {
      cwd: process.cwd(),
      dryRun,
      installOutput: json ? 'stderr' : 'inherit',
      install: (project) => {
        toggles = resolveToggles({ args, env: process.env, config: project.root.json['upgrade-interactive'] });
        return toggles.install;
      },
    });
  } catch (err) {
    if (err instanceof PlanError) fail('The plan was refused. Nothing was written.', json, err.problems);
    else fail(/** @type {Error} */ (err).message, json);
    return;
  }
  const { result, project } = outcome;
  const note = formatIgnoredConfigNote(project, toggles, headlessConfigKeys('apply', dryRun));
  if (note) process.stderr.write(note);

  if (json) {
    process.stdout.write(asciiJson(`${JSON.stringify(result, null, 2)}\n`));
  } else {
    for (const w of result.warnings) process.stderr.write(`${INFO} ${w}\n`);
    const wrote = result.applied.length > 0 || result.overrides.length > 0 || result.removed.length > 0;
    if (!wrote && result.alreadyPresent.length === 0) {
      process.stdout.write('No changes in the plan.\n');
    } else {
      const applied = result.applied.map(({ path: relPath, ...change }) => ({ ...change, relPath }));
      process.stdout.write(formatSummary({ ...result, applied, isMonorepo: isMonorepoProject(project) }));
      if (dryRun) {
        process.stdout.write(`\n${result.notes.join('\n')}\n`);
      } else {
        if (!wrote) process.stdout.write('\nThese pins were already in package.json, so nothing was written.\n');
        if (!result.install) {
          process.stdout.write(wrote ? '\nUpdated package.json. Run npm install to apply.\n' : 'Run npm install to apply them.\n');
        } else if (result.install.code !== 0) {
          process.stderr.write(formatInstallFailure(result.install.code, wrote));
        } else if (!result.install.checked) {
          process.stdout.write(`\n${UNCHECKED_NOTE}\n`);
        } else {
          const text = installText(result.install, result.npm, result.install.staleApplied);
          if (text) process.stdout.write(`\n${text}`);
        }
      }
    }
  }
  process.exitCode = exitCodeOf(result);
}

/** @returns {Promise<Buffer>} */
async function readStdin() {
  /** @type {Buffer[]} */
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks);
}

/**
 * @param {string} cwd
 * @returns {Promise<number | null>} npm's exit code, or null when it couldn't be started
 */
async function runNpmInstall(cwd) {
  const code = await runNpm(['install'], { cwd });
  if (code === null) {
    process.stderr.write('Failed to run npm install. Run it manually to finish updating your lockfile.\n');
    process.exitCode = 1;
    return null;
  }
  process.exitCode = code;
  return code;
}

main().catch((err) => {
  process.stderr.write(`${err?.stack || err}\n`);
  process.exitCode = 1;
});
