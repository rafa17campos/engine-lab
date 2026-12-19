import { describe, expect, it } from 'vitest';
import type { EngineConfig } from '../src/core/config';
import { PRESETS, REFERENCE_ENGINES } from '../src/core/engines/presets';
import { simulate } from '../src/core/simulator';

function run(mod: (e: EngineConfig) => void) {
  const e = structuredClone(REFERENCE_ENGINES.inline4_2l);
  mod(e);
  return simulate(e, { trace: false });
}

describe('emissions and aftertreatment', () => {
  const base = run(() => {});

  it('gives engine-out levels in the range of real SI engines', () => {
    expect(base.emissions.ppm.nox).toBeGreaterThan(1000);
    expect(base.emissions.ppm.nox).toBeLessThan(6000);
    expect(base.emissions.ppm.co / 1e4).toBeGreaterThan(0.1); // % by volume
    expect(base.emissions.ppm.co / 1e4).toBeLessThan(1.5);
  });

  it('rich mixtures trade NOx for CO, and the catalyst then misses CO', () => {
    const rich = run((e) => (e.fuel.equivalenceRatio = 1 / 0.9));
    expect(rich.emissions.engineOut.nox).toBeLessThan(base.emissions.engineOut.nox);
    expect(rich.emissions.engineOut.co).toBeGreaterThan(3 * base.emissions.engineOut.co);
    expect(rich.emissions.catalyst!.conversion.co).toBeLessThan(0.1);
    expect(base.emissions.catalyst!.conversion.co).toBeGreaterThan(0.85);
  });

  it('more spark advance raises NOx; EGR lowers it', () => {
    const early = run((e) => (e.combustion.sparkAdvance += 10));
    expect(early.emissions.engineOut.nox).toBeGreaterThan(base.emissions.engineOut.nox);
    // EGR only flows with vacuum in the intake, so compare at part load.
    const part = (opening: number) =>
      run((e) => {
        e.operating.throttle = 0.15;
        e.egr = { opening, diameter: 0.016, cooled: true };
      });
    const off = part(0), on = part(0.4);
    expect(on.egrRate).toBeGreaterThan(0.1);
    expect(on.emissions.ppm.nox).toBeLessThan(0.7 * off.emissions.ppm.nox);
  });

  it('a soot-loaded filter adds back pressure and costs torque at high rpm', () => {
    const at = (soot: number) =>
      run((e) => {
        e.operating.rpm = 6000;
        e.aftertreatment = { catalyst: true, filter: true, sootLoad: soot };
      });
    const clean = at(0), loaded = at(6);
    expect(loaded.emissions.pressureDrop.filter).toBeGreaterThan(1.5 * clean.emissions.pressureDrop.filter);
    expect(loaded.torque).toBeLessThan(clean.torque);
    expect(Math.abs(loaded.energy.closureError)).toBeLessThan(1e-3);
  });
});
