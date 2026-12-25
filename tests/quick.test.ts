import { describe, expect, it } from 'vitest';
import { cloneConfig, EngineConfig } from '../src/core/config';
import { PRESETS } from '../src/core/engines/presets';
import { dynoSweep, handOn, runPoint } from '../src/core/analysis';
import { quickOptions, withQuick } from '../src/core/backend';
import type { WarmStart } from '../src/core/simulator';

const at = (id: string, rpm: number, change?: (e: EngineConfig) => void) => {
  const e = cloneConfig(PRESETS[id]);
  e.operating = { rpm, throttle: 1 };
  change?.(e);
  return e;
};
const quick = (e: EngineConfig, warmStart?: WarmStart) => withQuick(true, () => runPoint(e, { trace: false, warmStart }));
const full = (e: EngineConfig) => runPoint(e, { trace: false }).result;

describe('quick mode', () => {
  it('halves the intake segments, but not on engines that rev past 9000 rpm', () => {
    const kept = Object.keys(PRESETS).filter((id) => !quickOptions(PRESETS[id]).intakeSegments).sort();
    expect(kept).toEqual(['cosworth_ca2006', 'cosworth_tj2005', 'honda_cbr600rr', 'honda_ra121e']);
  });

  it('applies only inside `withQuick`, and an option given wins', () => {
    const e = at('yamaha_sr500', 3000);
    const n = (o = {}) => runPoint(e, { trace: false, maxCycles: 4, ...o }).state.gas.length;
    const all = n();
    withQuick(true, () => {
      expect(n()).toBeLessThan(all);
      expect(n({ intakeSegments: 8 })).toBe(all);
      withQuick(false, () => expect(n()).toBe(all));
    });
    expect(n()).toBe(all);
  });

  it('from the state of the engine before a change, stays close to the full model', () => {
    const longer = at('yamaha_sr500', 4000, (e) => { e.intake.runnerLength! *= 1.2; });
    const before = quick(at('yamaha_sr500', 4000));
    const r = quick(longer, handOn(before.result, before.state)).result;
    expect(r.converged).toBe(true);
    expect(Math.abs(r.torque / full(longer).torque - 1)).toBeLessThan(0.03);
  });

  it('a turbo engine that spools at low speed still does after a change', () => {
    // With the looser settling alone, from cold, this one was left 38 % short.
    const longer = at('vw_15tsi_evo2', 1500, (e) => { e.intake.runnerLength! *= 1.2; });
    const before = quick(at('vw_15tsi_evo2', 1500));
    const r = quick(longer, handOn(before.result, before.state)).result;
    expect(r.turbo!.boost).toBeGreaterThan(0.9 * r.turbo!.target);
    expect(Math.abs(r.torque / full(longer).torque - 1)).toBeLessThan(0.04);
  }, 240000);

  it('a turbo engine at low speed spools from cold too', () => {
    // With all of the rotor's inertia and the looser settling, this one passed for settled 41 % short.
    const rich = at('vw_15tsi_evo2', 1500, (e) => {
      const { lambda } = e.ecu!;
      lambda!.z = lambda!.z.map((row) => row.map((v) => v * 0.92));
    });
    const r = quick(rich).result;
    expect(r.converged).toBe(true);
    expect(r.turbo!.boost).toBeGreaterThan(0.9 * r.turbo!.target);
    expect(Math.abs(r.torque / full(rich).torque - 1)).toBeLessThan(0.04);
  }, 240000);

  it('a turbo that has not spooled hands on its gas but not its rotor', () => {
    const { result, state } = quick(at('vw_14tsi', 2500));
    expect(handOn(result, state)).toBe(state);
    const short = { ...result, turbo: { ...result.turbo!, boost: 0.5 * result.turbo!.target } };
    expect(handOn(short, state)).toEqual({ ...state, turbo: undefined });
    expect(handOn({ ...result, converged: false }, state)).toBeUndefined();
  }, 120000);

  it('a dyno sweep starts each speed from the state it is given', () => {
    const e = at('yamaha_sr500', 3000), rpms = [3000, 4000];
    const states: (WarmStart | undefined)[] = [];
    withQuick(true, () => {
      const first = dynoSweep(e, rpms, (_, i, state) => { states[i] = state; });
      const again = dynoSweep(e, rpms, undefined, false, states);
      // The first speed has no point before it: only the state given can save it cycles.
      expect(again[0].cycles).toBeLessThan(first[0].cycles);
      again.forEach((r, i) => expect(Math.abs(r.torque / first[i].torque - 1)).toBeLessThan(0.01));
    });
  });
});
