// Pure helpers for the CLI's post-submit output and project shape. Kept out of
// cli.js because that module runs `main()` on import — these need to be
// importable from tests without launching the tool.

import path from 'node:path';
import semver from 'semver';

import { TOGGLES } from './flags.js';
import { INFO, CHILD, BECOMES } from './icons.js';
import { toPosix } from './workspaces.js';
import { npmUpdateAppliesPins } from './npm.js';

/**
 * @import {
 *   AppliedUpgrade, DependencyField, InstallCheck, InstalledCopy, PinNotLanded, Project, ProjectManifest,
 *   RemovedOverride, StaleOverrideApplied, WrittenOverride,
 * } from './types.js'
 */

/** @typedef {Pick<ProjectManifest, 'json'> & Partial<Pick<ProjectManifest, 'relPath'>>} ManifestConfig */

/**
 * Does this project have manifests beyond the root? Derived from the descriptors
 * exactly as buildDisplayRows does, so a `workspaces` field that expands to
 * nothing can't print a "root" heading for a run whose TUI showed no workspace
 * header.
 *
 * @param {{ descriptors: Pick<Project['descriptors'][number], 'relPath' | 'workspace'>[] }} project
 */
export function isMonorepoProject(project) {
  return project.descriptors.some((d) => d.relPath !== '.' || d.workspace != null);
}

/**
 * Lockfile-style keys for the project's own manifests: "" for the root, plus one
 * per workspace. Lockfile keys are always POSIX, and so is `relPath` — see
 * `expandWorkspaces`, which normalizes it once at the source — so it is used
 * as-is.
 *
 * The audit needs this to tell a workspace apart from an ordinary `file:`
 * dependency: npm implements workspaces as file: links, so both appear in the
 * lockfile as a top-level relative-path entry and no path-shape test can
 * separate them.
 *
 * Reads `project.discovered`, not `project.workspaces`, so `--no-workspaces`
 * still gets the true tree — that flag scopes what the user edits, not what is
 * installed, and scoping it here would silently disable the cross-manifest
 * conflict check.
 *
 * `lockfileDir` is the directory whose package-lock.json will be read, and is
 * required: the keys are relative to *that* directory, so a discovery rooted
 * anywhere else (running under `--no-workspaces` from inside a workspace, where
 * the root manifest is that workspace's own) describes a different tree and must
 * not be used. Omitting it throws rather than defaulting, because the wrong
 * answer here is silent — it re-enables the very bug this argument prevents.
 *
 * @param {Pick<Project, 'discovered'>} project
 * @param {string} lockfileDir
 */
export function manifestPathsOf(project, lockfileDir) {
  if (typeof lockfileDir !== 'string') {
    throw new TypeError('manifestPathsOf requires the directory the lockfile is read from');
  }
  const tree = project.discovered || [];
  const root = tree[0];
  if (!root || path.resolve(root.dir) !== path.resolve(lockfileDir)) return [''];
  return ['', ...tree.filter((w) => w.relPath !== '.').map((w) => w.relPath)];
}

/**
 * The note naming workspace manifests whose own `upgrade-interactive` block was
 * ignored, as a string, or '' when there is nothing to say.
 *
 * Config is read from the root manifest alone, and that rule is not a shortcut:
 * every toggle it holds describes the *run*, not a package. One run performs one
 * `npm install` (workspaces share the root lockfile), one audit (of one installed
 * tree) and one rendering, so a per-workspace value has nothing to apply to.
 * Resolving it from the nearest manifest instead would be worse — the run's scope
 * no longer depends on cwd, so its settings must not either, or the same repo
 * behaves differently depending on which directory you stand in.
 *
 * What the rule leaves behind is a file that used to matter and silently stopped,
 * which is worth naming even though nothing is broken. Only keys that would
 * actually have changed this run are reported: a workspace repeating a value the
 * run already resolved to — from the root block, an env var or a flag — lost
 * nothing, and reporting it would be noise.
 *
 * `--no-workspaces` loads a single manifest as the root, so this is silent there,
 * exactly as it is for a standalone project.
 *
 * `keys` limits the note to the settings the run uses: agent mode has no
 * rendering, `--json` installs nothing, and `--apply` takes its audit from the
 * plan, so naming those would be wrong.
 *
 * @param {{ root: ManifestConfig, manifests?: ManifestConfig[] }} project
 * @param {Record<string, boolean>} [resolved]
 * @param {readonly string[]} [keys]  the settings to consider; every toggle by default
 */
