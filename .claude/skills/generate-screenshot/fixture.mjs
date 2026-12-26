// The demo screen shown in assets/screenshot.png: a real frame of the TUI.
//
// It renders the real App on the site's demo project (site/demo/project.json and
// registry.json, through site/demo/data.js) and presses the same opening keys
// the live terminal on the project site does. So the image is the first frame
// of the live demo, by construction, and nothing in it is composed by hand:
// rows, sections, version-diff colours and audit lines are what the tool
// prints for that project.
//
// To change what the screenshot shows, change the demo project, its registry
// answers or OPENING_KEYS. Keep the package set stable unless there's a reason
// not to: the image is the first thing on the README, and swapping the example
// packages every time makes the docs look churny.

import React from 'react';
import { readFileSync } from 'node:fs';
import { render } from 'ink-testing-library';
import { repoFile, repoPath } from './repo.mjs';

const { App } = await import(repoPath('src/components/App.js'));
const { demoSession, OPENING_KEYS, isLoaded, waitForFrame, typeKeys } = await import(repoPath('site/demo/data.js'));

/** @param {string} relative */
const readJson = (relative) => JSON.parse(readFileSync(repoFile(relative), 'utf8'));

/** The frame the screenshot draws. */
export async function screenFrame() {
  const session = demoSession(readJson('site/demo/project.json'), readJson('site/demo/registry.json'));
  const { lastFrame, stdin, unmount } = render(
    React.createElement(App, { ...session.appProps, onSubmit() {}, onAbort() {} })
  );
  try {
    await waitForFrame(lastFrame, isLoaded, 'the demo project to load');
    await typeKeys((key) => stdin.write(key), lastFrame, OPENING_KEYS);
    if (session.misses.size > 0) {
      throw new Error(`fixture: registry.json has no entry for ${[...session.misses].join(', ')}`);
    }
    return /** @type {string} */ (lastFrame());
  } finally {
    unmount();
  }
}
