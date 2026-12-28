import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { cloneConfig, EngineConfig, RAIL_SHARE } from '../src/core/config';
import { diagnose } from '../src/core/diagnostics';
import { defaultEgrMap, lookup1D, railPressureAt } from '../src/core/ecu';
import { PRESETS } from '../src/core/engines/presets';
import { lossLadder } from '../src/core/ideal';
import { ignitionDelayDegrees } from '../src/core/models/ignition';
import { createSimulator, simulate } from '../src/core/backend';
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
  });

  it('meters fuel with the pedal, not air: less pedal runs leaner with no intake vacuum', () => {
    // Without EGR, which would take the place of some of the air.
    const r = simulate(hdi(2000, 0.3, (e) => { e.egr = undefined; e.ecu = { ...e.ecu!, egr: undefined }; }), { trace: false });
    expect(r.emissions.lambda).toBeGreaterThan(2);
    expect(r.meanIntakePressure).toBeGreaterThan(0.95 * 101325);
    expect(r.pmep).toBeGreaterThan(-0.3e5);
  });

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
    const egr = simulate(hdi(2000, 0.3, (e) => { e.ecu!.egr = { x: [2000], y: [1], z: [[0.275]] }; }), { trace: false });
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
  });

  it('Hardenberg-Hase delay with its pressure term added to the temperature term, worked by hand', () => {
    // Cetane 50, 60 bar, 900 K, 10 m/s: E_A = 8251 J/mol, temperature term 0.6227, pressure term
    // 0.6008; they add: 2.56 exp(1.2235) = 8.70 crank degrees (multiplied, it would be 3.72).
    expect(ignitionDelayDegrees(50, 60e5, 900, 10)).toBeCloseTo(8.7, 2);
  });

  it('gives the measured ignition delays of two engines, within its known error', () => {
    // The single-injection cases found of car and tractor engines without EGR that publish the mean
    // pressure and temperature during the delay, so the law can be evaluated by itself:
    // - Ford 2.4 (89.9 x 94.6 mm), M. Thoo's thesis, University of Nottingham, 2016: temperature
    //   "approximately 1000 K"; its cetane number is not given, 50 is assumed;
    // - a 3.76 L tractor engine (stroke 115 mm), IOP Conf. Ser.: Mater. Sci. Eng. 252, 012068, 2017.
    //   It prints 0.394 ms at 1400 rpm, but also 5.67 deg, which is 0.675 ms: the angle is taken.
    // rpm, stroke (mm), cetane, bar, K, measured ms
    const cases = [
      [2000, 94.6, 50, 68, 1000, 0.538],
      [2000, 94.6, 50, 76, 1000, 0.471],
      [2000, 94.6, 50, 88, 1000, 0.417],
      [1400, 115, 51.1, 44.39, 994.5, 0.675],
      [2400, 115, 51.1, 46.93, 1008.4, 0.373],
    ];
    const ratios = cases.map(([rpm, stroke, cetane, bar, T, ms]) => {
      const deg = ignitionDelayDegrees(cetane, bar * 1e5, T, (2 * stroke * rpm) / 60000);
      return (deg / (6 * rpm)) * 1000 / ms;
    });
    // 0.78, 0.85, 0.91, 0.98 and 1.52 times the measured one. With the two terms multiplied, 0.36 to 0.64.
    for (const r of ratios) {
      expect(r).toBeGreaterThan(0.7);
      expect(r).toBeLessThan(1.6);
    }
    const mean = ratios.reduce((a, b) => a + b, 0) / ratios.length;
    expect(Math.abs(mean - 1)).toBeLessThan(0.1);
  });

  /** The N57's bench points at full load. */
  const bench = () => JSON.parse(new TextDecoder().decode(readFileSync(new URL('../scripts/data/n57-epa-fullload.json', import.meta.url)))).points as { rpm: number; railBar: number }[];

  it('the rail pressure follows engine speed as measured on the N57, worked by hand', () => {
    const bar = (rpm: number) => railPressureAt(1800e5, rpm) / 1e5;
    expect(bar(1000)).toBeCloseTo(693, 6); // 0.385 of 1800
    expect(bar(2000)).toBeCloseTo(1182.6, 6); // 0.657
    expect(bar(1600)).toBeCloseTo(975.24, 6); // 0.519 + 0.4 (0.576 - 0.519) = 0.5418
    expect(railPressureAt(2000e5, 1600) / 1e5).toBeCloseTo(1083.6, 6);
    // Flat beyond the ends, and exactly the maximum from 3500 rpm.
    expect(bar(600)).toBe(bar(1000));
    for (const rpm of [3500, 3700, 6000]) expect(railPressureAt(1800e5, rpm)).toBe(1800e5);
    const points = bench();
    expect(points.length).toBeGreaterThan(10);
    for (const p of points) expect(Math.abs(bar(p.rpm) - p.railBar), `${p.rpm} rpm`).toBeLessThan(2.1);
  });

  it('the rail pressure never falls as speed rises, nor passes its maximum', () => {
    let last = 0;
    for (let rpm = 0; rpm <= 7000; rpm += 10) {
      const p = railPressureAt(1800e5, rpm);
      expect(p).toBeGreaterThanOrEqual(last);
      expect(p).toBeLessThanOrEqual(1800e5);
      last = p;
    }
  });

  it('with the share flattened, as the bench comparison does, the rail is the measured one to the last bit', () => {
    const share = [...RAIL_SHARE.z];
    try {
      RAIL_SHARE.z.fill(1);
      for (const p of bench()) expect(railPressureAt(p.railBar * 1e5, p.rpm)).toBe(p.railBar * 1e5);
    } finally {
      share.forEach((z, i) => (RAIL_SHARE.z[i] = z));
    }
  });

  it('injects at the pressure of its speed, and says which it was', () => {
    const at = (rpm: number) => {
      const sim = new EngineSimulator(hdi(rpm), { trace: false, transient: true });
      sim.step();
      return sim.step().diesel!;
    };
    // deg of injection per kg of fuel at the same speed: by the nozzle flow, with the square root of the pressure.
    const [low, high] = [at(1500), at(3700)];
    const max = PRESETS.psa_dw10cted4.diesel!.railPressure;
    expect(low.railPressure / max).toBeCloseTo(0.519, 9);
    expect(high.railPressure).toBe(max);
    const flow = (d: typeof low, rpm: number) => (d.fuelPerStroke / (d.injectionEnd - d.injectionStart)) * 6 * rpm;
    const ratio = (flow(low, 1500) / flow(high, 3700)) ** 2;
    // 0.519 of the pressure, less some 60-110 bar in the cylinder.
    expect(ratio).toBeGreaterThan(0.47);
    expect(ratio).toBeLessThan(0.53);
  });

  const file = (name: string) => JSON.parse(new TextDecoder().decode(readFileSync(new URL(`../scripts/data/${name}.json`, import.meta.url))));
  /** The N57's bench points over its whole map. */
  const steady = () => file('n57-epa-steady').points as { rpm: number; bmepBar: number; fuelKgH: number; railBar: number; egrValvePct: number; airKgH: number; intakeBarA: number; intakeC: number }[];
  const N57_LITRES = 2.993;


  it('the default EGR rate of a diesel falls with speed, worked by hand; a petrol engine\'s does not', () => {
    const x = [800, 1000, 1500, 2000, 2250, 2500, 3000, 3500, 4000, 4250, 4800];
    const m = defaultEgrMap(x, true);
    expect(m.y).toEqual([0, 0.1, 0.5, 0.8, 1]);
    // Shares of the low-speed rate 1, 1, 0.91, 0.75, 0.55, 0.39, 0.22, 0.14, 0.03, 0, 0, in whole points.
    expect(m.z[1]).toEqual([0.35, 0.35, 0.32, 0.26, 0.19, 0.14, 0.08, 0.05, 0.01, 0, 0]);
    expect(m.z[2]).toEqual([0.2, 0.2, 0.18, 0.15, 0.11, 0.08, 0.04, 0.03, 0.01, 0, 0]);
    expect(m.z[3]).toEqual([0.05, 0.05, 0.05, 0.04, 0.03, 0.02, 0.01, 0.01, 0, 0, 0]);
    for (const row of [m.z[0], m.z[4]]) expect(row).toEqual(x.map(() => 0));
    for (const row of m.z) row.forEach((v, i) => expect(v).toBeLessThanOrEqual(row[Math.max(i - 1, 0)]));
    expect(defaultEgrMap(x, false).z).toEqual([0, 0.1, 0.15, 0.1, 0].map((r) => x.map(() => r)));
  });

  it('that fall is the one of the N57 at light load, by what the EGR takes from its air', () => {
    // Air measured over what would fill the cylinders at the intake's pressure and temperature, against
    // the same with the EGR valve shut at that speed.
    const filling = (p: ReturnType<typeof steady>[number]) => p.airKgH / (((p.intakeBarA * 1e5 * N57_LITRES * 1e-3) / (287 * (p.intakeC + 273.15))) * p.rpm * 30);
    const points = steady(), light = points.filter((p) => Math.abs(p.bmepBar - 2) < 0.3);
    expect(light.length).toBe(15);
    for (const p of light) {
      const shut = points.filter((o) => Math.abs(o.rpm - p.rpm) < 20 && o.egrValvePct < 0.5).map(filling);
      const rate = 1 - filling(p) / (shut.reduce((a, b) => a + b, 0) / shut.length);
      const map = defaultEgrMap([p.rpm], true);
      expect(Math.abs(lookup1D({ x: map.y, z: map.z.map((z) => z[0]) }, 0.1) - rate), `${p.rpm} rpm`).toBeLessThan(0.025);
    }
  });

  it('light pedal at high speed: the stock engine lights every cycle and settles', () => {
    // With 35 % of EGR there as at low speed, the charge got leaner in oxygen and later to light cycle
    // after cycle until one did not, and then again: negative torque, and never a settled point.
    for (const rpm of [3950, 4350]) {
      const e = hdi(rpm, 0.12);
      const r = simulate(e, { trace: false });
      expect(r.converged, `${rpm} rpm`).toBe(true);
      expect(r.torque).toBeGreaterThan(15);
      expect(r.diesel!.ignitionAngle).toBeDefined();
      expect(r.egrRate).toBeLessThan(0.1);
      // From cold, as they come: it took some 70 cycles to miss the first one.
      const sim = createSimulator(e, { trace: false, transient: true });
      let missed = 0;
      for (let i = 0; i < 150; i++) if (sim.step(i > 0).diesel?.ignitionAngle === undefined && i) missed++;
      sim.free?.();
      expect(missed, `${rpm} rpm`).toBe(0);
    }
  }, 240000);

  /** One cycle of `firings`: 2100 rpm, half pedal and the fuel on where it does not say otherwise. */
  type Cycle = { rpm?: number; pedal?: number; cut?: boolean };
  /**
   * Fuel each cylinder gets at each firing (from one intake closing to the next), with the start of
   * injection taken from a map: by default 2 deg after TDC at 1900 rpm and 3 deg before at 2100.
   * With the air of each cycle, which the next one's fuel is metered from.
   */
  const firings = (cycles: Cycle[], starts = [-2, 3]) => {
    const at = (x: Cycle) => ({ rpm: 2100, pedal: 0.5, cut: false, ...x });
    const e = hdi(at(cycles[0]).rpm, at(cycles[0]).pedal);
    e.ecu = { ...e.ecu!, injection: { x: [1900, 2100], y: [0, 1], z: [starts, starts] } };
    const sim = new EngineSimulator(e, { trace: false, transient: true });
    const inside = sim as any;
    const fired: { cycle: number; fuel: number; asked?: number; soi?: number; injections: number }[] = [];
    const open: ((typeof fired)[number] & { ivc: unknown; last?: unknown })[] = [];
    const air: number[] = [];
    let cycle = 0, cylinder = -1;
    const { dieselEvents, addLiquidFuel } = inside;
    inside.addLiquidFuel = (o: number, m: number) => {
      open[cylinder].fuel += m;
      addLiquidFuel.call(sim, o, m);
    };
    inside.dieselEvents = (c: number, ...rest: unknown[]) => {
      const cyc = inside.cyc[c];
      if (cyc.ivc && open[c]?.ivc !== cyc.ivc) {
        if (open[c]) fired.push({ ...open[c], cycle });
        open[c] = { ivc: cyc.ivc, cycle, fuel: 0, injections: 0 };
      }
      cylinder = c;
      dieselEvents.call(sim, c, ...rest);
      const d = cyc.diesel;
      if (d && d !== open[c].last) Object.assign(open[c], { last: d, soi: d.soi, asked: d.mFuel, injections: open[c].injections + 1 });
    };
    for (cycle = 0; cycle < cycles.length; cycle++) {
      const { rpm, pedal, cut } = at(cycles[cycle]);
      sim.fuelCut = cut;
      sim.setOperating(rpm, pedal);
      air.push(sim.step().airPerCycle);
    }
    return Object.assign(fired, { air });
  };
  const after: Cycle = { rpm: 1900 }, before: Cycle = { rpm: 2100 };

  it('a start of injection that moves to before TDC does not skip the cylinder already there: it injects at once', () => {
    // Also when it moves right to where that cylinder is.
    for (const starts of [[-2, 3], [-2, 0]]) {
      const fired = firings([after, after, before, before], starts);
      expect(fired.length).toBe(12);
      for (const f of fired) {
        expect(f.injections).toBe(1);
        expect(f.asked!).toBeGreaterThan(1e-5);
        expect(f.fuel / f.asked!).toBeCloseTo(1, 9);
      }
      // The one at firing TDC when the start moved injects there, and says so.
      expect(fired[7].soi!).toBeCloseTo(0, 6);
      fired.forEach((f, i) => { if (i !== 7) expect(f.soi!).toBeCloseTo(i < 7 ? 2 : -starts[1], 6); });
    }
  });

  it('a start of injection that moves to after TDC, or stays at TDC, does not inject twice', () => {
    for (const [cycles, starts] of [[[before, before, after, after], [-2, 3]], [[before, before, before, before], [0, 0]]] as [Cycle[], number[]][]) {
      const fired = firings(cycles, starts);
      expect(fired.length).toBe(12);
      for (const f of fired) {
        expect(f.injections).toBe(1);
        expect(f.fuel / f.asked!).toBeCloseTo(1, 9);
        expect([-starts[0], -starts[1]]).toContain(f.soi);
      }
    }
  });

  const dryOf = (fired: { fuel: number }[]) => fired.flatMap((f, i) => (f.fuel === 0 ? [i] : []));
  const same = (n: number, x: Cycle): Cycle[] => Array.from({ length: n }, () => x);

  it('a fuel cut takes the fuel from as many cycles as it lasts, no more', () => {
    for (const pedal of [0.5, 1]) {
      const uncut = firings(same(9, { pedal }));
      for (const cut of [1, 3]) {
        const fired = firings([...same(4, { pedal }), ...same(cut, { pedal, cut: true }), ...same(2, { pedal })]);
        const dry = dryOf(fired);
        expect(dry.length).toBe(4 * cut);
        const first = dry[0] + 4 * cut;
        expect(dry[dry.length - 1]).toBe(first - 1); // in a row
        const share = fired[first].fuel / uncut[first].fuel;
        // One cycle hardly slows the turbo: the air, and with it the smoke limit, stay about the same.
        // Through three it runs down, and at full pedal about half of the air was its boost.
        expect(share).toBeGreaterThan(cut === 1 ? 0.85 : 0.4);
        expect(share).toBeLessThan(1.1);
        // Half pedal: never more than it asks for, which the engine left alone ends up getting, but for
        // the few parts per million that the metering adds for the fuel blown back out of the intake.
        if (pedal === 0.5) expect(fired[first].fuel).toBeLessThanOrEqual(uncut[uncut.length - 1].fuel * (1 + 1e-5));
        // Full pedal asks for more than the smoke limit gives: as much fuel for its air as without the cut.
        else expect(fired[first].fuel / fired.air[3 + cut] / (uncut[first].fuel / uncut.air[3 + cut])).toBeCloseTo(1, 9);
      }
    }
  });

  it('pedal lifted, fuel cut, pedal back: the fuel follows the pedal as without the cut', () => {
    const run = (cut: boolean) => firings([...same(4, { pedal: 0.8 }), ...same(3, { pedal: 0, cut }), ...same(3, { pedal: 0.8 })]);
    const fired = run(true), uncut = run(false);
    const dry = dryOf(fired);
    expect(dry.length).toBe(12);
    const first = dry[11] + 1;
    // The fuel is metered a cycle ahead: the first cycle back still gets what the lifted pedal asked for.
    expect(fired[first].fuel / uncut[first].fuel).toBeCloseTo(1, 9);
    expect(fired[first].fuel).toBeLessThan(0.3 * fired[first + 4].fuel);
    // And the next one the pedal's, up to the smoke limit: the turbo ran down in both, a little more with no fuel.
    const share = fired[first + 4].fuel / uncut[first + 4].fuel;
    expect(share).toBeGreaterThan(0.85);
    expect(share).toBeLessThan(1.1);
  });

  it('a cylinder that injects late as a fuel cut ends gets its fuel', () => {
    const fired = firings([after, after, { ...after, cut: true }, before, before, before]);
    expect(fired.filter((f) => f.fuel === 0).length).toBe(4);
    expect(fired.every((f) => f.injections === 1)).toBe(true);
    const late = fired.filter((f) => f.soi !== 2 && f.soi !== -3);
    expect(late.length).toBe(1);
    expect(late[0].soi!).toBeCloseTo(0, 6);
    expect(late[0].fuel).toBeGreaterThan(1e-5);
  });

  it('starts its textbook ladder from the air-standard Diesel cycle', () => {
    const e = hdi(2000);
    const r = simulate(e, { trace: false });
    const ladder = lossLadder(e, r);
    expect(ladder[0].id).toBe('diesel');
    // At 16:1 the ideal Diesel cycle is well above any real step.
    expect(ladder[0].efficiency).toBeGreaterThan(0.55);
    expect(ladder[ladder.length - 1].efficiency).toBeCloseTo(r.brakeEfficiency, 5);
  });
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