export function formatIgnoredConfigNote(project, resolved = {}, keys) {
  const text = ignoredConfigText(project, resolved, keys);
  return text ? `${INFO} ${text}\n` : '';
}

/**
 * The same note as plain text, without the icon or newline, for the plan's
 * `notes`; '' when there's none.
 *
 * @param {{ root: ManifestConfig, manifests?: ManifestConfig[] }} project
 * @param {Record<string, boolean>} [resolved]
 * @param {readonly string[]} [keys]
 */
export function ignoredConfigText(project, resolved = {}, keys = Object.keys(TOGGLES)) {
  /** @type {{ relPath: string, keys: string[] }[]} */
  const ignored = [];
  for (const manifest of project.manifests || []) {
    if (manifest === project.root) continue;
    const config = manifest.json && manifest.json['upgrade-interactive'];
    if (!config || typeof config !== 'object') continue;
    const lost = keys.filter((key) => typeof config[key] === 'boolean' && config[key] !== resolved[key]);
    if (lost.length === 0) continue;
    // POSIX on every platform, like every other path the tool prints.
    ignored.push({ relPath: toPosix(manifest.relPath || ''), keys: lost });
  }
  if (ignored.length === 0) return '';

  // One manifest is the common case and gets the exact file to open; naming each
  // of several that way buries the keys, and the trailing clause already says
  // which file these are.
  const single = ignored.length === 1;
  const list = ignored
    .map((m) => `${single ? `${m.relPath}/package.json` : m.relPath} (${m.keys.join(', ')})`)
    .join(', ');
  return `ignoring "upgrade-interactive" in ${list} — settings come from the root package.json`;
}

/**
 * The settings agent mode's ignored-config note may name. `--json` uses only the
 * audit setting: it renders and installs nothing. `--apply` uses only the
 * install setting, since its audit comes from the plan, and a dry run none, since
 * it installs nothing.
 *
 * @param {'report' | 'apply'} command
 * @param {boolean} [dryRun]
 * @returns {string[]}
 */
export function headlessConfigKeys(command, dryRun = false) {
  if (command === 'report') return ['audit'];
  return dryRun ? [] : ['install'];
}

/**
 * The stderr note `--json` prints for packages whose registry lookup failed, or
 * '' when every lookup worked. They're in the plan's `unreachable`: missing from
 * `packages`, flagged with fix "none" because no version could be checked, or
 * an override of yours left out of `unusedOverrides` because it couldn't be
 * judged.
 *
 * @param {readonly string[]} names
 */
export function formatUnreachableNote(names) {
  if (names.length === 0) return '';
  return `${INFO} the registry lookup failed for ${names.join(', ')}: missing from packages, fix "none" because no version could be checked, or an override left out of unusedOverrides (unreachable); try again\n`;
}

/**
 * What `--apply` prints when `npm install` failed (npm's `code`) or couldn't
 * start (null). Whether package.json was written depends on the plan: one whose
 * pins were all already present installs without writing.
 *
 * @param {number | null} code
 * @param {boolean} wrote
 */
export function formatInstallFailure(code, wrote) {
  const then = wrote ? ' package.json was written, so run' : ' Run';
  return code === null
    ? `Failed to run npm install.${then} it manually to finish updating your lockfile.\n`
    : `npm install failed with exit code ${code}.${then} it again once the error is fixed.\n`;
}

