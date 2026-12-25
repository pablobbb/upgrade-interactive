// Shapes shared across modules, for the JSDoc annotations in the .js sources.
// Types only: nothing here exists at runtime, and `tsc` checks against it
// without compiling anything (see tsconfig.json). A module pulls these in with
// `/** @import { Vuln } from './types.js' */`.

// ---- Manifests and the lockfile -------------------------------------------
//
// These describe what npm writes. The code still checks every field before
// trusting it, because a hand-edited package.json can hold anything.

export type DependencyField = 'dependencies' | 'devDependencies';
export type DependencyMap = Record<string, string>;

/** An `overrides` value: a pin, or an object of pins nested under a parent key. */
export type OverrideValue = string | OverrideObject;
export interface OverrideObject {
  [key: string]: OverrideValue;
}
/** The `overrides` block of a package.json. */
export type Overrides = OverrideObject;

/** The `workspaces` field: an array of globs, or `{ packages: [...] }`. */
export type WorkspacesField = string[] | { packages?: string[] };

export interface PackageJson {
  name?: string;
  version?: string;
  dependencies?: DependencyMap;
  devDependencies?: DependencyMap;
  optionalDependencies?: DependencyMap;
  peerDependencies?: DependencyMap;
  overrides?: Overrides;
  workspaces?: WorkspacesField;
  'upgrade-interactive'?: Record<string, unknown>;
  [key: string]: unknown;
}

/** One entry of package-lock.json's `packages` map. */
export interface LockPackage {
  version?: string;
  /** A workspace or `file:` link, which has no version of its own. */
  link?: boolean;
  dependencies?: DependencyMap;
  devDependencies?: DependencyMap;
  optionalDependencies?: DependencyMap;
  peerDependencies?: DependencyMap;
  [key: string]: unknown;
}
/** package-lock.json's `packages`, keyed by install path ("" is the root). */
export type LockPackages = Record<string, LockPackage>;

export interface InstalledTree {
  versions: Map<string, Set<string>>;
  packages: LockPackages;
}

// ---- Projects -------------------------------------------------------------

/** One dependency as declared in a single manifest. */
export interface ManifestDescriptor {
  name: string;
  range: string;
  field: DependencyField;
  /** `"<field> <name>"`: one slot, since a name can be in both fields. */
  key: string;
}

export interface Manifest {
  filePath: string;
  json: PackageJson;
  raw: string;
  indent: string;
  trailingNewline: boolean;
  /** The file's line ending, kept when the tool writes it back. */
  eol: '\n' | '\r\n';
  descriptors: ManifestDescriptor[];
}

/** A manifest as loadProject returns it, tagged with its place in the project. */
export interface ProjectManifest extends Manifest {
  /** Display name; null for the root. */
  workspace: string | null;
  relPath: string;
}

export interface WorkspaceInfo {
  dir: string;
  name: string | null;
  /** Always POSIX-separated; "." for the root. */
  relPath: string;
}

/** One upgradable row: a dependency of one manifest in the project. */
export interface Descriptor {
  name: string;
  range: string;
  field: DependencyField;
  workspace: string | null;
  relPath: string;
  /** `"<relPath> <field> <name>"`, unique across the project. */
  id: string;
}

/** What App accepts: single-package callers may omit the workspace fields. */
export type InputDescriptor = Pick<Descriptor, 'name' | 'range' | 'field'> &
  Partial<Pick<Descriptor, 'id' | 'workspace' | 'relPath'>>;

export interface Project {
  root: ProjectManifest;
  manifests: ProjectManifest[];
  descriptors: Descriptor[];
  /** Discovered packages as scoped by the options; null when standalone. */
  workspaces: WorkspaceInfo[] | null;
  /** The real tree regardless of `--no-workspaces`; null when standalone. */
  discovered: WorkspaceInfo[] | null;
}

// ---- Registry and version suggestions -------------------------------------

export interface PackageMeta {
  versions: string[];
  distTags: Record<string, string>;
}

/** An advisory as npm's bulk advisories endpoint returns it. */
export interface Advisory {
  id?: number;
  url?: string | null;
  title?: string;
  severity?: string;
  vulnerable_versions: string;
  patched_versions?: string;
  cves?: string[];
  github_advisory_id?: string;
}

