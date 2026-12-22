import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PRESETS } from '../src/core/engines/presets';
import { simulate } from '../src/core/simulator';
import { engineFigures, loadWaveLab, PulseSpec, soundSpeed, unfit } from '../src/ui/waves/waveLab';

// The physics is tested in Rust against exact solutions (rust/wave-lab/tests); here, that the
// compiled module shipped with the app answers, and answers the same thing.
describe('wave lab module', () => {
  const spec: PulseSpec = { length: 1, dLeft: 0.04, dRight: 0.04, gas: 'intake', leftOpen: false, rightOpen: true, pulse: 200, duration: 0 };
  const load = () => loadWaveLab(readFileSync('src/ui/waves/wave_lab.wasm'));

  it('returns the pulse inverted from an open end and upright from a shut one', async () => {
    const { pulse: run } = await load();
    for (const [rightOpen, sign] of [[true, -1], [false, 1]] as const) {
      // From 0.12 m to the end and back to the middle: 0.88 + 0.5 m.
      const r = run({ ...spec, rightOpen, duration: 1.38 / soundSpeed('intake') })!;
      const last = r.p[(r.frames - 1) * r.cells + r.cells / 2];
      expect(last * sign).toBeGreaterThan(190);
      expect(last * sign).toBeLessThan(202);
    }
  });

  it('refuses figures that make no sense', async () => {
    const { pulse: run } = await load();
    expect(run({ ...spec, duration: 0.01, length: -1 })).toBeNull();
    expect(run({ ...spec, duration: 0.01, pulse: -2e5 })).toBeNull();
  });

  it('runs the operating point of a single beside the simulator', async () => {
    const { engine } = await load();
    const e = structuredClone(PRESETS.yamaha_sr500);
    e.operating = { rpm: 3000, throttle: 1 };
    expect(unfit(e)).toBeNull();
    const r = simulate(e, { trace: true });
    const w = engine(engineFigures(e, r))!;
    expect(w.settled).toBe(true);
    // Not a calibration: that units and order of the figures are right.
    expect(w.filling / r.volumetricEfficiency).toBeGreaterThan(0.85);
    expect(w.filling / r.volumetricEfficiency).toBeLessThan(1.25);
    expect(Math.max(...w.cylinder) / r.pMax).toBeGreaterThan(0.8);
    expect(Math.max(...w.cylinder) / r.pMax).toBeLessThan(1.5);
    expect(engine(engineFigures({ ...e, intake: { ...e.intake, runnerLength: -1 } }, r))).toBeNull();
    // The traces start where the simulator's do.
    expect([w.theta[0], w.theta[720]]).toEqual([-180, 540]);
  }, 60000);

  it('runs several cylinders on their plenum and collectors, in line and in V', async () => {
    const { engine } = await load();
    for (const [id, rpm] of [['mazda_skyactiv_20', 6000], ['cosworth_ca2006', 17500]] as const) {
      const e = structuredClone(PRESETS[id]);
      e.operating = { rpm, throttle: 1 };
      const r = simulate(e, { trace: true });
      const w = engine(engineFigures(e, r))!;
      expect(w.settled).toBe(true);
      expect(Math.abs(w.filling / r.volumetricEfficiency - 1)).toBeLessThan(0.15);
      // The orifices are adjusted to the simulator's mean pressures.
      expect(w.plenum / r.meanIntakePressure).toBeCloseTo(1, 2);
      expect(w.collector / (r.trace!.exhaustPressure.reduce((a, b) => a + b, 0) / r.trace!.exhaustPressure.length)).toBeCloseTo(1, 2);
    }
  }, 120000);

  it('says which engines it cannot do', () => {
    expect(unfit(PRESETS.honda_cbr600rr)).toBeNull();
    expect(unfit(PRESETS.toyota_1kr)).toBe('egr');
    expect(unfit({ ...PRESETS.yamaha_sr500, turbo: PRESETS.vw_14tsi.turbo })).toBe('turbo');
  });
});
