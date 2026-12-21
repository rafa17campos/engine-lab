import { describe, expect, it } from 'vitest';
import { cloneConfig } from '../src/core/config';
import { PRESETS } from '../src/core/engines/presets';
import { settleNotes, trend } from '../src/core/settling';
import type { SettleLog } from '../src/core/simulator';

const turboEngine = cloneConfig(PRESETS.vw_14tsi);
/** A log with a steady engine and the given turbo speeds and wastegate. */
const withTurbo = (speed: number[], gate = 0.5): SettleLog => ({
  imep: speed.map(() => 15e5),
  air: speed.map(() => 5e-4),
  turboSpeed: speed,
  wastegate: speed.map(() => gate),
});
const range = (n: number, f: (i: number) => number) => Array.from({ length: n }, (_, i) => f(i));

describe('why a point is slow to settle', () => {
  it('projects where a turbo coasting down geometrically ends, and when', () => {
    const t = trend(range(80, (i) => 90e3 + 30e3 * Math.pow(0.97, i)), 3e-4)!;
    expect(t.oscillating).toBe(false);
    expect(Math.abs(t.projected! - 90e3) / 90e3).toBeLessThan(0.005);
    expect(t.cyclesLeft!).toBeGreaterThan(20);
  });

  it('says the turbo is starved when it coasts down with the wastegate shut', () => {
    const notes = settleNotes(withTurbo(range(80, (i) => 90e3 + 30e3 * Math.pow(0.97, i)), 0), turboEngine);
    expect(notes.map((x) => x.id)).toEqual(['turboCoasting', 'turboStarved']);
  });

  it('sees a turbo surging, and whether it dies out', () => {
    const sustained = settleNotes(withTurbo(range(80, (i) => 150e3 * (1 + 0.02 * Math.sin(i * 0.9)))), turboEngine);
    expect(sustained[0].id).toBe('turboOscillating');
    expect(sustained[0].values.decaying).toBe(0);
    expect(sustained[0].values.amp).toBeCloseTo(2, 0);
    const dying = settleNotes(withTurbo(range(80, (i) => 150e3 * (1 + 0.05 * Math.pow(0.95, i) * Math.sin(i * 0.9)))), turboEngine);
    expect(dying[0].values.decaying).toBe(1);
  });

  it('warns of a runaway only when the wastegate cannot stop a rotor running away', () => {
    const climbing = range(80, (i) => 150e3 * Math.pow(1.01, i));
    const open = settleNotes(withTurbo(climbing, 1), turboEngine);
    expect(open[0].id).toBe('turboWouldBurst');
    expect(open[0].damage).toBe(true);
    expect(settleNotes(withTurbo(climbing, 0.5), turboEngine)[0].id).toBe('turboRunaway');
  });

  it('puts an engine swing first when the turbo only follows it', () => {
    const log = withTurbo(range(80, (i) => 105e3 * (1 + 0.001 * Math.sin(i * 2))));
    log.imep = range(80, (i) => 7.5e5 * (1 + 0.03 * Math.sin(i * 2)));
    expect(settleNotes(log, turboEngine).map((x) => x.id)).toEqual(['engineOscillating']);
  });

  it('has nothing to say about a settled point', () => {
    expect(settleNotes(withTurbo(range(60, () => 150e3)), turboEngine)).toEqual([]);
  });
});
