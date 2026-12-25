import { describe, expect, it } from 'vitest';
import { cloneConfig, EngineConfig } from '../src/core/config';
import { diagnose } from '../src/core/diagnostics';
import { PRESETS } from '../src/core/engines/presets';
import { lossLadder } from '../src/core/ideal';
import { ignitionDelayDegrees } from '../src/core/models/ignition';
import { simulate } from '../src/core/simulator';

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