// How an interactive run ends when nothing is written. Shared with the site's
// live demo, which ends its runs the same way.
export const ABORTED_TEXT = 'Aborted. No changes were made.\n';
export const NO_CHANGES_TEXT = 'No changes selected.\n';

export const STDIN_PLAN_HINT = 'Reading the plan from stdin: paste it, then press Ctrl+D (Ctrl+Z then Enter on Windows).';

/**
 * The line `--apply -` prints to stderr when stdin is a terminal, where reading
 * it would otherwise wait silently for the end of input; '' when the plan is a
 * file or piped in.
 *
 * @param {string | null} file
 * @param {boolean | undefined} isTTY
 */
export function stdinPlanHint(file, isTTY) {
  return file === '-' && isTTY ? `${STDIN_PLAN_HINT}\n` : '';
}

/**
 * The post-submit summary, as a string. Upgrades group by workspace (root first,
 * in the order applyProject wrote them), then by field. A standalone project has
 * a single (root) group and `isMonorepo` false, so it renders exactly the
 * pre-workspaces output: no workspace heading, field headers flush-left.
 *
 * @param {{
 *   applied?: (AppliedUpgrade & { workspace?: string | null, relPath?: string })[],
 *   overrides?: WrittenOverride[],
 *   removed?: RemovedOverride[],
 *   alreadyPresent?: WrittenOverride[],
 *   isMonorepo?: boolean,
 * }} [result]
 */
export function formatSummary({
  applied = [],
  overrides = [],
  removed = [],
  alreadyPresent = [],
  isMonorepo = false,
} = {}) {
  let out = '';
  /** @type {Map<string, Record<DependencyField, AppliedUpgrade[]>>} */
  const groups = new Map();
  for (const change of applied) {
    // A workspace may declare no `name` — npm accepts that and infers one from
    // the directory. Falling straight back to 'root' would file its upgrades
    // under a heading for a manifest they don't belong to, and the TUI's
    // WorkspaceHeader already shows the path in that case, so the two displays
    // would disagree within one run.
    const label = change.workspace || (change.relPath && change.relPath !== '.' ? change.relPath : 'root');
    let group = groups.get(label);
    if (!group) groups.set(label, (group = { dependencies: [], devDependencies: [] }));
    group[change.field].push(change);
  }
  const pad = isMonorepo ? '  ' : '';
  for (const [label, byField] of groups) {
    if (isMonorepo) out += `${label}\n`;
    for (const field of /** @type {const} */ (['dependencies', 'devDependencies'])) {
      if (byField[field].length === 0) continue;
      out += `${pad}${field}\n`;
      for (const change of byField[field]) {
        out += `${pad}  ${change.name}  ${change.from} ${BECOMES} ${change.to}\n`;
      }
    }
  }

  if (overrides.length > 0 || removed.length > 0) {
    out += 'overrides\n';
    for (const change of overrides) {
      const target = change.parent ? `${change.parent} ${CHILD} ${change.name}` : change.name;
      out += `  ${target}  ${BECOMES} ${change.to}\n`;
    }
    for (const change of removed) {
      const target = change.parent ? `${change.parent} ${CHILD} ${change.name}` : change.name;
      out += `  ${target}  removed\n`;
    }
  }

  // Pins the user accepted that were already in the manifest. Nothing was
  // written, which is right — but saying nothing at all reads as "you were
  // already fine", when the reason the audit flagged the package is that the
  // installed tree doesn't match the pin. Name them instead.
  if (alreadyPresent.length > 0) {
    out += 'pins already present (nothing written)\n';
    for (const change of alreadyPresent) {
      const target = change.parent ? `${change.parent} ${CHILD} ${change.name}` : change.name;
      out += `  ${target}  ${BECOMES} ${change.to}\n`;
    }
  }
  return out;
}

