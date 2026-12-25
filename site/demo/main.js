// The live terminal on the project site: the real TUI (src/components/App.js),
// rendered by Ink into the page instead of a terminal, on the demo project in
// data.js. scripts/build-site.mjs bundles this as _site/demo.js, and
// site/index.html loads it once the screenshot is on screen.
//
// Ink in debug mode writes every frame whole, so no terminal emulator is
// needed: each frame goes through the same ANSI parser the README screenshot is
// drawn with (ansi.js) and lands in a <pre> as plain text and spans. It swaps in
// for the screenshot only once it shows the same screen; until then, or if
// anything fails, the screenshot stays.

import React from 'react';
import { render } from 'ink';
import { App } from '../../src/components/App.js';
import { BG, FG, DIM, TITLEBAR, CELL, WIDTH, COLUMNS, FONT_FAMILY, parseLine } from './ansi.js';
import { demoSession, OPENING_KEYS, DEMO_ROWS, isLoaded, waitForFrame, typeKeys } from './data.js';
import { EventEmitter } from './shims/events.js';
import project from './project.json';
import registry from './registry.json';

/** Browser keys → the bytes a terminal sends for them. Only the TUI's keys. */
const KEYS = {
  ArrowUp: '\x1b[A',
  ArrowDown: '\x1b[B',
  ArrowRight: '\x1b[C',
  ArrowLeft: '\x1b[D',
  Enter: '\r',
  Escape: '\x1b',
};
const LETTERS = new Set(['c', 'r', 'l', 'o', 'x']);
const CTRL_C = '\x03';

/** The touch key bar: label, bytes, accessible name. */
const KEY_BAR = [
  ['↑', KEYS.ArrowUp, 'Up'],
  ['↓', KEYS.ArrowDown, 'Down'],
  ['←', KEYS.ArrowLeft, 'Left'],
  ['→', KEYS.ArrowRight, 'Right'],
  ['c', 'c', 'c: all Current'],
  ['r', 'r', 'r: all Range'],
  ['l', 'l', 'l: all Latest'],
  ['o', 'o', 'o: override'],
  ['x', 'x', 'x: remove override'],
  ['Enter', KEYS.Enter, 'Enter'],
  ['Esc', KEYS.Escape, 'Escape'],
];

// Ink ends its last frame with a newline in a terminal, and the CLI then writes
// "\n" + its summary, so a blank line separates the two. Debug-mode frames have
// no trailing newline, hence the extra one here.
const AFTER_FRAME = '\n';
const RESTART_HINT = '\n\x1b[2mPress Enter to run it again.\x1b[22m';

/** What Ink writes to: keeps the latest frame. Debug mode writes whole frames. */
class FrameSink extends EventEmitter {
  /** @param {() => void} onFrame */
  constructor(onFrame) {
    super();
    this.columns = COLUMNS;
    this.rows = DEMO_ROWS;
    this.frame = '';
    /** @param {string} data */
    this.write = (data) => {
      this.frame = data;
      onFrame();
      return true;
    };
  }
}

/** What Ink reads keys from: ink-testing-library's fake stdin, with a queue. */
class KeySource extends EventEmitter {
  constructor() {
    super();
    this.isTTY = true;
    /** @type {string[]} */
    this.queue = [];
    this.read = () => (this.queue.length > 0 ? this.queue.shift() : null);
  }
  /** @param {string} data */
  push(data) {
    this.queue.push(data);
    this.emit('readable');
  }
  setEncoding() {}
  setRawMode() {}
  resume() {}
  pause() {}
  ref() {}
  unref() {}
}

// --- frame -> HTML ------------------------------------------------------------

/** @param {string} s */
const escapeHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Every glyph the TUI prints is one column wide (src/icons.js), but a browser
// may draw one from a fallback font with a different advance. Boxing each
// non-ASCII glyph to exactly one cell keeps the columns aligned regardless.
// Box-drawing characters (the override picker's border) are left as text: the
// monospace fonts in the stack all draw them one cell wide, and boxed one by one
// they show seams.
/** @param {string} html */
const boxGlyphs = (html) => html.replace(/[^\x00-\x7e─-╿]/gu, (g) => `<span class="g">${g}</span>`);

