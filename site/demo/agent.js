// The Agent / CI demo on the project site: the real `--json` and `--apply`
// (src/agent.js, the code the CLI runs) on the demo project, which sits in an
// in-memory file system (shims/fs.js). The plan is really written to plan.json,
// edited there, and read back by --apply, whose fingerprint check, refusals and
// result documents are all the real ones. scripts/build-site.mjs bundles this
// as _site/agent-demo.js, and site/index.html loads it when the Agent / CI view
// is on screen. Without it, the page shows the same commands as static text.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runReport, runApply } from '../../src/agent.js';
import { parseCliArgs } from '../../src/flags.js';
import { stringifyPlan } from '../../src/report.js';
import { agentDeps, projectFiles, DEMO_DIR } from './data.js';
import { setFiles, getFile, writeFileSync } from './shims/fs.js';
import { Buffer } from './shims/buffer.js';
import project from './project.json';
import registry from './registry.json';
import toolPackage from '../../package.json';

/** @import { AgentIo, PlanDocument } from '../../src/types.js' */

const PLAN = `${DEMO_DIR}/plan.json`;
const PACKAGE_JSON = `${DEMO_DIR}/package.json`;
// report.js reads the tool's version from ../package.json next to its own
// module, which in the bundle is this file's URL turned into a path. Same
// computation here, so the version lands where it looks.
const TOOL_PACKAGE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json');

/**
 * @typedef {{
 *   comment: string,
 *   args: string[],
 *   env?: Record<string, string>,
 *   toPlan?: boolean,
 *   json?: boolean,
 * }} Step
 */

/** The round trip, as the static page shows it, made runnable. @type {Step[]} */
const STEPS = [
  { comment: 'every upgrade, vulnerability and fix; writes nothing', args: ['--json'], toPlan: true },
  { comment: 'check the edits: nothing written or installed', args: ['--apply', 'plan.json', '--dry-run'], json: true },
  {
    comment: "write package.json (npm install is off here: a browser can't run npm)",
    args: ['--apply', 'plan.json'],
    env: { NUI_INSTALL: '0' },
    json: true,
  },
];

/** Edits to try on plan.json, each a field the plan says to edit. */
const EDITS = [
  {
    label: 'axios → latest',
    edit: (/** @type {PlanDocument} */ plan) => setField(plan.packages, 'axios', (p) => (p.choice = 'latest')),
  },
  {
    label: 'pin minimist',
    edit: (/** @type {PlanDocument} */ plan) => setField(plan.vulnerabilities, 'minimist', (v) => (v.apply = true)),
  },
  {
    label: 'remove glob-parent',
    edit: (/** @type {PlanDocument} */ plan) => setField(plan.unusedOverrides, 'glob-parent', (o) => (o.remove = true)),
  },
  {
    label: 'react → latest (not offered)',
    edit: (/** @type {PlanDocument} */ plan) => setField(plan.packages, 'react', (p) => (p.choice = 'latest')),
  },
];

/**
 * @template {{ name: string }} T
 * @param {T[]} list
 * @param {string} name
 * @param {(item: T) => void} change
 */
function setField(list, name, change) {
  const item = list.find((x) => x.name === name);
  if (!item) throw new Error(`plan.json has no ${name} entry; run --json again`);
  change(item);
}

function resetFiles() {
  const files = projectFiles(project);
  setFiles({
    [PACKAGE_JSON]: files.packageJson,
    [`${DEMO_DIR}/package-lock.json`]: files.lockfile,
    [TOOL_PACKAGE]: JSON.stringify({ name: toolPackage.name, version: toolPackage.version }),
  });
}

