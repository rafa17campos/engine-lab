import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { sharingRuns } from '../src/core/analysis';
import { checkCell } from '../src/core/calibrate';
import { PRESETS } from '../src/core/engines/presets';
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

it('the DW10\'s cells at 800 rpm and part pedal settle, before and after, and give what the files say', () => {
  // The files were made before a diesel cell that does not settle counted as a bad one. The rest of
  // their points were seen to settle then; these were not looked at.
  const hdi = PRESETS.psa_dw10cted4;
  const files = shipped.filter((x) => x.presetId === 'psa_dw10cted4'), low = (c: ShippedCalibration) => c.cells.filter((x) => x.rpm === 800 && x.pedal > 0 && x.pedal < 1);
  expect(files.map((c) => c.goal).sort()).toEqual(['power', 'stage1']);
  for (const c of files) expect(low(c).map((x) => x.pedal).sort(), c.goal).toEqual([0.25, 0.5, 0.75]);
  sharingRuns(() => {
    for (const c of files) for (const cell of low(c)) {
      for (const [when, ecu] of [['before', hdi.ecu!], ['after', c.ecu]] as ['before' | 'after', typeof c.ecu][]) {
        const now = checkCell({ ...hdi, ecu }, cell.rpm, cell.pedal, c.goal), at = `${c.goal}, ${cell.pedal}, ${when}`;
        expect(now.ok, at).toBe(true);
        expect(now.torque / cell[when].torque, at).toBeCloseTo(1, 3);
      }
    }
  });
}, 300000);
