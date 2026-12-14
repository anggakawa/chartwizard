// The seeded random numbers every synthetic-fixture generator uses, so a generator run twice writes the same bytes.
// Never use Math.random() or Date.now() in a generator.

/** mulberry32: a small, fast, seeded PRNG. Returns a function giving numbers in [0, 1). */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One element of `arr`, chosen with `rand`. */
export function pick(rand, arr) {
  return arr[Math.floor(rand() * arr.length)];
}

/** `x` rounded to `dp` decimal places. */
export function round(x, dp) {
  const f = 10 ** dp;
  return Math.round(x * f) / f;
}
