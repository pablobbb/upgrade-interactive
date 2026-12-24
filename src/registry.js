// Minimal npm registry client.
// Uses the "abbreviated" metadata format (much smaller / faster than full docs).

/** @import { Advisory, BulkAdvisories, PackageLookup, PackageMeta } from './types.js' */

const REGISTRY = 'https://registry.npmjs.org';
/** @type {Map<string, Promise<PackageLookup>>} */
const cache = new Map();

/** @param {string} name */
function encodePackageName(name) {
  // Scoped packages (@scope/name) keep the slash un-encoded for the
  // registry.npmjs.org convention, everything else is encoded normally.
  if (name.startsWith('@')) {
    const [scope, pkg] = name.split('/');
    return `${encodeURIComponent(scope)}/${encodeURIComponent(pkg)}`;
  }
  return encodeURIComponent(name);
}

/**
 * Fetch { versions: string[], distTags: Record<string,string> } for a package.
 * Returns null if the package can't be resolved (404, network error, etc).
 *
 * @param {string} name
 * @returns {Promise<PackageMeta | null>}
 */
export async function fetchPackageMeta(name) {
  return (await lookupPackage(name)).meta;
}

/**
 * The same lookup, saying whether it failed: a network error, a rate limit or a
 * server error, as opposed to a package the registry doesn't have (404, as for a
 * private package) or one with no versions. A failed package is missing from the
 * list for this run only, which a script can't tell apart from "nothing new".
 *
 * @param {string} name
 * @returns {Promise<PackageLookup>}
 */
export async function lookupPackage(name) {
  const cached = cache.get(name);
  if (cached) return cached;

  const promise = (async () => {
    try {
      const res = await fetch(`${REGISTRY}/${encodePackageName(name)}`, {
        headers: {
          Accept: 'application/vnd.npm.install-v1+json, application/json',
          'User-Agent': 'upgrade-interactive',
        },
      });
      if (!res.ok) return { meta: null, failed: res.status !== 404 };
      const json = /** @type {{ versions?: Record<string, unknown>, 'dist-tags'?: Record<string, string> }} */ (
        await res.json()
      );
      const versions = Object.keys(json.versions || {});
      const distTags = json['dist-tags'] || {};
      if (versions.length === 0) return { meta: null, failed: false };
      return { meta: { versions, distTags }, failed: false };
    } catch {
      return { meta: null, failed: true };
    }
  })();

  cache.set(name, promise);
  return promise;
}

/**
 * Look up known vulnerabilities for a set of installed versions via npm's bulk
 * advisories endpoint (the same one `npm audit` uses; no auth required).
 *
 * @param {Record<string, Iterable<string>>} versionsByName
 * @returns {Promise<BulkAdvisories>}
 *   `advisories` maps package name -> advisory objects that affect at least one
 *   submitted version. `ok` is false when a network/HTTP error occurred, so
 *   callers can distinguish "no vulnerabilities" from "couldn't check".
 */
export async function fetchBulkAdvisories(versionsByName) {
  const names = Object.keys(versionsByName);
  /** @type {Map<string, Advisory[]>} */
  const advisories = new Map();
  if (names.length === 0) return { ok: true, advisories };

  const CHUNK = 200;
  let ok = true;

  for (let i = 0; i < names.length; i += CHUNK) {
    const slice = names.slice(i, i + CHUNK);
    /** @type {Record<string, string[]>} */
    const body = {};
    for (const name of slice) body[name] = Array.from(versionsByName[name]);

    try {
      const res = await fetch(`${REGISTRY}/-/npm/v1/security/advisories/bulk`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'User-Agent': 'upgrade-interactive',
        },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        ok = false;
        continue;
      }
      const json = /** @type {Record<string, unknown> | null} */ (await res.json());
      for (const [name, list] of Object.entries(json || {})) {
        if (Array.isArray(list) && list.length > 0) advisories.set(name, /** @type {Advisory[]} */ (list));
      }
    } catch {
      ok = false;
    }
  }

  return { ok, advisories };
}

/**
 * Run `worker` over `items` with at most `limit` in flight at once.
 * Calls `onEach(result, item, index)` as each one resolves (out of order).
 *
 * @template T, R
 * @param {readonly T[]} items
 * @param {number} limit
 * @param {(item: T, index: number) => Promise<R>} worker
 * @param {(result: R, item: T, index: number) => void} [onEach]
 * @returns {Promise<void>}
 */
export async function mapWithConcurrency(items, limit, worker, onEach) {
  let cursor = 0;
  const runners = new Array(Math.min(limit, items.length)).fill(null).map(async () => {
    while (cursor < items.length) {
      const index = cursor++;
      const item = items[index];
      const result = await worker(item, index);
      if (onEach) onEach(result, item, index);
    }
  });
  await Promise.all(runners);
}
