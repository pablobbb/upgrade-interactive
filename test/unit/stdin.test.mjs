// Unit tests for reading `--apply -`'s plan (src/stdin.js). A Windows console
// passes Ctrl+Z through as a character, so on a terminal that byte ends the
// plan; test/e2e/agent.test.mjs types one in a real terminal on Windows.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { readInput } from '../../src/stdin.js';

/** @param {boolean} isTTY */
function stdin(isTTY) {
  return Object.assign(new PassThrough(), { isTTY });
}

describe('readInput', () => {
  it('reads a pipe to its end, every byte included', async () => {
    const stream = stdin(false);
    const read = readInput(stream);
    stream.write('{"a":\n');
    stream.end('1}\x1a\n');
    assert.equal((await read).toString(), '{"a":\n1}\x1a\n');
  });

  it('stops at Ctrl+Z on a terminal, without waiting for an end that never comes', async () => {
    const stream = stdin(true);
    const read = readInput(stream);
    stream.write('{"a":\r\n');
    stream.write('1}\r\n');
    stream.write('\x1a\r\n');
    assert.equal((await read).toString(), '{"a":\r\n1}\r\n');
    assert.equal(stream.isPaused(), true);
  });

  it('ends on a terminal at the end of input too (Ctrl+D)', async () => {
    const stream = stdin(true);
    const read = readInput(stream);
    stream.end('{}\n');
    assert.equal((await read).toString(), '{}\n');
  });
});
