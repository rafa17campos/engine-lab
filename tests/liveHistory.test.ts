import { describe, expect, it } from 'vitest';
import { HISTORY, History, Kind, KINDS } from '../src/ui/live/history';

/** Figures that tell where they were put: each its own, growing with n. */
const at = (n: number) => Object.fromEntries(KINDS.map((k, i) => [k, 1000 * i + n])) as Record<Kind, number>;

describe('what the live charts keep', () => {
  it('each figure goes to its own ring', () => {
    const h = new History();
    h.push(0, at(1));
    h.push(0.1, at(2));
    expect(h.count).toBe(2);
    KINDS.forEach((k, i) => {
      expect(h.values[k][h.back(0)]).toBe(1000 * i + 2);
      expect(h.values[k][h.back(1)]).toBe(1000 * i + 1);
    });
    expect(h.t[h.back(0)]).toBeCloseTo(0.1);
    expect(Object.keys(h.values)).toHaveLength(KINDS.length);
  });

  it('leaves out what comes too soon after the last one', () => {
    const h = new History();
    h.push(0, at(1));
    h.push(0.005, at(2));
    expect(h.count).toBe(1);
    expect(h.values.rpm[h.back(0)]).toBe(1);
  });

  it('goes round: the oldest make room, and what is left covers the charts', () => {
    const h = new History();
    const every = 0.021, n = 3 * h.size + 7;
    for (let k = 0; k < n; k++) h.push(k * every, at(k));
    expect(h.count).toBe(h.size);
    for (let i = 0; i < h.size; i++) {
      expect(h.values.rpm[h.back(i)]).toBe(n - 1 - i);
      expect(h.values.boost[h.back(i)]).toBe(1000 * KINDS.indexOf('boost') + n - 1 - i);
    }
    expect(h.t[h.back(0)] - h.t[h.back(h.size - 1)]).toBeGreaterThan(HISTORY);
  });

  it('starts again empty, from any time', () => {
    const h = new History();
    for (let k = 0; k < 20; k++) h.push(k, at(k));
    h.clear();
    expect(h.count).toBe(0);
    // A new start: the clock is back at zero.
    h.push(0, at(5));
    expect(h.count).toBe(1);
    expect(h.values.speed[h.back(0)]).toBe(1005);
  });
});
