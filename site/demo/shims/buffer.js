// node:buffer for the browser bundles, also injected as the global `Buffer`.
// Only what src/ and Ink use: plan.js decodes a plan's bytes (UTF-8 with or
// without a byte-order mark, UTF-16 either way round), report.js measures
// strings for the plan's fingerprint, and Ink asks whether its input is a
// Buffer.

const encoder = new TextEncoder();

export class Buffer extends Uint8Array {
  // `any` because it overrides Uint8Array.from, whose overloads take anything
  // array-like or iterable. Here: a string (encoded as UTF-8) or bytes.
  /**
   * @param {any} value
   * @returns {Buffer}
   */
  static from(value) {
    if (typeof value === 'string') {
      const bytes = encoder.encode(value);
      return new Buffer(/** @type {ArrayBuffer} */ (bytes.buffer), bytes.byteOffset, bytes.length);
    }
    const out = new Buffer(value.length);
    out.set(value);
    return out;
  }

  /** @param {unknown} value */
  static isBuffer(value) {
    return value instanceof Buffer;
  }

  /** @param {string | Uint8Array} value */
  static byteLength(value) {
    return typeof value === 'string' ? encoder.encode(value).length : value.byteLength;
  }

  /** @param {readonly Uint8Array[]} list */
  static concat(list) {
    const out = new Buffer(list.reduce((n, b) => n + b.length, 0));
    let offset = 0;
    for (const b of list) {
      out.set(b, offset);
      offset += b.length;
    }
    return out;
  }

  /**
   * @param {number} [start]
   * @param {number} [end]
   * @returns {Buffer}
   */
  subarray(start, end) {
    const view = super.subarray(start, end);
    return new Buffer(/** @type {ArrayBuffer} */ (view.buffer), view.byteOffset, view.length);
  }

  // Like Node, a byte-order mark is kept, not stripped: plan.js looks for it.
  /** @param {string} [encoding] */
  toString(encoding = 'utf8') {
    const label = encoding === 'utf16le' || encoding === 'ucs2' ? 'utf-16le' : 'utf-8';
    return new TextDecoder(label, { ignoreBOM: true }).decode(this);
  }

  swap16() {
    for (let i = 0; i + 1 < this.length; i += 2) {
      const first = this[i];
      this[i] = this[i + 1];
      this[i + 1] = first;
    }
    return this;
  }
}

export default { Buffer };
