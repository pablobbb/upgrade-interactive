// Agent mode: `nui --json` and `nui --apply`, the commands a script, a CI job or
// an AI agent runs. Kept apart from cli.js, which starts the process, so the
// same code can run against something other than the process: cli.js passes
// the real stdout, stderr, cwd and environment, and the project site's live
// demo passes an in-memory project and shows what was printed. Each command
// returns its exit code rather than setting process.exitCode.

import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { loadProject } from './package-file.js';
import { resolveToggles, parseWorkspaceOptions } from './flags.js';
import { asciiJson, buildReport, reportToPlan, stringifyPlan } from './report.js';
import { applyPlan, exitCodeOf, decodePlanText, PlanError, RESULT_SCHEMA, UNCHECKED_NOTE } from './plan.js';
import { INFO } from './icons.js';
import {
  formatSummary, formatIgnoredConfigNote, ignoredConfigText, headlessConfigKeys, formatUnreachableNote,
  formatInstallFailure, stdinPlanHint, isMonorepoProject, installText,
} from './summary.js';

/** @import { AgentIo, CliArgs, ReportDeps, ResultDocument } from './types.js' */

/**
 * Report an error and fail: as a result document under `--json`, so an agent
 * never has to parse prose, else as a line on stderr. Returns the exit code, 1.
 *
 * @param {AgentIo} io
 * @param {string} message
 * @param {boolean} json
 * @param {string[]} [problems]  a refused plan's reasons
 */
export function fail(io, message, json, problems) {
  if (json) {
    /** @type {ResultDocument} */
    const doc = problems
      ? { schema: RESULT_SCHEMA, ok: false, problems }
      : { schema: RESULT_SCHEMA, ok: false, error: message };
    io.stdout(asciiJson(`${JSON.stringify(doc, null, 2)}\n`));
  } else {
    io.stderr(problems ? `${message}\n${problems.map((p) => `  ${p}`).join('\n')}\n` : `${message}\n`);
  }
  return 1;
}

/**
 * `nui --json`: print the plan. Writes nothing.
 *
 * @param {string[]} args
 * @param {AgentIo} io
 * @param {ReportDeps} [deps]  the registry lookups, for a caller that brings its own
 * @returns {Promise<number>} the exit code
 */
export async function runReport(args, io, deps = {}) {
  const { workspaces, filter } = parseWorkspaceOptions(args);
  let project;
  try {
    project = await loadProject(io.cwd, { workspaces, filter });
  } catch (err) {
    return fail(io, /** @type {Error} */ (err).message, true);
  }
  const toggles = resolveToggles({ args, env: io.env, config: project.root.json['upgrade-interactive'] });
  const ignored = ignoredConfigText(project, toggles, headlessConfigKeys('report'));
  if (ignored) io.stderr(`${INFO} ${ignored}\n`);
  let text;
  try {
    const report = await buildReport(project, { audit: toggles.audit, scope: { workspaces, filter, audit: toggles.audit } }, deps);
    const notes = ignored ? [ignored] : [];
    const unreachable = formatUnreachableNote(report.unreachable);
    if (unreachable) io.stderr(unreachable);
    text = stringifyPlan(await reportToPlan(report, { notes }));
  } catch (err) {
    return fail(io, /** @type {Error} */ (err).message, true);
  }
  io.stdout(text);
  return 0;
}

/**
 * `nui --apply <file>`: validate the plan, write it, install, and read the
 * lockfile back. Prints what the TUI path prints, or the result document with
 * `--json`.
 *
 * @param {string[]} args
 * @param {CliArgs} cli
 * @param {AgentIo} io
 * @param {ReportDeps} [deps]  the registry lookups, for a caller that brings its own
 * @returns {Promise<number>} the exit code
 */
export async function runApply(args, cli, io, deps = {}) {
  const { json, dryRun } = cli;
  const file = /** @type {string} */ (cli.applyFile);
  // On stderr, so stdout stays the JSON document under --json.
  const hint = stdinPlanHint(file, io.stdinIsTTY);
  if (hint) io.stderr(hint);
  let raw;
  try {
    raw = decodePlanText(file === '-' ? await io.readStdin() : await readFile(path.resolve(io.cwd, file)));
  } catch (err) {
    return fail(io, `Could not read the plan ${file}: ${/** @type {Error} */ (err).message}`, json);
  }
  let plan;
  try {
    plan = JSON.parse(raw);
  } catch (err) {
    return fail(io, 'The plan was refused.', json, [`It isn't valid JSON: ${/** @type {Error} */ (err).message}`]);
  }

  /** @type {Record<string, boolean>} */
  let toggles = {};
  let outcome;
  try {
    outcome = await applyPlan(
      plan,
      {
        cwd: io.cwd,
        dryRun,
        installOutput: json ? 'stderr' : 'inherit',
        install: (project) => {
          toggles = resolveToggles({ args, env: io.env, config: project.root.json['upgrade-interactive'] });
          return toggles.install;
        },
      },
      deps
    );
  } catch (err) {
    if (err instanceof PlanError) return fail(io, 'The plan was refused. Nothing was written.', json, err.problems);
    return fail(io, /** @type {Error} */ (err).message, json);
  }
  const { result, project } = outcome;
  const note = formatIgnoredConfigNote(project, toggles, headlessConfigKeys('apply', dryRun));
  if (note) io.stderr(note);

  if (json) {
    io.stdout(asciiJson(`${JSON.stringify(result, null, 2)}\n`));
  } else {
    for (const w of result.warnings) io.stderr(`${INFO} ${w}\n`);
    const wrote = result.applied.length > 0 || result.overrides.length > 0 || result.removed.length > 0;
    if (!wrote && result.alreadyPresent.length === 0) {
      io.stdout('No changes in the plan.\n');
    } else {
      const applied = result.applied.map(({ path: relPath, ...change }) => ({ ...change, relPath }));
      io.stdout(formatSummary({ ...result, applied, isMonorepo: isMonorepoProject(project) }));
      if (dryRun) {
        io.stdout(`\n${result.notes.join('\n')}\n`);
      } else {
        if (!wrote) io.stdout('\nThese pins were already in package.json, so nothing was written.\n');
        if (!result.install) {
          io.stdout(wrote ? '\nUpdated package.json. Run npm install to apply.\n' : 'Run npm install to apply them.\n');
        } else if (result.install.code !== 0) {
          io.stderr(formatInstallFailure(result.install.code, wrote));
        } else if (!result.install.checked) {
          io.stdout(`\n${UNCHECKED_NOTE}\n`);
        } else {
          const text = installText(result.install, result.npm, result.install.staleApplied);
          if (text) io.stdout(`\n${text}`);
        }
      }
    }
  }
  return exitCodeOf(result);
}
