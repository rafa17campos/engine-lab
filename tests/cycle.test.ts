import { describe, expect, it } from 'vitest';
import { cloneConfig } from '../src/core/config';
import { PRESETS, REFERENCE_ENGINES } from '../src/core/engines/presets';
import { CylinderGeometry } from '../src/core/geometry';
import { lossLadder, ottoCycle, runClosedCycle } from '../src/core/ideal';
import { adiabatic } from '../src/core/models/heatTransfer';
import { simulate } from '../src/core/simulator';
import { GASOLINE } from '../src/core/thermo/fuels';
import { GasModel } from '../src/core/thermo/mixture';
import { NS, R_UNIVERSAL } from '../src/core/thermo/species';

const engine = () => cloneConfig(REFERENCE_ENGINES.single_500);

describe('geometry', () => {
  it('swept volume and compression ratio are consistent', () => {
    const g = new CylinderGeometry(0.086, 0.086, 0.143, 11);
    expect(g.volume(180) / g.volume(0)).toBeCloseTo(11, 9);
    expect(g.volume(180) - g.volume(0)).toBeCloseTo(g.displaced, 12);
    let v = 0; // dV/dtheta must integrate to the swept volume
    for (let th = 0; th < 180; th += 0.01) v += g.dVdTheta(th + 0.005) * 0.01;
    expect(v / g.displaced).toBeCloseTo(1, 6);
  });
});

describe('closed cycle', () => {
  const e = engine();
  const gas = new GasModel(GASOLINE);
  const air = gas.freshCharge(0);
  const g = new CylinderGeometry(e.cylinders.bore, e.cylinders.stroke, e.cylinders.rodLength, e.cylinders.compressionRatio);
  const V1 = g.volume(-180);
  const m = (101325 * V1) / (gas.moles(air) * R_UNIVERSAL * 300);
  const masses = Array.from({ length: NS }, (_, k) => air[k] * m);
  const U = gas.internalEnergy(masses, 300);
  const motoring = { combustion: 'none' as const, efficiency: 0, sparkAngle: 1e9, burnDuration: 1, heat: adiabatic };

  it('adiabatic motoring is reversible: no net work, same final state', () => {
    const r = runClosedCycle(e, masses, U, 300, { ...motoring, from: -180, to: 180 });
    expect(Math.abs(r.work) / (101325 * V1)).toBeLessThan(1e-6);
    expect(r.T).toBeCloseTo(300, 3);
  });

  it('adiabatic compression follows p V^gamma with the real (varying) gamma', () => {
    const r = runClosedCycle(e, masses, U, 300, { ...motoring, from: -180, to: 0 });
    const ratio = r.pv.pressure.at(-1)! / r.pv.pressure[0];
    const rc = e.cylinders.compressionRatio;
    expect(ratio).toBeGreaterThan(Math.pow(rc, 1.37)); // hot air
    expect(ratio).toBeLessThan(Math.pow(rc, 1.4)); // cold air
  });

  it('the air-standard Otto cycle matches 1 - r^(1-gamma) from its own p-V loop', () => {
    const o = ottoCycle(10, 1.4, 1e5, 300, 5e-4, 287, 1000, 4000);
    let w = 0;
    const { volume: v, pressure: p } = o.pv;
    for (let i = 1; i < v.length; i++) w += 0.5 * (p[i] + p[i - 1]) * (v[i] - v[i - 1]);
    expect(o.efficiency).toBeCloseTo(1 - Math.pow(10, -0.4), 9);
    expect(w / 1000).toBeCloseTo(o.efficiency, 3);
  });
});

