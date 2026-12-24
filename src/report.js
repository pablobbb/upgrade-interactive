// Agent mode's report: everything the TUI shows, as a plan an agent can edit and
// hand back to `--apply` (src/plan.js). No React and no terminal, so it runs
// where the TUI can't: in a script, in CI, in an agent's shell.
//
// The plan carries an editable field on every actionable item, each defaulting
// to "no change", so applying an unedited plan writes nothing. Everything else in
// it is what the pickers show, so an agent decides from the same facts a person
// does. `--apply` recomputes all of it and only accepts a choice the pickers
// would have offered.

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import semver from 'semver';

import { loadInstalledVersions } from './lockfile.js';
import { computeVulnerabilities, toSeverity } from './vulnerabilities.js';
import { fetchSuggestions } from './semver-suggest.js';
import { mapWithConcurrency, lookupPackage } from './registry.js';
import { manifestPathsOf } from './summary.js';
import { npmVersion } from './npm.js';
import {
  isPinBlocked, shouldScope, pinnableInstances, isPinnableInstance, defaultOverrideSelection,
  defaultScopedChoiceIndex, pinRefusalText, pinBlockedReason, noPinRoute, movedCopies,
  crossedDependents, narrowerKey,
} from './override-select.js';

/**
 * @import {
 *   AuditArgs, AuditDeps, AuditResult, Descriptor, Entry, Overrides, PlanAdvisory, PlanDependent, PlanDocument, PlanPackage,
 *   PlanScope, PlanVulnerability, Project, Report, ReportDeps, Suggestion, Vuln,
 * } from './types.js'
 */

export const PLAN_SCHEMA = 'upgrade-interactive/plan@1';
const CONCURRENCY = 8;
const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** @type {Promise<string> | null} */
let toolVersion = null;
function readToolVersion() {
  toolVersion ??= readFile(path.join(__dirname, '..', 'package.json'), 'utf8').then((raw) => JSON.parse(raw).version);
  return toolVersion;
}

/**
 * The audit the TUI runs: the installed tree from the lockfile, checked against
 * npm's advisory database.
 *
 * @param {AuditArgs} args
 * @param {AuditDeps} [deps]  the registry lookup, for a caller that tracks failures
 * @returns {Promise<AuditResult>}
 */
export async function runAudit({ cwd, descriptors, overrides, manifestPaths }, deps = {}) {
  const installed = await loadInstalledVersions(cwd);
  return computeVulnerabilities({ descriptors, installed, overrides, manifestPaths }, deps);
}

/**
 * What the plan was made from: every manifest, by path, and the lockfile. `--apply`
 * refuses a plan whose fingerprint differs, since its choices were made against
 * another project. Each part is length-prefixed, so no two different inputs hash
 * the same way.
 *
 * @param {Project} project
 * @param {string} rootDir
 */
export async function projectFingerprint(project, rootDir) {
  const hash = createHash('sha256');
  /** @param {string} text */
  const part = (text) => hash.update(`${Buffer.byteLength(text)}:`).update(text);
  for (const m of [...project.manifests].sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0))) {
    part(m.relPath);
    part(m.raw);
  }
  let lock = '';
  try {
    lock = await readFile(path.join(rootDir, 'package-lock.json'), 'utf8');
  } catch {
    // No lockfile is a state too, and it hashes as one.
  }
  part('package-lock.json');
  part(lock);
  return `sha256:${hash.digest('hex')}`;
}

/**
 * Load suggestions and run the audit for a loaded project, concurrently, as the
 * TUI does. An audit that throws reads as offline, mirroring App's catch.
 *
 * @param {Project} project
 * @param {{ audit: boolean, scope: PlanScope, fingerprint?: string }} options  `fingerprint`
 *   when the caller already has it (`--apply` checks it before any network call)
 * @param {ReportDeps} [deps]
 * @returns {Promise<Report>}
 */
