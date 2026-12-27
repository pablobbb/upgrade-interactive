// Injected by esbuild wherever bundled code reads the bare `process` or
// `Buffer` globals (report.js and plan.js use Buffer without importing it).
import proc from './process.js';
export { proc as process };
export { Buffer } from './buffer.js';
