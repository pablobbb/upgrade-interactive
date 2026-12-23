// Agent mode's `--apply`: validate an edited plan (src/report.js) against the
// project as it is now, write it through the same writer as the TUI, install, and
// read the lockfile back.
//
// Nothing in the plan is trusted. The report is recomputed, and each choice must
// be one the pickers would offer now: a column that's offered, a version from the
// picker's list, a dependent's own candidate. Every problem is collected and
// reported at once, and if there is any, nothing is written.

import path from 'node:path';

import semver from 'semver';

import { loadProject, applyProject } from './package-file.js';
import { loadInstalledVersions } from './lockfile.js';
import { checkInstall, staleOverrides, staleOverridesApplied } from './vulnerabilities.js';
import { runNpm, npmVersion } from './npm.js';
import { installRouteText, isMonorepoProject } from './summary.js';
import { buildReport, reportToPlan, projectFingerprint, PLAN_SCHEMA } from './report.js';
import { overrideKeyName, overrideKeySpec, risksEoverride } from './override-keys.js';
import { scopedOverrideSelection, pinnableInstances } from './override-select.js';

/**
 * @import {
 *   HeldPinRemoval, InstallCheck, LockPackages, OverrideSpec, Overrides, PinInstance, PlanDocument, PlanScope,
 *   Project, Report, ReportDeps, ResultDocument, ResultInstall, StaleOverrideApplied, Vuln, WrittenOverride,
 * } from './types.js'
 */

/**
 * @typedef {{
 *   selections: Map<string, string>,
 *   overrides: Record<string, OverrideSpec>,
 *   removals: (string | HeldPinRemoval)[],
 *   warnings: string[],
 * }} ResolvedPlan
 * @typedef {{ check: InstallCheck, npm: string | null, staleApplied: StaleOverrideApplied[] }} InstallInspection
 */

export const RESULT_SCHEMA = 'upgrade-interactive/result@1';

// A dry run checks everything the writer checks, but whether npm applies a pin
// is only known once it installs (the 2026-11-04 field report: 5 of 12 pins
// didn't land).
export const DRY_RUN_NOTE = 'Dry run: nothing was written. Only the install shows whether npm applies the pins.';

// npm writes no lockfile with package-lock=false in .npmrc, for example, and the
// audit can still flag the declared ranges, so a plan can hold pins.
export const UNCHECKED_NOTE = 'npm install left no package-lock.json to read, so no pin was checked (install.checked is false).';

const STALE_PLAN = 'The project changed since the plan was made (package.json or package-lock.json); re-run nui --json.';

/** A plan `--apply` refuses, with every reason. */
export class PlanError extends Error {
  /** @param {string[]} problems */
  constructor(problems) {
    super(problems.join('\n'));
    this.name = 'PlanError';
    this.problems = problems;
  }
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, any>}
 */
const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

/**
 * A plan file's text. Windows tools often add a byte-order mark: Windows
 * PowerShell 5.1's `nui --json > plan.json` writes UTF-16LE with one, and some
 * editors save UTF-8 with one. Either would fail JSON.parse, so the mark is
 * dropped and UTF-16 decoded; anything else is read as UTF-8.
 *
 * @param {Buffer} bytes
 * @returns {string}
 */