describe('full engine cycle', () => {
  const r = simulate(engine(), { trace: true });

  it('converges', () => expect(r.converged).toBe(true));

  it('closes the first-law energy and mass balances', () => {
    expect(Math.abs(r.energy.closureError)).toBeLessThan(3e-3);
    expect(Math.abs(r.energy.massClosureError)).toBeLessThan(5e-3);
  });

  it('lands in the range of a real naturally aspirated gasoline engine at full load', () => {
    expect(r.volumetricEfficiency).toBeGreaterThan(0.75);
    expect(r.volumetricEfficiency).toBeLessThan(1.05);
    expect(r.bmep / 1e5).toBeGreaterThan(9);
    expect(r.bmep / 1e5).toBeLessThan(13.5);
    expect(r.brakeEfficiency).toBeGreaterThan(0.28);
    expect(r.brakeEfficiency).toBeLessThan(0.4);
    expect(r.pMax / 1e5).toBeGreaterThan(40);
    expect(r.pMax / 1e5).toBeLessThan(110);
  });

  it('produces the textbook-to-reality ladder in decreasing order', () => {
    const ladder = lossLadder(engine(), r);
    for (let i = 1; i < ladder.length; i++) expect(ladder[i].efficiency).toBeLessThanOrEqual(ladder[i - 1].efficiency + 1e-3);
    expect(ladder[0].efficiency).toBeCloseTo(1 - Math.pow(engine().cylinders.compressionRatio, -0.4), 6);
    // Fuel-air cycle of a CR ~10 stoichiometric engine is ~0.47-0.5 (Heywood, ICE Fundamentals, ch. 5)
    expect(ladder[1].efficiency).toBeGreaterThan(0.44);
    expect(ladder[1].efficiency).toBeLessThan(0.52);
  });

  it('closing the throttle lowers manifold pressure and adds pumping loss', () => {
    const e = engine();
    e.operating.throttle = 0.1;
    const part = simulate(e, { trace: false });
    expect(part.meanIntakePressure).toBeLessThan(r.meanIntakePressure * 0.8);
    expect(part.pmep).toBeLessThan(r.pmep);
    expect(Math.abs(part.energy.closureError)).toBeLessThan(5e-3);
  });

  it('more octane, less knock', () => {
    const e = engine();
    e.combustion.sparkAdvance = 35;
    e.fuel.octane = 90;
    const lo = simulate(e, { trace: false });
    e.fuel.octane = 102;
    const hi = simulate(e, { trace: false });
    expect(lo.knock.occurs).toBe(true);
    // Higher octane: no knock, or the end gas autoignites later in the cycle.
    if (hi.knock.occurs) expect(hi.knock.onsetAngle!).toBeGreaterThan(lo.knock.onsetAngle!);
  });
});

describe('residual gas', () => {
  // The SR500's exhaust plenum fills with air the tailpipe draws back at light load. The
  // residual was measured against the plenum's CO2, so that air read as extra residual,
  // the burn slowed, and strong and weak cycles alternated for ever.
  it('is measured against the cylinder’s own burned gas, so a light-load single settles', () => {
    const e = cloneConfig(PRESETS.yamaha_sr500);
    e.operating = { rpm: 3050, throttle: 0.08 };
    const r = simulate(e, { trace: false });
    expect(r.converged).toBe(true);
    expect(r.residualFraction).toBeLessThan(0.25);
  });

  // A rich charge leaves part of its carbon as CO: counted only as CO2 the residual read low
  // (2.6 % against 3.4 % at lambda 1 on the reference 2.0 at full load).
  it('reads about the same with a rich mixture as at lambda 1', () => {
    const at = (phi: number) => {
      const e = cloneConfig(REFERENCE_ENGINES.inline4_2l);
      e.operating = { rpm: 3000, throttle: 1 };
      e.fuel = { ...e.fuel, equivalenceRatio: phi };
      return simulate(e, { trace: false }).residualFraction;
    };
    const stoich = at(1), rich = at(1 / 0.87);
    expect(Math.abs(rich / stoich - 1)).toBeLessThan(0.1);
  });
});

describe('slow settling', () => {
  // Closed throttle: the exhaust plenum washes out over ~25 cycles, past the 120-cycle limit.
  it('a point still settling steadily goes on past its cycle limit and settles', () => {
    const e = cloneConfig(PRESETS.honda_cbr600rr);
    e.operating = { rpm: 5100, throttle: 0.005 };
    const r = simulate(e, { trace: false });
    expect(r.converged).toBe(true);
    expect(r.cycles).toBeGreaterThan(121);
  });
  // One that would need far more than the allowance (here an unreachable tolerance) stops.
  it('a point that would not settle within the allowance stops at its cycle limit', () => {
    const e = cloneConfig(PRESETS.yamaha_sr500);
    e.operating = { rpm: 3050, throttle: 0.08 };
    const r = simulate(e, { trace: false, maxCycles: 20, tolerance: 1e-9 });
    expect(r.converged).toBe(false);
    expect(r.cycles).toBeLessThanOrEqual(22);
  });
});