export interface BulkAdvisories {
  /** False when a request failed, so "none found" can't be mistaken for "couldn't check". */
  ok: boolean;
  advisories: Map<string, Advisory[]>;
}

/** The colour of the first segment that changes, and every segment after it. */
export type SpanColor = 'gray' | 'red' | 'yellow' | 'green' | 'magenta';

export interface Span {
  text: string;
  color: SpanColor | null;
}

export interface Suggestion {
  key: 'current' | 'range' | 'latest';
  /** The range to write; null for Current, or a column with nothing to offer. */
  value: string | null;
  /** Empty when the column has nothing to offer. */
  spans: Span[];
}

/** A loaded row: its descriptor and the Current / Range / Latest columns. */
export interface Entry {
  descriptor: Descriptor;
  suggestions: Suggestion[];
}

// ---- Vulnerabilities ------------------------------------------------------

export type Severity = 'critical' | 'high' | 'moderate' | 'low';

/** Why npm would ignore or reject the scoped pin an instance needs. */
export type PinRefusal =
  | { kind: 'reaches'; copy: string }
  | { kind: 'eoverride'; key: string; name: string; rootSpec: string | null }
  /** The root lists the package only in a field the tool doesn't edit. */
  | { kind: 'field'; name: string; field: 'optionalDependencies' | 'peerDependencies'; spec: string }
  | { kind: 'shadowed'; by: string; proposed?: undefined }
  | { kind: 'shadowed'; by: string; proposed: true; key: string; name: string; version: string };

/** One dependent of a vulnerable package: the edge a scoped pin would fix. */
export interface PinInstance {
  /** Null for the root project (a direct dependency). */
  parentName: string | null;
  parentPath: string;
  parentVersion: string | null;
  declaredRange: string;
  /** Null only when merged copies carry no valid version to take a floor from. */
  installedVersion: string | null;
  vulnerable: boolean;
  /** Safe versions in the declared range and no downgrade, newest last. */
  safeCandidates: string[];
  bestSafeInRange: string | null;
  /** Manifests disagree on the declared range, so no single pin is honest. */
  conflict?: boolean;
  conflictRanges?: string[];
  pinRefusal?: PinRefusal;
}

/** A user's own override that holds a package where no fix lands. */
export interface HeldPin {
  key: string;
  pin: string;
}

export interface Vuln {
  advisories: Advisory[];
  severity: Severity;
  cve: string;
  url: string | null;
  affectedRange: string;
  /** Newest installed version that is still vulnerable. */
  current: string | null;
  firstPatched: string | null;
  safeVersions: string[];
  instances: PinInstance[];
  pinStrategy: 'global' | 'scoped';
  pinConflict: boolean;
  /** Re-resolving every dependent's range would fix it with no override. */
  inRangeFix: boolean;
  /** Null when the user's overrides can't be judged. */
  heldBy: HeldPin[] | null;
}

export interface RemovableOverride {
  pin: string;
  reason: 'dead' | 'redundant';
}

/** One installed edge that an override mandates but the lockfile contradicts. */
export interface UnappliedEdge {
  parentName: string | null;
  parentVersion: string | null;
  path: string;
  installedVersion: string;
}

export interface UnappliedOverride {
  mandates: { name: string; mandated: string; found: UnappliedEdge[] }[];
}

/** A package that declares a dependency, and the range it declares. */
export interface DependentRange {
  /** Package name, a workspace's name or path, or "the root". */
  name: string;
  range: string;
}

/** One installed copy of a package, and the dependents that resolve to it. */
export interface InstalledCopy {
  path: string;
  version: string;
  dependents: DependentRange[];
}

/** A pin this run wrote or found present, and the copies still below it after the install. */
export interface PinNotLanded {
  name: string;
  /** The parent key it sits under; null for a top-level pin. */
  parent: string | null;
  pin: string;
  copies: InstalledCopy[];
  /** Every dependent of those copies declares a range the pin satisfies. */
  inRange: boolean;
}