export function decodePlanText(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString('utf16le');
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return Buffer.from(bytes.subarray(2)).swap16().toString('utf16le');
  const text = bytes.toString('utf8');
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * The scope a plan was made with, or a PlanError when the document isn't a plan.
 * Checked before anything touches the network.
 *
 * @param {unknown} plan
 * @returns {PlanScope}
 */
export function planScope(plan) {
  if (!isObject(plan)) throw new PlanError(['The plan must be a JSON object, as nui --json prints it.']);
  if (plan.schema !== PLAN_SCHEMA) {
    throw new PlanError([`Not an upgrade-interactive plan: "schema" is ${JSON.stringify(plan.schema)}, expected "${PLAN_SCHEMA}".`]);
  }
  const scope = plan.scope;
  if (
    !isObject(scope) ||
    typeof scope.workspaces !== 'boolean' ||
    typeof scope.audit !== 'boolean' ||
    !Array.isArray(scope.filter) ||
    !scope.filter.every((f) => typeof f === 'string')
  ) {
    throw new PlanError(['The plan\'s "scope" is missing or malformed; re-run nui --json.']);
  }
  return { workspaces: scope.workspaces, filter: scope.filter, audit: scope.audit };
}

/**
 * The `overrides` slots a spec writes for `name`, as "key\0name": the same slot a
 * removal names is the one case the writer skips the removal for. A global pin on
 * a direct dependency writes no slot: the writer bumps its range instead.
 *
 * @param {string} name
 * @param {OverrideSpec} spec
 * @param {Set<string>} directNames
 */
function slotsWritten(name, spec, directNames) {
  if (typeof spec === 'string') return directNames.has(name) ? [] : [`${name}\0${name}`];
  return spec.scoped
    .filter((p) => p.parentName != null || !directNames.has(name))
    .map((p) => `${p.parentSelector || p.parentName || name}\0${name}`);
}

/**
 * Check an edited plan against a fresh report and turn its choices into what the
 * writer takes. Throws a PlanError listing every problem.
 *
 * @param {unknown} plan
 * @param {Report} report
 * @returns {Promise<ResolvedPlan>}
 */
export async function resolvePlan(plan, report) {
  planScope(plan);
  const edited = /** @type {Record<string, any>} */ (plan);
  if (edited.fingerprint !== report.fingerprint) throw new PlanError([STALE_PLAN]);
  const fresh = await reportToPlan(report);
  /** @type {string[]} */
  const problems = [];
  /** @type {string[]} */
  const warnings = [];

  /**
   * @param {string} field
   * @returns {Record<string, any>[]}
   */
  const list = (field) => {
    const value = edited[field];
    if (value === undefined) return [];
    if (!Array.isArray(value) || !value.every(isObject)) {
      problems.push(`"${field}" must be a list of objects, as nui --json prints it.`);
      return [];
    }
    return value;
  };
  /**
   * The same list, quietly: for questions asked before the checks proper.
   *
   * @param {string} field
   * @returns {Record<string, any>[]}
   */
  const rows = (field) => (Array.isArray(edited[field]) ? edited[field].filter(isObject) : []);
  /**
   * True the second time a key turns up in one list; the plan has one entry per
   * item, and with two the last would silently win.
   *
   * @param {Set<string>} seen
   * @param {unknown} key
   */
  const repeated = (seen, key) => {
    const k = String(key);
    if (seen.has(k)) {
      problems.push(`${k}: listed twice; keep one entry.`);
      return true;
    }
    seen.add(k);
    return false;
  };

  // An audit that couldn't run this time has nothing to check a fix or a removal
  // against: every one would read "not flagged any more", and the next --json
  // would show no vulnerabilities at all, which looks like "fixed".
  const usesAudit =
    rows('vulnerabilities').some((v) => v.apply === true || (isObject(v.route) && v.route.remove === true)) ||
    rows('unusedOverrides').some((o) => o.remove === true);
  if (usesAudit && report.auditResult?.offline) {
    throw new PlanError([
      "The audit couldn't reach npm's advisory service this time, so the plan's fixes and removals can't be checked; try again.",
    ]);
  }

  // ---- Upgrades
  const freshPackages = new Map(fresh.packages.map((p) => [p.id, p]));
  /** @type {Map<string, string>} */
  const selections = new Map();
  /** @type {Map<string, { id: string, range: string }[]>} upgraded package name → its rows */
  const upgraded = new Map();
  /** @type {Set<string>} */
  const seenPackages = new Set();
  for (const p of list('packages')) {
    const { id, choice } = p;
    if (repeated(seenPackages, id)) continue;
    if (choice === undefined || choice === 'current') continue;
    if (choice !== 'range' && choice !== 'latest') {
      problems.push(`${id}: "choice" must be "current", "range" or "latest", not ${JSON.stringify(choice)}.`);
      continue;
    }
    const now = freshPackages.get(id);
    if (!now) {
      problems.push(
        report.unreachable.includes(p.name)
          ? `${id}: the registry lookup for ${p.name} failed; try again.`
          : `${id}: no such package has an upgrade now; re-run nui --json.`
      );
      continue;
    }
    const value = now.options[/** @type {'range' | 'latest'} */ (choice)];
    if (value == null) {
      problems.push(`${id}: ${choice} isn't offered.`);
      continue;
    }
    const planned = isObject(p.options) ? p.options[choice] : undefined;
    if (planned !== value) {
      problems.push(`${id}: ${choice} was ${planned ?? 'not offered'} in the plan, now ${value}; re-run nui --json.`);
      continue;
    }
    selections.set(id, value);
    const rows = upgraded.get(now.name) ?? [];
    rows.push({ id, range: value });
    upgraded.set(now.name, rows);
  }

  // ---- Pins
  const vulns = report.auditResult?.vulns ?? new Map();
  const freshVulns = new Map(fresh.vulnerabilities.map((v) => [v.name, v]));
  const directNames = new Set(report.project.root.descriptors.map((d) => d.name));
  /** @type {Record<string, OverrideSpec>} */
  const overrides = {};
  /** @type {(string | HeldPinRemoval)[]} */
  const removals = [];
  /** @type {Set<string>} */
  const seenVulns = new Set();
  for (const v of list('vulnerabilities')) {
    const { name } = v;
    if (repeated(seenVulns, name)) continue;
    if (v.apply !== undefined && typeof v.apply !== 'boolean') problems.push(`${name}: "apply" must be true or false.`);
    if (isObject(v.route) && v.route.remove !== undefined && typeof v.route.remove !== 'boolean') {
      problems.push(`${name}: "route.remove" must be true or false.`);
    }
    const routeRemove = isObject(v.route) && v.route.remove === true;
    if (v.apply !== true && !routeRemove) continue;
    const now = freshVulns.get(name);
    const vuln = vulns.get(name);
    if (!now || !vuln) {
      problems.push(`${name}: not flagged any more; re-run nui --json.`);
      continue;
    }

    if (routeRemove) {
      const route = now.route;
      /** @param {Record<string, any>[]} pins */
      const sig = (pins) => pins.map((h) => `${h.key}\0${h.pin}`).sort().join('\n');
      const planned = isObject(v.route) && Array.isArray(v.route.removeOverrides) ? v.route.removeOverrides : [];
      // Untrusted: an entry that isn't an object is refused, not read.
      if (!planned.every(isObject)) problems.push(`${name}: "route.removeOverrides" must list the route's pins, as nui --json prints them.`);
      else if (!route) problems.push(`${name}: no route is offered now; re-run nui --json.`);
      else if (sig(planned) !== sig(route.removeOverrides)) {
        problems.push(`${name}: the route's overrides changed since the plan; re-run nui --json.`);
      } else {
        for (const { key, pin } of route.removeOverrides) removals.push({ key, pin, name });
      }
    }

    if (v.apply !== true) continue;
    if (upgraded.has(name)) {
      problems.push(`${name}: pick either the upgrade (${upgraded.get(name)?.map((r) => r.id).join(', ')}) or the pin, not both.`);
      continue;
    }
    if (now.fix === 'blocked' || now.fix === 'none') {
      problems.push(`${name}: no pin is offered (${now.reason}).`);
      continue;
    }
    // A field of the other kind of fix would otherwise be dropped without a
    // word, and the pin written with versions the agent didn't choose.
    if (now.fix === 'global' && v.dependents != null) {
      problems.push(`${name}: a global fix takes "version", not "dependents"; re-run nui --json.`);
      continue;
    }
    if (now.fix === 'scoped' && v.version != null) {
      problems.push(`${name}: a scoped fix takes each "dependents[].version", not "version"; leave it null.`);
      continue;
    }
    if (now.fix === 'global') {
      const offered = (now.versions ?? []).map((o) => o.version);
      if (typeof v.version !== 'string' || !offered.includes(v.version)) {
        problems.push(`${name}: "version" must be one of the offered versions (${offered.join(', ')}), not ${JSON.stringify(v.version)}.`);
        continue;
      }
      overrides[name] = v.version;
      continue;
    }
    // Scoped: one version per pinnable dependent, matched by path, in the
    // picker's own order, so the spec comes out of the picker's code path.
    const planned = Array.isArray(v.dependents) ? v.dependents.filter(isObject) : [];
    // One entry per dependent: with two, the last would silently win.
    /** @type {Set<string>} */
    const seenPaths = new Set();
    let twice = null;
    for (const d of planned) {
      const p = String(d.path);
      if (seenPaths.has(p)) twice ??= p;
      seenPaths.add(p);
    }
    if (twice !== null) {
      problems.push(`${name}: dependent ${twice} is listed twice; keep one entry.`);
      continue;
    }
    const byPath = new Map(planned.map((d) => [d.path, d]));
    /** @type {number[]} */
    const choices = [];
    let bad = false;
    const pinnable = pinnableInstances(vuln);
    for (const i of pinnable) {
      const d = byPath.get(i.parentPath);
      if (!d) {
        problems.push(`${name}: dependent ${i.parentPath} is missing from the plan; re-run nui --json.`);
        bad = true;
        continue;
      }
      const index = i.safeCandidates.indexOf(d.version);
      if (index === -1) {
        problems.push(`${name}: dependent ${i.parentPath} must take one of ${i.safeCandidates.join(', ')}, not ${JSON.stringify(d.version)}.`);
        bad = true;
        continue;
      }
      choices.push(index);
    }
    const known = new Set(pinnable.map((i) => i.parentPath));
    for (const d of planned) {
      if (!known.has(d.path)) {
        problems.push(`${name}: dependent ${d.path} can't be pinned now; re-run nui --json.`);
        bad = true;
      }
    }
    if (bad) continue;
    const spec = scopedOverrideSelection(vuln.instances, choices);
    // A pin keyed to a parent version this plan upgrades away matches nothing.
    const replaced = spec.scoped.find((p) => p.parentSelector && p.parentName != null && upgraded.has(p.parentName));
    if (replaced) {
      problems.push(
        `${name}: the pin under "${replaced.parentSelector}" would match nothing once ${replaced.parentName} is upgraded by this plan; pick the pin or the upgrade.`
      );
      continue;
    }
    overrides[name] = spec;
  }

  // A pin can move a parent too: a scoped fix of that parent, or a global pin
  // on it. A child pin keyed to a version the parent's pin moves matches
  // nothing then, as after an upgrade.
  /**
   * The installed versions of `parent` its own pin in this plan moves.
   *
   * @param {string} parent
   * @returns {Set<string>}
   */
  const pinMoves = (parent) => {
    const spec = overrides[parent];
    const vuln = vulns.get(parent);
    if (spec === undefined || !vuln) return new Set();
    /** @type {(string | null)[]} */
    let moved;
    if (typeof spec === 'string') {
      // On a root dependency the pin is a bump of the root's range, which
      // moves only the root's own copy.
      /** @type {PinInstance[]} */
      const instances = vuln.instances || [];
      const copies = instances.filter((i) => !directNames.has(parent) || i.parentName == null);
      moved = copies.filter((i) => i.installedVersion !== spec).map((i) => i.installedVersion);
    } else {
      // scopedOverrideSelection builds one pin per pinnable copy, in order.
      const copies = pinnableInstances(vuln);
      moved = spec.scoped.map((p, k) => (copies[k] && copies[k].installedVersion !== p.version ? copies[k].installedVersion : null));
    }
    return new Set(moved.filter((v) => v != null));
  };
  for (const [name, spec] of Object.entries(overrides)) {
    if (typeof spec === 'string') continue;
    const moved = spec.scoped.find(
      (p) => p.parentSelector && p.parentName != null && p.parentVersion != null && pinMoves(p.parentName).has(p.parentVersion)
    );
    if (moved) {
      problems.push(
        `${name}: the pin under "${moved.parentSelector}" would match nothing once this plan's pin moves ${moved.parentName} off ${moved.parentVersion}; pick one of the two pins, then re-run nui --json.`
      );
    }
  }

  // ---- Unused overrides
  const freshUnused = new Set(fresh.unusedOverrides.map((o) => o.name));
  /** @type {Set<string>} */
  const seenUnused = new Set();
  for (const o of list('unusedOverrides')) {
    if (repeated(seenUnused, o.name)) continue;
    if (o.remove === undefined || o.remove === false) continue;
    if (o.remove !== true) {
      problems.push(`${o.name}: "remove" must be true or false.`);
      continue;
    }
    if (!freshUnused.has(o.name)) problems.push(`${o.name}: not an unused override now; re-run nui --json.`);
    else removals.push(o.name);
  }

  // ---- An upgrade an existing top-level override cancels. npm puts the
  // override's value in place of what a manifest declares. On a root dependency
  // it also insists on the identical string, failing the install with EOVERRIDE
  // otherwise (measured on npm 11.13.0: "^2.1.0" beside "2.1.3" and "^2.1.3"
  // beside "^2.1.0" both fail), so any upgrade there conflicts unless the value is
  // a "$name" reference. Elsewhere the value must fall inside the new range.
  // A key qualified by a selector ("foo@^1") reaches a dependency too whenever
  // the declared range admits the selector: on a root dependency the same
  // EOVERRIDE rule applies (`risksEoverride`, src/override-keys.js); in a
  // workspace npm installs the key's value even outside the declared range
  // (measured on npm 11.13.0: "ms@^2": "2.1.1" beside a workspace's ^2.1.3
  // installed 2.1.1). A key that pins only children pins the package to its
  // selector (docs/2026-10-11-spike-override-keys.md, Finding 4), which the new
  // range admits whenever the key reaches it.
  // Removing the override's top-level slot in the same plan clears it; removing
  // a child pin under the same key doesn't, since the "." slot stays.
  const removedTopLevel = new Set(
    removals.flatMap((r) => (typeof r === 'string' ? [r] : overrideKeyName(r.key) === r.name ? [r.key] : []))
  );
  const rootOverrides = report.project.root.json.overrides;
  // npm resolves a "$name" value to the root's spec for that package: after
  // this plan, so a root upgrade in it counts. Measured on npm 11.13.0: a
  // workspace's upgrade beside "ms": "$ms" installs the root's ms range, and
  // on a root dependency any reference but its own fails with EOVERRIDE.
  /** @param {string} ref  a package name */
  const rootSpecOf = (ref) => {
    const planned = (upgraded.get(ref) ?? []).find(({ id }) => freshPackages.get(id)?.path === '.');
    if (planned) return planned.range;
    const json = report.project.root.json;
    for (const field of /** @type {const} */ (['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'])) {
      const section = json[field];
      if (isObject(section) && typeof section[ref] === 'string') return section[ref];
    }
    return null;
  };
  /**
   * The spec an override value stands for, and how to show it.
   *
   * @param {string} value
   */
  const resolved = (value) => {
    if (!value.startsWith('$')) return { spec: value, shown: value };
    const spec = rootSpecOf(value.slice(1));
    return { spec, shown: spec ? `${value} (the root's ${spec})` : value };
  };
  /**
   * The overrides of `name` npm would reject beside a root dependency's new
   * range, each as a problem headed by `label`.
   *
   * @param {string} label
   * @param {string} name
   * @param {string} range
   */
  const rootConflicts = (label, name, range) => {
    if (!isObject(rootOverrides)) return [];
    /** @type {string[]} */
    const found = [];
    for (const [key, bucket] of Object.entries(rootOverrides)) {
      if (overrideKeyName(key) !== name || removedTopLevel.has(key)) continue;
      const held = typeof bucket === 'string' ? bucket : isObject(bucket) ? bucket['.'] : undefined;
      // Only its own reference follows the root's range; "$other" is another
      // package's spec, which npm rejects like any other value.
      if (held === `$${name}`) continue;
      if (key === name) {
        if (typeof held === 'string' && held !== range) {
          found.push(
            `${label}: overrides pins ${name} ${held}, and npm rejects an override of a root dependency that differs from its range (EOVERRIDE); remove the override first, or set it to "$${name}".`
          );
        }
      } else if (risksEoverride(key, bucket, range)) {
        found.push(
          `${label}: the override "${key}" also applies to ${name} ${range}, and npm rejects one that differs from a root dependency's range (EOVERRIDE); remove the override first.`
        );
      }
    }
    return found;
  };
  for (const [name, upgrades] of upgraded) {
    for (const { id, range } of upgrades) {
      const now = freshPackages.get(id);
      if (!now) continue;
      // By path: a workspace with no `name` has a null `workspace` too.
      if (now.path === '.') {
        problems.push(...rootConflicts(id, name, range));
        continue;
      }
      const pin = now.override ? resolved(now.override) : null;
      if (pin?.spec && !removedTopLevel.has(name) && semver.validRange(pin.spec) && !semver.subset(pin.spec, range)) {
        problems.push(`${id}: overrides pins ${name} ${pin.shown}, outside ${range}; bump or remove the override first.`);
      }
      if (!isObject(rootOverrides)) continue;
      for (const [key, bucket] of Object.entries(rootOverrides)) {
        if (key === name || overrideKeyName(key) !== name || removedTopLevel.has(key)) continue;
        const held = typeof bucket === 'string' ? bucket : isObject(bucket) ? bucket['.'] : undefined;
        if (typeof held !== 'string') continue;
        const selector = overrideKeySpec(key);
        if (!selector || !semver.validRange(selector) || !semver.intersects(selector, range)) continue;
        const value = resolved(held);
        if (value.spec && semver.validRange(value.spec) && !semver.subset(value.spec, range)) {
          problems.push(`${id}: the override "${key}" pins ${name} ${value.shown}, outside ${range}; bump or remove the override first.`);
        }
      }
    }
  }

  // A pin on a root dependency is written as a bump of its range to the pinned
  // version (`pinDirect` in src/package-file.js), which leaves the package's own
  // overrides as they are: the same rule applies to it as to an upgrade.
  for (const [name, spec] of Object.entries(overrides)) {
    if (!directNames.has(name)) continue;
    const bump = typeof spec === 'string' ? spec : spec.scoped.find((p) => p.parentName == null)?.version;
    if (bump) problems.push(...rootConflicts(`${name} (the pin bumps the root's range to ${bump})`, name, bump));
  }

  if (problems.length > 0) throw new PlanError(problems);

  // ---- Warnings: allowed, but worth a second look. Only the dependents the pin
  // governs count: every copy for a global pin, the pinned ones for a scoped fix,
  // since an upgrade of a parent whose copy the fix leaves alone changes nothing
  // about it.
  for (const [name, spec] of Object.entries(overrides)) {
    const vuln = /** @type {Vuln} */ (vulns.get(name));
    const parents = typeof spec === 'string' ? (vuln.instances || []).map((i) => i.parentName) : spec.scoped.map((p) => p.parentName);
    // A dependent this plan upgrades, or pins to another version.
    const dependents = [
      ...new Set(parents.filter(/** @returns {p is string} */ (p) => p != null && p !== name && (upgraded.has(p) || pinMoves(p).size > 0))),
    ];
    if (dependents.length > 0) {
      const pinnedOnly = dependents.filter((p) => !upgraded.has(p)).length;
      const how = pinnedOnly === 0 ? 'upgraded' : pinnedOnly === dependents.length ? 'pinned' : 'upgraded or pinned';
      warnings.push(
        `${name}: ${dependents.length === 1 ? 'its dependent' : 'its dependents'} ${dependents.join(', ')} ${dependents.length === 1 ? 'is' : 'are'} ${how} by this plan, which may fix it; see the two-pass order in nui --help.`
      );
    }
  }
  const pinned = new Set(Object.entries(overrides).flatMap(([name, spec]) => slotsWritten(name, spec, directNames)));
  const clashes = removals
    .map((r) => (typeof r === 'string' ? { key: r, name: r } : r))
    .filter((r) => pinned.has(`${r.key}\0${r.name}`))
    .map((r) => (overrideKeyName(r.key) === r.name ? r.key : `${r.key} › ${r.name}`));
  for (const slot of [...new Set(clashes)].sort()) {
    warnings.push(`${slot}: this plan both pins and removes it; the pin wins and the override is rewritten.`);
  }

  return { selections, overrides, removals, warnings };
}

/**
 * What an install left behind, read from the lockfile it wrote: `checkInstall`,
 * the npm release that ran (asked only when a route depends on it), and, given
 * the lockfile from before, the older overrides the install applied. Null when
 * there's no lockfile to read.
 *
 * @param {string} rootDir
 * @param {Overrides | undefined} overrides  the root's overrides as written
 * @param {WrittenOverride[]} pins
 * @param {Map<string, Vuln> | null | undefined} vulns
 * @param {{ before?: LockPackages | null, npm?: string | null }} [options]  `npm` when already known
 * @returns {Promise<InstallInspection | null>}
 */
export async function inspectInstall(rootDir, overrides, pins, vulns, { before = null, npm } = {}) {
  const installed = await loadInstalledVersions(rootDir);
  if (!installed) return null;
  const check = checkInstall(installed.packages, overrides, pins, vulns);
  const release = npm !== undefined ? npm : check.notLanded.length > 0 ? await npmVersion({ cwd: rootDir }) : null;
  const staleApplied = before ? staleOverridesApplied(staleOverrides(before, overrides, pins), before, installed.packages) : [];
  return { check, npm: release, staleApplied };
}

/**
 * Validate the plan, write it, install, and read the lockfile back.
 *
 * `install` is the run's toggle, or a function of the loaded project, since the
 * config block that can turn it off lives in the root manifest. The project is
 * returned beside the result document for the caller's notes.
 *
 * @param {unknown} plan
 * @param {{
 *   cwd: string,
 *   dryRun?: boolean,
 *   install?: boolean | ((project: Project) => boolean),
 *   installOutput?: 'inherit' | 'stderr',
 *   loadProject?: typeof loadProject,
 *   runInstall?: (cwd: string) => Promise<number | null>,
 * }} options
 * @param {ReportDeps} [deps]
 * @returns {Promise<{ result: Extract<ResultDocument, { ok: true }>, project: Project }>}
 */
export async function applyPlan(plan, options, deps = {}) {
  const { cwd, dryRun = false, installOutput = 'inherit' } = options;
  const scope = planScope(plan);
  const load = options.loadProject ?? loadProject;
  const project = await load(cwd, { workspaces: scope.workspaces, filter: scope.filter });
  // A plan for a project that changed since is refused before any network call:
  // the fingerprint needs only the manifests and the lockfile.
  const fingerprint = await projectFingerprint(project, path.dirname(project.root.filePath));
  if (/** @type {Record<string, unknown>} */ (plan).fingerprint !== fingerprint) throw new PlanError([STALE_PLAN]);
  const report = await buildReport(project, { audit: scope.audit, scope, fingerprint }, deps);
  const { selections, overrides, removals, warnings } = await resolvePlan(plan, report);
  const install = typeof options.install === 'function' ? options.install(project) : options.install ?? true;

  const { applied, overrides: written, removed, alreadyPresent } = await applyProject(
    project,
    selections,
    overrides,
    removals,
    { write: !dryRun }
  );
  /** @type {Extract<ResultDocument, { ok: true }>} */
  const result = {
    schema: RESULT_SCHEMA,
    ok: true,
    dryRun,
    npm: report.npm,
    applied: applied.map(({ name, field, from, to, workspace, relPath }) => ({ name, field, from, to, workspace, path: relPath })),
    overrides: written,
    removed,
    alreadyPresent,
    warnings,
    notes: dryRun ? [DRY_RUN_NOTE] : [],
    install: null,
  };
  // A pin already in package.json was accepted because the audit still flags the
  // package: the lockfile doesn't reflect it. So it gets the install and the check
  // like a written one, and the exit code says whether it landed. The TUI only
  // says to run npm install, or reads the lockfile in a workspace repo; an agent
  // needs the exit code to be true.
  const wroteSomething = applied.length > 0 || written.length > 0 || removed.length > 0;
  if (dryRun || !install || (!wroteSomething && alreadyPresent.length === 0)) return { result, project };

  // Install once, from the root: npm workspaces share the root lockfile.
  const rootDir = report.rootDir;
  const before = isMonorepoProject(project) ? await loadInstalledVersions(rootDir) : null;
  const runInstall = options.runInstall ?? ((dir) => runNpm(['install'], { cwd: dir, output: installOutput }));
  const code = await runInstall(rootDir);
  /** @type {ResultInstall} */
  const outcome = { code, checked: false, notLanded: [], unmatched: [], stale: [], stillVulnerable: [], staleApplied: [] };
  if (code === 0) {
    const inspection = await inspectInstall(
      rootDir,
      project.root.json.overrides,
      [...written, ...alreadyPresent],
      report.auditResult?.vulns ?? null,
      { before: before?.packages ?? null, npm: report.npm }
    );
    if (!inspection) result.notes.push(UNCHECKED_NOTE);
    else {
      const { check, npm, staleApplied } = inspection;
      outcome.checked = true;
      outcome.notLanded = check.notLanded.map((gap) => ({ ...gap, route: installRouteText(gap, npm) }));
      outcome.unmatched = check.unmatched;
      outcome.stale = check.stale;
      outcome.stillVulnerable = check.stillVulnerable;
      outcome.staleApplied = staleApplied;
    }
  }
  result.install = outcome;
  return { result, project };
}

// Exit codes for `--apply`. 1 is reserved for a plan refused or a run that failed
// before writing. npm install itself usually fails with 1, so its failure, after
// package.json was written, gets a code of its own; npm's is in install.code.
export const EXIT_NOT_LANDED = 3;
export const EXIT_INSTALL_FAILED = 4;

/**
 * The process exit code for an applied plan: 4 when npm install failed or
 * couldn't start, 3 when a pin didn't land or matched nothing, else 0.
 *
 * @param {Extract<ResultDocument, { ok: true }>} result
 */
export function exitCodeOf(result) {
  const install = result.install;
  if (!install) return 0;
  if (install.code !== 0) return EXIT_INSTALL_FAILED;
  return install.notLanded.length > 0 || install.unmatched.length > 0 ? EXIT_NOT_LANDED : 0;
}
