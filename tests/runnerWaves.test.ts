import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PRESETS } from '../src/core/engines/presets';
import { simulate } from '../src/core/simulator';
import { engineFigures, loadWaveLab } from '../src/ui/waves/waveLab';

// Runner segments carry their momentum and kinetic energy. Without them, with these pipes, both filled
// over a fifth less than the one-dimensional model at these speeds.
describe('waves in the runners', () => {
  it.each([
    ['cosworth_ca2006', 12000, 0.15, 0.45],
    ['cosworth_tj2005', 15000, 0.13, 0.32],
  ])('%s fills in mid range as with one-dimensional pipes', async (id, rpm, intake, exhaust) => {
    const { engine } = await loadWaveLab(readFileSync('src/ui/waves/wave_lab.wasm'));
    const e = structuredClone(PRESETS[id]);
    e.intake.runnerLength = intake;
    e.exhaust.runnerLength = exhaust;
    e.operating = { rpm, throttle: 1 };
    const r = simulate(e, { trace: true });
    const w = engine(engineFigures(e, r))!;
    expect(w.settled).toBe(true);
    expect(Math.abs(r.volumetricEfficiency / w.filling - 1)).toBeLessThan(0.1);
    // The kinetic energy is in the balance.
    expect(Math.abs(r.energy.closureError)).toBeLessThan(3e-3);
    expect(Math.abs(r.energy.massClosureError)).toBeLessThan(3e-3);
  });
});
