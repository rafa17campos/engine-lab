import { describe, expect, it } from 'vitest';
import { PRESETS, REFERENCE_ENGINES } from '../src/core/engines/presets';
import { simulate } from '../src/core/simulator';
import type { InjectionType } from '../src/core/config';

function run(inj: InjectionType) {
  const e = structuredClone(REFERENCE_ENGINES.single_500);
  e.fuel.injection = inj;
  return simulate(e, { trace: false });
}

describe('fuel injection', () => {
  const vapour = run('vapour');
  const port = run('port');
  const direct = run('direct');

  it('closes the energy balance on the liquid-fuel basis', () => {
    for (const r of [vapour, port, direct]) expect(Math.abs(r.energy.closureError)).toBeLessThan(1e-3);
  });

  it('meters direct-injected fuel to the requested mixture', () => {
    const afr = (r: typeof vapour) => r.airPerCycle / r.fuelPerCycle;
    expect(afr(direct)).toBeCloseTo(afr(vapour), 1);
  });

  it('cools the charge: more air and less knock as evaporation moves into the cylinder', () => {
    expect(port.volumetricEfficiency).toBeGreaterThan(vapour.volumetricEfficiency);
    expect(direct.volumetricEfficiency).toBeGreaterThan(port.volumetricEfficiency);
    expect(port.knock.integral).toBeLessThan(vapour.knock.integral);
    expect(direct.knock.integral).toBeLessThan(port.knock.integral);
  });
});
