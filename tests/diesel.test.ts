import { describe, expect, it } from 'vitest';
import { cloneConfig, EngineConfig } from '../src/core/config';
import { diagnose } from '../src/core/diagnostics';
import { PRESETS } from '../src/core/engines/presets';
import { lossLadder } from '../src/core/ideal';
import { ignitionDelayDegrees } from '../src/core/models/ignition';
import { simulate } from '../src/core/backend';
import { EngineSimulator } from '../src/core/simulator';

const hdi = (rpm: number, pedal = 1, patch: (e: EngineConfig) => void = () => {}) => {
  const e = cloneConfig(PRESETS.psa_dw10cted4);
  e.operating = { rpm, throttle: pedal };
  patch(e);
  return e;
};

describe('diesel (compression ignition)', () => {
  it('matches the published full-load torque of the 2.0 HDi, with the energy balance closed', () => {
    const r = simulate(hdi(2000), { trace: false });
    expect(r.converged).toBe(true);
    expect(r.torque).toBeGreaterThan(0.9 * 340);
    expect(r.torque).toBeLessThan(1.1 * 340);
    expect(Math.abs(r.energy.closureError)).toBeLessThan(0.01);
    expect(r.bsfc).toBeLessThan(240);
    // Lights by itself a fraction of a millisecond after injection starts, burns before the exhaust opens.
    expect(r.diesel!.ignitionAngle).toBeDefined();
    expect(r.diesel!.ignitionDelayMs).toBeGreaterThan(0.15);
    expect(r.diesel!.ignitionDelayMs).toBeLessThan(1.5);
    expect(r.burnedAtExhaustOpen).toBeGreaterThan(0.97);
    // Full pedal sits on the smoke limit.
    expect(r.emissions.lambda).toBeCloseTo(1.3, 1);
    expect(r.emissions.engineOut.pm).toBeGreaterThan(0);
  }, 120000);

  it('meters fuel with the pedal, not air: less pedal runs leaner with no intake vacuum', () => {
    // Without EGR, which would take the place of some of the air.
    const r = simulate(hdi(2000, 0.3, (e) => { e.egr = undefined; e.ecu = { ...e.ecu!, egr: undefined }; }), { trace: false });
    expect(r.emissions.lambda).toBeGreaterThan(2);
    expect(r.meanIntakePressure).toBeGreaterThan(0.95 * 101325);
    expect(r.pmep).toBeGreaterThan(-0.3e5);
  }, 120000);

  it('boost above the exhaust: the EGR loop shuts the valve instead of blowing boost air through it', () => {
    // Full pedal with EGR asked for at 2500 rpm: the exhaust manifold sits about level with
    // the boost, so nothing drives the gas and the pulses push it both ways through the valve.
    const at = (rate: number) => simulate(hdi(2500, 1, (e) => { e.ecu = { ...e.ecu!, boost: { x: [2500], z: [180000] }, egr: { x: [2500], y: [1], z: [[rate]] } }; }));
    const shut = at(0), asked = at(0.2);
    expect(shut.ecu!.egrValve).toBe(0);
    // Shut: the cylinder burns at the smoke limit, as the air-flow meter sees it.
    expect(Math.abs(shut.diesel!.trappedLambda - shut.emissions.lambda)).toBeLessThan(0.03);
    // Asked for: the loop finds the flow going backwards and shuts the valve (wide open, the
    // air-flow meter counted boost air that went round the cylinders); the diagnosis says so.
    expect(asked.ecu!.egrValve).toBe(0);
    expect(Math.abs(asked.diesel!.trappedLambda - asked.emissions.lambda)).toBeLessThan(0.03);
    expect(diagnose(hdi(2500), asked).some((d) => d.id === 'egrShort')).toBe(true);
    expect(diagnose(hdi(2500), shut).some((d) => d.id === 'egrShort')).toBe(false);
    expect(asked.torque).toBeGreaterThan(0.99 * shut.torque);
    // The smoke warning goes by the richer of the two.
    expect(diagnose(hdi(2500), shut).some((d) => d.id === 'smoke')).toBe(false);
    const rich = { ...shut, diesel: { ...shut.diesel!, trappedLambda: 1.1 } };
    expect(diagnose(hdi(2500), rich).some((d) => d.id === 'smoke')).toBe(true);
  }, 240000);

  it('trades NOx for soot with EGR, throttling the intake to make it flow', () => {
    // 2000 rpm, light load: the turbo leaves the exhaust no higher than the intake, so the ECU
    // closes the intake throttle until the gas flows; the torque asked for stays.
    const base = simulate(hdi(2000, 0.3, (e) => (e.egr = { ...e.egr!, opening: 0 })), { trace: false });
    const egr = simulate(hdi(2000, 0.3), { trace: false });
    expect(egr.converged).toBe(true);
    expect(base.ecu!.egrThrottle ?? 0).toBe(0);
    expect(egr.ecu!.egrThrottle!).toBeGreaterThan(0.3);
    expect(egr.egrRate).toBeGreaterThan(0.9 * egr.ecu!.egr!);
    expect(egr.torque).toBeGreaterThan(0.93 * base.torque);
    expect(egr.emissions.lambda).toBeGreaterThan(1.3);
    expect(egr.emissions.engineOut.nox).toBeLessThan(0.5 * base.emissions.engineOut.nox);
    expect(egr.emissions.engineOut.pm!).toBeGreaterThan(base.emissions.engineOut.pm!);
  }, 240000);

  it('the driver comes before the EGR: no throttling into the smoke limit', () => {
    const base = simulate(hdi(2500, 0.8, (e) => (e.egr = { ...e.egr!, opening: 0 })), { trace: false });
    const egr = simulate(hdi(2500, 0.8), { trace: false });
    expect(egr.converged).toBe(true);
    expect(egr.torque).toBeGreaterThan(0.98 * base.torque);
  }, 240000);

  it('does not ignite with petrol-engine compression', () => {
    const e = hdi(2000, 1, (c) => {
      c.cylinders.compressionRatio = 8;
      c.turbo = { ...c.turbo!, enabled: false };
    });
    const r = simulate(e, { trace: false });
    expect(r.diesel!.ignitionAngle).toBeUndefined();
    expect(diagnose(e, r).map((d) => d.id)).toContain('noIgnition');
  }, 120000);

  it('Hardenberg-Hase delay with its pressure and temperature terms multiplied (Heywood eq. 10.37 as quoted), worked by hand', () => {
    // Cetane 50, 60 bar, 900 K, 10 m/s: E_A = 8251 J/mol, temperature term 0.6227, pressure term
    // 0.6008; they multiply: 2.56 exp(0.3741) = 3.72 crank degrees (added, it would be 8.7).
    expect(ignitionDelayDegrees(50, 60e5, 900, 10)).toBeCloseTo(3.72, 2);
  });

  /**
   * Fuel each cylinder gets at each firing (from one intake closing to the next), with the start of
   * injection taken from a map that goes from 2 deg after TDC at 1900 rpm to 3 deg before at 2100,
   * and the fuel cut in the cycles given.
   */
  const firings = (speeds: number[], cut: number[] = []) => {
    const e = hdi(speeds[0], 0.5);
    e.ecu = { ...e.ecu!, injection: { x: [1900, 2100], y: [0, 1], z: [[-2, 3], [-2, 3]] } };
    const sim = new EngineSimulator(e, { trace: false, transient: true });
    const inside = sim as any;
    const fired: { cycle: number; fuel: number; asked?: number; soi?: number; injections: number }[] = [];
    const open: ((typeof fired)[number] & { ivc: unknown; last?: unknown })[] = [];
    let cycle = 0, at = -1;
    const { dieselEvents, addLiquidFuel } = inside;
    inside.addLiquidFuel = (o: number, m: number) => {
      open[at].fuel += m;
      addLiquidFuel.call(sim, o, m);
    };
    inside.dieselEvents = (c: number, ...rest: unknown[]) => {
      const cyc = inside.cyc[c];
      if (cyc.ivc && open[c]?.ivc !== cyc.ivc) {
        if (open[c]) fired.push({ ...open[c], cycle });
        open[c] = { ivc: cyc.ivc, cycle, fuel: 0, injections: 0 };
      }
      at = c;
      dieselEvents.call(sim, c, ...rest);
      const d = cyc.diesel;
      if (d && d !== open[c].last) Object.assign(open[c], { last: d, soi: d.soi, asked: d.mFuel, injections: open[c].injections + 1 });
    };
    for (cycle = 0; cycle < speeds.length; cycle++) {
      sim.fuelCut = cut.includes(cycle);
      sim.setOperating(speeds[cycle], 0.5);
      sim.step();
    }
    return fired;
  };

  it('a start of injection that moves to before TDC does not skip the cylinder already there: it injects at once', () => {
    const fired = firings([1900, 1900, 2100, 2100]);
    expect(fired.length).toBe(12);
    for (const f of fired) {
      expect(f.injections).toBe(1);
      expect(f.asked!).toBeGreaterThan(1e-5);
      expect(f.fuel / f.asked!).toBeCloseTo(1, 9);
    }
    // The one at firing TDC when the start moved injects there, and says so.
    const late = fired.filter((f) => f.soi !== 2 && f.soi !== -3);
    expect(late.length).toBe(1);
    expect(late[0].soi!).toBeCloseTo(0, 6);
  }, 120000);

  it('a start of injection that moves to after TDC does not inject twice', () => {
    const fired = firings([2100, 2100, 1900, 1900]);
    expect(fired.length).toBe(12);
    for (const f of fired) {
      expect(f.injections).toBe(1);
      expect(f.fuel / f.asked!).toBeCloseTo(1, 9);
      expect([2, -3]).toContain(f.soi);
    }
  }, 120000);

  it('a fuel cut takes the fuel from as many cycles as it lasts, no more', () => {
    const before = firings([2100, 2100, 2100, 2100])[7].fuel;
    for (const cut of [[3], [3, 4, 5]]) {
      const fired = firings(Array(cut.length + 6).fill(2100), cut);
      const dry = fired.map((f, i) => (f.fuel === 0 ? i : -1)).filter((i) => i >= 0);
      expect(dry.length).toBe(4 * cut.length);
      expect(dry[dry.length - 1] - dry[0]).toBe(4 * cut.length - 1); // in a row
      // The first one after it gets what the pedal asks for, not a trace of it.
      expect(fired[dry[dry.length - 1] + 1].fuel).toBeGreaterThan(0.7 * before);
    }
  }, 120000);

  it('a cylinder that injects late as a fuel cut ends gets its fuel', () => {
    const fired = firings([1900, 1900, 1900, 2100, 2100, 2100], [2]);
    expect(fired.filter((f) => f.fuel === 0).length).toBe(4);
    expect(fired.every((f) => f.injections === 1)).toBe(true);
    const late = fired.filter((f) => f.soi !== 2 && f.soi !== -3);
    expect(late.length).toBe(1);
    expect(late[0].soi!).toBeCloseTo(0, 6);
    expect(late[0].fuel).toBeGreaterThan(1e-5);
  }, 120000);

  it('starts its textbook ladder from the air-standard Diesel cycle', () => {
    const e = hdi(2000);
    const r = simulate(e, { trace: false });
    const ladder = lossLadder(e, r);
    expect(ladder[0].id).toBe('diesel');
    // At 16:1 the ideal Diesel cycle is well above any real step.
    expect(ladder[0].efficiency).toBeGreaterThan(0.55);
    expect(ladder[ladder.length - 1].efficiency).toBeCloseTo(r.brakeEfficiency, 5);
  }, 120000);
});

describe('Miller cycle (1.5 TSI evo2)', () => {
  it('closing the intake before BDC keeps 12:1 out of knock at full boost', () => {
    // Fixed spark (no ECU): knock control would hide the difference by retarding.
    const miller = cloneConfig(PRESETS.vw_15tsi_evo2);
    miller.ecu = undefined;
    const otto = cloneConfig(miller);
    otto.intakeValve.close = 40;
    const m = simulate(miller, { trace: false });
    const o = simulate(otto, { trace: false });
    expect(m.knock.occurs).toBe(false);
    expect(o.knock.occurs).toBe(true);
    expect(m.torque).toBeGreaterThan(0.85 * 250);
    expect(m.torque).toBeLessThan(1.1 * 250);
  }, 240000);
});
