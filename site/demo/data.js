// The live demos' project, wired into the real code. Everything the TUI decides
// (Range/Latest, the audit, what Enter would write, the summary), and everything
// --json and --apply print, comes from the same modules the CLI runs. Only the
// registry calls are replaced, with answers read from registry.json.
//
// No DOM and no JSON imports, so it runs both in the browser bundles and under
// Node, where test/unit/demo-fixture.test.mjs and agent-demo.test.mjs check it.
// (Node 18 and Node 22+ disagree on the syntax for importing JSON, so callers
// pass the parsed files.)

import semver from 'semver';
import { parseManifest, applyProject } from '../../src/package-file.js';
import { parseLockfile } from '../../src/lockfile.js';
import { fetchSuggestions } from '../../src/semver-suggest.js';
import { computeVulnerabilities } from '../../src/vulnerabilities.js';
import { runAudit } from '../../src/report.js';
import { resolveToggles } from '../../src/flags.js';
import {
  formatSummary, isMonorepoProject, manifestPathsOf, ABORTED_TEXT, NO_CHANGES_TEXT,
} from '../../src/summary.js';

/**
 * @import {
 *   Advisory, AuditArgs, BulkAdvisories, Descriptor, OverrideSpec, PackageJson, PackageMeta, Project,
 *   ProjectManifest, ReportDeps,
 * } from '../../src/types.js'
 */

/**
 * @typedef {{ packageJson: PackageJson, lockfile: unknown }} DemoProject  site/demo/project.json
 * @typedef {{ packages: Record<string, PackageMeta>, advisories: Record<string, Advisory[]> }} DemoRegistry
 *   site/demo/registry.json
 */

/** Where the demo project "lives". Shown nowhere; only paths are built from it. */
export const DEMO_DIR = '/demo';

/**
 * The keys pressed once the list has loaded, before anyone touches it: axios to
 * Latest, then down past chalk to react, which takes Range. The README
 * screenshot is the frame they leave behind (generate-screenshot's fixture.mjs
 * presses the same ones), so the live demo opens on the screen the image shows.
 */
export const OPENING_KEYS = Object.freeze(['\x1b[C', '\x1b[C', '\x1b[B', '\x1b[B', '\x1b[C']);

/**
 * The height `App` sizes its list window to. ink-testing-library's stdout has no
 * `rows`, so the screenshot gets App's own fallback of 24, and the live demo
 * reports the same, or the two would window the list differently.
 */
export const DEMO_ROWS = 24;

/**
 * True once a frame shows the whole list: "Loading..." stands in for both rows
 * still loading and the audit sections while the audit runs.
 *
 * @param {string | undefined} frame
 */
export const isLoaded = (frame) => frame != null && frame !== '' && !frame.includes('Loading...');

/**
 * Wait for `ready(frame())`, polling. Throws after `timeout` ms.
 *
 * @param {() => string | undefined} frame
 * @param {(frame: string | undefined) => boolean} ready
 * @param {string} label
 */
export async function waitForFrame(frame, ready, label, timeout = 10000) {
  const deadline = Date.now() + timeout;
  while (!ready(frame())) {
    if (Date.now() > deadline) throw new Error(`demo: timed out waiting for ${label}`);
    await tick();
  }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 25));

/**
 * Type `keys` into a running App, each one once the last has produced its frame.
 * Every key must change the frame, as OPENING_KEYS all do.
 *
 * Ink re-subscribes the input handler in an effect after every commit, so a key
 * that arrives between a render and that effect reaches the previous render's
 * handler, which acts on stale state and changes nothing. A person never types
 * that fast; a script can, and a browser running on virtual time (headless
 * Chrome in CI) does it reliably. So a key that leaves the frame unchanged is
 * sent again: since it changed nothing, it can't have been applied twice.
 *
 * @param {(data: string) => void} write
 * @param {() => string | undefined} frame
 * @param {readonly string[]} keys
 */
export async function typeKeys(write, frame, keys) {
  await tick();
  for (const key of keys) {
    const before = frame();
    const label = `the frame after key ${JSON.stringify(key)}`;
    for (let attempt = 1; ; attempt++) {
      write(key);
      try {
        await waitForFrame(frame, (f) => f !== before, label, 500);
        break;
      } catch (err) {
        if (attempt === 5) throw err;
      }
    }
    await tick();
  }
}

/** What a demo run prints once it would have handed over to `npm install`. */
export const DEMO_NOTE = 'Demo: the real run writes package.json and runs npm install here.\n';

/**
 * The demo project's files as they would be on disk: package.json as npm
 * writes it, and the lockfile.
 *
 * @param {DemoProject} project
 */
export function projectFiles(project) {
  return {
    packageJson: `${JSON.stringify(project.packageJson, null, 2)}\n`,
    lockfile: `${JSON.stringify(project.lockfile, null, 2)}\n`,
  };
}

/**
 * The registry, answered from registry.json: the two lookups the code makes,
 * and `misses`, the names it asked about that registry.json can't answer. The
 * real lookup returns null for those too, so the screen just loses a row; the
 * fixture tests fail on any instead.
 *
 * @param {DemoRegistry} registry
 */