export async function buildReport(project, { audit, scope, fingerprint: known }, deps = {}) {
  // Packages whose registry lookup failed, which the plan must name, as "audit"
  // does for the audit: an upgrade missing from the list this run, or a flagged
  // package whose safe versions couldn't be checked, which would otherwise read
  // as fix "none". The suggestions and the audit share the one lookup. A 404
  // isn't a failure.
  /** @type {Set<string>} */
  const unreachable = new Set();
  const lookup = deps.lookupPackage ?? lookupPackage;
  /** @param {string} name */
  const fetchPackageMeta = async (name) => {
    const { meta, failed } = await lookup(name);
    if (failed) unreachable.add(name);
    return meta;
  };
  const loadSuggestions = deps.loadSuggestions ?? ((/** @type {Descriptor} */ d) => fetchSuggestions(d, { fetchPackageMeta }));
  const audited = deps.runAudit ?? runAudit;
  const getNpm = deps.npmVersion ?? npmVersion;
  // Audit against the project root: npm workspaces share the root lockfile.
  const rootDir = path.dirname(project.root.filePath);
  const manifestPaths = manifestPathsOf(project, rootDir);

  /** @type {(Entry | null)[]} */
  const loaded = project.descriptors.map(() => null);
  const suggestions = mapWithConcurrency(
    project.descriptors,
    CONCURRENCY,
    async (descriptor) => {
      const s = await loadSuggestions(descriptor);
      return s ? { descriptor, suggestions: s } : null;
    },
    (result, _descriptor, index) => {
      loaded[index] = result;
    }
  );
  const auditing = audit
    ? Promise.resolve()
        .then(() =>
          audited({ cwd: rootDir, descriptors: project.descriptors, overrides: project.root.json.overrides || {}, manifestPaths }, { fetchPackageMeta })
        )
        .then((res) => res || { offline: false, vulns: new Map() })
        .catch(() => ({ offline: true, vulns: new Map() }))
    : Promise.resolve(null);
  const [, auditResult, fingerprint, npm] = await Promise.all([
    suggestions,
    auditing,
    known ?? projectFingerprint(project, rootDir),
    getNpm({ cwd: rootDir }),
  ]);
  const entries = loaded.filter((e) => e !== null);
  return { project, rootDir, manifestPaths, entries, auditResult, fingerprint, npm, scope, unreachable: [...unreachable].sort(byText) };
}

/**
 * @param {string} a
 * @param {string} b
 */
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The pin a top-level override holds for `name`: its string value, or the "."
 * slot of an object. Null when there is none.
 *
 * @param {Overrides | undefined} overrides
 * @param {string} name
 */
function topLevelPin(overrides, name) {
  const value = overrides && typeof overrides === 'object' ? overrides[name] : undefined;
  if (typeof value === 'string') return value;
  return value && typeof value === 'object' && typeof value['.'] === 'string' ? value['.'] : null;
}

/**
 * Every vulnerable range, grouped by advisory. One advisory can cover several
 * release lines, and the bulk endpoint returns one entry per line: showing only
 * the first made `semver` 6.3.1 look safe in the agent trials.
 *
 * @param {Vuln} vuln
 * @returns {PlanAdvisory[]}
 */
function advisoriesOf(vuln) {
  /** @type {Map<string, PlanAdvisory>} */
  const byId = new Map();
  for (const a of vuln.advisories || []) {
    // The bulk endpoint gives npm's numeric id; the GHSA id people search for is
    // the last segment of the advisory's URL.
    const ghsa = a.github_advisory_id || (a.url ? /\/(GHSA-[\w-]+)$/i.exec(a.url)?.[1] : undefined);
    const id = ghsa || (a.id != null ? String(a.id) : a.url || a.vulnerable_versions);
    let entry = byId.get(id);
    if (!entry) byId.set(id, (entry = { id, severity: toSeverity(a.severity), url: a.url ?? null, ranges: [] }));
    if (!entry.ranges.includes(a.vulnerable_versions)) entry.ranges.push(a.vulnerable_versions);
  }
  for (const entry of byId.values()) entry.ranges.sort(byText);
  return [...byId.values()].sort((a, b) => byText(a.id, b.id));
}

/**
 * The advisory range an installed version falls in, or null: the first in the
 * plan's own order, so it doesn't depend on the order the network answered in.
 *
 * @param {PlanAdvisory[]} advisories
 * @param {string | null} version
 */
function advisoryRangeOf(advisories, version) {
  if (!version || !semver.valid(version)) return null;
  for (const a of advisories) {
    const hit = a.ranges.find((range) => {
      try {
        return semver.satisfies(version, range, { includePrerelease: true });
      } catch {
        return false;
      }
    });
    if (hit) return hit;
  }
  return null;
}

/**
 * Which kind of fix `o` offers on this vulnerability, mirroring App's
 * `openOverride`: none when blocked, per-dependent pins when the package needs
 * them, one version for every copy otherwise, or nothing to pin to.
 *
 * @param {Vuln} vuln
 * @returns {PlanVulnerability['fix']}
 */
function fixKind(vuln) {
  if (isPinBlocked(vuln)) return 'blocked';
  if (shouldScope(vuln)) return 'scoped';
  return vuln.safeVersions && vuln.safeVersions.length > 0 ? 'global' : 'none';
}

