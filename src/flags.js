// Resolve a boolean toggle from flags > env var > package.json config > default(true).
// Precedence, highest first:
//   1. --no-<x> command-line flag  -> false
//   2. --<x> command-line flag     -> true
//   3. NUI_<X> environment variable (0/false/no/off = false, anything else = true)
//   4. package.json "upgrade-interactive" config boolean
//   5. default -> true

/** @import { CliArgs } from './types.js' */

/**
 * @typedef {{ onFlag: string, offFlag: string, envVar: string, configKey: string }} ToggleSpec
 * @typedef {{ args: string[], env: Record<string, string | undefined>, config?: Record<string, unknown> | null }} ToggleSources
 * @typedef {keyof typeof TOGGLES} ToggleName
 */

/**
 * @param {ToggleSources & ToggleSpec} options
 * @returns {boolean}
 */
export function resolveToggle({ args, env, config, onFlag, offFlag, envVar, configKey }) {
  if (args.includes(offFlag)) return false;
  if (args.includes(onFlag)) return true;
  const envVal = env[envVar];
  if (envVal != null && envVal !== '') {
    return !/^(0|false|no|off)$/i.test(envVal.trim());
  }
  const configVal = config ? config[configKey] : undefined;
  if (typeof configVal === 'boolean') return configVal;
  return true;
}

// Every boolean toggle the CLI exposes, defined once so they all behave
// identically. The key is the name used in code; each spec is the flag / env
// var / config key it reads. Keeping these in one table is what guarantees
// --install, --audit and --section share the same precedence rules.
export const TOGGLES = {
  install: { onFlag: '--install', offFlag: '--no-install', envVar: 'NUI_INSTALL', configKey: 'install' },
  audit: { onFlag: '--audit', offFlag: '--no-audit', envVar: 'NUI_AUDIT', configKey: 'audit' },
  section: { onFlag: '--section', offFlag: '--no-section', envVar: 'NUI_SECTION', configKey: 'section' },
};

/**
 * Resolve all CLI toggles at once, e.g. { install, audit, section }.
 * @param {ToggleSources} sources
 * @returns {Record<ToggleName, boolean>}
 */
export function resolveToggles({ args, env, config }) {
  /** @type {Record<string, boolean>} */
  const out = {};
  for (const [name, spec] of Object.entries(TOGGLES)) {
    out[name] = resolveToggle({ args, env, config, ...spec });
  }
  // Every key of TOGGLES was just filled in.
  return /** @type {Record<ToggleName, boolean>} */ (out);
}

// Every option that takes no value. The toggles' flags come from TOGGLES.
const BARE_OPTIONS = new Set([
  ...Object.values(TOGGLES).flatMap((spec) => [spec.onFlag, spec.offFlag]),
  '--no-workspaces',
  '--json',
  '--dry-run',
  '-h',
  '--help',
  '-v',
  '--version',
]);

/**
 * Check the whole command line and say what to run. Strict, because nothing else
 * would catch a typo: `--apply plan.json --dryrun` would really write. Throws on
 * an unknown option, a stray argument, an option missing its value, `--apply`
 * given twice, and the combinations that contradict each other. `-h` wins over
 * all of it.
 *
 * @param {string[]} args
 * @returns {CliArgs}
 */
export function parseCliArgs(args) {
  // Asking for help is never an error, whatever else is on the line.
  if (args.includes('-h') || args.includes('--help')) return { command: 'help', applyFile: null, dryRun: false, json: false };
  /** @type {string | null} */
  let applyFile = null;
  let scoped = false;
  /** @param {string} file */
  const setApplyFile = (file) => {
    // Two plans can't both apply, and keeping the last one would hide the slip.
    if (applyFile !== null) throw new Error('--apply was given twice; pass one plan');
    if (file === '') throw new Error('--apply needs a plan file, or - for stdin');
    applyFile = file;
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (BARE_OPTIONS.has(a)) continue;
    if (a === '-w' || a === '--workspace') {
      const val = args[i + 1];
      // An empty value is a variable that wasn't set (`-w "$WS"`): refused, or the
      // run would quietly cover every workspace.
      if (val === undefined || val === '' || val.startsWith('-')) throw new Error(`${a} needs a workspace name or path`);
      scoped = true;
      i++;
    } else if (a.startsWith('--workspace=') || a.startsWith('-w=')) {
      if (a.slice(a.indexOf('=') + 1) === '') throw new Error(`${a.slice(0, a.indexOf('='))} needs a workspace name or path`);
      scoped = true;
    } else if (a === '--apply') {
      const val = args[i + 1];
      // A lone "-" reads the plan from stdin.
      if (val === undefined || (val.startsWith('-') && val !== '-')) throw new Error('--apply needs a plan file, or - for stdin');
      setApplyFile(val);
      i++;
    } else if (a.startsWith('--apply=')) {
      setApplyFile(a.slice('--apply='.length));
    } else if (a.startsWith('-')) {
      throw new Error(`Unknown option: ${a}`);
    } else {
      throw new Error(`Unexpected argument: ${a}`);
    }
  }

  const has = (/** @type {string[]} */ ...flags) => flags.some((f) => args.includes(f));
  const json = has('--json');
  const dryRun = has('--dry-run');
  if (dryRun && applyFile === null) throw new Error('--dry-run needs --apply');
  if (applyFile !== null) {
    const audit = TOGGLES.audit;
    if (scoped || has('--no-workspaces', audit.onFlag, audit.offFlag)) {
      throw new Error("--apply takes -w, --no-workspaces and --audit from the plan; leave them off");
    }
  }

  /** @type {CliArgs['command']} */
  const command = has('-v', '--version') ? 'version' : applyFile !== null ? 'apply' : json ? 'report' : 'tui';
  return { command, applyFile, dryRun, json };
}

// Parse the workspace-scoping flags: `--no-workspaces` (root manifest only) and
// a repeatable `-w`/`--workspace <name>` filter (`-w=x` / `--workspace=x` too).
/**
 * @param {string[]} args
 * @returns {{ workspaces: boolean, filter: string[] }}
 */
export function parseWorkspaceOptions(args) {
  const workspaces = !args.includes('--no-workspaces');
  /** @type {string[]} */
  const filter = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-w' || a === '--workspace') {
      const val = args[i + 1];
      if (val && !val.startsWith('-')) {
        filter.push(val);
        i++;
      }
    } else if (a.startsWith('--workspace=')) {
      filter.push(a.slice('--workspace='.length));
    } else if (a.startsWith('-w=')) {
      filter.push(a.slice('-w='.length));
    }
  }
  return { workspaces, filter };
}