/** @param {string} line */
function lineHtml(line) {
  return parseLine(line)
    .map((span) => {
      const colour = span.fg ?? (span.dim ? DIM : FG);
      let style = span.inverse ? `background:${colour};color:${BG}` : `color:${colour}`;
      if (span.bold) style += ';font-weight:700';
      if (span.underline) style += ';text-decoration:underline';
      const html = `<span style="${style}">${boxGlyphs(escapeHtml(span.text))}</span>`;
      return span.href && span.href.startsWith('https://')
        ? `<a href="${escapeHtml(span.href)}" target="_blank" rel="noopener">${html}</a>`
        : html;
    })
    .join('');
}

/** @param {string} text */
const frameHtml = (text) => text.split('\n').map(lineHtml).join('\n');

// --- page ---------------------------------------------------------------------

/** px of advance per px of font size, for the terminal's font stack. */
function measureAdvance() {
  const probe = document.createElement('span');
  probe.textContent = '0'.repeat(100);
  probe.style.cssText = `position:absolute;visibility:hidden;white-space:pre;font:100px ${FONT_FAMILY}`;
  document.body.append(probe);
  const advance = probe.getBoundingClientRect().width / 100 / 100;
  probe.remove();
  return advance > 0 ? advance : 0.6;
}

/**
 * @param {string} tag
 * @param {Record<string, string>} [attrs]
 * @param {(Node | string)[]} [children]
 */
function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...children);
  return node;
}

/**
 * @param {HTMLElement} figure
 * @param {HTMLImageElement} img
 */
