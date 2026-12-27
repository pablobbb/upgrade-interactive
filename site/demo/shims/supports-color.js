// chalk's colour detection for the browser bundle. chalk's own browser build
// reports no colour at all outside Chromium (Firefox, Safari), which would strip
// every colour from the demo. Level 1 is the 16 colours the README screenshot
// is drawn with, and all the palette in site/demo/ansi.js covers.
const level = { level: 1, hasBasic: true, has256: false, has16m: false };
export default { stdout: level, stderr: level };