/**
 * @param {string} name
 * @param {Vuln} vuln
 * @returns {PlanVulnerability}
 */
function vulnerabilityOf(name, vuln) {
  const fix = fixKind(vuln);
  const spec = defaultOverrideSelection(vuln);
  const route = noPinRoute(vuln, name);
  const advisories = advisoriesOf(vuln);
  /** @type {PlanVulnerability} */
  const out = {
    name,
    apply: false,
    version: fix === 'global' && typeof spec === 'string' ? spec : null,
    severity: vuln.severity,
    advisories,
    installed: vuln.current,
    firstPatched: vuln.firstPatched,
    inRangeFix: vuln.inRangeFix,
    heldBy: vuln.heldBy ? vuln.heldBy.map(({ key, pin }) => ({ key, pin })) : null,
    route: route ? { removeOverrides: route.removeOverrides.map(({ key, pin }) => ({ key, pin })), run: route.run, remove: false } : null,
    fix,
    reason:
      fix === 'blocked' ? pinBlockedReason(vuln, name) : fix === 'none' ? 'no published version is verified safe to pin to' : null,
  };
  if (fix === 'global') {
    out.versions = vuln.safeVersions.map((version) => ({
      version,
      moves: movedCopies(vuln, version)
        .map(({ instance, alreadySafe, crossesMajor, lowers }) => ({
          path: instance.parentPath,
          parent: instance.parentName,
          declared: instance.declaredRange,
          installed: instance.installedVersion,
          alreadySafe,
          crossesMajor,
          lowers,
        }))
        .sort((a, b) => byText(a.path, b.path)),
    }));
    const first = vuln.safeVersions[0];
    out.narrowerKey = crossedDependents(vuln, first).alreadySafe.length > 0 ? narrowerKey(name, vuln, first) : null;
  }
  if (fix === 'scoped') {
    out.dependents = pinnableInstances(vuln)
      .map(
        /** @returns {PlanDependent} */ (i) => ({
          path: i.parentPath,
          version: i.safeCandidates[defaultScopedChoiceIndex(i)],
          parent: i.parentName,
          parentVersion: i.parentVersion,
          installed: i.installedVersion,
          candidates: i.safeCandidates,
          advisoryRange: advisoryRangeOf(advisories, i.installedVersion),
        })
      )
      .sort((a, b) => byText(a.path, b.path));
    out.untouched = (vuln.instances || [])
      .filter((i) => !isPinnableInstance(i))
      .map((i) => ({
        path: i.parentPath,
        parent: i.parentName,
        installed: i.installedVersion,
        why: i.pinRefusal ? /** @type {string} */ (pinRefusalText(i.pinRefusal)) : i.vulnerable ? 'no in-range fix' : 'already safe',
      }))
      .sort((a, b) => byText(a.path, b.path));
  }
  return out;
}

/**
 * The report as a plan document. Every list is sorted, so the same project gives
 * the same JSON whatever order the network answered in.
 *
 * @param {Report} report
 * @param {{ notes?: string[] }} [options]
 * @returns {Promise<PlanDocument>}
 */
export async function reportToPlan(report, { notes = [] } = {}) {
  const { project, auditResult, manifestPaths } = report;
  const overrides = project.root.json.overrides;

  const packages = report.entries
    .map(
      /** @returns {PlanPackage} */ ({ descriptor: d, suggestions }) => ({
        id: d.id,
        choice: 'current',
        name: d.name,
        field: d.field,
        workspace: d.workspace,
        path: d.relPath,
        options: { current: d.range, range: suggestions[1]?.value ?? null, latest: suggestions[2]?.value ?? null },
        override: topLevelPin(overrides, d.name),
      })
    )
    .sort((a, b) => byText(a.id, b.id));

  const vulns = auditResult ? [...auditResult.vulns.entries()].sort(([a], [b]) => byText(a, b)) : [];
  const removable = auditResult?.removableOverrides ? [...auditResult.removableOverrides.entries()] : [];
  // Workspace projects only, like the TUI's section: a standalone project applies
  // these on its next install by design (src/components/App.js).
  const unapplied = auditResult?.unappliedOverrides && manifestPaths.length > 1 ? [...auditResult.unappliedOverrides.entries()] : [];

  return {
    schema: PLAN_SCHEMA,
    tool: await readToolVersion(),
    npm: report.npm,
    scope: report.scope,
    fingerprint: report.fingerprint,
    audit: !auditResult ? 'skipped' : auditResult.offline ? 'offline' : 'ok',
    unreachable: report.unreachable,
    packages,
    vulnerabilities: vulns.map(([name, vuln]) => {
      const v = vulnerabilityOf(name, vuln);
      // No safe version because the lookup failed, not because there is none.
      if (v.fix === 'none' && report.unreachable.includes(name)) {
        v.reason = 'the registry lookup failed, so no version could be checked; try again';
      }
      return v;
    }),
    unusedOverrides: removable
      .map(([name, info]) => ({ name, remove: false, pin: info.pin, reason: info.reason }))
      .sort((a, b) => byText(a.name, b.name)),
    overridesNotInEffect: unapplied
      .flatMap(([key, info]) =>
        info.mandates.map((m) => ({
          key,
          name: m.name,
          mandated: m.mandated,
          installed: m.found[0]?.installedVersion ?? null,
          parent: m.found[0]?.parentName ?? null,
        }))
      )
      .sort((a, b) => byText(a.key, b.key) || byText(a.name, b.name)),
    notes,
  };
}