/** A line diff of two small texts: [' ' | '+' | '-', line][]. @param {string} before @param {string} after */
function lineDiff(before, after) {
  const a = before.split('\n');
  const b = after.split('\n');
  const lcs = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  }
  /** @type {[string, string][]} */
  const out = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) out.push([' ', a[i++]]), j++;
    // Removals before additions, as git prints them.
    else if (i < a.length && (j === b.length || lcs[i + 1][j] >= lcs[i][j + 1])) out.push(['-', a[i++]]);
    else out.push(['+', b[j++]]);
  }
  // The changed lines and two of context either side, as git shows them; `…`
  // marks what's skipped.
  const changed = out.map(([mark]) => mark !== ' ');
  /** @type {[string, string][]} */
  const hunks = [];
  let skipped = false;
  for (const [k, entry] of out.entries()) {
    const near = changed.slice(Math.max(0, k - 2), k + 3).some(Boolean);
    if (near && !(k === out.length - 1 && entry[1] === '')) {
      if (skipped && hunks.length > 0) hunks.push(['…', '']);
      hunks.push(entry);
      skipped = false;
    } else skipped = true;
  }
  return hunks;
}

/**
 * @param {string} tag
 * @param {Record<string, string>} [attrs]
 * @param {(Node | string)[]} [children]
 */
function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...children);
  return node;
}

