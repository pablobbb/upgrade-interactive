// node:url for the browser bundle. report.js turns its own import.meta.url
// into a directory when it loads; the result is never used by the demo.
export const fileURLToPath = (url) => new URL(String(url)).pathname;
export const pathToFileURL = (p) => new URL(`file://${p}`);
export default { fileURLToPath, pathToFileURL };