/** A pin under a "parent@version" key that no installed parent matches. */
export interface PinUnmatched {
  name: string;
  /** The parent key it sits under. */
  parent: string;
  pin: string;
}

/** An override from before this run that the lockfile still doesn't reflect. */
export interface StaleOverride {
  name: string;
  parent: string | null;
  pin: string;
  installed: string[];
}

/** A stale override an install acted on: how many copies sat on its pin before and after. */
export interface StaleOverrideApplied extends StaleOverride {
  before: number;
  after: number;
}

/** A package the run's audit flagged that the new lockfile still has a vulnerable copy of. */
export interface StillVulnerable {
  name: string;
  versions: string[];
  copies: InstalledCopy[];
  /** No safe version at all; one inside what the dependents declare; or only outside it. */
  reason: 'unpatched' | 'in-range' | 'outside';
  firstPatched: string | null;
}

/** What an install left behind, read back from the lockfile it wrote. */
export interface InstallCheck {
  notLanded: PinNotLanded[];
  unmatched: PinUnmatched[];
  stale: StaleOverride[];
  stillVulnerable: StillVulnerable[];
}

/** A registry lookup: `failed` when it errored, not when the package is absent. */
export interface PackageLookup {
  meta: PackageMeta | null;
  failed: boolean;
}

export interface AuditResult {
  offline: boolean;
  vulns: Map<string, Vuln>;
  removableOverrides?: Map<string, RemovableOverride>;
  unappliedOverrides?: Map<string, UnappliedOverride>;
}

// ---- Override specs (what the UI stages and the writer writes) ------------

export interface ScopedPin {
  /** Null pins the root project's own (direct) edge. */
  parentName: string | null;
  /** Absent in the older spec shape, which the writer still accepts. */
  parentVersion?: string | null;
  version: string;
  /** The `overrides` key, when the bare parent name would reach too far. */
  parentSelector?: string;
}

export interface ScopedSpec {
  scoped: ScopedPin[];
}

/** A version string pins every instance; a ScopedSpec pins per dependent. */
export type OverrideSpec = string | ScopedSpec;

/** A staged override, with the row that owns it. */
export interface StagedOverride {
  spec: OverrideSpec;
  originKey: string;
  /** Owning workspace's label; null when staged from the shared section. */
  originLabel: string | null;
}

// ---- Writer results -------------------------------------------------------

export interface AppliedUpgrade {
  name: string;
  field: DependencyField;
  from: string;
  to: string;
}

export interface ProjectAppliedUpgrade extends AppliedUpgrade {
  workspace: string | null;
  relPath: string;
}

export interface WrittenOverride {
  name: string;
  to: string;
  /** The parent key it was nested under; absent for a top-level pin. */
  parent?: string;
}

/** A pin the user's overrides hold a package with, to delete: a `HeldPin` plus the package it pins. */
export interface HeldPinRemoval extends HeldPin {
  name: string;
}

export interface RemovedOverride {
  name: string;
  /** The parent key it sat under; absent for a top-level entry. */
  parent?: string;
}

export interface ApplyResult<A extends AppliedUpgrade = AppliedUpgrade> {
  applied: A[];
  overrides: WrittenOverride[];
  removed: RemovedOverride[];
  /** Accepted pins that were already in the manifest, so nothing was written. */
  alreadyPresent: WrittenOverride[];
}

// ---- Display rows ---------------------------------------------------------

export interface UnappliedListItem {
  key: string;
  name: string;
  mandated: string;
  installed: string | null;
  parentName?: string | null;
}

export type DisplayRow =
  | { kind: 'loading'; key: string }
  | { kind: 'wsheader'; key: string; relPath: string; workspace: string | null }
  | { kind: 'header'; key: string; title: string }
  | { kind: 'dep'; key: string; descriptor: Descriptor; entry: Entry; vuln: Vuln | null }
  | { kind: 'vuln'; key: string; name: string; vuln: Vuln }
  | { kind: 'override'; key: string; name: string; pin: string; reason: RemovableOverride['reason'] }
  | {
      kind: 'unapplied';
      key: string;
      name: string;
      mandated: string;
      installed: string | null;
      parentName: string | null;
    };

