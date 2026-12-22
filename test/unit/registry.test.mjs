// Unit tests for the npm registry client and the concurrency helper.
//
// Network access is faked at the `fetch` seam, so these run fully offline.
// Note: fetchPackageMeta caches per package name for the process lifetime, so
// every test uses a unique package name to stay independent of the others.

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fetchPackageMeta, lookupPackage, fetchBulkAdvisories, mapWithConcurrency } from '../../src/registry.js';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

// Replace global fetch with `handler(url, options, callNumber)`; returns the
// recorded calls for assertions.
/** @param {(url: string, options: RequestInit, callNumber: number) => unknown} handler */
function stubFetch(handler) {
  // The client always posts a JSON string, so tests read `options.body` as one.
  /** @type {{ url: string, options: RequestInit }[]} */
  const calls = [];
  // The stand-in answers with the few Response members the client reads.
  globalThis.fetch = /** @type {typeof fetch} */ (
    async (url, options = {}) => {
      calls.push({ url: String(url), options });
      return handler(String(url), options, calls.length);
    }
  );
  return calls;
}

/**
 * @param {unknown} body
 * @param {boolean} [ok]
 */
const jsonResponse = (body, ok = true) => ({ ok, json: async () => body });

// --- mapWithConcurrency --------------------------------------------------------

describe('mapWithConcurrency', () => {
  it('processes every item and reports each result with its item and index', async () => {
    /** @type {{ result: number, item: number }[]} */
    const seen = [];

    await mapWithConcurrency([10, 20, 30], 2, async (n) => n * 2, (result, item, index) => {
      seen[index] = { result, item };
    });

    assert.deepEqual(seen, [
      { result: 20, item: 10 },
      { result: 40, item: 20 },
      { result: 60, item: 30 },
    ]);
  });

  it('never runs more workers than the limit at once', async () => {
    let inFlight = 0;
    let peak = 0;

    await mapWithConcurrency([1, 2, 3, 4, 5, 6], 2, async () => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setImmediate(r));
      inFlight--;
    });

    assert.equal(peak, 2);
  });

  it('resolves without calling the worker for an empty item list', async () => {
    let workerCalls = 0;

    await mapWithConcurrency([], 4, async () => {
      workerCalls++;
    });

    assert.equal(workerCalls, 0);
  });
});

// --- fetchPackageMeta ----------------------------------------------------------

describe('fetchPackageMeta', () => {
  it('returns the version list and dist-tags for a resolvable package', async () => {
    stubFetch(() =>
      jsonResponse({ versions: { '1.0.0': {}, '2.0.0': {} }, 'dist-tags': { latest: '2.0.0' } })
    );

    const meta = await fetchPackageMeta('meta-ok');

    assert.deepEqual(meta, { versions: ['1.0.0', '2.0.0'], distTags: { latest: '2.0.0' } });
  });

  it('returns null for an HTTP error (unknown package)', async () => {
    stubFetch(() => jsonResponse({}, false));

    assert.equal(await fetchPackageMeta('meta-404'), null);
  });

  it('returns null when the request throws (no network)', async () => {
    stubFetch(() => {
      throw new Error('ECONNREFUSED');
    });

    assert.equal(await fetchPackageMeta('meta-net-err'), null);
  });

  it('returns null for a package document with no versions', async () => {
    stubFetch(() => jsonResponse({ versions: {}, 'dist-tags': {} }));

    assert.equal(await fetchPackageMeta('meta-empty'), null);
  });

  it('fetches each package only once, serving repeats from the cache', async () => {
    const calls = stubFetch(() => jsonResponse({ versions: { '1.0.0': {} }, 'dist-tags': {} }));

    const first = await fetchPackageMeta('meta-cached');
    const second = await fetchPackageMeta('meta-cached');

    assert.equal(calls.length, 1);
    assert.deepEqual(second, first);
  });

  it('encodes a scoped package name but keeps the scope/name slash', async () => {
    const calls = stubFetch(() => jsonResponse({ versions: { '1.0.0': {} }, 'dist-tags': {} }));

    await fetchPackageMeta('@scope/meta-scoped');

    assert.ok(
      calls[0].url.endsWith('/%40scope/meta-scoped'),
      `url should keep the slash un-encoded, got ${calls[0].url}`
    );
  });
});

