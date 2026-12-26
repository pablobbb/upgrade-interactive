// The site's Agent / CI demo runs the real --json and --apply (src/agent.js) on
// the demo project, with registry answers from site/demo/registry.json and, in
// the browser, an in-memory file system, SHA-256 and Buffer from
// site/demo/shims/. These run the same round trip under Node, on a temp copy of
// the project, and check the shims against Node's own so the browser computes
// the same fingerprint and reads plans the same way.

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash as nodeCreateHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { runReport, runApply } from '../../src/agent.js';
import { parseCliArgs } from '../../src/flags.js';
import { stringifyPlan } from '../../src/report.js';
import { agentDeps, projectFiles } from '../../site/demo/data.js';
import { createHash as shimCreateHash } from '../../site/demo/shims/crypto.js';
import { Buffer as ShimBuffer } from '../../site/demo/shims/buffer.js';

/** @import { AgentIo, PlanDocument, ResultDocument } from '../../src/types.js' */
/** @import { DemoProject, DemoRegistry } from '../../site/demo/data.js' */

/** @param {string} name */
async function fixture(name) {
  return JSON.parse(await readFile(new URL(`../../site/demo/${name}`, import.meta.url), 'utf8'));
}

/** @type {DemoProject} */
const project = await fixture('project.json');
/** @type {DemoRegistry} */
const registry = await fixture('registry.json');

/** @type {string} */
let dir;

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'nui-agent-demo-'));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function freshProject() {
  const files = projectFiles(project);
  await writeFile(path.join(dir, 'package.json'), files.packageJson);
  await writeFile(path.join(dir, 'package-lock.json'), files.lockfile);
  await rm(path.join(dir, 'plan.json'), { force: true });
}

/** @param {Record<string, string>} [env] */
function capture(env = {}) {
  const out = { stdout: '', stderr: '' };
  /** @type {AgentIo} */
  const io = {
    stdout: (text) => void (out.stdout += text),
    stderr: (text) => void (out.stderr += text),
    cwd: dir,
    env,
    stdinIsTTY: false,
    readStdin: async () => Buffer.from(''),
  };
  return { io, out };
}

/** `nui --json > plan.json`, returning the plan. */
async function makePlan() {
  const deps = agentDeps(registry);
  const { io, out } = capture();
  const code = await runReport(['--json'], io, deps);
  assert.equal(code, 0, out.stderr);
  assert.deepEqual([...deps.misses], [], 'registry.json answers every lookup');
  await writeFile(path.join(dir, 'plan.json'), out.stdout);
  return /** @type {PlanDocument} */ (JSON.parse(out.stdout));
}

/**
 * @param {string[]} args
 * @param {Record<string, string>} [env]
 */
async function apply(args, env) {
  const { io, out } = capture(env);
  const code = await runApply(args, parseCliArgs(args), io, agentDeps(registry));
  return { code, ...out };
}

/**
 * @param {PlanDocument} plan
 * @param {(plan: PlanDocument) => void} edit
 */
async function savePlan(plan, edit) {
  edit(plan);
  await writeFile(path.join(dir, 'plan.json'), stringifyPlan(plan));
}

describe('the Agent / CI demo round trip', () => {
  it('--json prints a plan with every section the demo shows', async () => {
    await freshProject();
    const plan = await makePlan();
    assert.deepEqual(plan.packages.map((p) => p.name).sort(), ['axios', 'chalk', 'eslint', 'react', 'vitest']);
    assert.deepEqual(plan.vulnerabilities.map((v) => v.name).sort(), ['axios', 'minimist', 'vitest']);
    assert.deepEqual(plan.unusedOverrides.map((o) => o.name), ['glob-parent']);
    assert.equal(plan.audit, 'ok');
    assert.deepEqual(plan.unreachable, []);
  });

  it('--apply --dry-run checks an edited plan and writes nothing', async () => {
    await freshProject();
    const plan = await makePlan();
    await savePlan(plan, (p) => {
      const axios = p.packages.find((x) => x.name === 'axios');
      assert.ok(axios);
      axios.choice = 'latest';
    });
    const { code, stdout } = await apply(['--apply', 'plan.json', '--dry-run', '--json']);
    assert.equal(code, 0);
    /** @type {ResultDocument} */
    const result = JSON.parse(stdout);
    assert.ok(result.ok);
    assert.equal(result.dryRun, true);
    assert.deepEqual(result.applied.map((a) => [a.name, a.to]), [['axios', '^1.7.2']]);
    const written = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8'));
    assert.equal(written.dependencies.axios, '^0.21.1', 'a dry run writes nothing');
  });

  it('refuses a choice the picker would not offer, and says why', async () => {
    await freshProject();
    const plan = await makePlan();
    await savePlan(plan, (p) => {
      const react = p.packages.find((x) => x.name === 'react');
      assert.ok(react && react.options.latest === null);
      react.choice = 'latest';
    });
    const { code, stdout } = await apply(['--apply', 'plan.json', '--dry-run', '--json']);
    assert.equal(code, 1);
    /** @type {ResultDocument} */
    const result = JSON.parse(stdout);
    assert.equal(result.ok, false);
    assert.ok(!result.ok && 'problems' in result && result.problems.some((p) => p.includes('react')));
  });

  it('writes package.json with npm install off, and a second --apply of the same plan is refused as stale', async () => {
    await freshProject();
    const plan = await makePlan();
    await savePlan(plan, (p) => {
      const glob = p.unusedOverrides.find((o) => o.name === 'glob-parent');
      assert.ok(glob);
      glob.remove = true;
    });
    const first = await apply(['--apply', 'plan.json'], { NUI_INSTALL: '0' });
    assert.equal(first.code, 0, first.stderr);
    assert.match(first.stdout, /Updated package\.json\. Run npm install to apply\./);
    const written = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8'));
    assert.equal(written.overrides?.['glob-parent'], undefined);

    const again = await apply(['--apply', 'plan.json', '--dry-run']);
    assert.equal(again.code, 1);
    assert.match(again.stderr, /refused/);
  });
});

describe('the browser shims the agent demo runs on', () => {
  it("SHA-256 matches Node's, so the plan's fingerprint does", () => {
    const inputs = [[''], ['abc'], ['a'.repeat(1000)], ['12:package.json', '{ "ä": "✓" }\n'], ['x'.repeat(55)], ['y'.repeat(64)]];
    for (const parts of inputs) {
      const ours = shimCreateHash('sha256');
      const node = nodeCreateHash('sha256');
      for (const part of parts) {
        ours.update(part);
        node.update(part);
      }
      assert.equal(ours.digest('hex'), node.digest('hex'), JSON.stringify(parts).slice(0, 40));
    }
  });

  it('Buffer measures and decodes plans as Node does', () => {
    for (const text of ['plain', '{ "ä": "✓" }', '﻿{"bom": true}']) {
      assert.equal(ShimBuffer.byteLength(text), Buffer.byteLength(text));
      assert.equal(ShimBuffer.from(text).toString('utf8'), Buffer.from(text).toString('utf8'), 'a byte-order mark is kept');
    }
    const utf16 = Buffer.from('﻿{"a":1}', 'utf16le');
    const shim = ShimBuffer.from(utf16);
    assert.equal(shim.subarray(2).toString('utf16le'), utf16.subarray(2).toString('utf16le'));
    assert.deepEqual([...ShimBuffer.from(utf16).swap16()], [...Buffer.from(utf16).swap16()]);
    assert.ok(ShimBuffer.isBuffer(shim.subarray(1)) && !ShimBuffer.isBuffer('text'));
  });
});
