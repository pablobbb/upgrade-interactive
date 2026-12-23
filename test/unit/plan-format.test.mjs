// The plan's text layout (`stringifyPlan`): still JSON, but one record per line
// with its identifier and editable field first, so a text-matching edit tool can
// target any editable line, and a long plan stays readable.

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import path from 'node:path';

import { reportToPlan, stringifyPlan } from '../../src/report.js';
import { FIXTURES_DIR, listFixtures, readJson, stageFixture, reportFixture } from '../fixture-helpers.mjs';

/** @type {string[]} */
const dirs = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** @param {string} name */
async function fixturePlan(name) {
  const dir = path.join(FIXTURES_DIR, name);
  const work = await stageFixture(dir);
  dirs.push(work);
  const { report } = await reportFixture(work, await readJson(path.join(dir, 'registry.snapshot.json')));
  return reportToPlan(report);
}

// A line an agent edits: a package's choice, a vulnerability's first line, a
// route, a scoped dependent, or an unused override.
const EDITABLE = /"choice": |"apply": |"remove": |^\s*\{ "path": .*"candidates": /;
const fixtures = await listFixtures();

describe('stringifyPlan', () => {
  for (const name of fixtures) {
    it(`round-trips through JSON.parse, with every editable line unique (${name})`, async () => {
      const plan = await fixturePlan(name);
      const text = stringifyPlan(plan);

      assert.deepEqual(JSON.parse(text), plan);
      const lines = text.split('\n');
      const editable = lines.filter((line) => EDITABLE.test(line));
      for (const line of editable) {
        assert.equal(lines.filter((l) => l === line).length, 1, `not unique: ${line}`);
      }
    });
  }

  // Windows PowerShell 5.1 decodes output through the console's code page,
  // which mangles raw UTF-8: a workspace path read back wouldn't match.
  it('writes non-ASCII as escapes, so the text is ASCII and parses back the same', async () => {
    const plan = await fixturePlan('stale-transitive-minimatch');
    plan.packages[0].path = 'packages/café';
    plan.notes = ['ü 😀'];

    const text = stringifyPlan(plan);

    assert.match(text, /"packages\/caf\\u00e9"/);
    assert.ok(/^[\x00-\x7e]*$/.test(text), 'only ASCII');
    assert.deepEqual(JSON.parse(text), plan);
  });

  it('puts the identifier and the editable field first on each record', async () => {
    const text = stringifyPlan(await fixturePlan('stale-transitive-minimatch'));

    assert.match(text, /^ {4}\{ "id": "\. dependencies [^"]+", "choice": "current", /m);
    assert.match(text, /^ {4}\{ "name": "brace-expansion", "apply": false, "version": null,$/m);
    assert.match(text, /^ {8}\{ "path": "node_modules\/minimatch", "version": "1\.1\.16", /m);
    assert.match(text, /^ {6}"route": \{ "removeOverrides": \[\], "run": "npm update brace-expansion", "remove": false \},$/m);
  });

  it('writes an unused override as one line', async () => {
    const text = stringifyPlan(await fixturePlan('stale-overrides-removal'));

    assert.match(text, /^ {4}\{ "name": "left-pad", "remove": false, "pin": "[^"]+", "reason": "(dead|redundant)" \}/m);
  });
});
