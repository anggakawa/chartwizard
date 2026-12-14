/**
 * Freezes `o` and every object and array inside it, and returns it: a stray write to a shared constant then throws
 * (every ES module runs in strict mode) instead of silently changing what every later reader sees.
 */
export function deepFreeze<T>(o: T): T {
  if (typeof o === 'object' && o !== null) {
    for (const v of Object.values(o)) deepFreeze(v);
    Object.freeze(o);
  }
  return o;
}
