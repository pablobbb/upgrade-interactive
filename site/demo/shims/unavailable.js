// Node built-ins the demos import but never call: child processes, the OS. Each
// function throws if something does call it, so a change that starts relying on
// one fails loudly in the browser instead of misbehaving. What runs when a
// module loads must not throw: npm.js promisifies execFile at load, and
// stack-utils reads builtinModules. (npm's version, which npm.js asks for with
// execFile, therefore reads as unknown, as it does where npm can't be run.)

/** @param {string} name */
const unavailable = (name) => () => {
  throw new Error(`${name} is not available in the browser demo`);
};

export const execFile = unavailable('child_process.execFile');
export const spawn = unavailable('child_process.spawn');
export const promisify = (/** @type {Function} */ fn) => unavailable(`promisify(${(fn && fn.name) || 'fn'})`);
export const constants = { signals: {} };
export const EOL = '\n';
export const builtinModules = [];
export const platform = () => 'linux';
export const release = () => '';
export const tmpdir = () => '/tmp';

export default { execFile, spawn, promisify, constants, EOL, builtinModules, platform, release, tmpdir };