async function mount(figure, img) {
  const screen = el('pre', {
    class: 'term-screen',
    tabindex: '0',
    'aria-label': 'Live demo: upgrade-interactive running on a demo project',
    'aria-describedby': 'term-help',
  });
  const term = el('div', { class: 'term' }, [
    el('div', { class: 'term-bar', 'aria-hidden': 'true' }, [el('i'), el('i'), el('i'), el('span', {}, ['npx upgrade-interactive'])]),
    screen,
    el('p', { class: 'term-hint', 'aria-hidden': 'true' }, ['Click to try it']),
  ]);
  const keyBar = el('div', { class: 'term-keys', role: 'group', 'aria-label': 'Keys' });
  const caption = el('figcaption', { id: 'term-help' }, [
    'Live: the real TUI on a demo project, running in your browser. ',
    el('span', { class: 'on-pointer' }, ['Click it, then use ↑ ↓ ← →, c r l, o, x, Enter and Esc. ']),
    el('span', { class: 'on-touch' }, ['Drive it with the keys above. ']),
    'Nothing is installed.',
  ]);
  for (const [prop, value] of Object.entries({ '--t-bg': BG, '--t-fg': FG, '--t-dim': DIM, '--t-bar': TITLEBAR, '--t-font': FONT_FAMILY })) {
    term.style.setProperty(prop, value);
  }
  // The box keeps the screenshot's proportions, so the swap doesn't move the page.
  term.style.aspectRatio = `${img.getAttribute('width')} / ${img.getAttribute('height')}`;
  // Hidden until it swaps in. The key bar and caption are shown by CSS once
  // <html data-demo="ready"> is set.
  term.style.display = 'none';
  figure.append(term, keyBar, caption);

  // Scale everything with the figure, the way the image scales: --s is 1 at the
  // screenshot's 935px, and the font is sized so 100 columns span 900px of it.
  const advance = measureAdvance();
  const layout = () => {
    const box = term.style.display === 'none' ? img : term;
    const s = box.clientWidth / WIDTH;
    if (s <= 0) return;
    term.style.setProperty('--s', String(s));
    screen.style.fontSize = `${(CELL * s) / advance}px`;
  };
  new ResizeObserver(layout).observe(figure);

  let tail = '';
  /** @type {FrameSink | null} */
  let sink = null;
  let painted = false;
  const paint = () => {
    painted = false;
    if (sink) screen.innerHTML = frameHtml(sink.frame + tail);
  };
  const schedule = () => {
    if (painted) return;
    painted = true;
    queueMicrotask(paint);
  };

  /** @type {'starting' | 'running' | 'ended'} */
  let mode = 'starting';
  /** @type {KeySource | null} */
  let input = null;

  /** @param {string} bytes */
  const press = (bytes) => {
    if (mode === 'running' && input) input.push(bytes);
    else if (mode === 'ended' && bytes === KEYS.Enter) run(false).catch(fail);
  };

  screen.addEventListener('keydown', (event) => {
    if (event.altKey || event.metaKey) return;
    let bytes = null;
    if (event.ctrlKey) bytes = event.key === 'c' ? CTRL_C : null;
    else if (event.key in KEYS) bytes = KEYS[/** @type {keyof typeof KEYS} */ (event.key)];
    else if (LETTERS.has(event.key)) bytes = event.key;
    if (bytes === null) return; // Tab and everything else keep their usual meaning
    event.preventDefault();
    press(bytes);
  });
  for (const [label, bytes, name] of KEY_BAR) {
    const button = el('button', { type: 'button', 'aria-label': name }, [label]);
    button.addEventListener('click', () => press(bytes));
    keyBar.append(button);
  }

  /** @param {unknown} err */
  function fail(err) {
    console.warn('upgrade-interactive demo:', err);
  }

  /**
   * One run of the TUI, from a fresh copy of the project.
   * @param {boolean} opening  the first run: press OPENING_KEYS, then swap in
   */
  async function run(opening) {
    mode = 'starting';
    input = null;
    tail = '';
    const session = demoSession(project, registry);
    const out = new FrameSink(schedule);
    const keys = new KeySource();
    sink = out;
    /** @type {(finish: () => Promise<string>) => void} */
    let ended = () => {};
    /** @type {Promise<() => Promise<string>>} */
    const done = new Promise((resolve) => (ended = resolve));
    const ink = render(
      React.createElement(App, {
        ...session.appProps,
        onSubmit: (selections, overrides, removals) => ended(() => session.finish(selections, overrides, removals)),
        onAbort: () => ended(async () => session.aborted),
      }),
      // `stdout`/`stdin` only need the parts of a stream Ink touches.
      { stdout: /** @type {any} */ (out), stdin: /** @type {any} */ (keys), stderr: /** @type {any} */ (new FrameSink(() => {})), debug: true, exitOnCtrlC: false, patchConsole: false }
    );
    if (opening) {
      try {
        await waitForFrame(() => out.frame, isLoaded, 'the demo project to load');
        await typeKeys((k) => keys.push(k), () => out.frame, OPENING_KEYS);
      } catch (err) {
        ink.unmount();
        throw err;
      }
    }
    input = keys;
    mode = 'running';
    paint();
    if (opening) swapIn();

    const text = await (await done)();
    ink.unmount();
    input = null;
    tail = `${AFTER_FRAME}${text}${RESTART_HINT}`;
    mode = 'ended';
    paint();
  }

  function swapIn() {
    img.style.display = 'none';
    term.style.display = '';
    layout();
    document.documentElement.setAttribute('data-demo', 'ready');
  }

  layout();
  try {
    await run(true);
  } catch (err) {
    // Not swapped in yet: the screenshot stays and the half-built demo goes.
    if (term.style.display === 'none') {
      term.remove();
      keyBar.remove();
      caption.remove();
    }
    throw err;
  }
  // Later runs are started from the keyboard; their errors only get logged.
}

const figure = document.querySelector('figure.shot');
const img = figure && figure.querySelector('img');
if (figure instanceof HTMLElement && img instanceof HTMLImageElement) {
  mount(figure, img).catch((err) => console.warn('upgrade-interactive demo unavailable:', err));
}
