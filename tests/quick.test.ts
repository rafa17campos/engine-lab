import { describe, expect, it } from 'vitest';
import { cloneConfig, EngineConfig } from '../src/core/config';
import { PRESETS } from '../src/core/engines/presets';
import { dynoSweep, handOn, runPoint, startFrom } from '../src/core/analysis';
import { quickOptions, withQuick } from '../src/core/backend';
import type { WarmStart } from '../src/core/simulator';
import { SettledStates } from '../src/ui/settledStates';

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
    const revved = at('yamaha_sr500', 3000, (e) => { e.ecu!.revLimit = 9500; });
    expect(quickOptions(revved).intakeSegments).toBeUndefined();
  });

  it('applies only inside `withQuick`, and an option given wins', () => {
    const e = at('yamaha_sr500', 3000);
    const n = (o = {}) => runPoint(e, { trace: false, maxCycles: 4, ...o }).state.gas.length;
    const all = n();
    withQuick(true, () => {
      expect(n()).toBeLessThan(all);
      expect(n({ intakeSegments: 8 })).toBe(all);
      expect(n({ intakeSegments: undefined })).toBeLessThan(all);
      withQuick(false, () => expect(n()).toBe(all));
      // Cycles as they come have the real rotor and all the segments.
      expect(n({ transient: true })).toBe(all);
      expect(n({ refine: false })).toBe(all);
    });
    expect(n()).toBe(all);
  });

  it('settles sooner than at the full tolerance', () => {
    const e = at('yamaha_sr500', 4000);
    const tight = withQuick(true, () => runPoint(e, { trace: false, tolerance: 1e-3 })).result;
    expect(quick(e).result.cycles).toBeLessThan(tight.cycles);
  });

  it('a lighter rotor settles where the real one does', () => {
    const e = at('vw_14tsi', 2500);
    const [real, light] = [1, 0.6].map((rotorInertia) => runPoint(e, { trace: false, rotorInertia }).result);
    expect(light.converged && real.converged).toBe(true);
    expect(Math.abs(light.torque / real.torque - 1)).toBeLessThan(0.005);
    expect(Math.abs(light.turbo!.speed / real.turbo!.speed - 1)).toBeLessThan(0.005);
  }, 120000);

  it('from the state of the engine before a change, stays close to the full model', () => {
    const longer = at('yamaha_sr500', 4000, (e) => { e.intake.runnerLength! *= 1.2; });
    const before = quick(at('yamaha_sr500', 4000));
    const r = quick(longer, handOn(before.result, before.state)).result;
    expect(r.converged).toBe(true);
    expect(r.cycles).toBeLessThan(quick(longer).result.cycles);
    expect(Math.abs(r.torque / full(longer).torque - 1)).toBeLessThan(0.03);
  });

  it('a turbo engine that spools at low speed still does after a change', () => {
    // With the looser settling alone, from cold, this one was left 38 % short.
    const longer = at('vw_15tsi_evo2', 1500, (e) => { e.intake.runnerLength! *= 1.2; });
    const before = quick(at('vw_15tsi_evo2', 1500));
    const r = quick(longer, handOn(before.result, before.state)).result;
    expect(r.cycles).toBeLessThan(quick(longer).result.cycles);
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

  it('from light load to the pedal floored, the turbo spools', () => {
    for (const [id, rpm] of [['vw_15tsi_evo2', 1500], ['vw_15etsi', 5750]] as const) {
      const light = at(id, rpm, (e) => { e.operating.throttle = 0.35; });
      const low = quick(light);
      const floored = at(id, rpm);
      const r = quick(floored, startFrom(floored, light, handOn(low.result, low.state))).result;
      expect(r.turbo!.boost).toBeGreaterThan(0.9 * r.turbo!.target);
      // With the idling rotor to start from, the second was 3.9 % short.
      expect(Math.abs(r.torque / full(floored).torque - 1)).toBeLessThan(0.02);
    }
  }, 240000);

  it('without its EGR an engine keeps nothing of what the EGR loop held', () => {
    const e = at('psa_dw10cted4', 2500, (c) => {
      c.operating.throttle = 0.35;
      c.ecu!.egr = { x: [2500], y: [1], z: [[0.15]] };
    });
    const before = quick(e);
    // The loop had the vanes held closed and the intake throttle well shut to draw the gas in.
    expect(before.state.ecu!.egrThrottle).toBeGreaterThan(1);
    expect(before.state.ecu!.egrVanes!.cap).toBeLessThan(1);
    const from = handOn(before.result, before.state);
    const shut = cloneConfig(e), noMap = cloneConfig(e);
    shut.egr!.opening = 0;
    noMap.ecu!.egr = undefined;
    for (const c of [shut, noMap]) {
      const r = quick(c, from);
      expect(r.state.ecu!.egrThrottle).toBe(0);
      expect(r.state.ecu!.egrVanes).toEqual({ cap: 2, hope: 1, asked: 0, boost: 0, spent: 0 });
      expect(r.state.ecu!.egrValve).toBe(1);
      expect(Math.abs(r.result.torque / full(c).torque - 1)).toBeLessThan(0.03);
    }
  }, 240000);

  it('an engine with other volumes starts from cold, even with as many of them', () => {
    const cat = at('yamaha_sr500', 3000, (e) => { e.aftertreatment = { catalyst: true, filter: false, sootLoad: 0 }; });
    const filter = at('yamaha_sr500', 3000, (e) => { e.aftertreatment = { catalyst: false, filter: true, sootLoad: 0 }; });
    const { state } = quick(cat), cold = quick(filter);
    expect(cold.state.gas.length).toBe(state.gas.length);
    expect(quick(filter, state).result).toEqual(cold.result);
  });

  it('a dyno sweep hands on what `handOn` says, in full too', () => {
    // At 1000 rpm the evo2 does not reach its target.
    const e = at('vw_15tsi_evo2', 1000);
    let next: WarmStart | undefined;
    const [r] = dynoSweep(e, [1000], (_, _i, state) => { next = state; });
    expect(r.turbo!.boost).toBeLessThan(0.85 * r.turbo!.target);
    expect(next!.gas.length).toBeGreaterThan(0);
    expect(next!.turbo).toBeUndefined();
  }, 240000);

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

describe('states kept between quick runs', () => {
  const state = (retard: number): WarmStart => ({ layout: '', gas: [], temperatures: [], ecu: { retard } });
  const e = at('cosworth_ca2006', 9000);

  it('are for the quick runs of the same engine, changed or not', () => {
    const kept = new SettledStates<number>();
    kept.keep(e, 9000, true, state(1));
    const changed = cloneConfig(e);
    changed.cylinders.bore *= 1.02;
    expect(kept.from(changed, 9000, true)).toEqual(state(1));
    expect(kept.from(e, 9500, true)).toBeUndefined();
    expect(kept.from(e, 9000, false)).toBeUndefined();
  });

  it('come without the rotor when the pedal comes down from where it asked for no boost', () => {
    const turbo = { omega: 5000, actuator: 1, integral: 0, flow: 0.01 };
    const pedal = (throttle: number) => at('vw_14tsi', 3000, (c) => { c.operating.throttle = throttle; });
    const kept = new SettledStates<number>();
    kept.keep(pedal(0.35), 3000, true, { ...state(1), turbo });
    expect(kept.from(pedal(0.45), 3000, true)!.turbo).toEqual(turbo);
    expect(kept.from(pedal(1), 3000, true)).toEqual({ ...state(1), turbo: undefined });
    kept.keep(pedal(0.55), 3000, true, { ...state(1), turbo });
    expect(kept.from(pedal(1), 3000, true)!.turbo).toEqual(turbo);
  });

  it('a full run leaves none, and one that did not settle takes away what there was', () => {
    const kept = new SettledStates<number>();
    kept.keep(e, 9000, false, state(1));
    expect(kept.from(e, 9000, true)).toBeUndefined();
    kept.keep(e, 9000, true, state(1));
    kept.keep(e, 9000, true, undefined);
    expect(kept.from(e, 9000, true)).toBeUndefined();
  });

  it('are dropped with another engine or another firing order', () => {
    const kept = new SettledStates<number>();
    kept.keep(e, 9000, true, state(1));
    const reordered = cloneConfig(e);
    reordered.cylinders.layout = undefined;
    reordered.cylinders.firingOrder = [1, 8, 4, 3, 6, 5, 7, 2];
    const other = at('honda_ra121e', 9000);
    for (const c of [reordered, other]) expect(kept.from(c, 9000, true)).toBeUndefined();
    kept.keep(other, 9500, true, state(2));
    expect(kept.from(e, 9000, true)).toBeUndefined();
  });
});