// --- fetchBulkAdvisories ---------------------------------------------------------

// A failed lookup leaves the package out of the plan for this run, and the plan
// must say so; a package the registry doesn't have (private, say) is no failure.
describe('lookupPackage', () => {
  it('fails on a network error, a rate limit or a server error', async () => {
    stubFetch(() => {
      throw new Error('ECONNRESET');
    });
    assert.deepEqual(await lookupPackage('lookup-net-err'), { meta: null, failed: true });

    stubFetch(() => ({ ok: false, status: 429, json: async () => ({}) }));
    assert.deepEqual(await lookupPackage('lookup-429'), { meta: null, failed: true });

    stubFetch(() => ({ ok: false, status: 503, json: async () => ({}) }));
    assert.deepEqual(await lookupPackage('lookup-503'), { meta: null, failed: true });
  });

  it("doesn't fail for a package the registry doesn't have, or one with no versions", async () => {
    stubFetch(() => ({ ok: false, status: 404, json: async () => ({}) }));
    assert.deepEqual(await lookupPackage('lookup-404'), { meta: null, failed: false });

    stubFetch(() => jsonResponse({ versions: {}, 'dist-tags': {} }));
    assert.deepEqual(await lookupPackage('lookup-empty'), { meta: null, failed: false });
  });
});

describe('fetchBulkAdvisories', () => {
  it('reports ok without any request when there is nothing to check', async () => {
    const calls = stubFetch(() => jsonResponse({}));

    const res = await fetchBulkAdvisories({});

    assert.equal(res.ok, true);
    assert.equal(res.advisories.size, 0);
    assert.equal(calls.length, 0);
  });

  it('POSTs the versions and keeps only packages that have advisories', async () => {
    const calls = stubFetch(() =>
      jsonResponse({ 'bulk-vulnerable': [{ severity: 'high' }], 'bulk-clean': [] })
    );

    const res = await fetchBulkAdvisories({
      'bulk-vulnerable': ['1.0.0'],
      'bulk-clean': ['2.0.0'],
    });

    assert.equal(calls[0].options.method, 'POST');
    assert.deepEqual(JSON.parse(/** @type {string} */ (calls[0].options.body)), {
      'bulk-vulnerable': ['1.0.0'],
      'bulk-clean': ['2.0.0'],
    });
    assert.equal(res.ok, true);
    assert.deepEqual([...res.advisories.keys()], ['bulk-vulnerable']);
  });

  it('splits more than 200 packages across multiple requests', async () => {
    const calls = stubFetch(() => jsonResponse({}));
    /** @type {Record<string, string[]>} */
    const versionsByName = {};
    for (let i = 0; i < 201; i++) versionsByName[`chunk-${i}`] = ['1.0.0'];

    await fetchBulkAdvisories(versionsByName);

    assert.equal(calls.length, 2);
    assert.equal(Object.keys(JSON.parse(/** @type {string} */ (calls[0].options.body))).length, 200);
    assert.equal(Object.keys(JSON.parse(/** @type {string} */ (calls[1].options.body))).length, 1);
  });

  it('reports not-ok when a chunk fails but still returns advisories from the others', async () => {
    stubFetch((url, options, callNumber) =>
      callNumber === 1
        ? jsonResponse({}, false)
        : jsonResponse({ 'chunk-200': [{ severity: 'low' }] })
    );
    /** @type {Record<string, string[]>} */
    const versionsByName = {};
    for (let i = 0; i < 201; i++) versionsByName[`chunk-${i}`] = ['1.0.0'];

    const res = await fetchBulkAdvisories(versionsByName);

    assert.equal(res.ok, false, 'a failed chunk must not be silently treated as all-clear');
    assert.ok(res.advisories.has('chunk-200'), 'the successful chunk is still used');
  });

  it('reports not-ok when the request throws (no network)', async () => {
    stubFetch(() => {
      throw new Error('ECONNREFUSED');
    });

    const res = await fetchBulkAdvisories({ 'bulk-net-err': ['1.0.0'] });

    assert.equal(res.ok, false);
    assert.equal(res.advisories.size, 0);
  });
});
