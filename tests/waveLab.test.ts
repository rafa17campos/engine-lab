import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadWaveLab, PulseSpec, soundSpeed } from '../src/ui/waves/waveLab';

// The physics is tested in Rust against exact solutions (rust/wave-lab/tests); here, that the
// compiled module shipped with the app answers, and answers the same thing.
describe('wave lab module', () => {
  const spec: PulseSpec = { length: 1, dLeft: 0.04, dRight: 0.04, gas: 'intake', leftOpen: false, rightOpen: true, pulse: 200, duration: 0 };
  const load = () => loadWaveLab(readFileSync('src/ui/waves/wave_lab.wasm'));

  it('returns the pulse inverted from an open end and upright from a shut one', async () => {
    const run = await load();
    for (const [rightOpen, sign] of [[true, -1], [false, 1]] as const) {
      // From 0.12 m to the end and back to the middle: 0.88 + 0.5 m.
      const r = run({ ...spec, rightOpen, duration: 1.38 / soundSpeed('intake') })!;
      const last = r.p[(r.frames - 1) * r.cells + r.cells / 2];
      expect(last * sign).toBeGreaterThan(190);
      expect(last * sign).toBeLessThan(202);
    }
  });

  it('refuses figures that make no sense', async () => {
    const run = await load();
    expect(run({ ...spec, duration: 0.01, length: -1 })).toBeNull();
    expect(run({ ...spec, duration: 0.01, pulse: -2e5 })).toBeNull();
  });
});