// ---- Agent mode: the plan and result documents ----------------------------
//
// What `--json` prints and `--apply` reads back (src/report.js, src/plan.js).
// Fields marked EDITABLE are the only ones `--apply` acts on; the rest inform
// the choice and are recomputed, never trusted.

/** How the plan's project was loaded; `--apply` loads it the same way. */
export interface PlanScope {
  workspaces: boolean;
  filter: string[];
  audit: boolean;
}

export type PlanChoice = 'current' | 'range' | 'latest';

export interface PlanPackage {
  /** `"<path> <field> <name>"`, unique across the project. */
  id: string;
  /** EDITABLE. */
  choice: PlanChoice;
  name: string;
  field: DependencyField;
  workspace: string | null;
  path: string;
  /** The range each choice writes; null when that column isn't offered. */
  options: { current: string; range: string | null; latest: string | null };
  /** The pin a top-level override already holds for this name, or null. */
  override: string | null;
}

export interface PlanAdvisory {
  id: string;
  /** As `toSeverity` reads the advisory's own: null when it names none. */
  severity: Severity | null;
  url: string | null;
  ranges: string[];
}

/** One copy a global pin governs. */
export interface PlanMove {
  path: string;
  parent: string | null;
  declared: string;
  installed: string | null;
  alreadySafe: boolean;
  crossesMajor: boolean;
  lowers: boolean;
}

export interface PlanVersion {
  version: string;
  moves: PlanMove[];
}

/** A fix that needs no pin: delete the listed overrides, then run the command. */
export interface PlanRoute {
  removeOverrides: HeldPin[];
  run: string;
  /** EDITABLE: delete `removeOverrides` on apply. The command is never run. */
  remove: boolean;
}

/** One vulnerable copy a scoped fix pins. */
export interface PlanDependent {
  path: string;
  /** EDITABLE: one of `candidates`. */
  version: string;
  parent: string | null;
  parentVersion: string | null;
  installed: string | null;
  candidates: string[];
  advisoryRange: string | null;
}

/** A copy a scoped fix leaves alone, and why. */
export interface PlanUntouched {
  path: string;
  parent: string | null;
  installed: string | null;
  why: string;
}

export interface PlanVulnerability {
  name: string;
  /** EDITABLE: write the pin `o` would stage. */
  apply: boolean;
  /** EDITABLE on a global fix: one of `versions`. Null otherwise. */
  version: string | null;
  severity: Severity;
  advisories: PlanAdvisory[];
  installed: string | null;
  firstPatched: string | null;
  inRangeFix: boolean;
  heldBy: HeldPin[] | null;
  route: PlanRoute | null;
  fix: 'global' | 'scoped' | 'blocked' | 'none';
  reason: string | null;
  /** Global fixes: the picker's list, with every copy each version governs. */
  versions?: PlanVersion[];
  narrowerKey?: string | null;
  /** Scoped fixes: the copies the fix pins, and the ones it leaves alone. */
  dependents?: PlanDependent[];
  untouched?: PlanUntouched[];
}

export interface PlanUnusedOverride {
  name: string;
  /** EDITABLE. */
  remove: boolean;
  pin: string;
  reason: RemovableOverride['reason'];
}

export interface PlanNotInEffect {
  key: string;
  name: string;
  mandated: string;
  installed: string | null;
  parent: string | null;
}

export interface PlanDocument {
  schema: 'upgrade-interactive/plan@1';
  tool: string;
  npm: string | null;
  scope: PlanScope;
  fingerprint: string;
  audit: 'ok' | 'offline' | 'skipped';
  /**
   * Packages whose registry lookup failed: missing from `packages`, flagged with
   * fix "none" because no version could be checked, or an override left out of
   * `unusedOverrides` because it couldn't be judged.
   */
  unreachable: string[];
  packages: PlanPackage[];
  vulnerabilities: PlanVulnerability[];
  unusedOverrides: PlanUnusedOverride[];
  overridesNotInEffect: PlanNotInEffect[];
  notes: string[];
}

/** A pin the install didn't apply, with the route that lands it. */
export interface ResultNotLanded extends PinNotLanded {
  route: string;
}

