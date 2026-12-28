import { beforeAll, describe, expect, it } from 'vitest';
import { runPoint } from '../src/core/analysis';
import { createSimulator } from '../src/core/backend';
import { calibrateCell, Cand, pick, STOCK_LIMITS, withinLimits } from '../src/core/calibrate';
import { cloneConfig, EngineConfig } from '../src/core/config';
import { PRESETS } from '../src/core/engines/presets';
import type { CycleResult } from '../src/core/simulator';

function at(id: string, rpm: number, throttle: number): { e: EngineConfig; r: CycleResult } {
  const e = cloneConfig(PRESETS[id]);
  e.operating = { rpm, throttle };
  return { e, r: runPoint(e, { trace: false }).result };
}

let diesel: ReturnType<typeof at>, petrol: ReturnType<typeof at>;
beforeAll(() => {
  diesel = at('psa_dw10cted4', 2000, 0.5);
  petrol = at('yamaha_sr500', 4000, 0.35);
}, 60000);

/** What the search makes of candidates that gave these torques, and whether it says a limit decided. */
function choose({ e, r }: ReturnType<typeof at>, tries: { torque: number; converged: boolean; pMax?: number }[], current?: number, safest = (a: number, b: number) => a < b) {
  let limited = false;
  const cands: Cand<number>[] = tries.map((t, value) => ({ value, e, r: { ...r, settling: undefined, ...t } }));
  const chosen = pick({ limits: STOCK_LIMITS, onLimit: () => { limited = true; } }, cands, (c) => c.r.torque, safest, current === undefined ? undefined : cands[current]).value;
  return { chosen, limited };
}

describe('calibration candidates that do not settle', () => {
  it('starts from points within the limits', () => {
    for (const { e, r } of [diesel, petrol]) expect([r.converged, withinLimits(e, r, true)]).toEqual([true, true]);
  });

  it('are left out on a diesel, without passing for a limit, and count on a petrol engine', () => {
    const tries = [{ torque: 100, converged: true }, { torque: 140, converged: false }, { torque: 90, converged: true }];
    expect(choose(diesel, tries)).toEqual({ chosen: 0, limited: false });
    expect(choose(petrol, tries)).toEqual({ chosen: 1, limited: false });
  });

  it('do not hold their place as the value the map has', () => {
    const tries = [{ torque: 100, converged: false }, { torque: 99, converged: true }];
    expect(choose(diesel, tries, 0).chosen).toBe(1);
    expect(choose(petrol, tries, 0).chosen).toBe(0);
  });

  it('do not save a diesel from a limit: the safest of those that settle', () => {
    const tries = [{ torque: 110, converged: true, pMax: 300e5 }, { torque: 120, converged: true, pMax: 300e5 }, { torque: 100, converged: false }];
    expect(choose(diesel, tries)).toEqual({ chosen: 0, limited: true });
    expect(choose(petrol, tries).chosen).toBe(2);
  });

  it('leave a diesel with the value it has if none settles, or the safest without one; a petrol engine as before', () => {
    const tries = [{ torque: 100, converged: false }, { torque: 140, converged: false }, { torque: 120, converged: false }];
    for (const current of [0, 1, 2]) expect(choose(diesel, tries, current)).toEqual({ chosen: current, limited: false });
    expect(choose(diesel, tries)).toEqual({ chosen: 0, limited: false });
    expect(choose(diesel, tries, undefined, (a, b) => a > b)).toEqual({ chosen: 2, limited: false });
    for (const current of [undefined, 0]) expect(choose(petrol, tries, current)).toEqual({ chosen: 1, limited: false });
    expect(choose(petrol, [tries[0], { torque: 100.1, converged: false }], 0).chosen).toBe(0);
  });

  it('leave the DW10 at no pedal and 4500 rpm with a cell that lights every cycle and settles', () => {
    // With 30 % EGR it misses injections and burns their fuel later: a last cycle of 37 N·m, against 26.
    const cell = calibrateCell(PRESETS.psa_dw10cted4, 4500, 0, 'power');
    const e = cloneConfig(PRESETS.psa_dw10cted4);
    e.operating = { rpm: 4500, throttle: 0 };
    e.ecu = { ...e.ecu!, injection: undefined, egr: { x: [4500], y: [0], z: [[cell.egr!]] } };
    e.diesel = { ...e.diesel!, injectionStart: cell.injection! };
    const { result } = runPoint(e, { trace: false });
    expect(result.converged).toBe(true);
    expect(cell.after.torque).toBe(result.torque);
    const sim = createSimulator(e, { trace: false, transient: true });
    let missed = 0;
    // The first cycle has no charge of its own yet; with 30 % EGR it starts to miss at the fifteenth.
    for (let i = 0; i < 60; i++) if (sim.step(false).diesel?.ignitionAngle === undefined && i) missed++;
    sim.free?.();
    expect(missed).toBe(0);
  }, 300000);
});