export function registryDeps(registry) {
  /** @type {Set<string>} */
  const misses = new Set();

  /** @param {string} name */
  const fetchPackageMeta = async (name) => {
    const meta = registry.packages[name];
    if (!meta) {
      misses.add(name);
      return null;
    }
    return { versions: [...meta.versions], distTags: { ...meta.distTags } };
  };

  // Like the endpoint: for each name, the advisories affecting at least one of
  // the versions asked about.
  /**
   * @param {Record<string, Iterable<string>>} versionsByName
   * @returns {Promise<BulkAdvisories>}
   */
  const fetchBulkAdvisories = async (versionsByName) => {
    /** @type {Map<string, Advisory[]>} */
    const advisories = new Map();
    for (const [name, iterable] of Object.entries(versionsByName)) {
      const versions = [...iterable];
      const hits = (registry.advisories[name] || []).filter((a) =>
        versions.some((v) => semver.satisfies(v, a.vulnerable_versions))
      );
      if (hits.length > 0) advisories.set(name, hits.map((a) => ({ ...a })));
    }
    return { ok: true, advisories };
  };

  return { fetchPackageMeta, fetchBulkAdvisories, misses };
}

/**
 * What --json and --apply (src/agent.js) take to run on registry.json: the
 * lookups, and the audit with its advisories from there too. npm can't run in a
 * browser, so its version reads as unknown, as it does wherever npm can't be
 * run.
 *
 * @param {DemoRegistry} registry
 * @returns {ReportDeps & { misses: Set<string> }}
 */
export function agentDeps(registry) {
  const { fetchPackageMeta, fetchBulkAdvisories, misses } = registryDeps(registry);
  return {
    lookupPackage: async (name) => ({ meta: await fetchPackageMeta(name), failed: false }),
    runAudit: (args, deps) => runAudit(args, { ...deps, fetchBulkAdvisories }),
    npmVersion: async () => null,
    misses,
  };
}

/**
 * One run of the demo, built from fresh copies of the fixtures: `applyProject`
 * edits the manifest it is given, so a restart must not reuse the last run's.
 *
 * @param {DemoProject} project
 * @param {DemoRegistry} registry
 */
export function demoSession(project, registry) {
  const files = projectFiles(project);
  const raw = files.packageJson;
  /** @type {ProjectManifest} */
  const root = Object.assign(parseManifest(raw, `${DEMO_DIR}/package.json`), { workspace: null, relPath: '.' });
  // The shape loadProject gives a standalone project.
  /** @type {Descriptor[]} */
  const descriptors = root.descriptors.map((d) => ({
    name: d.name,
    range: d.range,
    field: d.field,
    workspace: null,
    relPath: '.',
    id: `. ${d.field} ${d.name}`,
  }));
  /** @type {Project} */
  const demo = { root, manifests: [root], descriptors, workspaces: null, discovered: null };
  const installed = parseLockfile(files.lockfile);
  const { audit, section } = resolveToggles({ args: [], env: {}, config: root.json['upgrade-interactive'] });

  const { fetchPackageMeta, fetchBulkAdvisories, misses } = registryDeps(registry);

  /** @param {Descriptor} descriptor */
  const loadSuggestions = (descriptor) => fetchSuggestions(descriptor, { fetchPackageMeta });

  /** @param {AuditArgs} args */
  const runAudit = ({ descriptors: rows, overrides, manifestPaths }) =>
    computeVulnerabilities({ descriptors: rows, installed, overrides, manifestPaths }, { fetchPackageMeta, fetchBulkAdvisories });

  /**
   * What the CLI prints after the TUI closes, up to where it would write
   * package.json and install. Mirrors the start of cli.js's post-TUI path.
   *
   * @param {Map<string, string>} selections
   * @param {Record<string, OverrideSpec>} overrides
   * @param {string[]} removals
   * @returns {Promise<string>}
   */
  const finish = async (selections, overrides, removals) => {
    if (selections.size === 0 && Object.keys(overrides).length === 0 && removals.length === 0) {
      return `\n${NO_CHANGES_TEXT}`;
    }
    let result;
    try {
      result = await applyProject(demo, selections, overrides, removals, { write: false });
    } catch (err) {
      return `\n${/** @type {Error} */ (err).message}\n`;
    }
    const { applied, overrides: written, removed, alreadyPresent } = result;
    const summary = formatSummary({ applied, overrides: written, removed, alreadyPresent, isMonorepo: isMonorepoProject(demo) });
    if (applied.length === 0 && written.length === 0 && removed.length === 0) {
      return `\n${summary}No effective changes.\n`;
    }
    return `\n${summary}\n${DEMO_NOTE}`;
  };

  return {
    /** The props `App` gets from cli.js, with the registry swapped out. */
    appProps: {
      descriptors,
      audit,
      section,
      cwd: DEMO_DIR,
      overrides: root.json.overrides || {},
      manifestPaths: manifestPathsOf(demo, DEMO_DIR),
      loadSuggestions,
      runAudit,
    },
    finish,
    aborted: `\n${ABORTED_TEXT}`,
    misses,
  };
}