export interface ResultInstall {
  /** npm's exit code; null when npm couldn't be started. */
  code: number | null;
  /** False when npm exited 0 but left no package-lock.json to read, so nothing below was checked. */
  checked: boolean;
  notLanded: ResultNotLanded[];
  unmatched: PinUnmatched[];
  stale: StaleOverride[];
  stillVulnerable: StillVulnerable[];
  /** Older overrides this install applied (workspace projects). */
  staleApplied: StaleOverrideApplied[];
}

export type ResultDocument =
  | {
      schema: 'upgrade-interactive/result@1';
      ok: true;
      dryRun: boolean;
      npm: string | null;
      /** `path` is the manifest's directory from the root, as in the plan; a workspace may have no name. */
      applied: (AppliedUpgrade & { workspace: string | null; path: string })[];
      overrides: WrittenOverride[];
      removed: RemovedOverride[];
      alreadyPresent: WrittenOverride[];
      warnings: string[];
      /** What the result can't show, such as a dry run's limits. */
      notes: string[];
      /** Null after `--dry-run` or `--no-install`, or when nothing was written. */
      install: ResultInstall | null;
    }
  | { schema: 'upgrade-interactive/result@1'; ok: false; error: string }
  | { schema: 'upgrade-interactive/result@1'; ok: false; problems: string[] };

// ---- Tests ----------------------------------------------------------------

/**
 * Every field optional, all the way down. For test fixtures that deliberately
 * carry only the fields the code under test reads.
 */
export type DeepPartial<T> = T extends (infer U)[]
  ? DeepPartial<U>[]
  : T extends Map<infer K, infer V>
    ? Map<K, DeepPartial<V>>
    : T extends object
      ? { [P in keyof T]?: DeepPartial<T[P]> }
      : T;

// ---- Agent mode's internals, shared between modules

/** What the audit is run with: the TUI's and the report's. */
export interface AuditArgs {
  cwd: string;
  descriptors: Descriptor[];
  overrides: Overrides;
  manifestPaths: readonly string[];
}

/** The registry lookup the audit makes, for a caller that tracks failures. */
export interface AuditDeps {
  fetchPackageMeta?: (name: string) => Promise<PackageMeta | null>;
  /** The advisories lookup; the live npm endpoint when absent. */
  fetchBulkAdvisories?: (versionsByName: Record<string, Iterable<string>>) => Promise<BulkAdvisories>;
}

/** The network and npm calls `buildReport` makes, injectable in tests. */
export interface ReportDeps {
  loadSuggestions?: (descriptor: Descriptor) => Promise<Suggestion[] | null>;
  /** Used when `loadSuggestions` isn't given. */
  lookupPackage?: (name: string) => Promise<PackageLookup>;
  /** Given the lookup that records failures for `unreachable`. */
  runAudit?: (args: AuditArgs, deps: AuditDeps) => Promise<AuditResult | null | undefined>;
  npmVersion?: (options: { cwd: string }) => Promise<string | null>;
}

/** What `buildReport` gathers; `reportToPlan` turns it into the plan. */
export interface Report {
  project: Project;
  rootDir: string;
  manifestPaths: readonly string[];
  entries: Entry[];
  auditResult: AuditResult | null;
  fingerprint: string;
  npm: string | null;
  scope: PlanScope;
  /** Packages whose registry lookup failed, sorted. */
  unreachable: string[];
}

/** The command line, as `parseCliArgs` reads it. */
export interface CliArgs {
  command: 'tui' | 'report' | 'apply' | 'help' | 'version';
  applyFile: string | null;
  dryRun: boolean;
  json: boolean;
}

/**
 * What agent mode (src/agent.js) reads from and writes to: the process, from
 * cli.js, or an in-memory project, from the project site's live demo.
 */
export interface AgentIo {
  stdout(text: string): void;
  stderr(text: string): void;
  /** The directory the run treats as the current one. */
  cwd: string;
  env: Record<string, string | undefined>;
  stdinIsTTY: boolean;
  /** The plan, for `--apply -`. */
  readStdin(): Promise<Buffer>;
}
