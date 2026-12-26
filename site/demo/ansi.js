// What a frame of the TUI looks like outside a terminal: the palette, the
// character grid and the ANSI parser. Shared by the README screenshot
// (.claude/skills/generate-screenshot/make-screenshot.mjs, which draws the spans
// as SVG) and the site's live demo (site/demo/main.js, which draws them as
// HTML), so the image and the live terminal can't disagree about colours or
// layout.
//
// Plain JavaScript with no imports: it runs under Node for the screenshot and is
// bundled for the browser for the demo.

// --- palette (Tokyo Night) --------------------------------------------------

export const BG = '#1a1b26';
export const TITLEBAR = '#16161e';
export const FG = '#c0caf5';
export const DIM = '#7f8ab0';

/**
 * SGR foreground code → colour, for the 16-colour output chalk gives at level 1.
 * @type {Record<number, string>}
 */
export const ANSI = {
  31: '#f7768e', // red
  32: '#9ece6a', // green
  33: '#e0af68', // yellow
  35: '#bb9af7', // magenta
  90: DIM,
  91: '#f7768e',
  92: '#9ece6a',
  93: '#e0af68',
  95: '#bb9af7',
  96: '#7dcfff', // cyanBright
};

// --- geometry ---------------------------------------------------------------

export const COLUMNS = 100; // what the layout is tuned for
export const CELL = 9; // character cell width
export const LINE = 20; // line height
export const X0 = 22; // left margin
export const Y0 = 52; // first baseline
export const FONT = 15;
export const WIDTH = 935; // 22 + 100 columns * 9 + 13
export const TITLE_HEIGHT = 34;
export const FONT_FAMILY = "ui-monospace, 'SF Mono', SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace";

// --- ANSI -> spans ----------------------------------------------------------

/**
 * @typedef {{
 *   fg: string | null, bold: boolean, underline: boolean, inverse: boolean, dim: boolean,
 *   href: string | null,
 * }} SpanStyle
 * @typedef {SpanStyle & { text: string, col: number }} StyledSpan
 */

/** @type {SpanStyle} */
const BLANK = { fg: null, bold: false, underline: false, inverse: false, dim: false, href: null };

// SGR (colours and weights), OSC 8 (hyperlinks, BEL- or ST-terminated), and any
// other CSI sequence, which carries nothing a frame needs and is dropped.
const ESCAPES = /\x1b\[([0-9;]*)m|\x1b\]8;[^;\x07\x1b]*;([^\x07\x1b]*)(?:\x07|\x1b\\)|\x1b\[[0-9;?]*[A-Za-z]/g;

/**
 * Split one line of a frame into runs of identically styled text. `col` is the
 * run's first column, counting code points: every glyph the TUI prints is one
 * column wide (src/icons.js).
 *
 * @param {string} line
 * @returns {StyledSpan[]}
 */
export function parseLine(line) {
  /** @type {StyledSpan[]} */
  const spans = [];
  let state = { ...BLANK };
  let col = 0;
  let text = '';

  const flush = () => {
    if (text === '') return;
    spans.push({ text, col, ...state });
    col += [...text].length;
    text = '';
  };

  ESCAPES.lastIndex = 0;
  let last = 0;
  let match;
  while ((match = ESCAPES.exec(line)) !== null) {
    text += line.slice(last, match.index);
    last = match.index + match[0].length;
    flush();
    state = { ...state };
    if (match[2] !== undefined) {
      state.href = match[2] || null;
      continue;
    }
    if (match[1] === undefined) continue;
    for (const raw of match[1].split(';')) {
      const code = Number(raw || '0');
      if (code === 0) state = { ...BLANK, href: state.href };
      else if (code === 1) state.bold = true;
      else if (code === 2) state.dim = true;
      else if (code === 4) state.underline = true;
      else if (code === 7) state.inverse = true;
      else if (code === 22) (state.bold = false), (state.dim = false);
      else if (code === 24) state.underline = false;
      else if (code === 27) state.inverse = false;
      else if (code === 39) state.fg = null;
      else if (ANSI[code]) state.fg = ANSI[code];
    }
  }
  text += line.slice(last);
  flush();
  return spans;
}
