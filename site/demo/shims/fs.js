// node:fs and node:fs/promises for the browser bundles: a small in-memory file
// system. The agent demo puts the demo project in it, so --json and --apply read
// and write package.json, package-lock.json and plan.json exactly as they do on
// disk. The TUI demo never touches it. Paths are POSIX and already normalized by
// the callers (path.join / path.resolve).
import { Buffer } from './buffer.js';

/** @type {Map<string, string>} */
const files = new Map();

/** Replace every file. @param {Record<string, string>} entries */
export function setFiles(entries) {
  files.clear();
  for (const [p, content] of Object.entries(entries)) files.set(p, content);
}

/** A file's text, or null. @param {string} p */
export function getFile(p) {
  return files.get(p) ?? null;
}

/** @param {string} op @param {string} p */
const enoent = (op, p) => Object.assign(new Error(`ENOENT: no such file or directory, ${op} '${p}'`), { code: 'ENOENT', path: p });

/** @param {unknown} options */
const encodingOf = (options) => (typeof options === 'string' ? options : options && typeof options === 'object' ? options.encoding : undefined);

/** @param {string} p @param {unknown} [options] */
export function readFileSync(p, options) {
  const content = files.get(String(p));
  if (content === undefined) throw enoent('open', String(p));
  return encodingOf(options) ? content : Buffer.from(content);
}

/** @param {string} p @param {string | Uint8Array} data */
export function writeFileSync(p, data) {
  files.set(String(p), typeof data === 'string' ? data : new TextDecoder().decode(data));
}

/** @param {string} dir */
export function readdirSync(dir) {
  const prefix = dir.endsWith('/') ? dir : `${dir}/`;
  const names = new Set();
  for (const p of files.keys()) if (p.startsWith(prefix)) names.add(p.slice(prefix.length).split('/')[0]);
  if (names.size === 0) throw enoent('scandir', dir);
  return [...names].sort();
}

/** @param {string} p */
export function existsSync(p) {
  if (files.has(p)) return true;
  try {
    readdirSync(p);
    return true;
  } catch {
    return false;
  }
}

export const readFile = async (/** @type {string} */ p, /** @type {unknown} */ options) => readFileSync(p, options);
export const writeFile = async (/** @type {string} */ p, /** @type {string | Uint8Array} */ data) => writeFileSync(p, data);
export const readdir = async (/** @type {string} */ dir) => readdirSync(dir);

export default { readFile, writeFile, readdir, readFileSync, writeFileSync, readdirSync, existsSync };
