// SHA-256 מצטבר ב-JS נקי. `crypto.subtle.digest` דורש את כל הבתים בזיכרון
// בבת אחת, וארכיון של תוסף יכול להגיע לעשרות מגה — לכן קוראים קטעים.

const primes = [];
for (let n = 2; primes.length < 64; n++) {
  if (primes.every((p) => n % p !== 0)) primes.push(n);
}
const fraction32 = (x) => Math.floor((x - Math.floor(x)) * 2 ** 32);
const K = Uint32Array.from(primes, (p) => fraction32(Math.cbrt(p)));
const H0 = Uint32Array.from(primes.slice(0, 8), (p) => fraction32(Math.sqrt(p)));

const rotr = (x, n) => (x >>> n) | (x << (32 - n));

export class Sha256 {
  #state = Uint32Array.from(H0);
  #block = new Uint8Array(64);
  #blockLength = 0;
  #totalBytes = 0;
  #words = new Uint32Array(64);

  /** מוסיף [bytes] (`Uint8Array`) לחישוב. */
  update(bytes) {
    this.#totalBytes += bytes.length;
    let offset = 0;
    if (this.#blockLength > 0) {
      const take = Math.min(64 - this.#blockLength, bytes.length);
      this.#block.set(bytes.subarray(0, take), this.#blockLength);
      this.#blockLength += take;
      offset = take;
      if (this.#blockLength < 64) return this;
      this.#compress(this.#block, 0);
      this.#blockLength = 0;
    }
    for (; offset + 64 <= bytes.length; offset += 64) {
      this.#compress(bytes, offset);
    }
    if (offset < bytes.length) {
      this.#block.set(bytes.subarray(offset), 0);
      this.#blockLength = bytes.length - offset;
    }
    return this;
  }

  /** התקציר ב-hex קטן. אחרי הקריאה אסור להוסיף עוד בתים. */
  digestHex() {
    const bitLength = this.#totalBytes * 8;
    const padLength = (this.#blockLength < 56 ? 56 : 120) - this.#blockLength;
    const tail = new Uint8Array(padLength + 8);
    tail[0] = 0x80;
    const view = new DataView(tail.buffer);
    view.setUint32(padLength, Math.floor(bitLength / 2 ** 32));
    view.setUint32(padLength + 4, bitLength >>> 0);
    this.update(tail);
    return Array.from(this.#state, (word) => word.toString(16).padStart(8, '0'))
        .join('');
  }

  #compress(bytes, start) {
    const w = this.#words;
    for (let i = 0; i < 16; i++) {
      const j = start + i * 4;
      w[i] = (bytes[j] << 24) | (bytes[j + 1] << 16) | (bytes[j + 2] << 8) |
          bytes[j + 3];
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    const s = this.#state;
    let [a, b, c, d, e, f, g, h] = s;
    for (let i = 0; i < 64; i++) {
      const t1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) +
                  ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) +
                  ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0;
      d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    s[0] += a; s[1] += b; s[2] += c; s[3] += d;
    s[4] += e; s[5] += f; s[6] += g; s[7] += h;
  }
}

const READ_CHUNK_BYTES = 2 * 1024 * 1024;

function bytesFromBase64(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * SHA-256 (hex קטן) של הבתים שעל הדיסק, בקריאות `fs.readBase64`. קוראים
 * עד קטע ריק ולא לפי `stat`, כך שהתוצאה היא של מה שנקרא בפועל.
 */
export async function sha256OfFile(fs, path, chunkBytes = READ_CHUNK_BYTES) {
  const hash = new Sha256();
  for (let offset = 0;;) {
    const chunk = bytesFromBase64(await fs.readBase64(path, offset, chunkBytes));
    if (chunk.length === 0) break;
    hash.update(chunk);
    offset += chunk.length;
  }
  return hash.digestHex();
}