/** @param {HTMLElement} figure */
function mount(figure) {
  resetFiles();
  let json = false;
  let busy = false;

  const editor = /** @type {HTMLTextAreaElement} */ (
    el('textarea', { class: 'agent-editor', spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off', 'aria-label': 'plan.json' })
  );
  editor.addEventListener('input', () => writeFileSync(PLAN, editor.value));
  const planNote = el('span', { class: 'agent-plan-note', role: 'status' });
  const edits = el('div', { class: 'agent-edits' }, [el('span', { class: 'agent-plan-name' }, ['plan.json']), 'try:']);
  for (const { label, edit } of EDITS) {
    const button = el('button', { type: 'button' }, [label]);
    button.addEventListener('click', () => {
      try {
        const plan = /** @type {PlanDocument} */ (JSON.parse(editor.value));
        edit(plan);
        editor.value = stringifyPlan(plan);
        writeFileSync(PLAN, editor.value);
        planNote.textContent = `edited: ${label}`;
      } catch (err) {
        planNote.textContent = err instanceof SyntaxError ? "plan.json isn't valid JSON: fix it or run --json again" : String(/** @type {Error} */ (err).message);
      }
    });
    edits.append(button);
  }
  const planBox = el('div', { class: 'agent-plan' }, [edits, editor, planNote]);
  planBox.hidden = true;

  /** @type {{ step: Step, command: HTMLElement, output: HTMLElement, button: HTMLButtonElement }[]} */
  const rows = [];
  const commandText = (/** @type {Step} */ step) => {
    const env = step.env ? `${Object.entries(step.env).map(([k, v]) => `${k}=${v}`).join(' ')} ` : '';
    const args = [...step.args, ...(step.json && json ? ['--json'] : [])];
    return `${env}npx upgrade-interactive ${args.join(' ')}${step.toPlan ? ' > plan.json' : ''}`;
  };

  /** @param {Step} step @param {HTMLElement} output */
  async function run(step, output) {
    /** @type {[string, string][]} */
    const printed = [];
    /** @type {AgentIo} */
    const io = {
      stdout: (text) => void printed.push(['out', text]),
      stderr: (text) => void printed.push(['err', text]),
      cwd: DEMO_DIR,
      env: step.env ?? {},
      stdinIsTTY: false,
      readStdin: async () => Buffer.from(''),
    };
    const args = [...step.args, ...(step.json && json ? ['--json'] : [])];
    const before = getFile(PACKAGE_JSON) ?? '';
    const code = step.toPlan ? await runReport(args, io, agentDeps(registry)) : await runApply(args, parseCliArgs(args), io, agentDeps(registry));

    output.replaceChildren();
    if (step.toPlan) {
      // `> plan.json`: stdout goes to the file, as a shell would send it.
      const plan = printed.filter(([kind]) => kind === 'out').map(([, text]) => text).join('');
      writeFileSync(PLAN, plan);
      editor.value = plan;
      planBox.hidden = false;
      planNote.textContent = '';
      for (const [kind, text] of printed) if (kind === 'err') output.append(el('span', { class: 'err' }, [text]));
      output.append(el('span', { class: 'note' }, [`wrote plan.json (${plan.split('\n').length - 1} lines), below\n`]));
    } else {
      for (const [kind, text] of printed) output.append(kind === 'err' ? el('span', { class: 'err' }, [text]) : text);
    }
    const after = getFile(PACKAGE_JSON) ?? '';
    if (after !== before) {
      output.append(el('span', { class: 'note' }, ['\n$ git diff package.json\n']));
      for (const [mark, line] of lineDiff(before, after)) {
        if (mark === '…') output.append(el('span', { class: 'note' }, ['  …\n']));
        else output.append(mark === ' ' ? `  ${line}\n` : el('span', { class: mark === '+' ? 'add' : 'del' }, [`${mark} ${line}\n`]));
      }
    }
    output.append(el('span', { class: code === 0 ? 'exit' : 'exit bad' }, [`exit ${code}`]));
    output.hidden = false;
  }

  const steps = el('div', { class: 'agent-steps' });
  for (const [index, step] of STEPS.entries()) {
    const command = el('code', {}, [commandText(step)]);
    const button = /** @type {HTMLButtonElement} */ (el('button', { type: 'button', class: 'agent-run' }, ['Run']));
    const output = el('pre', { class: 'agent-out', 'aria-live': 'polite' });
    output.hidden = true;
    button.setAttribute('aria-label', `Run: ${commandText(step)}`);
    button.addEventListener('click', async () => {
      if (busy) return;
      busy = true;
      for (const row of rows) row.button.disabled = true;
      try {
        await run(step, output);
      } catch (err) {
        output.replaceChildren(el('span', { class: 'exit bad' }, [`demo error: ${/** @type {Error} */ (err).message}`]));
        output.hidden = false;
      } finally {
        busy = false;
        for (const row of rows) row.button.disabled = false;
      }
    });
    rows.push({ step, command, output, button });
    steps.append(
      el('div', { class: 'agent-step' }, [
        el('p', { class: 'c' }, [`# ${step.comment}`]),
        el('div', { class: 'agent-line' }, [command, button]),
        output,
      ])
    );
    if (index === 0) steps.append(planBox);
  }

  const jsonToggle = /** @type {HTMLInputElement} */ (el('input', { type: 'checkbox' }));
  jsonToggle.addEventListener('change', () => {
    json = jsonToggle.checked;
    for (const row of rows) {
      row.command.textContent = commandText(row.step);
      row.button.setAttribute('aria-label', `Run: ${commandText(row.step)}`);
    }
  });
  const reset = el('button', { type: 'button', class: 'agent-reset' }, ['Reset the project']);
  reset.addEventListener('click', () => {
    resetFiles();
    editor.value = '';
    planBox.hidden = true;
    for (const row of rows) {
      row.output.hidden = true;
      row.output.replaceChildren();
    }
  });
  const tools = el('div', { class: 'agent-tools' }, [
    el('label', {}, [jsonToggle, ' add --json to --apply (the result as a JSON document)']),
    reset,
  ]);

  const demo = el('div', { class: 'agent-demo' }, [steps, tools]);
  const caption = el('figcaption', {}, [
    'Live: the real --json and --apply, running in your browser on the demo project. Edit plan.json between the steps. ' +
      'npm can’t run in a browser, so the plan’s "npm" is null and the last step runs with npm install off.',
  ]);
  figure.append(demo, caption);
  document.documentElement.setAttribute('data-agent-demo', 'ready');
}

const figure = document.querySelector('figure.cmd');
if (figure instanceof HTMLElement) {
  try {
    mount(figure);
  } catch (err) {
    console.warn('upgrade-interactive agent demo unavailable:', err);
  }
}
