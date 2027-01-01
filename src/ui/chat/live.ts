/**
 * A value of the screen's that several steps of one reply read and change: React hands a change back
 * only when it draws again, and by then the next step would have read, and changed, the one before.
 */
export function live<T>(first: T, set: (next: T) => void, /** Another in its place, not a change of it. */ put = set) {
  let drawn = first, now = first;
  return {
    /** On each render, with the value drawn: what was changed from anywhere else counts too. */
    shown(v: T) {
      if (v !== drawn) drawn = now = v;
    },
    get: () => now,
    edit(f: (v: T) => T) {
      now = f(now);
      set(now);
    },
    place(next: T) {
      now = next;
      put(now);
    },
  };
}
