import { describe, expect, it } from 'vitest';
import { cloneConfig, EngineConfig } from '../src/core/config';
import { PRESETS, REFERENCE_ENGINES } from '../src/core/engines/presets';
import { firingIntervals, firingOffsets, firingOrderOf, hasBanks, Layout } from '../src/core/layout';

const engine = (n: number, layout?: Layout): EngineConfig => {
  const e = cloneConfig(REFERENCE_ENGINES.inline4_2l);
  e.cylinders.count = n;
  e.cylinders.firingOrder = Array.from({ length: n }, (_, i) => i + 1);
  e.cylinders.layout = layout;
  return e;
};
const gaps = (n: number, layout?: Layout) => firingIntervals(firingOffsets(engine(n, layout))).map((g) => Math.round(g * 10) / 10);

describe('cylinder layout', () => {
  it('fires inline engines and split-pin Vs evenly in the firing order', () => {
    expect(gaps(4)).toEqual([180, 180, 180, 180]);
    expect(gaps(6, { kind: 'v', bankAngle: 90, crank: 'even' })).toEqual([120, 120, 120, 120, 120, 120]);
  });

  it('gives the known uneven firing of shared-pin Vs', () => {
    expect(gaps(2, { kind: 'v', bankAngle: 90, crank: 'shared' }).sort()).toEqual([270, 450]);
    expect(gaps(2, { kind: 'v', bankAngle: 45, crank: 'shared' }).sort()).toEqual([315, 405]);
    expect(Math.min(...gaps(6, { kind: 'v', bankAngle: 90, crank: 'shared' }))).toBe(90);
    expect(Math.max(...gaps(6, { kind: 'v', bankAngle: 90, crank: 'shared' }))).toBe(150);
    expect(gaps(10, { kind: 'v', bankAngle: 90, crank: 'shared' }).sort((a, b) => a - b)).toEqual([54, 72, 72, 72, 72, 72, 72, 72, 72, 90]);
  });

  it('fires evenly where the bank angle suits the crank', () => {
    for (const [n, layout] of [
      [6, { kind: 'v', bankAngle: 120, crank: 'shared' }],
      [8, { kind: 'v', bankAngle: 90, crank: 'shared' }],
      [8, { kind: 'v', bankAngle: 90, crank: 'cross' }],
      [10, { kind: 'v', bankAngle: 72, crank: 'shared' }],
      [12, { kind: 'v', bankAngle: 60, crank: 'shared' }],
      [4, { kind: 'boxer' }],
      [6, { kind: 'boxer' }],
    ] as [number, Layout][]) {
      expect(new Set(gaps(n, layout))).toEqual(new Set([720 / n]));
    }
  });

  it('keeps odd counts and unknown crank sizes in line', () => {
    expect(hasBanks(engine(5, { kind: 'v', bankAngle: 72, crank: 'shared' }))).toBe(false);
    expect(hasBanks(engine(14, { kind: 'v', bankAngle: 60, crank: 'shared' }))).toBe(false);
  });

  it('matches the presets firing orders where the crank sets them', () => {
    for (const e of Object.values(PRESETS)) {
      const l = e.cylinders.layout;
      if (l && l.crank !== 'even') expect(firingOrderOf(firingOffsets(e))).toEqual(e.cylinders.firingOrder);
    }
  });
});