/**
 * What `checkInstall` found, worded as the last thing the CLI prints after
 * `npm install`, or '' when there is nothing to say.
 *
 * The routes are the ones measured on the 2026-11-04 field report's tree. A pin
 * inside every dependent's range needs no override: delete it and `npm update`
 * lands the fix, on every npm release measured. One outside a range lands with
 * `npm update` on most releases, but not on npm 11.2–11.13, nor on some trees
 * 11.15–11.17, where only a full reinstall applies it
 * (docs/2026-12-16-spike-npm-releases.md). Both of those can also apply older
 * pins that aren't in effect, so those are named first.
 *
 * `npm`, the release that ran, is named, and words the route for a pin outside
 * its range: run `npm update` where that release applies such pins, skip it where
 * it doesn't, and say "try" where it depends on the tree or wasn't measured.
 *
 * @param {Omit<InstallCheck, 'unmatched'> & Partial<Pick<InstallCheck, 'unmatched'>>} check
 * @param {{ npm?: string | null }} [options]
 */
export function formatInstallCheck({ notLanded, unmatched = [], stale, stillVulnerable }, { npm = null } = {}) {
  /** @param {{ name: string, parent: string | null }} p */
  const target = (p) => (p.parent ? `${p.parent} ${CHILD} ${p.name}` : p.name);
  /** @param {InstalledCopy[]} copies */
  const declared = (copies) => {
    const all = copies.flatMap((c) => c.dependents);
    return all.map((d, i) => `${d.name}${i === 0 ? ' declares' : ''} ${d.range}`).join(', ');
  };
  /**
   * @param {string[]} installed
   * @param {string} pin
   */
  const crossesMajor = (installed, pin) =>
    installed.some(
      (v) => semver.valid(v) && semver.valid(pin) && !semver.satisfies(pin, `^${v}`) && !semver.satisfies(v, `^${pin}`)
    );

  /** @type {string[]} */
  const sections = [];
  if (notLanded.length > 0) {
    let s = `Not applied${npm ? ` by npm ${npm}` : ''}: these pins are in package.json, but the lockfile has older versions.\n`;
    for (const gap of notLanded) {
      const copies = gap.copies.map((c) => `${c.version} (${declared([c])})`).join(', ');
      s += `  ${target(gap)}  pins ${gap.pin}, lockfile has ${copies}\n`;
    }
    sections.push(s);

    if (stale.length > 0) {
      let older = 'Older overrides also not in effect, which the steps below can apply:\n';
      for (const o of stale) {
        const major = crossesMajor(o.installed, o.pin) ? ' (another major)' : '';
        older += `  ${target(o)}  ${o.installed.join(', ')} ${BECOMES} ${o.pin}${major}\n`;
      }
      sections.push(`${older}Bump or delete those first.\n`);
    }

    /** @param {typeof notLanded} gaps */
    const names = (gaps) => [...new Set(gaps.map((g) => g.name))].join(' ');
    const inRange = notLanded.filter((g) => g.inRange);
    const outside = notLanded.filter((g) => !g.inRange);
    if (inRange.length > 0) {
      sections.push(
        `Inside their declared ranges: delete ${inRange.length === 1 ? 'that pin' : 'those pins'} from package.json, then run\n` +
          `  npm update ${names(inRange)}\n` +
          'This also moves other copies within their ranges.\n'
      );
    }
    if (outside.length > 0) {
      const one = outside.length === 1;
      const reinstall =
        '  rm -rf node_modules package-lock.json && npm install\n' +
        'That re-resolves every dependency and can add new advisories.\n';
      const update = npmUpdateAppliesPins(npm);
      if (update === 'no') {
        sections.push(
          `Outside their declared ranges: npm ${npm}'s npm update doesn't apply ${one ? 'such a pin' : 'such pins'},\n` +
            `so only a full reinstall applies ${one ? 'it' : 'them'}:\n` +
            reinstall
        );
      } else if (update === 'yes') {
        sections.push(
          'Outside their declared ranges: run\n' +
            `  npm update ${names(outside)}\n` +
            `npm ${npm} applies ${one ? 'such a pin' : 'such pins'} this way. If the lockfile still has the older versions,\n` +
            `only a full reinstall applies ${one ? 'it' : 'them'}:\n` +
            reinstall
        );
      } else {
        sections.push(
          'Outside their declared ranges: try\n' +
            `  npm update ${names(outside)}\n` +
            `Some npm releases apply ${one ? 'the pin' : 'the pins'} this way. If the lockfile still has the older versions,\n` +
            `only a full reinstall applies ${one ? 'it' : 'them'}:\n` +
            reinstall
        );
      }
    }
  }

  if (unmatched.length > 0) {
    let s = 'Matched nothing: no installed package is at the version these keys name, so these pins do nothing.\n';
    for (const u of unmatched) s += `  ${target(u)}  pins ${u.pin}\n`;
    sections.push(`${s}Re-key ${unmatched.length === 1 ? 'it' : 'them'} to the version installed now, or delete ${unmatched.length === 1 ? 'it' : 'them'}.\n`);
  }

  if (stillVulnerable.length > 0) {
    let s = notLanded.length > 0 || unmatched.length > 0 ? 'Also still vulnerable:\n' : 'Still vulnerable:\n';
    for (const v of stillVulnerable) {
      const why =
        v.reason === 'unpatched'
          ? 'no patched version'
          : v.reason === 'in-range'
            ? `a fix is in range: npm update ${v.name}`
            : `${declared(v.copies)}${v.firstPatched ? `; the first safe version is ${v.firstPatched}` : ''}`;
      s += `  ${v.name} ${v.versions.join(', ')} (${why})\n`;
    }
    sections.push(s);
  }
  return sections.join('\n');
}

