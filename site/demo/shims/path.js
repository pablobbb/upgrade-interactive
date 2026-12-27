// node:path for the browser bundle: POSIX only, enough for what src/ calls on
// the demo's path. report.js runs path.dirname when it loads, and summary.js
// and package-file.js join and resolve the demo's /demo paths.

/** @param {string} p */
const normalize = (p) => {
  const absolute = p.startsWith('/');
  /** @type {string[]} */
  const out = [];
  for (const part of p.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (out.length > 0 && out[out.length - 1] !== '..') out.pop();
      else if (!absolute) out.push('..');
    } else out.push(part);
  }
  const joined = out.join('/');
  return absolute ? `/${joined}` : joined || '.';
};
export { normalize };
export const sep = '/';
export const delimiter = ':';
export const isAbsolute = (p) => p.startsWith('/');
export const join = (...parts) => normalize(parts.filter((p) => p !== '').join('/'));
export const resolve = (...parts) => {
  let out = '';
  for (const p of parts) out = p.startsWith('/') ? p : `${out}/${p}`;
  return normalize(out.startsWith('/') ? out : `/demo/${out}`);
};
export const dirname = (p) => {
  const n = normalize(p);
  const i = n.lastIndexOf('/');
  if (i === -1) return '.';
  return i === 0 ? '/' : n.slice(0, i);
};
export const basename = (p) => normalize(p).split('/').pop() || '';
export const extname = (p) => {
  const base = basename(p);
  const i = base.lastIndexOf('.');
  return i > 0 ? base.slice(i) : '';
};
export const relative = (from, to) => {
  const a = resolve(from).split('/').filter(Boolean);
  const b = resolve(to).split('/').filter(Boolean);
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return [...a.slice(i).map(() => '..'), ...b.slice(i)].join('/');
};

const path = { sep, delimiter, isAbsolute, join, resolve, dirname, basename, extname, relative, normalize };
Object.assign(path, { posix: path, win32: path });
export const posix = path;
export const win32 = path;
export default path;
