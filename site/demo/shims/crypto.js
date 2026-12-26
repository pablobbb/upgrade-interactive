// node:crypto for the browser bundles: SHA-256 only, which report.js uses for a
// plan's fingerprint (projectFingerprint). It has to be synchronous, as Node's
// createHash is, so Web Crypto's digest (a promise) won't do.
// test/unit/agent-demo.test.mjs checks it against Node's.

const encoder = new TextEncoder();

/** The first 32 bits of the fractional parts of the roots of the first primes. */
function constants() {
  /** @type {number[]} */
  const primes = [];
  for (let n = 2; primes.length < 64; n++) if (primes.every((p) => n % p !== 0)) primes.push(n);
  const frac = (/** @type {number} */ x) => ((x - Math.floor(x)) * 2 ** 32) >>> 0;
  return {
    K: new Uint32Array(primes.map((p) => frac(Math.cbrt(p)))),
    H: new Uint32Array(primes.slice(0, 8).map((p) => frac(Math.sqrt(p)))),
  };
}
const { K, H } = constants();

/** @param {Uint8Array} message */
function sha256(message) {
  const bitLength = message.length * 8;
  const padded = new Uint8Array(Math.ceil((message.length + 9) / 64) * 64);
  padded.set(message);
  padded[message.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bitLength / 2 ** 32));
  view.setUint32(padded.length - 4, bitLength >>> 0);

  const h = H.slice();
  const w = new Uint32Array(64);
  const rotr = (/** @type {number} */ x, /** @type {number} */ n) => (x >>> n) | (x << (32 - n));
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = (hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) >>> 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      [hh, g, f, e, d, c, b, a] = [g, f, e, (d + t1) >>> 0, c, b, a, (t1 + t2) >>> 0];
    }
    const next = [a, b, c, d, e, f, g, hh];
    for (let i = 0; i < 8; i++) h[i] = (h[i] + next[i]) >>> 0;
  }
  return h;
}

/** @param {string} algorithm */
export function createHash(algorithm) {
  if (algorithm !== 'sha256') throw new Error(`createHash: only sha256 is available in the browser demo, not ${algorithm}`);
  /** @type {Uint8Array[]} */
  const parts = [];
  const hash = {
    /** @param {string | Uint8Array} data */
    update(data) {
      parts.push(typeof data === 'string' ? encoder.encode(data) : data);
      return hash;
    },
    /** @param {'hex'} encoding */
    digest(encoding) {
      if (encoding !== 'hex') throw new Error('digest: only hex is available in the browser demo');
      const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
      let offset = 0;
      for (const p of parts) {
        all.set(p, offset);
        offset += p.length;
      }
      return [...sha256(all)].map((word) => word.toString(16).padStart(8, '0')).join('');
    },
  };
  return hash;
}

export default { createHash };