/**
 * The route that lands one pin `checkInstall` found not applied, as one line: the
 * same advice `formatInstallCheck` gives, worded by the npm release that ran.
 *
 * @param {Pick<PinNotLanded, 'name' | 'inRange'>} gap
 * @param {string | null} [npm]
 */
export function installRouteText(gap, npm = null) {
  const reinstall = 'rm -rf node_modules package-lock.json && npm install';
  if (gap.inRange) return `delete the pin from package.json, then run npm update ${gap.name}`;
  const update = npmUpdateAppliesPins(npm);
  if (update === 'no') return `npm ${npm}'s npm update doesn't apply this pin; only a full reinstall does: ${reinstall}`;
  const lead = update === 'yes' ? 'run' : 'try';
  return `${lead} npm update ${gap.name}; if the lockfile still has the older version, only a full reinstall applies it: ${reinstall}`;
}

/**
 * The older overrides an install acted on (`staleOverridesApplied`), or '' when
 * it acted on none. They were in package.json all along but not in effect, so the
 * install changing the tree for them is easy to miss: in the 2026-11-04 field
 * report's tree, npm 11.19.1 and later added second copies of `vue` on one
 * (docs/2026-12-16-spike-npm-releases.md, section 5).
 *
 * @param {StaleOverrideApplied[]} applied
 */
export function formatStaleApplied(applied) {
  if (applied.length === 0) return '';
  let s = 'This install also applied older overrides that were not in effect before:\n';
  for (const a of applied) {
    const target = a.parent ? `${a.parent} ${CHILD} ${a.name}` : a.name;
    s += `  ${target}  pins ${a.pin}: on ${a.after} ${a.after === 1 ? 'copy' : 'copies'} now, ${a.before} before\n`;
  }
  return `${s}If that's not what you want, bump or delete ${applied.length === 1 ? 'that pin' : 'those pins'} in package.json.\n`;
}

/**
 * What the run reports after `npm install`: the pins that didn't land, then the
 * older overrides the install acted on. '' when there's nothing to say.
 *
 * @param {Omit<InstallCheck, 'unmatched'> & Partial<Pick<InstallCheck, 'unmatched'>>} check
 * @param {string | null} npm
 * @param {StaleOverrideApplied[]} staleApplied
 */
export function installText(check, npm, staleApplied) {
  return [formatInstallCheck(check, { npm }), formatStaleApplied(staleApplied)].filter(Boolean).join('\n');
}