/**
 * One value on one line: `{ "a": 1, "b": [2, 3] }`, spaced the way people and
 * agents write JSON, so an edit that types `"choice": "range"` matches.
 *
 * @param {unknown} value
 * @returns {string}
 */
function inline(value) {
  if (Array.isArray(value)) return value.length === 0 ? '[]' : `[${value.map(inline).join(', ')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    return entries.length === 0 ? '{}' : `{ ${entries.map(([k, v]) => `${JSON.stringify(k)}: ${inline(v)}`).join(', ')} }`;
  }
  return JSON.stringify(value) ?? 'null';
}

/**
 * @param {string} indent
 * @param {unknown[]} items
 */
function recordList(indent, items) {
  if (items.length === 0) return '[]';
  return `[\n${items.map((item) => `${indent}  ${inline(item)}`).join(',\n')}\n${indent}]`;
}

// A vulnerability's fields that hold one record per line.
const RECORD_LISTS = new Set(['versions', 'dependents', 'untouched']);

/**
 * One vulnerability: `name`, `apply` and `version` on its first line, every other
 * field on its own line, and each version, dependent or untouched copy on one.
 *
 * @param {PlanVulnerability} vuln
 */
function vulnerabilityBlock(vuln) {
  const { name, apply, version, ...rest } = vuln;
  const lines = [`    { ${inline({ name, apply, version }).slice(2, -2)},`];
  const fields = Object.entries(rest).filter(([, v]) => v !== undefined);
  fields.forEach(([key, value], i) => {
    const last = i === fields.length - 1;
    const body = RECORD_LISTS.has(key) && Array.isArray(value) ? recordList('      ', value) : inline(value);
    lines.push(`      ${JSON.stringify(key)}: ${body}${last ? ' }' : ','}`);
  });
  return lines.join('\n');
}

/**
 * The plan as text: still JSON for `jq` and `JSON.parse`, but laid out one record
 * per line with its identifier and editable field first. Every editable line is
 * unique, so an edit tool that matches text can target any of them, and a long
 * plan stays short enough to read. Pretty-printed, the 2026-11-04 field report's
 * project gave 3,735 lines, with `"choice": "current"` repeated 78 times.
 *
 * @param {PlanDocument} plan
 */
export function stringifyPlan(plan) {
  const { packages, vulnerabilities, unusedOverrides, overridesNotInEffect, notes, ...head } = plan;
  const lines = Object.entries(head).map(([key, value]) => `  ${JSON.stringify(key)}: ${inline(value)},`);
  lines.push(`  "packages": ${recordList('  ', packages)},`);
  lines.push(
    vulnerabilities.length === 0
      ? '  "vulnerabilities": [],'
      : `  "vulnerabilities": [\n${vulnerabilities.map(vulnerabilityBlock).join(',\n')}\n  ],`
  );
  lines.push(`  "unusedOverrides": ${recordList('  ', unusedOverrides)},`);
  lines.push(`  "overridesNotInEffect": ${recordList('  ', overridesNotInEffect)},`);
  lines.push(`  "notes": ${recordList('  ', notes)}`);
  return asciiJson(`{\n${lines.join('\n')}\n}\n`);
}

/**
 * JSON text with every non-ASCII character escaped (`\u00e9`). Windows
 * PowerShell 5.1 decodes a program's output through the console's code page
 * before `>` writes it, which mangles raw UTF-8 such as a workspace in
 * `packages/café`: the plan read back would name a workspace that doesn't
 * exist. Escapes are ASCII, so they survive, and JSON.parse restores them.
 *
 * @param {string} text  JSON, where non-ASCII can only appear inside strings
 */
export function asciiJson(text) {
  return text.replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}
