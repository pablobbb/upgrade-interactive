/**
 * Read a stream to its end, for `--apply -`. On a terminal, Ctrl+Z ends it too:
 * a Windows console hands Ctrl+Z then Enter through as a character rather than
 * ending the input (Node reads it with ReadConsoleW), and the hint tells Windows
 * users to press it (src/summary.js). A plan is JSON, which never holds that
 * character. Reading stops with a pause rather than a destroy, since npm install
 * inherits stdin afterwards.
 *
 * @param {import('node:stream').Readable & { isTTY?: boolean }} stream
 * @returns {Promise<Buffer>}
 */
export function readInput(stream) {
  return new Promise((resolve, reject) => {
    /** @type {Buffer[]} */
    const chunks = [];
    const finish = () => {
      stream.off('data', onData).off('end', finish).off('error', reject);
      stream.pause();
      resolve(Buffer.concat(chunks));
    };
    /** @param {Buffer | string} chunk */
    const onData = (chunk) => {
      const buffer = Buffer.from(chunk);
      const end = stream.isTTY ? buffer.indexOf(0x1a) : -1;
      chunks.push(end === -1 ? buffer : buffer.subarray(0, end));
      if (end !== -1) finish();
    };
    stream.on('data', onData).on('end', finish).on('error', reject);
  });
}
