// The site's live demo, and the README screenshot drawn from it, run the real
// suggestion and audit code on site/demo/project.json and registry.json. These
// check that the fixtures still give that code what it asks for, and still put
// something in every section the screen is meant to show. A code change that
// starts asking the registry about a new package would otherwise just drop a row
// from the demo, with nothing failing.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { demoSession, DEMO_NOTE } from '../../site/demo/data.js';
import { NO_CHANGES_TEXT } from '../../src/summary.js';

/** @import { DemoProject, DemoRegistry } from '../../site/demo/data.js' */

/** @param {string} name */
async function fixture(name) {
  return JSON.parse(await readFile(new URL(`../../site/demo/${name}`, import.meta.url), 'utf8'));
}

/** @type {DemoProject} */
const project = await fixture('project.json');
/** @type {DemoRegistry} */
const registry = await fixture('registry.json');

/** @param {ReturnType<typeof demoSession>} session */
async function runAll(session) {
  const { descriptors, overrides, manifestPaths, cwd, loadSuggestions, runAudit } = session.appProps;
  const suggestions = await Promise.all(descriptors.map((d) => loadSuggestions(d)));
  const audit = await runAudit({ cwd, descriptors, overrides, manifestPaths });
  return { descriptors, suggestions, audit };
}

describe('the live demo project', () => {
  it('has an answer in registry.json for everything the code looks up', async () => {
    const session = demoSession(project, registry);
    await runAll(session);
    assert.deepEqual([...session.misses], []);
  });

  it('offers an upgrade on every row', async () => {
    const { descriptors, suggestions } = await runAll(demoSession(project, registry));
    for (const [i, d] of descriptors.entries()) {
      assert.notEqual(suggestions[i], null, `${d.name} would be dropped from the list: nothing to upgrade to`);
    }
  });

  it('fills every audit section the screen shows', async () => {
    const { descriptors, audit } = await runAll(demoSession(project, registry));
    const direct = new Set(descriptors.map((d) => d.name));
    const vulnerable = [...audit.vulns.keys()];
    assert.ok(vulnerable.some((name) => direct.has(name)), 'a direct dependency is flagged in its own row');
    assert.ok(
      vulnerable.some((name) => !direct.has(name)),
      'a transitive package lands in "Override to a safe version"'
    );
    assert.ok(audit.removableOverrides && audit.removableOverrides.size > 0, 'an override lands in "Unused overrides"');
    assert.equal(audit.offline, false);
  });

  it('prints the summary the CLI would, then says what the real run does next', async () => {
    const session = demoSession(project, registry);
    const axios = session.appProps.descriptors.find((d) => d.name === 'axios');
    assert.ok(axios);
    const out = await session.finish(new Map([[axios.id, '^0.21.4']]), {}, []);
    assert.match(out, /axios/);
    assert.match(out, /\^0\.21\.1/);
    assert.match(out, /\^0\.21\.4/);
    assert.ok(out.endsWith(DEMO_NOTE));
  });

  it('says nothing was selected when nothing was', async () => {
    const out = await demoSession(project, registry).finish(new Map(), {}, []);
    assert.equal(out, `\n${NO_CHANGES_TEXT}`);
  });

  it("starts each run from the fixtures, not from the last run's edits", async () => {
    const first = demoSession(project, registry);
    const axios = first.appProps.descriptors.find((d) => d.name === 'axios');
    assert.ok(axios);
    await first.finish(new Map([[axios.id, '^1.7.2']]), {}, []);

    const again = demoSession(project, registry);
    const range = again.appProps.descriptors.find((d) => d.name === 'axios')?.range;
    assert.equal(range, '^0.21.1');
    assert.equal(project.packageJson.dependencies?.axios, '^0.21.1', 'the parsed fixture itself is untouched');
  });
});
