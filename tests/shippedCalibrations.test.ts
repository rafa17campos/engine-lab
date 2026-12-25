import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ShippedCalibration } from '../src/ui/calibrationCache';

const read = (name: string) => JSON.parse(new TextDecoder().decode(readFileSync(new URL(`../public/calibrations/${name}.json`, import.meta.url))));
const shipped = (read('index') as string[]).map((name) => read(name) as ShippedCalibration);

/** What a search gone wrong leaves behind, in the calibrations the site ships. */
describe.each(shipped.map((c) => [`${c.presetId}, ${c.goal}`, c] as const))('shipped calibration: %s', (_, c) => {
  const full = c.cells.filter((x) => x.pedal === 1);

  it('keeps within its limits, and at full pedal gives at least about what the stock maps do', () => {
    expect(c.cells.filter((x) => !x.after.ok).map((x) => `${x.rpm}/${x.pedal}`)).toEqual([]);
    // A stock map can be a little past a limit the calibration then keeps.
    expect(full.filter((x) => x.after.torque < 0.95 * x.before.torque).map((x) => x.rpm)).toEqual([]);
  });

  it('at full pedal, stage 1 gives no less than power', () => {
    if (c.goal !== 'stage1') return;
    const power = shipped.find((p) => p.presetId === c.presetId && p.goal === 'power')!;
    const best = (rpm: number) => power.cells.find((x) => x.rpm === rpm && x.pedal === 1)!.after.torque;
    expect(full.filter((x) => x.after.torque < 0.98 * best(x.rpm)).map((x) => x.rpm)).toEqual([]);
  });
});
